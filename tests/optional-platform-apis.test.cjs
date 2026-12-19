// Check feature detection independently of the HarmonyOS device's API level.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const root = process.env.VSCODE_SOURCE || resolve(__dirname, '../../ohcodium-build/vscodium-1.143.17232/vscode');
const ts = require(join(root, 'node_modules/typescript'));
const source = readFileSync(join(__dirname, '../ohos_hap/web_engine/src/main/ets/utils/OptionalPlatformApis.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS,
} });

function load(display = {}, statusBarManager = {}, print = {}) {
    const exports = {};
    const kits = { '@kit.ArkUI': { display }, '@kit.StatusBarExtensionKit': { statusBarManager },
        '@ohos.print': { __esModule: true, default: print } };
    runInNewContext(outputText, { exports, require: name => kits[name] });
    return exports;
}

test('API 20 and 21 can use the editor without newer system services', async () => {
    const api = load();
    assert.equal(api.queryBrightness(1), undefined);
    await api.updateMissionIcon({}, {});
    api.updateHoverTips({}, 'test');
    assert.equal(api.userIdleLockType({}), undefined);
    assert.equal(await api.printDirectly({}), false);
});

test('newer devices receive the display, icon, tooltip and print requests', async () => {
    const ctx = { setMissionWindowIcon(image) { this.image = image; } };
    const display = { getBrightnessInfo: id => ({ sdrNits: id * 100 }) };
    const status = { updateStatusBarHoverTips(context, text) { context.text = text; } };
    const print = { PrintDocumentFormat: { DOCUMENT_FORMAT_PDF: 3 }, DocFlavor: { BYTES: 7 },
        async startPrint(job) { this.job = job; } };
    const api = load(display, status, print);
    assert.equal(api.queryBrightness(2).sdrNits, 200);
    await api.updateMissionIcon(ctx, 'icon');
    assert.equal(ctx.image, 'icon');
    api.updateHoverTips(ctx, 'tip');
    assert.equal(ctx.text, 'tip');
    assert.equal(api.userIdleLockType({ BACKGROUND_USER_IDLE: 0 }), 0);
    assert.equal(await api.printDirectly({ binaryData: Uint8Array.of(42).buffer }), true);
    assert.equal(print.job.documentFormat, 3);
    assert.equal(print.job.docFlavor, 7);
    assert.deepEqual([...print.job.binaryData], [42]);
});
