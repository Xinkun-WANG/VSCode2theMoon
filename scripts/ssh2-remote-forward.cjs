'use strict';

const net = require('node:net');

// Only expose explicitly configured loopback services. Do not turn an
// unsupported dynamic or wildcard forward into a public listener.
function endpoint(value, listen) {
    if (listen && /^\d+$/.test(value)) value = '127.0.0.1:' + value;
    const match = /^(127\.0\.0\.1|localhost|\[::1\]):(\d+)$/i.exec(value);
    if (!match || +match[2] < 1 || +match[2] > 65535) {
        throw new Error('仅支持回环地址和 1–65535 端口');
    }
    const host = match[1].toLowerCase();
    return { host: host === '[::1]' ? '::1' : listen && host === 'localhost' ? '127.0.0.1' : host,
        port: Number(match[2]) };
}

exports.start = async function start(client, config, logger) {
    if (!config.RemoteForward || /^yes$/i.test(config.ClearAllForwardings)) return;
    const routes = new Map();
    const sockets = new Set();
    const key = (host, port) => host + ':' + port;
    function incoming(info, accept, reject) {
        const target = routes.get(key(info.destIP, info.destPort));
        if (!target) return reject();
        const channel = accept();
        if (!channel) return;
        const socket = net.createConnection({ ...target, allowHalfOpen: true });
        sockets.add(socket);
        const fail = error => {
            logger.error('[RemoteForward] 本机连接失败 ' + key(target.host, target.port) + ' ' + error.message);
            socket.destroy();
            channel.destroy();
        };
        socket.on('error', fail);
        channel.on('error', fail);
        socket.once('close', () => { sockets.delete(socket); channel.destroy(); });
        channel.once('close', () => socket.destroy());
        channel.pipe(socket).pipe(channel);
    }
    client.on('tcp connection', incoming);
    client.once('close', () => {
        client.removeListener('tcp connection', incoming);
        routes.clear();
        for (const socket of sockets) socket.destroy();
    });
    for (const rule of [config.RemoteForward].flat()) {
        try {
            const parts = rule.trim().split(/\s+/);
            if (parts.length !== 2) throw new Error('需要两个 TCP 地址');
            const bind = endpoint(parts[0], true);
            const target = endpoint(parts[1], false);
            const id = key(bind.host, bind.port);
            const old = routes.get(id);
            if (old) {
                if (old.host === target.host && old.port === target.port) continue;
                throw new Error('重复监听 ' + id);
            }
            routes.set(id, target);
            try {
                await new Promise((resolve, reject) => {
                    client.forwardIn(bind.host, bind.port, error => error ? reject(error) : resolve());
                });
            } catch (error) {
                routes.delete(id);
                throw new Error(id + ' 监听失败，请检查端口占用及服务端转发权限 (' + error.message + ')');
            }
            logger.info('[RemoteForward] 远端 ' + id + ' → 本机 ' + key(target.host, target.port));
        } catch (error) {
            logger.error('[RemoteForward] ' + error.message);
            if (/^yes$/i.test(config.ExitOnForwardFailure)) {
                client.end();
                throw error;
            }
        }
    }
};
