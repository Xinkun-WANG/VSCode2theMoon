// Exercise the actual packaged provider with a simulated HarmonyOS extension host.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { dirname, join, resolve } = require('node:path');
const app = process.env.APP_ROOT || resolve(__dirname, '../ohos_hap/web_engine/src/main/resources/resfile/resources/app');

test('zsh suggestions merge visible Harmonybrew commands and hidden PATH entries, then resolve Git and cwd', async t => {
    const root = fs.mkdtempSync(join(require('node:os').tmpdir(), 'moon-suggest-'));
    t.after(() => fs.rmSync(root, {recursive:true, force:true}));
    const brew = join(root, '.harmonybrew/bin');
    const hidden = join(root, 'hidden');
    fs.mkdirSync(brew, {recursive:true});
    fs.mkdirSync(join(root,'Documents'));
    fs.writeFileSync(join(brew,'git'), '', {mode:0o755});
    fs.writeFileSync(join(brew,'plain'), '', {mode:0o644});
    const index = {[hidden]:['python3','node','bad;name','python3'], '/other':['notOnPath']};
    let provider;
    const noop = () => ({dispose() {}});
    const file = path => ({fsPath:path, path, scheme:'file', toString:()=>path});
    const vscode = {
        env:{machineId:'test', shell:'/usr/bin/zsh'},
        Uri:{file, joinPath:(uri,...parts)=>file(join(uri.fsPath,...parts))},
        workspace:{
            fs:{
                readDirectory:async uri=>fs.readdirSync(uri.fsPath,{withFileTypes:true}).map(d=>[d.name,d.isDirectory()?2:1]),
                stat:async uri=>({type:fs.statSync(uri.fsPath).isDirectory()?2:1}),
                readFile:async ()=>Buffer.from('{}'), writeFile:noop, createDirectory:noop,
            },
            createFileSystemWatcher:()=>({onDidCreate:noop,onDidDelete:noop,onDidChange:noop,dispose:noop})
        },
        FileType:{File:1,Directory:2,SymbolicLink:64,Unknown:0},
        RelativePattern:class {}, FileSystemError:class extends Error {},
        window:{registerTerminalCompletionProvider(p) {provider=p;return noop();}},
        commands:{registerCommand:noop}, l10n:{t:s=>s},
        TerminalCompletionItemKind:new Proxy({},{get:(_,key)=>key}),
        TerminalCompletionList:class {constructor(items,resourceOptions) {Object.assign(this,{items,resourceOptions});}},
        MarkdownString:class {appendMarkdown(){return this;} appendText(){return this;} appendCodeblock(){return this;}}
    };
    const proc = Object.create(process, {platform:{value:'openharmony'}, env:{value:{HOME:root,PATH:hidden}}});
    const promises = {...fs.promises, readFile:(path,...args)=>path==='/data/storage/el2/base/files/.moon-terminal-commands.json'
        ? Promise.resolve(JSON.stringify(index)) : fs.promises.readFile(path,...args)};
    const bundle = join(app,'extensions/terminal-suggest/dist/terminalSuggestMain.js');
    const moduleStub = {exports:{}};
    const run = vm.runInNewContext(require('node:module').wrap(fs.readFileSync(bundle,'utf8')),
        {process:proc,console,Buffer,URL,clearTimeout,setTimeout:(...args)=>setTimeout(...args).unref(),TextEncoder,TextDecoder});
    run(moduleStub.exports, id=>id==='vscode'?vscode:id==='fs/promises'?promises:require(id), moduleStub,bundle,dirname(bundle));
    await moduleStub.exports.activate({subscriptions:[],globalStorageUri:file(root)});
    const terminal = {state:{shell:'/usr/bin/zsh'},shellIntegration:{cwd:file(root),env:{value:{PATH:brew+':'+hidden,HOME:root}}}};
    const suggest = line=>provider.provideTerminalCompletions(terminal, {commandLine:line,cursorIndex:line.length},
        {isCancellationRequested:false,onCancellationRequested:noop});
    const labels = result => (result.items || result).map(x=>x.label.label ?? x.label);
    const commands = labels(await suggest('py'));
    for (const name of ['python3','node','git','cd','print']) assert.equal(commands.filter(x=>x===name).length,1,name);
    for (const name of ['bad;name','notOnPath','plain']) assert.ok(!commands.includes(name),name);
    assert.ok(labels(await suggest('git ch')).includes('checkout'));
    const cd = await suggest('cd Doc');
    assert.ok(cd.resourceOptions.showDirectories);
    assert.equal(cd.resourceOptions.cwd.fsPath,root);
});
