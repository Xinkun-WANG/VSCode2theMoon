const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const HARMONYBREW_BIN = '/storage/Users/currentUser/.harmonybrew/bin';
const CODEX_EXTENSION_IDS = ['openai.chatgpt'];
const CODEX_FALLBACK_DISMISSED_KEY = 'harmonyTools.codexFallbackDismissedVersion';
const CODEX_FAILURE_LOG_PATTERNS = [
  /hit a snag/i,
  /fatal_error_broadcasted/i,
  /codex cli process exited/i,
  /failed to start codex/i,
  /app-server.*(?:exit|fail|error|crash|spawn|enoent|enoexec|eacces)/i,
  /unsupported platform.*openharmony/i,
  /spawn.*codex.*(?:enoent|eacces|eperm|enoexec)/i,
  /codex.*(?:enoexec|cannot execute|not found|exited with code)/i,
  /openai\.chatgpt.*(?:enoent|eacces|enoexec|unsupported|failed to start|spawn|crash)/i,
];

function harmonybrewBinaryPath(name) {
  return `${HARMONYBREW_BIN}/${name}`;
}

function harmonybrewGitPath() {
  return harmonybrewBinaryPath('git');
}

function harmonybrewCodexPath() {
  return harmonybrewBinaryPath('codex');
}

async function verifyGitVersion(executable) {
  try {
    const { stdout } = await execFileAsync(executable, ['--version'], {
      timeout: 15000,
      maxBuffer: 1024 * 1024,
    });
    const version = stdout.trim();
    if (!/^git version \d+\.\d+/.test(version)) {
      throw new Error(version || 'unexpected version output');
    }
    return version;
  } catch (error) {
    const detail = error.stderr?.trim() || error.message;
    throw new Error(`Unable to use Git executable "${executable}": ${detail}`);
  }
}

async function verifyCodexVersion(executable) {
  try {
    const { stdout, stderr } = await execFileAsync(executable, ['--version'], {
      timeout: 15000,
      maxBuffer: 1024 * 1024,
    });
    const version = (stdout || stderr || '').trim().split(/\r?\n/)[0]?.trim() || '';
    if (!version || !/(codex|\d+\.\d+)/i.test(version)) {
      throw new Error(version || 'unexpected version output');
    }
    return version;
  } catch (error) {
    const detail = error.stderr?.trim() || error.message;
    throw new Error(`Unable to use Codex executable "${executable}": ${detail}`);
  }
}

async function configureGitPath(vscode, executable, { quiet = false } = {}) {
  const version = await verifyGitVersion(executable);
  await vscode.workspace.getConfiguration('git').update(
    'path',
    executable,
    vscode.ConfigurationTarget.Global,
  );
  if (!quiet) {
    vscode.window.showInformationMessage(`${version} is now used by VSCode2theMoon.`);
  }
  return version;
}

async function useHarmonybrewGit(vscode, options) {
  return configureGitPath(vscode, harmonybrewGitPath(), options);
}

async function installGitWithBrew(vscode) {
  const brew = vscode.workspace
    .getConfiguration('harmonyTools')
    .get('brewPath', harmonybrewBinaryPath('brew'));

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Installing Git with Harmonybrew',
      cancellable: false,
    },
    async () => {
      try {
        await execFileAsync(brew, ['install', 'git'], {
          timeout: 30 * 60 * 1000,
          maxBuffer: 16 * 1024 * 1024,
        });
      } catch (error) {
        const detail = error.stderr?.trim() || error.message;
        throw new Error(`Harmonybrew could not install Git: ${detail}`);
      }
    },
  );

  return useHarmonybrewGit(vscode);
}

async function chooseGitExecutable(vscode) {
  const selection = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    title: 'Choose a Git executable accessible to VSCode2theMoon',
  });
  if (!selection || selection.length !== 1) {
    return undefined;
  }
  return configureGitPath(vscode, selection[0].fsPath);
}

