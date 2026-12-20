// Run open-remote-ssh 0.6.2's installer with the packaged defaults and no network.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const appRoot = process.env.APP_ROOT || path.resolve(__dirname, '../ohos_hap/web_engine/src/main/resources/resfile/resources/app');
const extension = path.join(appRoot, 'extensions/open-remote-ssh');
const props = require(path.join(extension, 'package.json')).contributes.configuration.properties;
const get = key => props['remote.SSH.' + key].default;

function loadCache(home, download) {
    const module = {};
    runInNewContext(fs.readFileSync(path.join(extension, 'lib/ssh2-cache.cjs'), 'utf8'), {
        module, require: name => name === 'node:os' ? { homedir: () => home } : require(name),
        URL, Buffer, process, fetch: download,
    });
    return module.exports;
}

function loadInstaller(mode = get('localServerDownload'), download = fetch, home, settings = {}) {
    const vscode = { version: '1.143.1', env: { appRoot }, workspace: { getConfiguration: () => ({ get: key => key === 'localServerDownload' ? mode : settings[key] ?? get(key) }) } };
    // Load the VSIX installer module directly instead of activating a VS Code window.
    const source = fs.readFileSync(path.join(extension, 'lib/extension.js'), 'utf8');
    const entry = source.replace('let n=r(4265);module.exports=n', 'return r(5704)');
    assert.notEqual(entry, source);
    const cache = loadCache(home, download);
    // A synthetic archive has a different hash from the official release.
    const fixture = { ...cache, target: (opts, os) => {
        const asset = cache.target({ ...opts, commit: 'fixture' }, os);
        if (settings.offline) {
            asset.offline = settings.offline;
            asset.digest = require('node:crypto').createHash('sha256').update(fs.readFileSync(asset.offline)).digest('hex');
        }
        return asset;
    } };
    const resolve = name => name === 'vscode' ? vscode : name === './ssh2-cache.cjs' ? fixture : require(name);
    const helper = { exports: {} };
    runInNewContext(fs.readFileSync(path.join(extension, 'lib/ssh2-download.cjs'), 'utf8'), {
        exports: helper.exports, require: resolve, URL, Buffer, AbortController, setTimeout, clearTimeout, fetch: download,
    });
    return runInNewContext(entry, {
        require: name => name === './ssh2-download.cjs' ? helper.exports : resolve(name),
        URL, Buffer, console, process,
    });
}

async function generateScript(arch) {
    const installer = loadInstaller();
    const logger = { info: assert.fail, error: assert.fail };
    const { options } = await installer.buildServerInstallOptions('test', get('serverDownloadUrlTemplate'),
        get('serverVersion'), [], [], {}, false, undefined, 'linux', arch, false, 'off', logger);
    return installer.generateBashInstallScript(options, extension);
}

test('Ubuntu ARM64 bootstrap needs neither a releases lookup nor the shared install lock', async () => {
    const script = await generateScript('arm64');
    const home = fs.mkdtempSync('/tmp/remote-ssh-test-');
    try {
        // Stop at the download boundary and capture the URL actually passed to wget.
        fs.writeFileSync(path.join(home, 'wget'), '#!/bin/bash\necho "${!#}" > "$HOME/url"\nexit 1\n', { mode: 0o755 });
        execFileSync('flock', [path.join(home, 'server_install.lock'), 'bash'], {
            input: script, timeout: 5000, env: { HOME: home, XDG_RUNTIME_DIR: home, PATH: home + ':/usr/bin:/bin' },
        });
        assert.equal(fs.readFileSync(path.join(home, 'url'), 'utf8').trim(),
            'https://github.com/VSCodium/vscodium/releases/download/1.143.17232/vscodium-reh-linux-arm64-1.143.17232.tar.gz');
    } finally {
        fs.rmSync(home, { recursive: true, force: true });
    }
});

