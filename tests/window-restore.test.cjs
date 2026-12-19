// Exercise the patched startup decisions without starting Electron or opening native windows.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join, basename, resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const root = process.env.VSCODE_SOURCE || resolve(__dirname, '../../ohcodium-build/vscodium-1.143.17232/vscode');
const ts = require(join(root, 'node_modules/typescript'));
const file = join(root, 'src/vs/platform/windows/electron-main/windowsMainService.ts');
const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
const service = source.statements.find(node => ts.isClassDeclaration(node) && node.name.text === 'WindowsMainService');
const methods = ['open', 'getPathsToOpen', 'doGetPathsFromLastSession', 'getRestoreWindowsSetting', 'doOpen'];
const body = service.members.filter(node => methods.includes(node.name?.getText(source)))
    .map(node => node.getText(source)).join('\n');
const code = ts.transpile(`class Startup { ${body} }\nnew Startup()`, { target: ts.ScriptTarget.ES2022 });

async function launch(lastActiveWindow, options = {}) {
    const startup = runInNewContext(code, {
        isOhos: true, EMPTY_WINDOW: {}, basename,
        coalesce: items => items.filter(Boolean),
        distinct: items => [...new Set(items)],
        isSingleFolderWorkspacePathToOpen: path => !!path.workspace?.uri,
        isWorkspacePathToOpen: path => !!path.workspace?.configPath,
        isEqualAuthority: (a, b) => a === b,
        findWindowOnWorkspaceOrFolder: () => undefined,
    });
    Object.assign(startup, {
        windowsStateHandler: { state: { lastActiveWindow, openedWindows: [{ backupPath: '/old' }] } },
        logService: { trace() {} },
        configurationService: { getValue: () => ({}) },
        shouldOpenNewWindow: () => ({}),
        getWindows: () => [],
        resolveOpenable: ({ folderUri }) => ({ workspace: { uri: folderUri } }),
        doOpenFolderOrWorkspace: (_, folder) => folder.workspace.uri,
        doOpenEmpty: (_, forceNew, remote, files, backup) => backup ? [backup.backupFolder, remote] : 'fresh',
        handleWaitMarkerFile() {},
        handleChatRequest() {},
    });
    return Array.from(await startup.open({ initialStartup: true, cli: { _: [] }, noRecentEntry: true, ...options }));
}

test('cold launch restores only the last empty window with its backup and authority', async () => {
    assert.deepEqual(await launch({ backupPath: '/Backups/123' }), [['123', undefined]]);
    assert.deepEqual(await launch({ backupPath: '/Backups/123', remoteAuthority: 'ssh-remote+dev' }),
        [['123', 'ssh-remote+dev']]);
});

test('first launch and explicit new window each open one fresh window', async () => {
    assert.deepEqual(await launch(), ['fresh']);
    assert.deepEqual(await launch({ backupPath: '/Backups/123' }, { forceEmpty: true }), ['fresh']);
});

test('last folder wins over its backup path', async () => {
    assert.deepEqual(await launch({ folderUri: '/project', backupPath: '/Backups/123' }), ['/project']);
});
