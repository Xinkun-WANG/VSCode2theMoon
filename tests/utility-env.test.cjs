// Reproduce Electron-OH 40 passing argv but discarding utilityProcess.fork's env.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { join, resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const source = process.env.VSCODE_SOURCE || resolve(__dirname, '../../ohcodium-build/vscodium-1.143.17232/vscode');
const ts = require(join(source, 'node_modules/typescript'));
const app = process.env.APP_ROOT || resolve(__dirname, '../ohos_hap/web_engine/src/main/resources/resfile/resources/app');

function fixture(t) {
    const root = fs.mkdtempSync(join(require('node:os').tmpdir(), 'moon-utility-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const text = fs.readFileSync(join(source, 'src/ohosUtilityEnv.ts'), 'utf8');
    const { outputText } = ts.transpileModule(text, { compilerOptions: {
        target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS,
    } });
    const exports = {};
    const child = { argv: ['node', 'bootstrap-fork.js'], env: {} };
    runInNewContext(outputText.replace('/data/storage/el2/base/files/', root + '/'),
        { exports, process: child, require, setTimeout, clearTimeout });
    return { root, child, ...exports };
}

test('private handoffs are single-use, isolated and reject unsafe names', t => {
    const f = fixture(t);
    const a = f.stageUtilityEnv({ VSCODE_ESM_ENTRYPOINT: 'one', EXTRA: 'private value' });
    const b = f.stageUtilityEnv({ VSCODE_ESM_ENTRYPOINT: 'two' });
    assert.notEqual(a.argument, b.argument);
    assert.ok(!a.argument.includes('private value'));
    for (const file of fs.readdirSync(f.root)) assert.equal(fs.statSync(join(f.root, file)).mode & 0o777, 0o600);
    f.child.argv.push('--keep', a.argument);
    f.restoreUtilityEnv();
    assert.equal(f.child.env.EXTRA, 'private value');
    assert.equal(f.child.env.VSCODE_ESM_ENTRYPOINT, 'one');
    assert.deepEqual(f.child.argv.slice(2), ['--keep']);
    f.child.argv.push(a.argument);
    assert.throws(f.restoreUtilityEnv, /ENOENT/);
    f.child.argv.push('--moon-utility-env=../invalid');
    assert.throws(f.restoreUtilityEnv, /Invalid utility/);
    a.cleanup();
    b.cleanup();
    assert.deepEqual(fs.readdirSync(f.root), []);
});

test('packaged bootstrap imports the requested module despite an empty child environment', t => {
    const f = fixture(t);
    fs.mkdirSync(join(f.root, 'out'));
    fs.symlinkSync(join(app, 'node_modules'), join(f.root, 'node_modules'), 'dir');
    for (const name of ['package.json', 'product.json']) fs.copyFileSync(join(app, name), join(f.root, name));
    const js = fs.readFileSync(join(app, 'out/bootstrap-fork.js'), 'utf8');
    assert.ok(js.includes('--moon-utility-env='));
    fs.writeFileSync(join(f.root, 'out/bootstrap-fork.js'), js.replaceAll('/data/storage/el2/base/files/', f.root + '/'));
    fs.writeFileSync(join(f.root, 'out/check.js'), 'console.log(JSON.stringify([process.env.TEST,process.argv.slice(2)]));');
    const staged = f.stageUtilityEnv({ VSCODE_ESM_ENTRYPOINT: 'check', TEST: '鸿蒙' });
    const result = spawnSync(process.execPath, ['--input-type=module', '-e',
        "Object.defineProperty(process,'platform',{value:'openharmony'});await import('./out/bootstrap-fork.js')",
        '--', 'bootstrap-fork.js', '--keep', staged.argument], { cwd: f.root, timeout: 10000, encoding: 'utf8', env: {} });
    staged.cleanup();
    assert.equal(result.status, 0, result.stderr.slice(-500));
    assert.deepEqual(JSON.parse(result.stdout), ['鸿蒙', ['--keep']]);
});
