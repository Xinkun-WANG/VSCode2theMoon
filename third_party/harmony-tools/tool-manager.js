const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const HARMONYBREW_BIN = '/storage/Users/currentUser/.harmonybrew/bin';

function harmonybrewBinaryPath(name) {
  return `${HARMONYBREW_BIN}/${name}`;
}

function harmonybrewGitPath() {
  return harmonybrewBinaryPath('git');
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
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body { padding: 12px; font-family: var(--vscode-font-family); color: var(--vscode-foreground); }
    p { line-height: 1.5; }
    button { display: block; width: 100%; margin: 8px 0; padding: 8px 12px; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 0; border-radius: 4px; cursor: pointer; }
    button:hover { background: var(--vscode-button-hoverBackground); }
    button.secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
  </style>
</head>
<body>
  <p>Git is not bundled in this HAP. Use an existing installation or install it with Harmonybrew.</p>
  <button data-command="harmonyTools.installGitWithBrew">Install with Harmonybrew</button>
  <button class="secondary" data-command="harmonyTools.useHarmonybrewGit">Use Harmonybrew Git</button>
  <button class="secondary" data-command="harmonyTools.chooseGitExecutable">Choose Local Git Executable</button>
  <p>The selected executable is verified with <code>git --version</code> before updating <code>git.path</code>.</p>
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

function activate(context) {
  const vscode = require('vscode');
  registerGitSetupView(context, vscode);
  context.subscriptions.push(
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
}

module.exports = {
  activate,
  chooseGitExecutable,
  configureGitPath,
  getGitSetupHtml,
  harmonybrewBinaryPath,
  harmonybrewGitPath,
  installGitWithBrew,
  registerGitSetupView,
  signInWithGitHub,
  useHarmonybrewGit,
  verifyGitVersion,
};
