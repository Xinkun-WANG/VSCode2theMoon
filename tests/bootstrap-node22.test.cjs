// Exercise the packaged utility-process bootstrap without an Electron window.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

test('Electron-as-Node bootstrap reaches the extension host entry point', t => {
    const app = process.env.APP_ROOT || path.resolve(__dirname, '../ohos_hap/web_engine/src/main/resources/resfile/resources/app');
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'moon-bootstrap-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(path.join(root, 'out'));
    fs.symlinkSync(path.resolve(app, 'node_modules'), path.join(root, 'node_modules'), 'dir');
    for (const file of ['package.json', 'product.json', 'out/bootstrap-fork.js']) {
        fs.copyFileSync(path.join(app, file), path.join(root, file));
    }
    fs.writeFileSync(path.join(root, 'out/check.js'), 'console.log(globalThis._VSCODE_PRODUCT_JSON.version);');
    const result = spawnSync(process.execPath, ['out/bootstrap-fork.js'], {
        cwd: root, timeout: 10000, encoding: 'utf8',
        env: { VSCODE_HANDLES_UNCAUGHT_ERRORS: '1', ELECTRON_RUN_AS_NODE: '1', VSCODE_ESM_ENTRYPOINT: 'check' },
    });
    assert.equal(result.status, 0, result.stderr.slice(-1000));
    assert.equal(result.stdout.trim(), require(path.join(app, 'package.json')).version);
});