for (const compatible of [true, false]) {
    test(compatible ? 'reuse matching VSCodium without downloading' : 'leave mismatched VSCodium intact and download separately', async () => {
        const home = fs.mkdtempSync('/tmp/remote-ssh-test-');
        try {
            const { commit } = require(path.join(appRoot, 'product.json'));
            const dir = path.join(home, '.vscodium-server/bin', commit);
            fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
            fs.mkdirSync(path.join(dir, 'out'));
            fs.symlinkSync(process.execPath, path.join(dir, 'node'));
            fs.writeFileSync(path.join(dir, 'out/server-main.js'), '// stub');
            const product = JSON.stringify({ commit: compatible ? commit : 'a'.repeat(40), serverApplicationName: 'codium-server' });
            fs.writeFileSync(path.join(dir, 'product.json'), product);
            fs.writeFileSync(path.join(dir, 'bin/codium-server'), '#!/bin/sh\necho "Extension host agent listening on 12345"\n', { mode: 0o755 });
            fs.writeFileSync(path.join(home, 'wget'), '#!/bin/sh\ntouch "$HOME/download"\nexit 1\n', { mode: 0o755 });
            const output = execFileSync('bash', [], {
                input: await generateScript(process.arch), timeout: 5000, encoding: 'utf8',
                env: { HOME: home, XDG_RUNTIME_DIR: home, PATH: home + ':/usr/bin:/bin' },
            });
            assert.equal(output.includes('Reusing VSCodium Server'), compatible);
            assert.equal(output.includes('listeningOn==12345=='), compatible);
            assert.equal(fs.existsSync(path.join(home, 'download')), !compatible);
            assert.equal(fs.readFileSync(path.join(dir, 'product.json'), 'utf8'), product);
        } finally {
            fs.rmSync(home, { recursive: true, force: true });
        }
    });
}

// A local Bash process stands in for the SSH exec channel. Suppress login profiles
// in the fixture so that HOME and the fake remote downloader remain isolated.
function channelFor(command, home) {
    const child = require('node:child_process').spawn('/bin/bash', ['-c', command.replace('bash -l', 'bash')], {
        env: { HOME: home, XDG_RUNTIME_DIR: home, PATH: home + ':/usr/bin:/bin' },
    });
    const channel = require('node:stream').Duplex.from({ readable: child.stdout, writable: child.stdin });
    channel.stderr = child.stderr;
    channel.close = () => child.kill();
    child.stdout.on('end', () => channel.emit('close'));
    return channel;
}

for (const [mode, remoteResult, transfers] of [
    ['auto', 'offline', 0], ['auto', 'fail', 1], ['auto', 'corrupt', 1], ['auto', 'success', 0],
    ['auto', 'slow', 1], ['always', 'success', 1], ['off', 'fail', 0], ['auto', 'http-error', 1],
]) {
    test('SSH2 ' + mode + ' with ' + remoteResult, { timeout: 26000 }, async t => {
        const home = fs.mkdtempSync('/tmp/ssh2-transfer-');
        t.after(() => fs.rmSync(home, { recursive: true, force: true }));
        const { commit } = require(path.join(appRoot, 'product.json'));
        fs.mkdirSync(path.join(home, 'server/bin'), { recursive: true });
        fs.writeFileSync(path.join(home, 'server/product.json'), JSON.stringify({ commit }));
        fs.writeFileSync(path.join(home, 'server/bin/codium-server'),
            '#!/bin/sh\necho "Extension host agent listening on 12345"\n', { mode: 0o755 });
        const archive = execFileSync('tar', ['-C', home, '-czf', '-', 'server']);
        fs.writeFileSync(path.join(home, 'archive'), archive);
        const wget = { slow: 'exec sleep 35', success: 'cp "$HOME/archive" vscode-server.tar.gz.remote.part', corrupt: 'echo bad > vscode-server.tar.gz.remote.part' };
        fs.writeFileSync(path.join(home, 'wget'), '#!/bin/sh\ntouch "$HOME/tried"\n' + (wget[remoteResult] || 'exit 1'), { mode: 0o755 });
        let count = 0;
        const traces = [];
        const installer = loadInstaller(mode, async url => {
            count++;
            assert.match(url.href, /\/vscodium-reh-linux-arm64-1\.143\.17232\.tar\.gz$/);
            return remoteResult === 'http-error' ? new Response(null, { status: 503 }) : new Response(archive);
        }, home, remoteResult === 'offline' ? { offline: path.join(home, 'archive') } : {});
        const connection = {
            execChannel: async command => channelFor(command, home),
            exec: async command => command.includes('uname -m') ? { stdout: '==aarch64==' } :
                { stdout: execFileSync('bash', ['-c', command.replace('bash -l', 'bash')], {
                    encoding: 'utf8', env: { HOME: home, XDG_RUNTIME_DIR: home, PATH: home + ':/usr/bin:/bin' },
                }) },
        };
        const result = installer.installCodeServer(connection, get('serverDownloadUrlTemplate'), get('serverVersion'),
            [], [], {}, 'linux', false, undefined, { trace(...args) { traces.push(...args); }, info() {}, error: assert.fail }, extension);
        if (mode === 'off') await assert.rejects(result, /non-zero exit/);
        else if (remoteResult === 'http-error') await assert.rejects(result, /HTTP 503/);
        else {
            const ready = await result;
            assert.equal(ready.listeningOn, 12345);
            assert.ok(ready.connectionToken);
            assert.ok(!traces.join(' ').includes(ready.connectionToken));
        }
        assert.equal(count, transfers);
        if (remoteResult === 'fail' && mode === 'auto') {
            // Simulate a second machine with an empty remote and the same client cache.
            fs.renameSync(path.join(home, '.vscode2themoon-server'), path.join(home, 'previous-host'));
            fs.unlinkSync(path.join(home, 'tried'));
            const next = await installer.installCodeServer(connection, get('serverDownloadUrlTemplate'), get('serverVersion'),
                [], [], {}, 'linux', false, undefined, { trace() {}, info() {}, error: assert.fail }, extension);
            assert.equal(next.listeningOn, 12345);
            assert.equal(count, 1);
            assert.equal(fs.existsSync(path.join(home, 'tried')), false);
            return;
        }
        assert.equal(fs.existsSync(path.join(home, 'tried')), mode !== 'always' && remoteResult !== 'offline');
    });
}

