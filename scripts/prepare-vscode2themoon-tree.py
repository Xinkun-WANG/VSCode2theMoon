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
    / "MS-CEINTL.vscode-language-pack-zh-hans-1.121.0.vsix"
)

NODE_MODULES_PATCH_PREFIXES = ("0013-", "0014-")
HARMONY_TOOLS_FILES = ("package.json", "tool-manager.js")
VSCODIUM_SERVER_DEFAULTS = {
    "remote.SSH.serverBinaryName": "codium-server",
    "remote.SSH.serverVersion": "1.121.03429",
    "remote.SSH.serverValidation": "skip",
    "remote.SSH.serverDownloadUrlTemplate": (
        "https://github.com/VSCodium/vscodium/releases/download/"
        "${version}${release}/vscodium-reh-${os}-${arch}-${version}${release}.tar.gz"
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

    askpass_sh = target / "lib" / "native" / "askpass.sh"
    if askpass_sh.is_file():
        askpass_sh.chmod(askpass_sh.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)

    manifest_path = target / "package.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    properties = manifest["contributes"]["configuration"]["properties"]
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
    return extract_vsix_extension(vsix_path, extensions_dir / "vscode-language-pack-zh-hans")


def install_bundled_extensions(app_dir: Path) -> dict:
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
