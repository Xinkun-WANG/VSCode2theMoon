const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  CODEX_FALLBACK_DISMISSED_KEY,
  configureCodexPath,
  detectCodexStartupFailure,
  getGitSetupHtml,
  harmonybrewBinaryPath,
  harmonybrewCodexPath,
  harmonybrewGitPath,
  promptCodexCliFallback,
  scanCodexLogsForFailure,
  verifyCodexVersion,
  verifyGitVersion,
} = require('../tool-manager');

test('Harmonybrew paths follow the currentUser layout', () => {
  assert.equal(
    harmonybrewBinaryPath('brew'),
    '/storage/Users/currentUser/.harmonybrew/bin/brew',
  );
  assert.equal(
    harmonybrewGitPath(),
    '/storage/Users/currentUser/.harmonybrew/bin/git',
  );
  assert.equal(
    harmonybrewCodexPath(),
    '/storage/Users/currentUser/.harmonybrew/bin/codex',
  );
});

test('verifyGitVersion executes Git and returns its version', async () => {
  const output = await verifyGitVersion('/usr/bin/git');
  assert.match(output, /^git version \d+\.\d+/);
});

test('verifyGitVersion rejects a non-Git executable', async () => {
  await assert.rejects(
    verifyGitVersion('/bin/false'),
    /Unable to use Git executable/,
  );
});

