#!/usr/bin/env python3
"""Package OpenSSH separately from Git so Remote-SSH has no Git dependency."""

import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil


PACKAGING_HELPER = Path(__file__).with_name("package-development-tools.py")
spec = importlib.util.spec_from_file_location("development_packaging", PACKAGING_HELPER)
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)

BINARIES = ("ssh", "scp", "sftp", "ssh-add", "ssh-agent", "ssh-keygen", "ssh-keyscan")
INSTALL_ROOT = "/data/app/openssh.org/openssh_1.0"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("sysroot", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    sysroot = args.sysroot.resolve()
    output = args.output.resolve()
    staging = output.parent / "openssh"
    if staging.exists():
        raise SystemExit(f"Refusing to overwrite staging directory: {staging}")
    if output.exists():
        raise SystemExit(f"Refusing to overwrite existing HNP: {output}")

    (staging / "bin").mkdir(parents=True)
    (staging / "libexec").mkdir()
    for name in BINARIES:
        source = sysroot / "bin" / name
        if not source.is_file():
            raise SystemExit(f"Missing required binary: {source}")
        shutil.copy2(source, staging / "libexec" / name)
        wrapper = (
            "#!/bin/sh\n"
            f"export LD_LIBRARY_PATH=\"{INSTALL_ROOT}/lib${{LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}}\"\n"
            f"exec \"{INSTALL_ROOT}/libexec/{name}\" \"$@\"\n"
        )
        destination = staging / "bin" / name
        destination.write_text(wrapper)
        destination.chmod(0o755)

    helper.copy_tree(
        sysroot / "lib",
        staging / "lib",
        ignore=lambda path: not path.name.startswith(("libssl", "libcrypto", "libz")),
    )
    if (sysroot / "etc/ssh").is_dir():
        helper.copy_tree(sysroot / "etc/ssh", staging / "etc/ssh")

    license_sources = {
        "openssh.txt": "openssh/temp/openssh-portable-V_10_6_P2/LICENCE",
        "openssl.txt": "openssl/temp/openssl-3.5.9/LICENSE.txt",
        "zlib.txt": "zlib/temp/zlib-1.4/LICENSE",
    }
    license_directory = staging / "licenses"
    license_directory.mkdir()
    for destination, relative in license_sources.items():
        shutil.copy2(sysroot.parent / relative, license_directory / destination)

    metadata = {
        "type": "hnp-config",
        "name": "openssh",
        "version": "1.0",
        "install": {
            "links": [
                {"source": f"bin/{name}", "target": name}
                for name in BINARIES
            ]
        },
    }
    (staging / "hnp.json").write_text(json.dumps(metadata, indent=2) + "\n")
    helper.zip_tree(staging, output)
    digest = hashlib.sha256(output.read_bytes()).hexdigest()
    print(f"Created {output} ({output.stat().st_size} bytes)")
    print(f"SHA256 {digest}")


if __name__ == "__main__":
    main()
