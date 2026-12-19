'use strict';

const fs = require('node:fs');
const { promises: files } = fs;
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Readable, Writable } = require('node:stream');
const { createGunzip } = require('node:zlib');

// Official VSCodium 1.143.17232 assets, including when served by an HTTPS mirror.
const release = 'c072cf642cbbadabefa22f39c58cc902a8b7427f';
const assets = {
    'linux-x64': [89902243, '7ac6cec1343f2734be8ccf34bc8dbf5176e315295cec78ad34712f254d7f40ef'],
    'linux-arm64': [87437958, 'd90ce444e4fdc995b087b163e6400a59bf0f522c98cb80ea60963db83ab0d355'],
};

function target(options, platform) {
    const { serverArch, serverPlatform, serverDownloadUrlTemplate } = options;
    if ((platform !== serverPlatform && !(platform === 'alpine' && serverPlatform === 'linux')) ||
        !/^[a-z0-9_-]+$/i.test(platform) || !/^[a-z0-9_-]+$/i.test(serverArch)) {
        throw new Error('Unexpected Remote-SSH download target');
    }
    const variables = { os: platform, arch: serverArch, version: options.version,
        release: options.release || '', quality: options.quality, commit: options.commit };
    const url = new URL(serverDownloadUrlTemplate.replace(/\$\{(os|arch|version|release|quality|commit)\}/g,
        (_, key) => variables[key]));
    if (url.protocol !== 'https:') throw new Error('Local server download requires HTTPS');
    const name = platform + '-' + serverArch;
    const [size, digest] = (options.commit === release && assets[name]) || [];
    const key = createHash('sha256').update(JSON.stringify([options.commit, name, digest || url.href])).digest('hex');
    const dir = path.join(os.homedir(), '.vscode2themoon', 'server-cache');
    return { name, url, dir, size, digest, file: path.join(dir, key + '.tar.gz') };
}

async function valid(file, asset, signal) {
    try {
        const stat = await files.stat(file);
        if (!stat.size || (asset.size && stat.size !== asset.size)) return false;
        if (asset.digest) {
            const hash = createHash('sha256');
            for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk);
            return hash.digest('hex') === asset.digest;
        }
        await pipeline(fs.createReadStream(file), createGunzip(),
            new Writable({ write(chunk, encoding, next) { next(); } }), { signal });
        return true;
    } catch (error) {
        if (signal.aborted) throw error;
        return false;
    }
}

async function download(asset, partial, signal, report) {
    let offset = (await files.stat(partial).catch(() => null))?.size || 0;
    if (asset.size && offset >= asset.size) offset = 0;
    const request = start => fetch(asset.url, {
        signal, headers: { 'Accept-Encoding': 'identity', ...(start ? { Range: 'bytes=' + start + '-' } : {}) },
    });
    let response = await request(offset);
    if (offset && response.status === 416) {
        await response.body?.cancel();
        offset = 0;
        response = await request(0);
    }
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '');
    if (response.status === 200) offset = 0;
    else if (response.status !== 206 || !range || Number(range[1]) !== offset) {
        await response.body?.cancel();
        throw new Error('Server download failed: HTTP ' + response.status);
    }
    const total = asset.size || (range ? Number(range[3]) : Number(response.headers.get('content-length')));
    let bytes = offset;
    report('本机下载', bytes, total);
    await pipeline(Readable.fromWeb(response.body), async function* (chunks) {
        for await (const chunk of chunks) {
            bytes += chunk.length;
            if (total && bytes > total) throw new Error('Server archive exceeds expected size');
            report('本机下载', bytes, total);
            yield chunk;
        }
    }, fs.createWriteStream(partial, { flags: offset ? 'a' : 'w', mode: 0o600 }), { signal });
    if (total && bytes < total) throw new Error('Incomplete server download');
}

// Claim interrupted files by renaming them. Concurrent windows never append to
// the same file and only a fully verified archive becomes visible as a cache hit.
async function obtain(asset, signal, report, logger) {
    await files.mkdir(asset.dir, { recursive: true, mode: 0o700 });
    if (await valid(asset.file, asset, signal)) {
        logger.info('[local-download] Cache hit: ' + asset.name);
        return asset.file;
    }
    const partial = asset.file + '.' + process.pid + '.' + randomUUID() + '.part';
    const saved = asset.file + '.part';
    const candidates = [saved];
    // An extension host can exit before its abort handler saves the partial.
    const prefix = path.basename(asset.file) + '.';
    for (const name of await files.readdir(asset.dir)) {
        if (!name.startsWith(prefix)) continue;
        const match = /^(\d+)\.[a-f0-9-]+\.part$/.exec(name.slice(prefix.length));
        if (!match) continue;
        try { process.kill(Number(match[1]), 0); } catch (error) {
            if (error.code === 'ESRCH') candidates.push(path.join(asset.dir, name));
        }
    }
    let resumed = false;
    for (const candidate of candidates) {
        try {
            await files.rename(candidate, partial);
            resumed = true;
            break;
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
    }
    try {
        for (let attempt = 0; attempt < 2; attempt++) {
            if (await valid(asset.file, asset, signal)) return asset.file;
            await download(asset, partial, signal, report);
            if (await valid(partial, asset, signal)) {
                await files.rename(partial, asset.file);
                return asset.file;
            }
            await files.unlink(partial);
            if (!resumed || attempt) throw new Error('Server archive integrity check failed');
        }
    } catch (error) {
        await files.rename(partial, saved).catch(() => {});
        throw error;
    } finally {
        await files.unlink(partial).catch(() => {});
    }
}

module.exports = { target, obtain };
