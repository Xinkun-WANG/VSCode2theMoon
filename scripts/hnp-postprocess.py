#!/usr/bin/env python3
"""Postprocess an unsigned HarmonyOS HAP without streaming Data Descriptors.

Restores API 23+ independentSign flags for electron.hnp and rg.hnp, optionally
injects HNP archives from --hnp-dir, and writes every entry with Hvigor-native
headers (ZIP_STORED, FAT create_system=0, UTF-8 flag 0x800, no Data Descriptor
bit 0x08) so BMS upgrade extraction never encounters streaming zip headers.
"""

import argparse
import json
from pathlib import Path
import stat
import sys
import zipfile


INDEPENDENT_SIGN_HNPS = {"electron.hnp", "rg.hnp"}
HNP_ARCHIVE_PREFIX = "hnp/arm64-v8a/"
DEFAULT_ZIP_TIME = (2026, 1, 1, 0, 0, 0)


def make_hap_zipinfo(filename: str, date_time=DEFAULT_ZIP_TIME) -> zipfile.ZipInfo:
    info = zipfile.ZipInfo(filename=filename, date_time=date_time)
    info.create_system = 0  # FAT, matching Hvigor / app_packing_tool
    info.compress_type = zipfile.ZIP_STORED
    info.flag_bits = 0x800  # UTF-8 filename, explicitly no 0x08 Data Descriptor
    info.external_attr = 0
    return info


def is_sourcemap(filename: str) -> bool:
    return filename.endswith(".js.map") or filename.endswith(".css.map")


def postprocess_hap(
    source: Path,
    destination: Path,
    hnp_dir: Path | None = None,
    strip_sourcemaps: bool = False,
    force: bool = False,
) -> dict:
    if destination.exists() and not force:
        raise SystemExit(f"Refusing to overwrite existing file: {destination}")

    with zipfile.ZipFile(source, "r") as zin:
        module = json.loads(zin.read("module.json"))
        hnp_packages = module["module"].get("hnpPackages", [])
        for package in hnp_packages:
            if package.get("package") in INDEPENDENT_SIGN_HNPS:
                package["independentSign"] = True
        updated_module_bytes = json.dumps(
            module, ensure_ascii=False, separators=(",", ":")
        ).encode("utf-8")

        injected_hnp_files: dict[str, Path] = {}
        if hnp_dir is not None:
            for package in hnp_packages:
                pkg_name = package.get("package")
                if not pkg_name:
                    continue
                hnp_path = hnp_dir / pkg_name
                if not hnp_path.is_file():
                    raise SystemExit(f"Missing HNP archive in {hnp_dir}: {hnp_path}")
                injected_hnp_files[f"{HNP_ARCHIVE_PREFIX}{pkg_name}"] = hnp_path

        written_names: set[str] = set()
        stripped_maps = 0

        with zipfile.ZipFile(
            destination, "w", compression=zipfile.ZIP_STORED, allowZip64=True
        ) as zout:
            zout.comment = zin.comment
            for info in zin.infolist():
                name = info.filename
                if strip_sourcemaps and is_sourcemap(name):
                    stripped_maps += 1
                    continue
                if name in injected_hnp_files:
                    # Will be written fresh from --hnp-dir below.
                    continue

                new_info = make_hap_zipinfo(name, info.date_time)
                if name == "module.json":
                    data = updated_module_bytes
                else:
                    data = zin.read(info)
                zout.writestr(new_info, data, compress_type=zipfile.ZIP_STORED)
                written_names.add(name)

            for archive_name, hnp_path in injected_hnp_files.items():
                new_info = make_hap_zipinfo(archive_name)
                zout.writestr(
                    new_info, hnp_path.read_bytes(), compress_type=zipfile.ZIP_STORED
                )
                written_names.add(archive_name)

    return verify_hap(destination, stripped_maps=stripped_maps)


def verify_hap(hap_path: Path, stripped_maps: int = 0) -> dict:
    data_descriptor_entries = 0
    non_fat_entries = 0
    symlink_entries = 0
    compressed_entries = 0

    with zipfile.ZipFile(hap_path, "r") as packaged:
        infos = packaged.infolist()
        names = set()
        for info in infos:
            names.add(info.filename)
            if info.flag_bits & 0x08:
                data_descriptor_entries += 1
            if info.create_system != 0:
                non_fat_entries += 1
            if info.compress_type != zipfile.ZIP_STORED:
                compressed_entries += 1
            mode = info.external_attr >> 16
            if stat.S_ISLNK(mode):
                symlink_entries += 1

        module = json.loads(packaged.read("module.json"))
        hnp_packages = module["module"].get("hnpPackages", [])
        missing_hnps = [
            pkg["package"]
            for pkg in hnp_packages
            if f"{HNP_ARCHIVE_PREFIX}{pkg['package']}" not in names
        ]

    if data_descriptor_entries or non_fat_entries or symlink_entries or missing_hnps:
        raise SystemExit(
            f"HAP verification failed: data_descriptor={data_descriptor_entries}, "
            f"non_fat={non_fat_entries}, symlinks={symlink_entries}, "
            f"missing_hnps={missing_hnps}"
        )

    return {
        "entries": len(infos),
        "dataDescriptorEntries": data_descriptor_entries,
        "nonFatEntries": non_fat_entries,
        "compressedEntries": compressed_entries,
        "symlinkEntries": symlink_entries,
        "strippedSourceMaps": stripped_maps,
        "hnpPackages": hnp_packages,
    }


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        description="Postprocess an unsigned HarmonyOS HAP with Hvigor-native ZIP headers."
    )
    parser.add_argument("source", type=Path, help="Input unsigned HAP")
    parser.add_argument("destination", type=Path, help="Output postprocessed HAP")
    parser.add_argument(
        "--hnp-dir",
        type=Path,
        default=None,
        help="Optional directory containing HNP archives to inject/replace under hnp/arm64-v8a/",
    )
    parser.add_argument(
        "--strip-sourcemaps",
        action="store_true",
        help="Remove *.js.map and *.css.map entries from the output HAP",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Allow overwriting destination if it already exists",
    )
    args = parser.parse_args(argv)

    summary = postprocess_hap(
        source=args.source,
        destination=args.destination,
        hnp_dir=args.hnp_dir,
        strip_sourcemaps=args.strip_sourcemaps,
        force=args.force,
    )
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
