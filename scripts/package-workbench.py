#!/usr/bin/env python3
"""Package local desktop bundles and the matching VSCodium built-ins without Linux native code."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
PATCHES = ROOT / "patches/vscodium"
DEB_SHA256 = "988330df203f4d2dbfb9ee0052a0356a27af7c0a2a7ff606424c531ae4a7b538"


def copy_tree(src, dst):
    shutil.copytree(src, dst, dirs_exist_ok=True, ignore=shutil.ignore_patterns(
        "*.map", "*.node", "*.so", "*.rej", "*.bak", "seccomp", "linux-x64"))


def package(src, desktop, app, asar):
    product = json.loads((src / "product.json").read_text())
    upstream = json.loads((desktop / "product.json").read_text())
    pkg = json.loads((src / "package.json").read_text())
    pkg["name"] = product["nameShort"]
    out = app / "out"
    copy_tree(src / "out-vscode-min", out)
    functions = out / "vs/workbench/contrib/terminal/common/scripts/zsh-functions"
    for name in ("add-zsh-hook", "is-at-least", "LICENCE"):
        if (functions / name).read_bytes() != (ROOT / "third_party/zsh-5.9" / name).read_bytes():
            raise SystemExit(f"Incorrect bundled Zsh 5.9 resource: {name}")
    copy_tree(desktop / "extensions", app / "extensions")
    copy_tree(src / "extensions/git/dist", app / "extensions/git/dist")
    suggest = Path("extensions/terminal-suggest/dist/terminalSuggestMain.js")
    if b'.moon-terminal-commands.json' not in (src / suggest).read_bytes():
        raise SystemExit("Rebuild terminal-suggest with the OpenHarmony patch before packaging")
    shutil.copy2(src / suggest, app / suggest)
    shutil.copy2(src / "extensions/git/package.nls.json", app / "extensions/git")
    shutil.copy2(src / "extensions/node_modules/typescript/lib/_tsserver.js",
                 app / "extensions/node_modules/typescript/lib")
    for name in ("LICENSE.txt", "ThirdPartyNotices.txt", "resources/linux/code.png"):
        (app / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2((src if name.endswith(".png") else desktop) / name, app / name)
    copy_tree(desktop / "policies", app / "policies")
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run([asar, "extract", desktop / "node_modules.asar", tmp], check=True)
        copy_tree(Path(tmp), app / "node_modules")
    copy_tree(desktop / "node_modules", app / "node_modules")
    # Overlay only the patched JavaScript loaders. Native modules come from the HAP.
    loaders = next(PATCHES.glob("0014-*.patch")).read_text()
    for name in re.findall(r"^\+\+\+ b/(node_modules/[^\n]+)", loaders, re.M):
        shutil.copy2(src / name, app / name)
    # Mirror build/lib/nlsMetadata.ts and the desktop integrity service.
    for key in ("commit", "serverDownloadUrlTemplate"):
        product[key] = upstream[key]
    product["date"] = (out / "date").read_text().strip()
    product["version"] = pkg["version"]
    nls = [product["commit"].encode(), (out / "nls.keys.json").read_bytes(),
           (out / "nls.messages.json").read_bytes()]
    product["nlsMetadataHash"] = hashlib.sha256(b"\0".join(nls)).hexdigest()
    product["checksums"] = {
        name: base64.b64encode(hashlib.sha256((out / name).read_bytes()).digest()).decode().rstrip("=")
        for name in upstream["checksums"]
    }
    for name, data in (("package", pkg), ("product", product)):
        (app / (name + ".json")).write_text(json.dumps(data, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--vscode-dir", type=Path, required=True)
    parser.add_argument("--deb", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--asar", default="asar")
    args = parser.parse_args()
    if hashlib.sha256(args.deb.read_bytes()).hexdigest() != DEB_SHA256:
        raise SystemExit("Expected official codium_1.143.17232_amd64.deb")
    args.output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.output) as tmp:
        stage = Path(tmp)
        subprocess.run(["dpkg-deb", "-x", args.deb, stage], check=True)
        package(args.vscode_dir, stage / "usr/share/codium/resources/app", stage / "app", args.asar)
        dest = args.output / "resources/app"
        dest.mkdir(parents=True, exist_ok=True)
        subprocess.run(["rsync", "-ac", "--delete", str(stage / "app") + "/", dest], check=True)