test('folder reload from a new session reuses the same server even with the old install lock held', async t => {
    const home = fs.mkdtempSync('/tmp/ssh2-reload-');
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const { commit } = require(path.join(appRoot, 'product.json'));
    const data = path.join(home, '.vscode2themoon-server');
    const root = path.join(data, 'bin', commit);
    fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(root, 'out'));
    fs.writeFileSync(path.join(root, 'product.json'), JSON.stringify({ commit }));
    fs.writeFileSync(path.join(root, 'out/server-main.js'), '// stub');
    fs.symlinkSync(process.execPath, path.join(root, 'node'));
    const server = path.join(root, 'bin/codium-server');
    fs.writeFileSync(server, `#!/bin/bash
echo started >> "$HOME/starts"
echo "Extension host agent listening on 12345"
sleep 10
`, { mode: 0o755 });
    const script = await generateScript('arm64');
    const run = input => execFileSync('flock', [path.join(root, '.install.lock'), 'bash'], {
        input, timeout: 4500, encoding: 'utf8',
        env: { HOME: home, XDG_RUNTIME_DIR: home, PATH: home + ':/usr/bin:/bin' },
    });
    const first = run(script);
    assert.match(first, /listeningOn==12345==/);
    const pid = Number(fs.readFileSync(path.join(data, '.' + commit + '.pid'), 'utf8'));
    t.after(() => { try { process.kill(pid); } catch (e) { if (e.code !== 'ESRCH') throw e; } });
    const second = run(script.replace('SERVER_APP_NAME="codium-server"', 'SERVER_APP_NAME="vscode2themoon-server"'));
    assert.match(second, /Reconnecting to running VSCodium Server/);
    assert.match(second, /listeningOn==12345==/);
    assert.equal(fs.readFileSync(path.join(home, 'starts'), 'utf8'), 'started\n');
});

