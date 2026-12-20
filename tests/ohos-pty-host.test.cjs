// Run the VS Code PTY server and both RPC clients. Node MessageChannel is
// adapted to Electron's { data } message shape without mocking the PTY.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const source = process.env.VSCODE_SOURCE || resolve(__dirname, '../../ohcodium-build/vscodium-1.143.17232/vscode');
const esbuild = require(join(source, 'build/node_modules/esbuild'));
const zsh = process.env.TEST_ZSH || ['/usr/bin/zsh', '/bin/zsh'].find(f => fs.existsSync(f));

test('local PTY host connects two windows, executes a shell and survives window close', { timeout: 20000 }, async t => {
    const root = fs.mkdtempSync(join(require('node:os').tmpdir(), 'moon-pty-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.symlinkSync(join(source, 'node_modules'), join(root, 'node_modules'), 'dir');
    const shim = join(root, 'electron.mjs');
    fs.writeFileSync(shim, `
        import { MessageChannel } from 'node:worker_threads';
        import { EventEmitter } from 'node:events';
        function adapt(port) {
            const wrapped = new EventEmitter();
            port.on('message', data => wrapped.emit('message', { data }));
            port.on('close', () => wrapped.emit('close'));
            wrapped.postMessage = data => port.postMessage(data);
            wrapped.start = () => port.start();
            wrapped.close = () => port.close();
            return wrapped;
        }
        export class MessageChannelMain {
            constructor() {
                const {port1, port2} = new MessageChannel();
                this.port1 = adapt(port1);
                this.port2 = adapt(port2);
            }
        }
        export const ipcMain = new EventEmitter();
        export default { ipcMain };
    `);
    const outfile = join(root, 'host.mjs');
    await esbuild.build({
        bundle: true, platform: 'node', target: 'node22', format: 'esm', outfile,
        packages: 'external', alias: { electron: shim }, logLevel: 'silent',
        banner: { js: 'globalThis._VSCODE_PRODUCT_JSON={nameShort:"Test",applicationName:"test",version:"1"};globalThis._VSCODE_PACKAGE_JSON={version:"1"};' },
        stdin: { resolveDir: join(source, 'src/vs'), contents: `
            export { OhosPtyHost } from './platform/terminal/electron-main/ohosPtyHost.js';
            export { Client } from './base/parts/ipc/electron-main/ipc.mp.js';
            export { ProxyChannel } from './base/parts/ipc/common/ipc.js';
            export { NullLogService } from './platform/log/common/log.js';
        ` },
    });
    const { OhosPtyHost, Client, ProxyChannel, NullLogService } = await import(pathToFileURL(outfile));
    const host = new OhosPtyHost(new NullLogService(), { graceTime: 1000, shortGraceTime: 1000, scrollback: 100 });
    const first = new Client(host.connect(), 'first');
    const second = new Client(host.connect(), 'second');
    t.after(() => { second.dispose(); host.store.dispose(); });
    const service = ProxyChannel.toService(host.client.getChannel('ptyHost'));
    const win1 = ProxyChannel.toService(first.getChannel('ptyHostWindow'));
    const win2 = ProxyChannel.toService(second.getChannel('ptyHostWindow'));
    assert.equal((await win1.getEnvironment()).PATH, process.env.PATH);
    first.dispose();
    let output = '';
    const listener = win2.onProcessData(({event}) => output += typeof event === 'string' ? event : event.data);
    const exited = new Promise(resolve => service.onProcessExit(resolve));
    const executable = zsh || '/bin/sh';
    const env = { PATH: '/usr/bin:/bin', HOME: root, SHELL: executable };
    const id = await win2.createProcess({executable, args:['-c','echo "PTY_OK:$0:$ZSH_VERSION"']},
        root, 180, 24, '11', env, env, {shellIntegration: {enabled:false}}, false, 'fixture', 'fixture');
    const result = await win2.start(id);
    assert.equal(result?.message, undefined);
    assert.equal((await exited).id, id);
    listener.dispose();
    assert.ok(output.includes('PTY_OK:' + executable + ':'), output);
    if (zsh) assert.match(output, /zsh:\d+\.\d+/);
    t.diagnostic(output.trim());
});
