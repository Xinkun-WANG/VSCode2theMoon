// Use VS Code's real injection code with simulated OpenHarmony and an empty fpath.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const source = process.env.VSCODE_SOURCE || resolve(__dirname, '../../ohcodium-build/vscodium-1.143.17232/vscode');
const app = process.env.APP_ROOT || resolve(__dirname, '../ohos_hap/web_engine/src/main/resources/resfile/resources/app');
const scriptDir = 'vs/workbench/contrib/terminal/common/scripts';
const zsh = process.env.TEST_ZSH || ['/usr/bin/zsh', '/bin/zsh'].find(file => fs.existsSync(file));

async function fixture(t) {
    const dir = fs.mkdtempSync(join(require('node:os').tmpdir(), 'moon-zsh-'));
    const user = join(dir, 'custom user');
    const cache = join(dir, 'private cache');
    const scripts = join(dir, scriptDir);
    const old = process.env.TMPDIR;
    const oldRoot = globalThis._VSCODE_FILE_ROOT;
    t.after(() => {
        if (old === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = old;
        globalThis._VSCODE_FILE_ROOT = oldRoot;
        fs.rmSync(dir, { force: true, recursive: true });
    });
    fs.mkdirSync(user);
    fs.mkdirSync(cache);
    fs.cpSync(join(app, 'out', scriptDir), scripts, { recursive: true });
    fs.symlinkSync(join(source, 'node_modules'), join(dir, 'node_modules'), 'dir');
    const out = join(dir, 'inject.mjs');
    await require(join(source, 'build/node_modules/esbuild')).build({
        entryPoints: [join(source, 'src/vs/platform/terminal/node/terminalEnvironment.ts')],
        bundle: true, platform: 'node', packages: 'external', format: 'esm', outfile: out,
        plugins: [{name:'ohos', setup(build) {
            build.onLoad({filter: /base\/common\/platform\.ts$/}, item => ({
                loader: 'ts', contents: fs.readFileSync(item.path, 'utf8')
                    .replace("nodeProcess.platform === 'openharmony'", 'true'),
            }));
        }}],
    });
    const { getShellIntegrationInjection } = await import(pathToFileURL(out));
    globalThis._VSCODE_FILE_ROOT = dir;
    process.env.TMPDIR = cache;
    const warnings = [];
    const warn = (...args) => warnings.push(args.join(' '));
    const inject = (executable = '/usr/bin/zsh', enabled = true, args, disableSmartShell) =>
        getShellIntegrationInjection({executable, args}, {shellIntegration:{enabled,disableSmartShell}},
            {ZDOTDIR:user}, {error:warn, warn}, {applicationName:'moon'});
    fs.writeFileSync(join(user, '.zshenv'), 'fpath=(/missing/build/path)\n');
    fs.writeFileSync(join(user, '.zshrc'), 'fpath=(/user/functions)\nPROMPT="moon> "\nSAVEHIST=40\nHISTSIZE=50\n');
    const env = injection => ({ HOME: user, PATH: '/usr/bin:/bin', TERM: 'xterm',
        ...injection.envMixin });
    return { dir, user, cache, scripts, inject, env, warnings };
}

test('Zsh cache is private, atomic on concurrent startup and refreshed after an upgrade or wipe', async t => {
    const f = await fixture(t);
    assert.equal((await f.inject('/usr/bin/zsh', false)).type, 'failure');
    assert.equal((await f.inject('/bin/bash')).type, 'injection');
    assert.deepEqual(fs.readdirSync(f.cache), []);
    const injected = await Promise.all(Array.from({length:8}, () => f.inject()));
    const zd = injected[0].envMixin.ZDOTDIR;
    assert.ok(injected.every(x => x.envMixin.ZDOTDIR === zd));
    assert.equal(fs.statSync(zd).mode & 0o7777, 0o1700);
    const functions = join(zd, 'functions');
    assert.equal(fs.statSync(functions).mode & 0o777, 0o700);
    assert.deepEqual(fs.readdirSync(zd).sort(), ['.zlogin','.zprofile','.zshenv','.zshrc','functions']);
    const check = () => {
        for (const file of ['is-at-least', 'add-zsh-hook']) {
            assert.deepEqual(fs.readFileSync(join(functions,file)),
                fs.readFileSync(join(__dirname,'../third_party/zsh-5.9',file)));
        }
    };
    check();
    fs.writeFileSync(join(functions,'is-at-least'), 'obsolete');
    await f.inject();
    check();
    fs.rmSync(zd, {recursive:true});
    await f.inject();
    check();
    assert.deepEqual(f.warnings, []);
});

function checkFunctions(f, injection) {
    const result = spawnSync(zsh, [...injection.newArgs, '-c', [
        'whence -v is-at-least add-zsh-hook', 'is-at-least 4.3 && echo PASS',
        'print -l $precmd_functions $preexec_functions', 'print -r -- "$fpath|$HISTFILE|$ZDOTDIR"',
    ].join('; ')], {env:f.env(injection), cwd:f.user, encoding:'utf8', timeout:5000});
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /function definition file not found|command not found|bad pattern/);
    for (const value of ['PASS', '__vsc_precmd', '__vsc_preexec', '/user/functions|' + f.user + '/.zsh_history|' + f.user]) {
        assert.ok(result.stdout.includes(value), result.stdout + result.stderr);
    }
}