for (const status of [206, 200]) {
    test('interrupted local download resumes correctly with HTTP ' + status, async t => {
        const home = fs.mkdtempSync('/tmp/moon-resume-');
        t.after(() => fs.rmSync(home, { recursive: true, force: true }));
        const payload = require('node:zlib').gzipSync(require('node:crypto').randomBytes(100000));
        let calls = 0;
        const cache = loadCache(home, async (url, { headers }) => {
            calls++;
            if (calls === 1) return new Response(payload.subarray(0, 4096), { headers: { 'Content-Length': payload.length } });
            assert.equal(headers.Range, 'bytes=4096-');
            if (status === 200) return new Response(payload);
            return new Response(payload.subarray(4096), { status, headers: {
                'Content-Range': 'bytes 4096-' + (payload.length - 1) + '/' + payload.length,
            } });
        });
        const asset = cache.target({ commit: 'fixture', serverPlatform: 'linux', serverArch: 'arm64',
            serverDownloadUrlTemplate: get('serverDownloadUrlTemplate') }, 'linux');
        const obtain = () => cache.obtain(asset, new AbortController().signal, () => {}, { info() {} });
        await assert.rejects(obtain(), /Incomplete/);
        assert.deepEqual(fs.readFileSync(await obtain()), payload);
        assert.deepEqual(fs.readFileSync(await obtain()), payload);
        assert.equal(calls, 2);
    });
}

test('cache rejects damaged content and keeps Linux builds separate', async t => {
    const home = fs.mkdtempSync('/tmp/moon-cache-');
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const payload = require('node:zlib').gzipSync(Buffer.from('fixture'));
    let calls = 0;
    const cache = loadCache(home, async () => { calls++; return new Response(payload); });
    const options = { commit: require(path.join(appRoot, 'product.json')).commit,
        serverPlatform: 'linux', serverArch: 'arm64', serverDownloadUrlTemplate: get('serverDownloadUrlTemplate') };
    const arm = cache.target(options, 'linux');
    const x64 = cache.target({ ...options, serverArch: 'x64' }, 'linux');
    assert.notEqual(arm.file, x64.file);
    assert.equal(arm.size, 87437958);
    assert.equal(x64.size, 89902243);
    const asset = cache.target({ ...options, commit: 'fixture' }, 'linux');
    const obtain = () => cache.obtain(asset, new AbortController().signal, () => {}, { info() {} });
    const file = await obtain();
    fs.writeFileSync(file, 'broken');
    assert.deepEqual(fs.readFileSync(await obtain()), payload);
    assert.equal(calls, 2);
});

test('official ARM64 download retries via API, diagnoses network errors and respects mirrors', async t => {
    const home = fs.mkdtempSync('/tmp/moon-api-');
    t.after(() => fs.rmSync(home, {recursive:true, force:true}));
    const {commit} = require(path.join(appRoot,'product.json'));
    const options = {commit, serverPlatform:'linux', serverArch:'arm64', serverDownloadUrlTemplate:get('serverDownloadUrlTemplate')};
    const requests = [], logs = [];
    const cache = loadCache(home, async (url, opts) => {
        requests.push(url.href);
        if (url.hostname !== 'api.github.com') throw new TypeError('fetch failed', {cause:{code:'ECONNRESET'}});
        assert.equal(opts.headers.Accept, 'application/octet-stream');
        return new Response('wrong archive');
    });
    const asset = cache.target(options, 'linux');
    const obtain = target => cache.obtain(target, new AbortController().signal, ()=>{}, {info:s=>logs.push(s)});
    asset.size = Buffer.byteLength('wrong archive');
    await assert.rejects(obtain(asset), /integrity/);
    assert.equal(requests.length, 3);
    assert.equal(requests[1], 'https://downloads.sourceforge.net/project/vscodium.mirror/1.143.17232/vscodium-reh-linux-arm64-1.143.17232.tar.gz');
    assert.equal(requests[2], 'https://api.github.com/repos/VSCodium/vscodium/releases/assets/684449461');
    assert.ok(logs.some(s=>s.includes('ECONNRESET')));
    assert.ok(!fs.existsSync(asset.file));
    const mirror = cache.target({...options,serverDownloadUrlTemplate:'https://example.org/mirror'},'linux');
    await assert.rejects(obtain(mirror), /ECONNRESET/);
    assert.equal(requests.length, 4);
    assert.ok(!cache.target({...options,commit:'other'}, 'linux').offline);
    assert.ok(!cache.target(options,'alpine').offline);
});