async function configureCodexPath(
  vscode,
  executable,
  { quiet = false, promptReload = true } = {},
) {
  const version = await verifyCodexVersion(executable);
  await vscode.workspace.getConfiguration('chatgpt').update(
    'cliExecutable',
    executable,
    vscode.ConfigurationTarget.Global,
  );
  if (!quiet) {
    if (promptReload) {
      const choice = await vscode.window.showInformationMessage(
        `已将 Codex CLI 后端设为 ${executable}（${version}），重载窗口后生效。`,
        '立即重载窗口',
      );
      if (choice === '立即重载窗口') {
        await vscode.commands.executeCommand('workbench.action.reloadWindow');
      }
    } else {
      vscode.window.showInformationMessage(
        `已将 Codex CLI 后端设为 ${executable}（${version}）。`,
      );
    }
  }
  return version;
}

async function useHarmonybrewCodex(vscode, options) {
  return configureCodexPath(vscode, harmonybrewCodexPath(), options);
}

async function installCodexWithBrew(vscode) {
  const brew = vscode.workspace
    .getConfiguration('harmonyTools')
    .get('brewPath', harmonybrewBinaryPath('brew'));

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: '正在通过 Harmonybrew 安装 Codex CLI',
      cancellable: false,
    },
    async () => {
      try {
        await execFileAsync(brew, ['install', 'codex'], {
          timeout: 30 * 60 * 1000,
          maxBuffer: 16 * 1024 * 1024,
        });
      } catch (error) {
        const detail = error.stderr?.trim() || error.message;
        throw new Error(`Harmonybrew 安装 Codex CLI 失败: ${detail}`);
      }
    },
  );

  return useHarmonybrewCodex(vscode);
}

async function chooseCodexExecutable(vscode) {
  const selection = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    title: '选择本地 Codex CLI 可执行文件',
  });
  if (!selection || selection.length !== 1) {
    return undefined;
  }
  return configureCodexPath(vscode, selection[0].fsPath);
}

function findCodexExtension(vscode) {
  const extensions = vscode?.extensions;
  if (!extensions) {
    return undefined;
  }
  for (const id of CODEX_EXTENSION_IDS) {
    const direct = extensions.getExtension?.(id);
    if (direct) {
      return direct;
    }
  }
  const all = extensions.all;
  if (Array.isArray(all)) {
    return all.find(ext =>
      CODEX_EXTENSION_IDS.includes(String(ext?.id || '').toLowerCase()),
    );
  }
  return undefined;
}

function isExecutableFile(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    return false;
  }
  try {
    const stat = fs.statSync(filePath.trim());
    if (!stat.isFile()) {
      return false;
    }
    fs.accessSync(filePath.trim(), fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function getConfiguredCodexCli(vscode) {
  const configured = vscode?.workspace?.getConfiguration('chatgpt')?.get('cliExecutable');
  return typeof configured === 'string' ? configured.trim() : '';
}

function collectCandidateLogFiles(rootDir, maxDepth = 2) {
  if (!rootDir || !fs.existsSync(rootDir)) {
    return [];
  }
  const results = [];
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth && /(output_logging|openai|chatgpt|codex|exthost)/i.test(entry.name)) {
          walk(fullPath, depth + 1);
        }
      } else if (
        entry.isFile() &&
        /\.log$/i.test(entry.name) &&
        /(codex|chatgpt|openai|exthost)/i.test(fullPath)
      ) {
        results.push(fullPath);
      }
    }
  };
  walk(rootDir, 0);
  return results;
}

function readTailText(filePath, maxBytes = 32768) {
  let fd;
  try {
    const stat = fs.statSync(filePath);
    const size = stat.size;
    if (size <= 0) {
      return '';
    }
    const readLen = Math.min(size, maxBytes);
    const buf = Buffer.alloc(readLen);
    fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, buf, 0, readLen, size - readLen);
    return buf.toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function scanCodexLogsForFailure(logRootDir) {
  const logFiles = collectCandidateLogFiles(logRootDir);
  for (const logFile of logFiles) {
    const content = readTailText(logFile);
    if (!content) {
      continue;
    }
    const isCodexLog = /(codex|chatgpt|openai)/i.test(logFile);
    for (const pattern of CODEX_FAILURE_LOG_PATTERNS) {
      const match = content.match(pattern);
      if (match && (isCodexLog || /(codex|chatgpt|openai\.chatgpt)/i.test(match[0]))) {
        return {
          failed: true,
          reason: 'log',
          detail: `${path.basename(logFile)}: ${match[0].slice(0, 120)}`,
        };
      }
    }
  }
  return { failed: false };
}

function findBundledCodexBinaries(extensionPath) {
  if (!extensionPath || !fs.existsSync(extensionPath)) {
    return [];
  }
  const found = [];
  const roots = [path.join(extensionPath, 'bin'), path.join(extensionPath, 'native')];
  const walk = (dir, depth) => {
    if (depth > 3 || !fs.existsSync(dir)) {
      return;
    }
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (entry.isFile() && /^codex(\.exe)?$/i.test(entry.name)) {
        found.push(fullPath);
      }
    }
  };
  for (const root of roots) {
    walk(root, 0);
  }
  return found;
}