test('preloaded functions survive user fpath reset, login and cache write errors', {skip:!zsh}, async t => {
    const f = await fixture(t);
    const rc = fs.readFileSync(join(f.user, '.zshrc'));
    const first = await f.inject();
    checkFunctions(f, first);
    checkFunctions(f, await f.inject('/usr/bin/zsh',true,['-l']));
    const functions = first.envMixin.VSCODE_OHOS_ZSH_FUNCTIONS;
    fs.rmSync(functions, {recursive:true});
    fs.writeFileSync(functions, 'block creation');
    const fallback = await f.inject();
    assert.ok(f.warnings[0].includes('Cannot cache Zsh functions'));
    assert.equal(fallback.envMixin.VSCODE_OHOS_ZSH_FUNCTIONS, join(f.scripts, 'zsh-functions'));
    checkFunctions(f, fallback);
    assert.deepEqual(fs.readFileSync(join(f.user, '.zshrc')), rc);
});

test('interactive Zsh reports command boundaries, exit codes and cwd, and saves history', {skip:!zsh, timeout:12000}, async t => {
    const f = await fixture(t);
    const injection = await f.inject();
    const term = require(join(source, 'node_modules/node-pty')).spawn(zsh, injection.newArgs,
        { env: f.env(injection), cwd:f.dir, cols:160, rows:30 });
    t.after(() => {try {term.kill();} catch {}});
    let output = '';
    const commands = ['echo hello','pwd','false','true','exit'];
    let at = 0;
    term.onData(data => {
        output += data;
        const count = output.split('633;B\x07').length - 1;
        if (count > at && at < commands.length) term.write(commands[at++] + '\r');
    });
    const timer = setTimeout(() => term.kill(), 8000);
    const result = await new Promise(resolve => term.onExit(resolve));
    clearTimeout(timer);
    assert.equal(at, commands.length, output.slice(-800));
    assert.equal(result.exitCode, 0, output.slice(-800));
    assert.doesNotMatch(output, /function definition file not found|command not found/);
    for (const value of ['633;A','633;C','633;D;1','633;D;0','633;P;Cwd=' + f.dir,'moon> ', 'hello']) {
        assert.ok(output.includes(value), value + ' missing: ' + output.slice(-900));
    }
    assert.match(fs.readFileSync(join(f.user,'.zsh_history'),'utf8'), /echo hello/);
});

test('missing packaged function logs a warning and leaves system autoload available', {skip:!zsh}, async t => {
    const f = await fixture(t);
    const full = join(f.dir, 'system-functions');
    fs.cpSync(join(f.scripts, 'zsh-functions'), full, {recursive:true});
    fs.unlinkSync(join(f.scripts, 'zsh-functions/add-zsh-hook'));
    fs.writeFileSync(join(f.user,'.zshenv'), 'fpath=("$SYSTEM_FPATH")\n');
    fs.writeFileSync(join(f.user,'.zshrc'), 'print USER_RC_OK\n');
    const injection = await f.inject();
    assert.match(f.warnings.join(' '), /add-zsh-hook/);
    const result = spawnSync(zsh, [...injection.newArgs, '-c', 'is-at-least 4.3 && print -l $precmd_functions $preexec_functions'],
        {env:{...f.env(injection), SYSTEM_FPATH:full}, cwd:f.user, encoding:'utf8', timeout:5000});
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /USER_RC_OK[\s\S]*__vsc_precmd[\s\S]*__vsc_preexec/);
    assert.doesNotMatch(result.stderr, /function definition file not found/);
});

