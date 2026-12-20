// Test OpenHarmony shell selection against simulated device file layouts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const source = process.env.VSCODE_SOURCE || resolve(__dirname, '../../ohcodium-build/vscodium-1.143.17232/vscode');
const ts = require(join(source, 'node_modules/typescript'));
const text = fs.readFileSync(join(source, 'src/vs/base/node/ohosShell.ts'), 'utf8');
const { outputText } = ts.transpileModule(text, { compilerOptions: {
    target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS,
} });

function device(...executables) {
    const exports = {};
    const files = {
        accessSync() { throw Error('access preflight unavailable'); },
        statSync(file) {
            if (!executables.includes(file)) throw Error('missing');
            return { mode: 0o755, isFile: () => file !== '/bin/zsh' };
        },
    };
    runInNewContext(outputText, { exports, require: () => files });
    return exports;
}

test('automatic discovery prefers zsh over inherited sh, retaining custom shells', () => {
    const { defaultOhosShell } = device('/bin/sh', '/usr/bin/zsh', '/custom/shell');
    for (const inherited of [undefined, '/bin/sh', 'sh', 'user/bin/zsh', '/usr/bin/zsh']) {
        assert.equal(defaultOhosShell(inherited), '/usr/bin/zsh');
    }
    assert.equal(defaultOhosShell('/custom/shell'), '/custom/shell');
    assert.equal(device('/bin/sh').defaultOhosShell(undefined), '/bin/sh');
});

test('an explicit profile never silently changes interpreter', () => {
    const brew = '/storage/Users/currentUser/.harmonybrew/bin/zsh';
    const shell = device('user/bin/zsh', '/bin/zsh', '/system/bin/sh', brew);
    assert.equal(shell.resolveOhosShell('user/bin/zsh'), brew);
    assert.equal(shell.resolveOhosShell('/usr/bin/zsh'), brew);
    assert.equal(shell.resolveOhosShell('sh'), '/system/bin/sh');
    assert.equal(device('/bin/sh').resolveOhosShell('zsh'), undefined);
    assert.equal(device('/bin/sh').resolveOhosShell('/usr/bin/zsh'), undefined);
    assert.equal(device('/bin/sh').resolveOhosShell('/custom/zsh'), undefined);
});

test('version probes only use fixed OS paths and distinguish permission failures', async () => {
    const exports = {};
    const paths = [];
    runInNewContext(outputText, { exports, require: () => ({
        execFile(file, args, opts, done) {
            paths.push(file);
            assert.equal(args.join(' '), '--version');
            done({ code: file === '/usr/bin/zsh' ? 'EACCES' : 'ENOENT' }, '');
        },
    }) });
    assert.equal(await exports.probeSystemZsh('/project/bin/zsh'), undefined);
    assert.equal(await exports.probeSystemZsh('sh'), undefined);
    const result = await exports.probeSystemZsh('user/bin/zsh');
    assert.deepEqual(paths, ['/usr/bin/zsh', '/system/bin/zsh', '/bin/zsh']);
    assert.equal(result.failures[0], '/usr/bin/zsh: EACCES');
    assert.equal(result.failures[1], '/system/bin/zsh: ENOENT');
});

// Exercise the actual validation method before starting the local platform's
// node-pty binary. The OpenHarmony native library itself requires the device.
const zsh = process.env.TEST_ZSH || ['/usr/bin/zsh', '/bin/zsh'].find(file => fs.existsSync(file));
test('a resolved zsh profile starts a real zsh PTY with matching SHELL', {
    skip: zsh ? false : 'Set TEST_ZSH to a local zsh executable',
    timeout: 10000,
}, async t => {
    const pty = require(join(source, 'node_modules/node-pty'));
    const code = fs.readFileSync(join(source, 'src/vs/platform/terminal/node/terminalProcess.ts'), 'utf8');
    const method = code.slice(code.indexOf('private async _validateExecutable('), code.indexOf('private async setupPtyProcess('));
    const compiled = ts.transpileModule('class Terminal {' + method + '}\nTerminal;', {
        compilerOptions: { target: ts.ScriptTarget.ES2021 },
    }).outputText;
    const helpers = {};
    runInNewContext(outputText.replace("'/usr/bin/zsh'", JSON.stringify(zsh)), { exports: helpers, require });
    const Terminal = runInNewContext(compiled, { fs, path: require('node:path'), URI: class {}, isOhos: true,
        findExecutable: async () => undefined, ...helpers });
    const instance = new Terminal();
    instance.shellLaunchConfig = { executable: '/usr/bin/zsh' };
    instance._ptyOptions = { env: { SHELL: '/bin/sh', PATH: '/usr/bin:/bin' } };
    assert.equal(await instance._validateExecutable(), undefined);
    assert.equal(instance.shellLaunchConfig.executable, zsh);
    assert.equal(instance._ptyOptions.env.SHELL, zsh);
    const term = pty.spawn(instance.shellLaunchConfig.executable,
        ['-f', '-i', '-c', 'printf "MOON|%s|%s|%s\\n" "$ZSH_VERSION" "$0" "$SHELL"'],
        { ...instance._ptyOptions, cols: 300, rows: 20 });
    let output = '';
    term.onData(data => output += data);
    t.after(() => { try { term.kill(); } catch {} });
    const result = await new Promise(resolve => term.onExit(resolve));
    assert.equal(result.exitCode, 0, output);
    const [version, executable, shell] = output.split('MOON|').pop().trim().split('|');
    assert.match(version, /^\d+\.\d+/);
    assert.equal(executable, zsh);
    assert.equal(shell, zsh);
    t.diagnostic('Verified zsh ' + version + ' in a PTY');
});