async function detectCodexStartupFailure(
  codexExt,
  { logRootDir, platform = process.platform, probeBundled = true } = {},
) {
  if (!codexExt) {
    return { failed: false };
  }

  const logCheck = scanCodexLogsForFailure(logRootDir);
  if (logCheck.failed) {
    return logCheck;
  }

  if (platform === 'openharmony' && probeBundled) {
    const bundled = findBundledCodexBinaries(codexExt.extensionPath);
    if (bundled.length === 0) {
      return {
        failed: true,
        reason: 'bundled-binary-missing',
        detail: 'No OpenHarmony-compatible bundled Codex binary found in extension directory.',
      };
    }
    for (const bin of bundled) {
      try {
        await execFileAsync(bin, ['--version'], { timeout: 3000, maxBuffer: 256 * 1024 });
        return { failed: false };
      } catch {
        // Try any remaining bundled binaries before concluding incompatibility.
      }
    }
    return {
      failed: true,
      reason: 'bundled-binary-incompatible',
      detail: 'Bundled Codex binaries could not execute on HarmonyOS.',
    };
  }

  return { failed: false };
}

async function promptCodexCliFallback(context, vscode, codexExt, { hasBrewCodex } = {}) {
  const brewCodexPath = harmonybrewCodexPath();
  const brewCodexAvailable =
    typeof hasBrewCodex === 'boolean' ? hasBrewCodex : isExecutableFile(brewCodexPath);

  const message = brewCodexAvailable
    ? '检测到 Codex 插件内置后端在鸿蒙 PC 上无法启动（页面通常会提示 Hit a snag / Try again）。已检测到 Harmonybrew 安装的 codex，建议一键切换为 CLI 后端。'
    : '检测到 Codex 插件内置后端在鸿蒙 PC 上无法启动（页面通常会提示 Hit a snag / Try again）。建议把 Codex 改为使用本地 CLI 后端（优先推荐 Harmonybrew 的 codex）。';

  const primaryAction = brewCodexAvailable
    ? '一键指向 Harmonybrew Codex'
    : '用 Harmonybrew 安装并配置 Codex';
  const secondaryAction = '选择本地 Codex CLI';
  const dismissAction = '不再提示';

  const choice = await vscode.window.showWarningMessage(
    message,
    primaryAction,
    secondaryAction,
    dismissAction,
  );

  if (choice === '一键指向 Harmonybrew Codex') {
    await vscode.commands.executeCommand('harmonyTools.useHarmonybrewCodex');
  } else if (choice === '用 Harmonybrew 安装并配置 Codex') {
    await vscode.commands.executeCommand('harmonyTools.installCodexWithBrew');
  } else if (choice === secondaryAction) {
    await vscode.commands.executeCommand('harmonyTools.chooseCodexExecutable');
  } else if (choice === dismissAction) {
    const extVersion = codexExt?.packageJSON?.version || 'installed';
    await context?.globalState?.update(CODEX_FALLBACK_DISMISSED_KEY, extVersion);
  }
  return choice;
}