test('verifyCodexVersion validates executable version output', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-test-'));
  try {
    const fakeCodex = path.join(tmpDir, 'codex');
    fs.writeFileSync(fakeCodex, '#!/bin/sh\necho "codex-cli 0.42.0"\n');
    fs.chmodSync(fakeCodex, 0o755);

    const version = await verifyCodexVersion(fakeCodex);
    assert.equal(version, 'codex-cli 0.42.0');

    await assert.rejects(
      verifyCodexVersion('/bin/false'),
      /Unable to use Codex executable/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('configureCodexPath updates chatgpt.cliExecutable and offers reload', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-cfg-'));
  try {
    const fakeCodex = path.join(tmpDir, 'codex');
    fs.writeFileSync(fakeCodex, '#!/bin/sh\necho "codex-cli 0.42.0"\n');
    fs.chmodSync(fakeCodex, 0o755);

    const updates = [];
    const executed = [];
    const mockVscode = {
      ConfigurationTarget: { Global: 1 },
      workspace: {
        getConfiguration(section) {
          return {
            async update(key, value, target) {
              updates.push({ section, key, value, target });
            },
          };
        },
      },
      window: {
        async showInformationMessage(_msg, ...buttons) {
          return buttons[0];
        },
      },
      commands: {
        async executeCommand(cmd) {
          executed.push(cmd);
        },
      },
    };

    const version = await configureCodexPath(mockVscode, fakeCodex);
    assert.equal(version, 'codex-cli 0.42.0');
    assert.deepEqual(updates, [
      { section: 'chatgpt', key: 'cliExecutable', value: fakeCodex, target: 1 },
    ]);
    assert.deepEqual(executed, ['workbench.action.reloadWindow']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('scanCodexLogsForFailure detects snag and app-server crash signatures', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-logs-'));
  try {
    const outputDir = path.join(tmpDir, 'output_logging_20261219');
    fs.mkdirSync(outputDir, { recursive: true });
    const logPath = path.join(outputDir, '1-Codex.log');
    fs.writeFileSync(logPath, '[info] Codex webview ready\n');
    assert.equal(scanCodexLogsForFailure(tmpDir).failed, false);

    fs.appendFileSync(logPath, '[error] Codex app-server exited with code 126 (Hit a snag)\n');
    const result = scanCodexLogsForFailure(tmpDir);
    assert.equal(result.failed, true);
    assert.equal(result.reason, 'log');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('detectCodexStartupFailure flags incompatible bundled binary on OpenHarmony', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-ext-'));
  try {
    const binDir = path.join(tmpDir, 'bin', 'linux-arm64');
    fs.mkdirSync(binDir, { recursive: true });
    const badBin = path.join(binDir, 'codex');
    fs.writeFileSync(badBin, '#!/bin/sh\nexit 126\n');
    fs.chmodSync(badBin, 0o755);

    const ext = { id: 'openai.chatgpt', extensionPath: tmpDir, packageJSON: { version: '26.51215.40051' } };
    const result = await detectCodexStartupFailure(ext, { platform: 'openharmony' });
    assert.equal(result.failed, true);
    assert.equal(result.reason, 'bundled-binary-incompatible');

    const okBin = path.join(binDir, 'codex');
    fs.writeFileSync(okBin, '#!/bin/sh\necho "codex-cli 0.42.0"\n');
    fs.chmodSync(okBin, 0o755);
    const okResult = await detectCodexStartupFailure(ext, { platform: 'openharmony' });
    assert.equal(okResult.failed, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('promptCodexCliFallback prioritizes Harmonybrew one-click config and supports dismissal', async () => {
  const executed = [];
  const state = new Map();
  const context = {
    globalState: {
      get: key => state.get(key),
      async update(key, value) {
        state.set(key, value);
      },
    },
  };
  const ext = { id: 'openai.chatgpt', packageJSON: { version: '26.51215.40051' } };

  let shownButtons = [];
  const mockVscode = {
    window: {
      async showWarningMessage(_msg, ...buttons) {
        shownButtons = buttons;
        return buttons[0];
      },
    },
    commands: {
      async executeCommand(cmd) {
        executed.push(cmd);
      },
    },
  };

  await promptCodexCliFallback(context, mockVscode, ext, { hasBrewCodex: true });
  assert.equal(shownButtons[0], '一键指向 Harmonybrew Codex');
  assert.deepEqual(executed, ['harmonyTools.useHarmonybrewCodex']);

  executed.length = 0;
  await promptCodexCliFallback(context, mockVscode, ext, { hasBrewCodex: false });
  assert.equal(shownButtons[0], '用 Harmonybrew 安装并配置 Codex');
  assert.deepEqual(executed, ['harmonyTools.installCodexWithBrew']);

  mockVscode.window.showWarningMessage = async (_msg, ...buttons) => buttons[buttons.length - 1];
  await promptCodexCliFallback(context, mockVscode, ext, { hasBrewCodex: true });
  assert.equal(state.get(CODEX_FALLBACK_DISMISSED_KEY), '26.51215.40051');

  const html = getGitSetupHtml();
  assert.match(html, /harmonyTools\.useHarmonybrewCodex/);
  assert.match(html, /chatgpt\.cliExecutable/);
});

test('verified Git selection can clone a local repository without changing user config', async t => {
  const { configureGitPath } = require('../tool-manager');
  const { execFileSync } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'moon-git-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const updates = [];
  const vscode = {
    ConfigurationTarget: { Global: 1 },
    workspace: { getConfiguration: section => ({
      update: async (...args) => updates.push([section, ...args]),
    }) },
  };
  await assert.rejects(configureGitPath(vscode, '/bin/false', { quiet: true }));
  assert.equal(updates.length, 0);
  await configureGitPath(vscode, '/usr/bin/git', { quiet: true });
  assert.deepEqual(updates, [['git', 'path', '/usr/bin/git', 1]]);
  const git = (...args) => execFileSync(updates[0][2], args, {
    cwd: root, encoding: 'utf8', timeout: 10000,
    env: { PATH: '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  git('init', '-q', 'source');
  fs.writeFileSync(path.join(root, 'source', 'sample.txt'), 'VSCode2theMoon');
  git('-C', 'source', 'add', 'sample.txt');
  git('-C', 'source', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'test');
  git('clone', '-q', '--no-local', 'source', 'target');
  assert.equal(fs.readFileSync(path.join(root, 'target', 'sample.txt'), 'utf8'), 'VSCode2theMoon');
  assert.equal(git('-C', 'target', 'status', '--porcelain'), '');
});

test('Open sh bypasses the default profile and shows a local terminal', () => {
  const { openSh } = require('../tool-manager');
  let shown = false;
  const vscode = { env: {}, window: {
    createTerminal(opts) {
      assert.match(opts.shellPath, /^\/(system\/)?bin\/sh$/);
      assert.deepEqual(opts.shellArgs, []);
      return { show() { shown = true; } };
    },
  } };
  openSh(vscode);
  assert.ok(shown);
});
