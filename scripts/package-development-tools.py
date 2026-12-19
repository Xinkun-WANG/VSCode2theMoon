#!/usr/bin/env python3
"""Package the Termony-built Git/OpenSSH subset as development-tools.hnp."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import zipfile


BINARIES = (
    "git",
    "git-shell",
    "scalar",
    "ssh",
    "scp",
    "sftp",
    "ssh-add",
    "ssh-agent",
    "ssh-keygen",
    "ssh-keyscan",
)
LINK_NAMES = (
    "git",
    "ssh",
    "scp",
    "sftp",
    "ssh-add",
    "ssh-agent",
    "ssh-keygen",
    "ssh-keyscan",
)


def copy_tree(source: Path, destination: Path, ignore=None):
    inode_map = {}
    for root, dirs, files in os.walk(source):
        dirs[:] = sorted(dirs)
        root_path = Path(root)
        relative_root = root_path.relative_to(source)
        target_root = destination / relative_root
        target_root.mkdir(parents=True, exist_ok=True)
        for name in sorted(files):
            if ignore and ignore(root_path / name):
                continue
            src = root_path / name
            dst = target_root / name
            if src.is_symlink():
                dst.symlink_to(os.readlink(src))
                continue
            info = src.stat()
            inode = (info.st_dev, info.st_ino)
            if inode in inode_map:
                first = inode_map[inode]
                dst.symlink_to(os.path.relpath(first, dst.parent))
            else:
                shutil.copy2(src, dst)
                inode_map[inode] = dst


def zip_tree(source: Path, output: Path):
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as package:
        for root, dirs, files in os.walk(source):
            dirs[:] = sorted(dirs)
            for name in sorted(files):
                path = Path(root) / name
                relative = path.relative_to(source.parent).as_posix()
                info = zipfile.ZipInfo(relative)
                info.create_system = 3
                mode = path.lstat().st_mode
                if path.is_symlink():
                    resolved = path.resolve()
                    info.external_attr = resolved.stat().st_mode << 16
                    info.compress_type = zipfile.ZIP_DEFLATED
                    package.write(resolved, relative)
                else:
                    info.external_attr = mode << 16
                    info.compress_type = zipfile.ZIP_DEFLATED
                    package.write(path, relative)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("sysroot", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    sysroot = args.sysroot.resolve()
    output = args.output.resolve()
    staging = output.parent / "development-tools"
    if staging.exists():
        raise SystemExit(f"Refusing to overwrite staging directory: {staging}")
    if output.exists():
        raise SystemExit(f"Refusing to overwrite existing HNP: {output}")
    if not sysroot.is_dir():
        raise SystemExit(f"Missing sysroot: {sysroot}")

    staging.mkdir(parents=True)
    (staging / "bin").mkdir()
    required_binaries = set(BINARIES)
    git_core = sysroot / "libexec/git-core"
    if git_core.is_dir():
        for helper_path in git_core.iterdir():
            if helper_path.is_symlink():
                target = os.readlink(helper_path)
                if target.startswith("../../bin/"):
                    required_binaries.add(target.rsplit("/", 1)[-1])

    for name in sorted(required_binaries):
        source = sysroot / "bin" / name
        if not source.is_file():
            raise SystemExit(f"Missing required binary: {source}")
        shutil.copy2(source, staging / "bin" / name)

    for directory in ("lib", "libexec/git-core", "libexec/openssh", "share/git-core", "etc/ssh"):
        source = sysroot / directory
        if source.is_dir():
            copy_tree(
                source,
                staging / directory,
                ignore=lambda path: path.suffix in {".a", ".la"} or path.parent.name in {"pkgconfig", "cmake"},
            )

    if (sysroot / "etc/gitconfig").is_file():
        (staging / "etc").mkdir(exist_ok=True)
        shutil.copy2(sysroot / "etc/gitconfig", staging / "etc/gitconfig")

    ca_directory = staging / "etc/ssl/certs"
    ca_directory.mkdir(parents=True, exist_ok=True)
    shutil.copy2("/etc/ssl/certs/ca-certificates.crt", ca_directory / "cacert.pem")

    license_sources = {
        "git.txt": "git/temp/git-2.56.1/COPYING",
        "openssh.txt": "openssh/temp/openssh-portable-V_10_6_P2/LICENCE",
        "openssl.txt": "openssl/temp/openssl-3.5.9/LICENSE.txt",
        "curl.txt": "curl/temp/curl-8.23.0/COPYING",
        "zlib.txt": "zlib/temp/zlib-1.4/LICENSE",
        "libunistring.txt": "libunistring/temp/libunistring-1.5/COPYING.LIB",
        "libidn2.txt": "libidn2/temp/libidn2-2.3.8/COPYING",
        "c-ares.txt": "c-ares/temp/c-ares-1.34.9/LICENSE.md",
        "expat.txt": "expat/temp/expat-2.11.0/COPYING",
    }
    license_directory = staging / "licenses"
    license_directory.mkdir()
    termony_root = sysroot.parent
    for destination, relative in license_sources.items():
        source = termony_root / relative
        if not source.is_file():
            raise SystemExit(f"Missing license file: {source}")
        shutil.copy2(source, license_directory / destination)

    metadata = {
        "type": "hnp-config",
        "name": "development-tools",
        "version": "1.0",
        "install": {
            "links": [
                {"source": f"bin/{name}", "target": name}
                for name in LINK_NAMES
            ]
        },
    }
    (staging / "hnp.json").write_text(json.dumps(metadata, indent=2) + "\n")

    zip_tree(staging, output)
    digest = hashlib.sha256(output.read_bytes()).hexdigest()
    print(f"Created {output} ({output.stat().st_size} bytes)")
    print(f"SHA256 {digest}")


if __name__ == "__main__":
    main()
