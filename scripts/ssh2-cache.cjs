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
    'linux-x64': [89902243, '7ac6cec1343f2734be8ccf34bc8dbf5176e315295cec78ad34712f254d7f40ef', 684453463],
    'linux-arm64': [87437958, 'd90ce444e4fdc995b087b163e6400a59bf0f522c98cb80ea60963db83ab0d355', 684449461],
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
    const [size, digest, assetId] = (options.commit === release && assets[name]) || [];
    const key = createHash('sha256').update(JSON.stringify([options.commit, name, digest || url.href])).digest('hex');
    const dir = path.join(os.homedir(), '.vscode2themoon', 'server-cache');
    const filename = 'vscodium-reh-' + name + '-1.143.17232.tar.gz';
    const official = url.href === 'https://github.com/VSCodium/vscodium/releases/download/1.143.17232/' + filename;
    // Only look for fixed, hash-pinned filenames. Never enumerate user documents.
    const offline = digest ? ['Documents', 'Download', 'Downloads'].map(folder =>
        path.join(os.homedir(), folder, filename)).find(file => fs.existsSync(file)) : undefined;
    const mirror = official && digest ? new URL('https://downloads.sourceforge.net/project/vscodium.mirror/1.143.17232/' + filename) : undefined;
    const alternate = official && assetId ? new URL('https://api.github.com/repos/VSCodium/vscodium/releases/assets/' + assetId) : undefined;
    return { name, url, dir, size, digest, offline, mirror, alternate, file: path.join(dir, key + '.tar.gz') };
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

async function download(asset, partial, signal, report, url) {
    let offset = (await files.stat(partial).catch(() => null))?.size || 0;
    if (asset.size && offset >= asset.size) offset = 0;
    const request = start => fetch(url, {
        signal, headers: { ...(url === asset.alternate ? { Accept: 'application/octet-stream' } : {}), 'Accept-Encoding': 'identity', ...(start ? { Range: 'bytes=' + start + '-' } : {}) },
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
    if (asset.offline && await valid(asset.offline, asset, signal)) {
        // Recheck after copying to avoid a race with changes in a shared directory.
        try {
            await files.copyFile(asset.offline, partial, fs.constants.COPYFILE_EXCL);
            await files.chmod(partial, 0o600);
            if (await valid(partial, asset, signal)) {
                await files.rename(partial, asset.file);
                logger.info('[local-download] 已导入离线服务端 ' + asset.name);
                return asset.file;
            }
        } finally {
            await files.unlink(partial).catch(() => {});
        }
    }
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
        const sources = [asset.url, asset.mirror, asset.alternate].filter(Boolean);
        if (resumed && sources.length === 1) sources.push(asset.url);
        for (const [index, url] of sources.entries()) {
            if (await valid(asset.file, asset, signal)) return asset.file;
            if (index) logger.info('[local-download] 改用 ' + url.hostname + ' 下载');
            try {
                await download(asset, partial, signal, report, url);
                if (!await valid(partial, asset, signal)) {
                    await files.unlink(partial);
                    throw new Error('Server archive integrity check failed');
                }
            } catch (error) {
                if (signal.aborted) throw error;
                const reason = error.cause?.code || error.code || error.name;
                logger.info('[local-download] ' + url.hostname + ' 下载失败 (' + reason + '): ' + error.message);
                if (index === sources.length - 1 || ['ENOSPC', 'EACCES', 'EROFS'].includes(reason)
                    || (url === sources[index + 1] && !error.message.includes('integrity'))) {
                    throw new Error('SSH 服务端下载失败 ' + asset.name + ' (' + reason + '): ' + error.message, { cause: error });
                }
                continue;
            }
            await files.rename(partial, asset.file);
            return asset.file;
        }
    } catch (error) {
        await files.rename(partial, saved).catch(() => {});
        throw error;
    } finally {
        await files.unlink(partial).catch(() => {});
    }
}

module.exports = { target, obtain };
