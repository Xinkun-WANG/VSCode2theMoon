#!/usr/bin/env python3
"""Prepare a VSCodium source tree and install bundled extensions for VSCode2theMoon.

Subcommands:
  prepare            Apply patches/vscodium/*.patch, copy branding/code.png, and sync
                     vscode/package.json version from ohos_hap/AppScope/app.json5.
  install-extensions Install third_party/harmony-tools and patched open-remote-ssh
                     (from third_party/vsix/) into an app output directory.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import shutil
import stat
import subprocess
import zipfile


REPO_ROOT = Path(__file__).resolve().parents[1]
PATCH_DIR = REPO_ROOT / "patches" / "vscodium"
APP_JSON5 = REPO_ROOT / "ohos_hap" / "AppScope" / "app.json5"
BRANDING_CODE_PNG = REPO_ROOT / "ohos_hap" / "branding" / "code.png"
HARMONY_TOOLS_SRC = REPO_ROOT / "third_party" / "harmony-tools"
OPEN_REMOTE_SSH_VSIX = (
    REPO_ROOT / "third_party" / "vsix" / "jeanp413.open-remote-ssh-0.6.2.vsix"
)
ZH_HANS_LANGUAGE_PACK_VSIX = (
    REPO_ROOT
    / "third_party"
    / "vsix"
    / "MS-CEINTL.vscode-language-pack-zh-hans-1.148.0.vsix"
)

NODE_MODULES_PATCH_PREFIXES = ("0013-", "0014-")
HARMONY_TOOLS_FILES = ("package.json", "tool-manager.js")
# product.json from the official VSCodium 1.143.17232 REH archive.
VSCODIUM_SERVER_COMMIT = "c072cf642cbbadabefa22f39c58cc902a8b7427f"
VSCODIUM_SERVER_RELEASE = "1.143.17232"
VSCODIUM_SERVER_DEFAULTS = {
    "remote.SSH.localServerDownload": "auto",
    "remote.SSH.serverBinaryName": "codium-server",
    # Only "match" skips the releases API in open-remote-ssh 0.6.2.
    # vscode.version lacks the VSCodium build suffix, so pin both URL segments.
    "remote.SSH.serverVersion": "match",
    "remote.SSH.serverValidation": "strict",
    "remote.SSH.serverDownloadUrlTemplate": (
        f"https://github.com/VSCodium/vscodium/releases/download/{VSCODIUM_SERVER_RELEASE}/"
        f"vscodium-reh-${{os}}-${{arch}}-{VSCODIUM_SERVER_RELEASE}.tar.gz"
    ),
}


def read_app_version_name(app_json5: Path = APP_JSON5) -> str:
    text = app_json5.read_text(encoding="utf-8")
    match = re.search(r'"versionName"\s*:\s*"([^"]+)"', text)
    if not match:
        raise SystemExit(f"Could not find versionName in {app_json5}")
    return match.group(1)


def apply_patches(
    vscode_dir: Path,
    patch_dir: Path = PATCH_DIR,
    skip_node_modules_patches: bool = False,
) -> list[str]:
    applied: list[str] = []
    patches = sorted(patch_dir.glob("*.patch"))
    if not patches:
        raise SystemExit(f"No patches found in {patch_dir}")

    for patch in patches:
        if skip_node_modules_patches and patch.name.startswith(
            NODE_MODULES_PATCH_PREFIXES
        ):
            continue
        subprocess.run(
            ["git", "-C", str(vscode_dir), "apply", "--check", str(patch)],
            check=True,
        )
        subprocess.run(
            ["git", "-C", str(vscode_dir), "apply", str(patch)],
            check=True,
        )
        applied.append(patch.name)
    return applied


def sync_package_version(vscode_dir: Path, version_name: str) -> str:
    package_json_path = vscode_dir / "package.json"
    if not package_json_path.is_file():
        raise SystemExit(f"Missing package.json in {vscode_dir}")
    package_data = json.loads(package_json_path.read_text(encoding="utf-8"))
    previous = package_data.get("version", "")
    package_data["version"] = version_name
    package_json_path.write_text(
        json.dumps(package_data, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return previous


def copy_window_icon(vscode_dir: Path, icon_src: Path = BRANDING_CODE_PNG) -> Path:
    if not icon_src.is_file():
        raise SystemExit(f"Missing branding icon: {icon_src}")
    dest = vscode_dir / "resources" / "linux" / "code.png"
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(icon_src, dest)
    return dest


def prepare_tree(
    vscode_dir: Path,
    skip_patches: bool = False,
    skip_node_modules_patches: bool = False,
) -> dict:
    if not (vscode_dir / "package.json").is_file():
        raise SystemExit(f"Not a VS Code source directory: {vscode_dir}")

    applied = []
    if not skip_patches:
        applied = apply_patches(
            vscode_dir,
            skip_node_modules_patches=skip_node_modules_patches,
        )

    icon_dest = copy_window_icon(vscode_dir)
    functions = vscode_dir / "src/vs/workbench/contrib/terminal/common/scripts/zsh-functions"
    functions.mkdir(parents=True, exist_ok=True)
    for name in ("add-zsh-hook", "is-at-least", "LICENCE"):
        shutil.copyfile(REPO_ROOT / "third_party/zsh-5.9" / name, functions / name)
    version_name = read_app_version_name()
    previous_version = sync_package_version(vscode_dir, version_name)

    return {
        "vscodeDir": str(vscode_dir),
        "appliedPatches": applied,
        "windowIcon": str(icon_dest),
        "previousVersion": previous_version,
        "syncedVersion": version_name,
    }


def install_harmony_tools(extensions_dir: Path) -> Path:
    target = extensions_dir / "harmony-tools"
    if target.exists():
        shutil.rmtree(target)
    target.mkdir(parents=True, exist_ok=True)

    for rel in HARMONY_TOOLS_FILES:
        src = HARMONY_TOOLS_SRC / rel
        if not src.is_file():
            raise SystemExit(f"Missing harmony-tools file: {src}")
        shutil.copy2(src, target / rel)
    return target


def extract_vsix_extension(vsix_path: Path, target: Path) -> Path:
    if not vsix_path.is_file():
        raise SystemExit(f"Missing VSIX archive: {vsix_path}")

    if target.exists():
        shutil.rmtree(target)
    target.mkdir(parents=True, exist_ok=True)
    target_resolved = target.resolve()

    with zipfile.ZipFile(vsix_path, "r") as zf:
        for info in zf.infolist():
            name = info.filename
            if not name.startswith("extension/") or name.endswith("/"):
                continue
            rel = name[len("extension/") :]
            dest = (target / rel).resolve()
            if not str(dest).startswith(str(target_resolved) + "/"):
                raise SystemExit(f"Unsafe path in VSIX: {name}")
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(zf.read(info))

            unix_mode = (info.external_attr >> 16) & 0o777
            if unix_mode:
                dest.chmod(unix_mode)
            else:
                dest.chmod(0o644)

    return target


def install_open_remote_ssh(
    extensions_dir: Path, vsix_path: Path = OPEN_REMOTE_SSH_VSIX
) -> Path:
    target = extract_vsix_extension(vsix_path, extensions_dir / "open-remote-ssh")

    # Open Remote SSH 0.6.2 hardcodes "off" for ssh2. Keep native SSH and
    # PowerShell on their upstream paths and fail loudly if the bundle changes.
    bundle = target / "lib/extension.js"
    js = bundle.read_text(encoding="utf-8")
    hooks = {
        'const v={forwardagent:"ForwardAgent",': (
            'const v={remoteforward:"RemoteForward",clearallforwardings:"ClearAllForwardings",'
            'exitonforwardfailure:"ExitOnForwardFailure",forwardagent:"ForwardAgent",'
        ),
        'await this.sshConnection.connect();const ie={};': (
            'await this.sshConnection.connect();'
            'await require("./ssh2-remote-forward.cjs").start(this.sshConnection.sshConnection,M,this.logger);'
            'const ie={};'
        ),
        # Log the selected executable instead of the generated Bash script
        # (which embeds the secret), and sanitize the response before tracing.
        'const t=E(n,a);o.trace("Server install command:",t);': (
            'const t=E(n,a);o.trace("Server executable:",n.serverApplicationName);'
        ),
        'i.trace("Server install command stdout:",e.stdout)': (
            'i.trace("Server install command stdout:",e.stdout.replace(/connectionToken==.*/g,"connectionToken==[redacted]=="))'
        ),
        'vscodeServerConfig:v}=await w(A,t,r,n,i,s,c,l,f,d,!1,"off",h)': (
            'vscodeServerConfig:v}=await w(A,require("./ssh2-download.cjs").template(t),r,n,i,s,c,l,'
            'f,d,!1,require("./ssh2-download.cjs").mode(),h)'
        ),
        'return await e.exec(`echo ${r} | base64 -d | bash -l`)': (
            'return n.localServerDownload==="off"?await e.exec(`echo ${r} | base64 -d | bash -l`)'
            ':await require("./ssh2-download.cjs").install(e,t,n,o)'
        ),
    }
    for original, replacement in hooks.items():
        if js.count(original) != 1:
            raise SystemExit(f"Unexpected open-remote-ssh 0.6.2 bundle: {original}")
        js = js.replace(original, replacement)
    bundle.write_text(js, encoding="utf-8")
    for helper in ("ssh2-download.cjs", "ssh2-cache.cjs", "ssh2-remote-forward.cjs"):
        shutil.copyfile(REPO_ROOT / "scripts" / helper, target / "lib" / helper)

    # Serialize installs of the same server only. The long-running server must
    # not inherit the installer's lock if the SSH session ends during startup.
    setup = target / "lib/scripts/server-setup.sh"
    script = setup.read_text(encoding="utf-8")
    reuse = (REPO_ROOT / "scripts/reuse-vscodium-server.sh").read_text(encoding="utf-8")
    reconnect = (REPO_ROOT / "scripts/reconnect-vscodium-server.sh").read_text(encoding="utf-8")
    # The original installer locks even a read-only reconnect, and its default
    # ps query misses a server started from a different SSH session.
    def replace_section(start: str, end: str, body: str) -> None:
        nonlocal script
        if script.count(start) != 1 or script.count(end) != 1:
            raise SystemExit(f"Unexpected open-remote-ssh script section: {start}")
        script = script[:script.index(start)] + body + script[script.index(end, script.index(start)):]

    replace_section('LOCKFILE="$TMP_DIR/server_install.lock"', '# Check if platform is supported', '')
    replace_section('# Try to find if server is already running', 'if [[ -z $SERVER_RUNNING_PROCESS ]]; then',
                    'release_install_lock\nSERVER_RUNNING_PROCESS=\n'
                    'if running_server "$SERVER_SCRIPT"; then SERVER_RUNNING_PROCESS=yes; fi\n')
    if script.count('# Finish server setup') != 1:
        raise SystemExit("Unexpected open-remote-ssh script ending")
    script = script.split('# Finish server setup')[0] + 'report_ready\n'
    replacements = {
        '  DOWNLOAD_OK=0': (
            '  if [[ "${MOON_SSH2_TRANSFER:-}" == 1 ]]; then\n'
            + (REPO_ROOT / "scripts/receive-ssh2-server.sh").read_text(encoding="utf-8")
            + '\n  else\n  DOWNLOAD_OK=0'
        ),
        '  tar -xOf vscode-server.tar.gz': '  fi\n  tar -xOf vscode-server.tar.gz',
        # The upstream auto branch tests the shell exit status again after
        # a successful transfer. Success must be zero, as for wget/curl.
        '      DOWNLOAD_OK=1\n    fi\n\n    if [[ $DOWNLOAD_OK -ne 0 ]]; then': (
            '      DOWNLOAD_OK=0\n    fi\n\n    if [[ $DOWNLOAD_OK -ne 0 ]]; then'
        ),
        'curl --retry 3': 'curl --fail --retry 3',
        'echo "Error: no tool to download server binary"\n      fail_and_exit 1': (
            'echo "No remote download tool available"\n      DOWNLOAD_OK=1'
        ),
        '    if [[ $DOWNLOAD_OK -ne 0 &&': (
            '    if [[ $DOWNLOAD_OK == 0 && "$LOCAL_SERVER_DOWNLOAD" == auto ]]; then\n'
            '      tar -tzf vscode-server.tar.gz >/dev/null 2>&1 || DOWNLOAD_OK=1\n'
            '    fi\n    if [[ $DOWNLOAD_OK -ne 0 &&'
        ),
        '# Check if server script is already installed': reuse,
        '# adjust platform for vscodium download, if needed': reconnect,
        # The branded product name used to leak into the fallback configuration
        # when a reloaded window had not loaded the extension settings yet.
        'SERVER_APP_NAME="%%SERVER_APP_NAME%%"': (
            'SERVER_APP_NAME="%%SERVER_APP_NAME%%"\n'
            'if [[ "$SERVER_APP_NAME" == vscode2themoon-server ]]; then SERVER_APP_NAME=codium-server; fi'
        ),
        '  $SERVER_SCRIPT --start-server': '  "$SERVER_SCRIPT" --start-server',
        '&> $SERVER_LOGFILE &': '3<&- 8>&- 9>&- </dev/null &> "$SERVER_LOGFILE" &',
    }
    for original, replacement in replacements.items():
        if script.count(original) != 1:
            raise SystemExit(f"Unexpected open-remote-ssh install script: {original}")
        script = script.replace(original, replacement)
    setup.write_text(script, encoding="utf-8")

    askpass_sh = target / "lib" / "native" / "askpass.sh"
    if askpass_sh.is_file():
        askpass_sh.chmod(askpass_sh.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)

    manifest_path = target / "package.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    properties = manifest["contributes"]["configuration"]["properties"]
    properties["remote.SSH.slowDownloadThreshold"] = {
        "type": "integer", "minimum": 0, "maximum": 1048576, "default": 500, "scope": "application",
        "description": "In ssh2 auto mode, switch to local download if the 10-second remote average is below this many KiB/s. Set to 0 to disable.",
    }
    properties["remote.SSH.serverDownloadMirror"] = {
        "type": "string", "default": "", "scope": "application",
        "description": "Trusted HTTPS base URL containing VSCodium release directories for ssh2, e.g. https://mirror.example.com/releases/download/.",
    }
    for key, default_value in VSCODIUM_SERVER_DEFAULTS.items():
        if key not in properties:
            raise SystemExit(f"Unexpected open-remote-ssh schema: missing {key}")
        properties[key]["default"] = default_value
    manifest_path.write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    return target


def install_zh_hans_language_pack(
    extensions_dir: Path, vsix_path: Path = ZH_HANS_LANGUAGE_PACK_VSIX
) -> Path:
    target = extract_vsix_extension(vsix_path, extensions_dir / "vscode-language-pack-zh-hans")
    # Match patch 0033 even when the upstream pack expects extra Copilot fields.
    main = target / "translations/main.i18n.json"
    messages = json.loads(main.read_text(encoding="utf-8"))
    messages["contents"]["vs/platform/dialogs/electron-browser/dialog"]["aboutDetailVSCode2theMoon"] = (
        "版本：{0}\n提交：{1}\n日期：{2}\nElectron：{3}\nChromium：{4}\nNode.js：{5}\nV8：{6}\n操作系统：{7}"
    )
    main.write_text(json.dumps(messages, ensure_ascii=False) + "\n", encoding="utf-8")
    # The language pack overrides Git's patched English welcome commands.
    translation = target / "translations/extensions/vscode.git.i18n.json"
    data = json.loads(translation.read_text(encoding="utf-8"))
    data["contents"]["package"]["view.workbench.scm.missing.linux"] = (
        "源代码管理需要 Git。如果已通过 Harmonybrew 安装 Git，请直接选择第一项。\n"
        "[一键指向 Harmonybrew Git](command:harmonyTools.useHarmonybrewGit)\n"
        "[用 Harmonybrew 安装 Git](command:harmonyTools.installGitWithBrew)\n"
        "[选择本地 Git 可执行文件](command:harmonyTools.chooseGitExecutable)\n"
        "[重新加载窗口](command:workbench.action.reloadWindow)"
    )
    translation.write_text(json.dumps(data, ensure_ascii=False) + "\n", encoding="utf-8")
    return target


def install_bundled_extensions(app_dir: Path) -> dict:
    product = app_dir / "product.json"
    if product.is_file():
        commit = json.loads(product.read_text(encoding="utf-8")).get("commit")
        if commit != VSCODIUM_SERVER_COMMIT:
            raise SystemExit(
                f"Remote-SSH requires VSCodium build {VSCODIUM_SERVER_COMMIT}, got {commit}. "
                "Source VSCodium version.sh with BUILD_SOURCEVERSION unset and rebuild."
            )

    extensions_dir = app_dir / "extensions"
    extensions_dir.mkdir(parents=True, exist_ok=True)
    harmony_tools_dir = install_harmony_tools(extensions_dir)
    remote_ssh_dir = install_open_remote_ssh(extensions_dir)
    zh_hans_dir = install_zh_hans_language_pack(extensions_dir)
    return {
        "appDir": str(app_dir),
        "harmonyTools": str(harmony_tools_dir),
        "openRemoteSsh": str(remote_ssh_dir),
        "zhHansLanguagePack": str(zh_hans_dir),
    }


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        description="Prepare a VSCode2theMoon VSCodium tree or install bundled extensions."
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    prep = subparsers.add_parser(
        "prepare",
        help="Apply patches/vscodium/*.patch, copy code.png, and sync package.json version.",
    )
    prep.add_argument(
        "--vscode-dir",
        type=Path,
        required=True,
        help="Path to the prepared VSCodium vscode/ source directory.",
    )
    prep.add_argument(
        "--skip-patches",
        action="store_true",
        help="Skip git apply of patches/vscodium/*.patch (only sync icon and version).",
    )
    prep.add_argument(
        "--skip-node-modules-patches",
        action="store_true",
        help="Skip 0013 and 0014 patches that target installed node_modules/.",
    )

    inst = subparsers.add_parser(
        "install-extensions",
        help="Install harmony-tools and patched open-remote-ssh into resources/app/.",
    )
    inst.add_argument(
        "--app-dir",
        type=Path,
        required=True,
        help="Path to resources/app/ directory (e.g. ohos_hap/.../resfile/resources/app).",
    )

    args = parser.parse_args(argv)
    if args.command == "prepare":
        summary = prepare_tree(
            vscode_dir=args.vscode_dir.resolve(),
            skip_patches=args.skip_patches,
            skip_node_modules_patches=args.skip_node_modules_patches,
        )
    else:
        summary = install_bundled_extensions(app_dir=args.app_dir.resolve())

    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