test('SourceForge resumes pinned download and offline import works without fetch', async t => {
    const home = fs.mkdtempSync('/tmp/moon-mirror-');
    t.after(() => fs.rmSync(home, {recursive:true, force:true}));
    const {commit} = require(path.join(appRoot,'product.json'));
    const options = {commit, serverPlatform:'linux', serverArch:'arm64', serverDownloadUrlTemplate:get('serverDownloadUrlTemplate')};
    const payload = Buffer.from('checked');
    let calls = 0;
    const cache = loadCache(home, async (url, opts) => {
        calls++;
        if (calls === 1) return new Response(payload.subarray(0,3));
        assert.equal(url.hostname,'downloads.sourceforge.net');
        assert.equal(opts.headers.Range,'bytes=3-');
        return new Response(payload.subarray(3), {status:206,headers:{'Content-Range':'bytes 3-6/7'}});
    });
    const obtain = async () => {
        const asset = cache.target(options,'linux');
        asset.size = payload.length;
        asset.digest = require('node:crypto').createHash('sha256').update(payload).digest('hex');
        const file = await cache.obtain(asset,new AbortController().signal,()=>{}, {info() {}});
        assert.deepEqual(fs.readFileSync(file),payload);
        return file;
    };
    fs.unlinkSync(await obtain());
    fs.mkdirSync(path.join(home,'Documents'));
    fs.writeFileSync(path.join(home,'Documents','vscodium-reh-linux-arm64-1.143.17232.tar.gz'),payload);
    await obtain();
    assert.equal(calls,2);
});

test('RemoteForward passes traffic over SSH and releases the local socket on disconnect', {timeout:10000}, async t => {
    const net = require('node:net');
    const {once} = require('node:events');
    const source = process.env.VSCODE_SOURCE || path.resolve(__dirname,'../../ohcodium-build/vscodium-1.143.17232/vscode');
    const {Client,Server,utils} = require(path.join(source,'node_modules/ssh2'));
    const helper = require(path.join(extension,'lib/ssh2-remote-forward.cjs'));
    const host = '127.0.0.1';
    const echo = net.createServer(s => s.pipe(s));
    echo.listen(0,host);
    await once(echo,'listening');
    let peer;
    const server = new Server({hostKeys:[utils.generateKeyPairSync('ed25519').private]}, c => {
        peer = c;
        c.on('authentication',ctx=>ctx.accept());
        c.on('request',(accept,reject,name,data)=>{
            if (name==='tcpip-forward' && data.bindAddr===host && data.bindPort===7890) accept();
            else reject?.();
        });
    });
    server.listen(0,host);
    await once(server,'listening');
    const client = new Client();
    t.after(()=>{client.end();peer?.end();server.close();echo.close();});
    client.connect({host,port:server.address().port,username:'test'});
    await once(client,'ready');
    const errors = [];
    const sourceJs = fs.readFileSync(path.join(extension,'lib/extension.js'),'utf8');
    const configPath = path.join(fs.mkdtempSync('/tmp/moon-config-'),'config');
    t.after(()=>fs.rmSync(path.dirname(configPath),{recursive:true,force:true}));
    fs.writeFileSync(configPath,'Host demo\n remoteforward 127.0.0.1:7890 127.0.0.1:'+echo.address().port+'\n RemoteForward 7891 localhost:1234\n');
    const config = runInNewContext(sourceJs.replace('let n=r(4265);module.exports=n','return r(5925)'),{
        require:id=>id==='vscode'?{workspace:{getConfiguration:()=>({get:()=>configPath})}}:require(id),Buffer,process,console,URL,setTimeout,clearTimeout
    });
    const settings = (await config.default.loadFromFS()).getHostConfiguration('demo');
    assert.equal(settings.RemoteForward.length,2);
    await helper.start(client,settings,{info(){},error:s=>errors.push(s)});
    assert.equal(errors.length,1);
    assert.match(errors[0],/7891/);
    const local = once(echo,'connection');
    const ch = await new Promise((res,rej)=>peer.forwardOut(host,7890,host,1234,(e,s)=>e?rej(e):res(s)));
    const [socket] = await local;
    const closed = once(socket,'close');
    ch.write('proxy test');
    assert.equal((await once(ch,'data'))[0].toString(),'proxy test');
    client.end();
    await closed;
    assert.equal(client.listenerCount('tcp connection'),0);
});