function startCodexFailureMonitor(context, vscode) {
  let prompted = false;
  let checking = false;
  let timer;

  const logRootDir = context?.logUri?.fsPath ? path.dirname(context.logUri.fsPath) : undefined;

  const stopTimer = () => {
    if (timer) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  const checkOnce = async ({ requireActive = false } = {}) => {
    if (prompted || checking) {
      return;
    }
    const codexExt = findCodexExtension(vscode);
    if (!codexExt) {
      stopTimer();
      return;
    }

    const configuredCli = getConfiguredCodexCli(vscode);
    if (configuredCli && isExecutableFile(configuredCli)) {
      stopTimer();
      return;
    }

    const extVersion = codexExt.packageJSON?.version || 'installed';
    if (context?.globalState?.get(CODEX_FALLBACK_DISMISSED_KEY) === extVersion) {
      stopTimer();
      return;
    }

    if (requireActive && !codexExt.isActive) {
      const logCheck = scanCodexLogsForFailure(logRootDir);
      if (!logCheck.failed) {
        return;
      }
    }

    checking = true;
    try {
      const detection = await detectCodexStartupFailure(codexExt, { logRootDir });
      if (detection.failed && !prompted) {
        prompted = true;
        stopTimer();
        await promptCodexCliFallback(context, vscode, codexExt);
      }
    } finally {
      checking = false;
    }
  };

  const ensureMonitoring = () => {
    if (prompted) {
      return;
    }
    const codexExt = findCodexExtension(vscode);
    if (!codexExt) {
      stopTimer();
      return;
    }
    const configuredCli = getConfiguredCodexCli(vscode);
    if (configuredCli && isExecutableFile(configuredCli)) {
      stopTimer();
      return;
    }
    if (!timer) {
      // Check immediately if already active or failing in logs, and keep watching
      // cheaply so clicking the Codex sidebar later triggers the fallback prompt.
      setTimeout(() => {
        checkOnce({ requireActive: true }).catch(() => {});
      }, 2500);
      timer = setInterval(() => {
        checkOnce({ requireActive: true }).catch(() => {});
      }, 4000);
    }
  };

  ensureMonitoring();

  if (typeof vscode?.extensions?.onDidChange === 'function') {
    context.subscriptions.push(
      vscode.extensions.onDidChange(() => {
        ensureMonitoring();
        checkOnce({ requireActive: false }).catch(() => {});
      }),
    );
  }
  if (typeof vscode?.workspace?.onDidChangeConfiguration === 'function') {
    context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration('chatgpt.cliExecutable')) {
          const configuredCli = getConfiguredCodexCli(vscode);
          if (configuredCli && isExecutableFile(configuredCli)) {
            stopTimer();
          }
        }
      }),
    );
  }
  context.subscriptions.push({ dispose: stopTimer });
}

async function signInWithGitHub(vscode) {
  const session = await vscode.authentication.getSession(
    'github',
    ['repo', 'workflow', 'user:email', 'read:user'],
    { createIfNone: true },
  );
  vscode.window.showInformationMessage(`Signed in to GitHub as ${session.account.label}.`);
  return session;
}

function getGitSetupHtml() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body { padding: 12px; font-family: var(--vscode-font-family); color: var(--vscode-foreground); }
    p { line-height: 1.5; }
    h4 { margin: 14px 0 6px; font-size: 12px; text-transform: uppercase; opacity: 0.85; }
    hr { border: 0; border-top: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.25)); margin: 14px 0; }
    button { display: block; width: 100%; margin: 8px 0; padding: 8px 12px; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 0; border-radius: 4px; cursor: pointer; }
    button:hover { background: var(--vscode-button-hoverBackground); }
    button.secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
  </style>
</head>
<body>
  <h4>Git 设置</h4>
  <p>如果已通过 Harmonybrew 安装 Git，请直接选择第一项。</p>
  <button data-command="harmonyTools.useHarmonybrewGit">一键指向 Harmonybrew Git</button>
  <button class="secondary" data-command="harmonyTools.installGitWithBrew">用 Harmonybrew 安装 Git</button>
  <button class="secondary" data-command="harmonyTools.chooseGitExecutable">选择本地 Git 可执行文件</button>
  <p>通过 <code>git --version</code> 验证后才会更新 <code>git.path</code>。</p>
  <hr>
  <h4>Codex CLI 后端（鸿蒙 PC）</h4>
  <p>如 Codex 插件启动提示 Hit a snag，可切换为 Harmonybrew 或本地 Codex CLI（写入 <code>chatgpt.cliExecutable</code>）。</p>
  <button data-command="harmonyTools.useHarmonybrewCodex">一键指向 Harmonybrew Codex</button>
  <button class="secondary" data-command="harmonyTools.installCodexWithBrew">用 Harmonybrew 安装 Codex CLI</button>
  <button class="secondary" data-command="harmonyTools.chooseCodexExecutable">选择本地 Codex CLI</button>
  <script>
    const vscode = acquireVsCodeApi();
    document.querySelectorAll('button[data-command]').forEach(button => {
      button.addEventListener('click', () => vscode.postMessage({ command: button.dataset.command }));
    });
  </script>