test('Bash injection and opt-out retain their original startup behavior', async t => {
    const f = await fixture(t);
    const bash = await f.inject('/bin/bash');
    assert.equal(bash.envMixin.VSCODE_OHOS_ZSH_FUNCTIONS, undefined);
    assert.equal(bash.envMixin.ZDOTDIR, undefined);
    const result = spawnSync('/bin/bash', [...bash.newArgs, '-i', '-c', 'echo BASH_OK:$BASH_VERSION'],
        {env:f.env(bash), cwd:f.user, timeout:5000, encoding:'utf8'});
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /BASH_OK:\d+/);
    const disabled = await f.inject('/usr/bin/zsh', false);
    assert.equal(disabled.envMixin, undefined);
    assert.equal(disabled.filesToCopy, undefined);
    assert.deepEqual(fs.readdirSync(f.cache), []);
});

test('SmartShell opt-out precedes user rc and leaves both sets of hooks intact', {skip:!zsh}, async t => {
    const f = await fixture(t);
    fs.appendFileSync(join(f.user, '.zshrc'), 'print -r -- "rc=$_SMARTSHELL_COMPLETION_DISABLED/$_SMARTSHELL_PREDICTION_DISABLED/$VSCODE_OHOS_DISABLE_SMARTSHELL"\n');
    for (const [mock, setting, expected] of [[false, undefined, '//'], [true, undefined, '1/1/'], [true, false, '//']]) {
        if (mock) {
            fs.writeFileSync(join(f.user, '.zshenv'), [
                'smartshell_start() { :; }', 'smartshell_precmd() { :; }', 'smartshell_preexec() { :; }',
                'precmd_functions=(smartshell_precmd)', 'preexec_functions=(smartshell_preexec)', ''
            ].join('\n'));
        }
        const injection = await f.inject(undefined, true, undefined, setting);
        const result = spawnSync(zsh, [...injection.newArgs, '-c',
            'echo; print -l $precmd_functions $preexec_functions; is-at-least 4.3'], {
            env:f.env(injection), cwd:f.user, encoding:'utf8', timeout:5000
        });
        assert.equal(result.status, 0, result.stderr);
        for (const value of ['rc='+expected, '__vsc_precmd', '__vsc_preexec',
            ...(mock ? ['smartshell_precmd','smartshell_preexec'] : [])]) {
            assert.ok(result.stdout.split('\n').includes(value), result.stdout + result.stderr);
        }
    }
});

test('ZLE preserves typed command buffers before acceptance', {skip:!zsh, timeout:10000}, async t => {
    const f = await fixture(t);
    fs.appendFileSync(join(f.user,'.zshenv'), 'smartshell_start() { :; }\n');
    const capture = join(f.dir,'buffers');
    fs.appendFileSync(join(f.user,'.zshrc'), [
        'bindkey -e',
        'capture() { print -r -- "$BUFFER" >> "$CAPTURE"; BUFFER=""; }',
        'zle -N capture', 'bindkey "^T" capture', ''
    ].join('\n'));
    const injection = await f.inject();
    const term = require(join(source,'node_modules/node-pty')).spawn(zsh, injection.newArgs,
        {env:{...f.env(injection), CAPTURE:capture}, cwd:f.dir, cols:160, rows:30});
    t.after(() => {try {term.kill();} catch {}});
    const lines = ['print','python3','pip','git status','make px4_sitl'];
    let output = '';
    let sent = false;
    term.onData(data => {
        output += data;
        if (!sent && output.includes('633;B\x07')) {
            sent = true;
            for (const line of lines) {
                for (const character of line) term.write(character);
                term.write('\x14');
            }
            term.write('\x04');
        }
    });
    const timer = setTimeout(()=>term.kill(),6000);
    await new Promise(resolve=>term.onExit(resolve));
    clearTimeout(timer);
    assert.deepEqual(fs.readFileSync(capture,'utf8').trim().split('\n'),lines);
});
