'use strict';

const { pipeline } = require('node:stream/promises');
const fs = require('node:fs');
const cache = require('./ssh2-cache.cjs');
const vscode = require('vscode');

function progressDisplay(logger) {
    const mib = n => (n / 1048576).toFixed(1);
    let last = 0, startTime, initial, current, message;
    function report(stage, bytes, total) {
        const now = Date.now();
        if (current !== stage || bytes < initial) {
            current = stage;
            initial = bytes;
            startTime = now;
            last = 0;
        }
        if (now - last < 1000 && bytes !== total) return;
        last = now;
        const rate = (bytes - initial) * 1000 / Math.max(1, now - startTime);
        const amount = total ? mib(bytes) + '/' + mib(total) + ' MiB (' + Math.min(100, Math.floor(bytes * 100 / total)) + '%)' : mib(bytes) + ' MiB';
        const remaining = rate && total && total > bytes ? ' · 预计剩余 ' + Math.ceil((total - bytes) / rate) + ' 秒' : '';
        const speed = rate ? ' · ' + Math.round(rate / 1024) + ' KiB/s' : '';
        const text = 'SSH ' + stage + ' ' + amount + speed + remaining;
        message?.dispose();
        message = vscode.window?.setStatusBarMessage('$(sync~spin) ' + text);
        logger.info(text);
    }
    return { report, dispose: () => message?.dispose() };
}

async function transfer(channel, asset, logger, signal, report) {
    logger.info('[local-download] Preparing ' + asset.name);
    const file = await cache.obtain(asset, signal, report, logger);
    const total = (await fs.promises.stat(file)).size;
    let bytes = 0;
    report('回传', 0, total);
    await pipeline(fs.createReadStream(file), async function* (chunks) {
        for await (const chunk of chunks) {
            bytes += chunk.length;
            report('回传', bytes, total);
            yield chunk;
        }
    }, channel, { signal });
    logger.info('[local-download] Transfer completed over SSH');
}

exports.mode = function mode() {
    const value = vscode.workspace.getConfiguration('remote.SSH').get('localServerDownload', 'auto');
    return ['always', 'off'].includes(value) ? value : 'auto';
};

exports.install = async function install(connection, script, options, logger) {
    const config = vscode.workspace.getConfiguration('remote.SSH');
    const selected = cache.target(options, options.serverPlatform);
    const limit = config.get('slowDownloadThreshold', 500);
    const threshold = Number.isInteger(limit) && limit >= 0 ? limit : 500;
    const hit = selected.offline || fs.existsSync(selected.file) || fs.existsSync(selected.file + '.part');
    const setup = ['MOON_SSH2_TRANSFER=1', 'MOON_THRESHOLD=' + threshold,
        'MOON_DIGEST=' + (selected.digest || ''), 'MOON_PLATFORM=' + options.serverPlatform,
        'MOON_CACHED=' + (hit ? options.serverPlatform : ''), script].join('\n');
    const encoded = Buffer.from(setup).toString('base64');
    // Keep the incoming binary stream separate from the script on Bash's stdin.
    const command = "bash -c 'exec 3<&0; echo " + encoded + " | base64 -d | bash -l'";
    const channel = await connection.execChannel(command, { allowHalfOpen: true });
    const controller = new AbortController();
    const marker = options.id + ': ssh2-download:';
    const display = progressDisplay(logger);
    let stdout = '', stderr = '', upload, pending = '';
    // Slow connections can take longer than 15 minutes for a full archive.
    // Bound inactivity rather than the duration of a progressing transfer.
    const timer = setTimeout(() => controller.abort(new Error('Remote-SSH installation idle for 15 minutes')),
        15 * 60 * 1000);
    const progress = () => timer.refresh();
    const report = (...args) => { progress(); display.report(...args); };
    const closed = new Promise((resolve, reject) => {
        channel.once('error', reject);
        channel.stderr.on('error', reject);
        channel.stderr.on('data', chunk => { progress(); stderr += chunk.toString(); });
        channel.on('data', chunk => {
            progress();
            stdout += chunk.toString();
            pending += chunk.toString();
            const lines = pending.split('\n');
            pending = lines.pop();
            for (const line of lines) {
                if (upload) break;
                if (line.startsWith(options.id + ': ssh2-progress:')) {
                    const bytes = Number(line.split(':').pop());
                    if (Number.isSafeInteger(bytes)) report('远端下载', bytes, selected.size);
                }
                if (line.startsWith('Remote download below ')) logger.info('[local-download] ' + line);
                if (line.startsWith(marker)) {
                    const platform = line.slice(marker.length).trim();
                    try {
                        upload = transfer(channel, cache.target(options, platform), logger, controller.signal, report);
                        upload.catch(reject);
                    } catch (error) { reject(error); }
                }
            }
        });
        channel.once('close', () => {
            if (upload && !channel.writableFinished) controller.abort();
            resolve({ stdout, stderr });
        });
        controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
    });
    try {
        const result = await closed;
        await upload;
        return result;
    } catch (error) {
        channel.end();
        channel.close();
        throw error;
    } finally {
        display.dispose();
        clearTimeout(timer);
        controller.abort();
    }
};

// A mirror base contains release directories, e.g. https://host/download/1.143.17232/...
exports.template = function template(original) {
    const base = vscode.workspace.getConfiguration('remote.SSH').get('serverDownloadMirror', '').trim();
    if (!base) return original;
    if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[a-z0-9._~-]*)*$/i.test(base)) {
        throw new Error('remote.SSH.serverDownloadMirror requires an HTTPS base URL');
    }
    const prefix = 'https://github.com/VSCodium/vscodium/releases/download/';
    if (!original?.startsWith(prefix)) throw new Error('Use either a custom serverDownloadUrlTemplate or serverDownloadMirror');
    return base.replace(/\/+$/, '') + '/' + original.slice(prefix.length);
};