</body>
</html>`;
}

function registerGitSetupView(context, vscode) {
  const provider = {
    resolveWebviewView(webviewView) {
      webviewView.webview.options = { enableScripts: true };
      webviewView.webview.html = getGitSetupHtml();
      webviewView.webview.onDidReceiveMessage(message => {
        if (typeof message.command === 'string') {
          vscode.commands.executeCommand(message.command);
        }
      });
    },
  };
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('harmonyTools.gitSetup', provider),
  );
}

function openSh(vscode) {
  if (vscode.env.remoteName) {
    return vscode.window.showWarningMessage('请在本地窗口打开鸿蒙备用终端。');
  }
  const shellPath = ['/system/bin/sh', '/bin/sh'].find(file => {
    try { return fs.statSync(file).isFile(); } catch { return false; }
  }) || '/bin/sh';
  const terminal = vscode.window.createTerminal({ name: 'sh', shellPath, shellArgs: [] });
  terminal.show();
}

function activate(context) {
  const vscode = require('vscode');
  registerGitSetupView(context, vscode);
  context.subscriptions.push(
    vscode.commands.registerCommand('harmonyTools.openSh', () => openSh(vscode)),
    vscode.commands.registerCommand('harmonyTools.installGitWithBrew', () =>
      installGitWithBrew(vscode).catch(error => vscode.window.showErrorMessage(error.message)),
    ),
    vscode.commands.registerCommand('harmonyTools.chooseGitExecutable', () =>
      chooseGitExecutable(vscode).catch(error => vscode.window.showErrorMessage(error.message)),
    ),
    vscode.commands.registerCommand('harmonyTools.useHarmonybrewGit', () =>
      useHarmonybrewGit(vscode).catch(error => vscode.window.showErrorMessage(error.message)),
    ),
    vscode.commands.registerCommand('harmonyTools.signInWithGitHub', () =>
      signInWithGitHub(vscode).catch(error => vscode.window.showErrorMessage(error.message)),
    ),
    vscode.commands.registerCommand('harmonyTools.useHarmonybrewCodex', () =>
      useHarmonybrewCodex(vscode).catch(error => vscode.window.showErrorMessage(error.message)),
    ),
    vscode.commands.registerCommand('harmonyTools.installCodexWithBrew', () =>
      installCodexWithBrew(vscode).catch(error => vscode.window.showErrorMessage(error.message)),
    ),
    vscode.commands.registerCommand('harmonyTools.chooseCodexExecutable', () =>
      chooseCodexExecutable(vscode).catch(error => vscode.window.showErrorMessage(error.message)),
    ),
  );

  const configuredPath = vscode.workspace.getConfiguration('git').get('path');
  if (!configuredPath) {
    useHarmonybrewGit(vscode, { quiet: true }).catch(() => {
      vscode.window.showInformationMessage(
        'Git is not configured. Install it with Harmonybrew or choose a local executable.',
        'Install with Harmonybrew',
        'Choose Local Git',
      ).then(choice => {
        if (choice === 'Install with Harmonybrew') {
          vscode.commands.executeCommand('harmonyTools.installGitWithBrew');
        } else if (choice === 'Choose Local Git') {
          vscode.commands.executeCommand('harmonyTools.chooseGitExecutable');
        }
      });
    });
  }

  startCodexFailureMonitor(context, vscode);
}

module.exports = {
  openSh,
  CODEX_EXTENSION_IDS,
  CODEX_FALLBACK_DISMISSED_KEY,
  activate,
  chooseCodexExecutable,
  chooseGitExecutable,
  configureCodexPath,
  configureGitPath,
  detectCodexStartupFailure,
  findBundledCodexBinaries,
  findCodexExtension,
  getConfiguredCodexCli,
  getGitSetupHtml,
  harmonybrewBinaryPath,
  harmonybrewCodexPath,
  harmonybrewGitPath,
  installCodexWithBrew,
  installGitWithBrew,
  isExecutableFile,
  promptCodexCliFallback,
  registerGitSetupView,
  scanCodexLogsForFailure,
  signInWithGitHub,
  startCodexFailureMonitor,
  useHarmonybrewCodex,
  useHarmonybrewGit,
  verifyCodexVersion,
  verifyGitVersion,
};
