"""Build Electron's private HNP from the same Chromium files used by the HAP."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1] / "ohos_hap"
RES = ROOT / "web_engine/src/main/resources/resfile"
FILES = ("electron", "chrome_100_percent.pak", "chrome_200_percent.pak", "icudtl.dat",
         "locales/en-US.pak", "locales/zh-CN.pak", "resources.pak",
         "snapshot_blob.bin", "v8_context_snapshot.bin")


def main():
    cli = Path(os.environ["DEVECO_CLI_CLT_PATH"]) / "sdk/default/openharmony/toolchains/hnpcli"
    dest = ROOT / "hnp/arm64-v8a/electron.hnp"
    with tempfile.TemporaryDirectory() as temp:
        stage = Path(temp) / "electron40"
        for name in FILES:
            target = stage / "bin/electron" / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(RES / name, target)
        config = {"type": "hnp-config", "name": "electron", "version": "1.1",
                  "install": {"links": [{"source": "bin/electron", "target": "electron"}]}}
        (stage / "hnp.json").write_text(json.dumps(config, indent=2))
        subprocess.run([cli, "pack", "-i", stage, "-o", temp], check=True)
        package = Path(temp) / "electron.hnp"
        with zipfile.ZipFile(package) as archive:
            for name in FILES:
                if archive.read("electron40/bin/electron/" + name) != (RES / name).read_bytes():
                    raise ValueError(name)
        shutil.copyfile(package, dest)


if __name__ == "__main__":
    main()
