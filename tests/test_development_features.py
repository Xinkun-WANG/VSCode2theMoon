import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import tempfile
import unittest
import zipfile


REPO_ROOT = Path(__file__).resolve().parents[1]
HAP_ROOT = REPO_ROOT / "ohos_hap"
APP_ROOT = HAP_ROOT / "web_engine/src/main/resources/resfile/resources/app"
PATCH_ROOT = REPO_ROOT / "patches/vscodium"
VSCODE_ROOT = Path(os.environ.get("VSCODE_SOURCE", REPO_ROOT.parent / "ohcodium-build/vscodium-1.143.17232/vscode"))


def _has_app_root() -> bool:
    return (APP_ROOT / "package.json").is_file()


def _has_vscode_root() -> bool:
    return (VSCODE_ROOT / "package.json").is_file()


def _load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class DevelopmentFeatureTests(unittest.TestCase):
    def test_default_hap_has_openssh_without_bundled_git(self):
        module_text = (HAP_ROOT / "electron/src/main/module.json5").read_text()
        self.assertNotIn('"package": "development-tools.hnp"', module_text)
        self.assertIn('"package": "openssh.hnp"', module_text)
        hnp_path = HAP_ROOT / "hnp/arm64-v8a/openssh.hnp"
        self.assertTrue(hnp_path.is_file(), "openssh.hnp is missing")
        with zipfile.ZipFile(hnp_path) as package:
            self.assertIn("openssh/libexec/ssh", package.namelist())
            header = package.read("openssh/libexec/ssh")[:20]
            self.assertEqual(header[:4], b"\x7fELF")
            self.assertEqual(int.from_bytes(header[18:20], "little"), 183)
            wrapper = package.read("openssh/bin/ssh").decode()
            self.assertIn("/data/app/openssh.org/openssh_1.0/lib", wrapper)

    def test_reproducible_patches_are_complete_and_clean(self):
        patches = sorted(PATCH_ROOT.glob("*.patch"))
        self.assertEqual(len(patches), 33, "Expected numbered patches 0001..0033")
        for idx, patch in enumerate(patches, start=1):
            self.assertTrue(
                patch.name.startswith(f"{idx:04d}-"),
                f"Unexpected patch sequence at {idx}: {patch.name}",
            )
            text = patch.read_text(encoding="utf-8")
            self.assertIsNone(
                re.search(r"!![A-Z_]+!!", text),
                f"{patch.name} contains unsubstituted VSCodium placeholder",
            )

        main_platform_import = "+import { isOhos } from './vs/base/common/platform.js';"
        import_additions = [patch.name for patch in patches if main_platform_import in patch.read_text(encoding="utf-8")]
        self.assertEqual(import_additions, ["0014-OHCodium-load-native-runtime-from-HAP.patch"])
        hnp_path_setup = "+if (isOhos) {\n+\tconst hnpBinPath = '/data/app/bin';"
        path_additions = [patch.name for patch in patches if hnp_path_setup in patch.read_text(encoding="utf-8")]
        self.assertEqual(path_additions, ["0014-OHCodium-load-native-runtime-from-HAP.patch"])

        for prefix in ("0016-", "0017-", "0018-", "0019-", "0020-", "0021-", "0022-", "0023-"):
            matches = list(PATCH_ROOT.glob(f"{prefix}*.patch"))
            self.assertEqual(len(matches), 1)
            data = matches[0].read_bytes()
            non_ascii = [b for b in data if b > 0x7F]
            self.assertEqual(non_ascii, [], f"{matches[0].name} contains non-ASCII bytes")

    def test_prepare_script_prepares_tree_and_installs_bundled_extensions(self):
        script_path = REPO_ROOT / "scripts/prepare-vscode2themoon-tree.py"
        self.assertTrue(script_path.is_file(), "prepare-vscode2themoon-tree.py is missing")
        helper = _load_module("prepare_vscode2themoon_tree", script_path)

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            fake_vscode = tmp_path / "vscode"
            fake_vscode.mkdir()
            (fake_vscode / "package.json").write_text(
                json.dumps({"name": "code-oss-dev", "version": "1.143.17232"}) + "\n"
            )
            summary = helper.prepare_tree(fake_vscode, skip_patches=True)
            self.assertEqual(summary["syncedVersion"], "1.143.1-h1.2.012")
            pkg = json.loads((fake_vscode / "package.json").read_text())
            self.assertEqual(pkg["version"], "1.143.1-h1.2.012")
            self.assertEqual(
                (fake_vscode / "resources/linux/code.png").read_bytes(),
                (HAP_ROOT / "branding/code.png").read_bytes(),
            )

            fake_app = tmp_path / "app"
            fake_app.mkdir()
            helper.install_bundled_extensions(fake_app)

            ht_manifest = json.loads((fake_app / "extensions/harmony-tools/package.json").read_text())
            self.assertEqual(ht_manifest["name"], "harmony-tools")
            self.assertTrue((fake_app / "extensions/harmony-tools/tool-manager.js").is_file())

            ssh_manifest = json.loads((fake_app / "extensions/open-remote-ssh/package.json").read_text())
            self.assertEqual(ssh_manifest["publisher"], "jeanp413")
            self.assertEqual(ssh_manifest["version"], "0.6.2")
            props = ssh_manifest["contributes"]["configuration"]["properties"]
            self.assertEqual(props["remote.SSH.localServerDownload"]["default"], "auto")
            self.assertEqual(props["remote.SSH.slowDownloadThreshold"]["default"], 500)
            self.assertEqual(props["remote.SSH.serverDownloadMirror"]["default"], "")
            self.assertTrue((fake_app / "extensions/open-remote-ssh/lib/ssh2-cache.cjs").is_file())
            self.assertTrue((fake_app / "extensions/open-remote-ssh/lib/ssh2-download.cjs").is_file())
            self.assertEqual(props["remote.SSH.serverBinaryName"]["default"], "codium-server")
            self.assertEqual(props["remote.SSH.serverVersion"]["default"], "match")
            self.assertEqual(props["remote.SSH.serverValidation"]["default"], "strict")
            self.assertEqual(
                props["remote.SSH.serverDownloadUrlTemplate"]["default"],
                "https://github.com/VSCodium/vscodium/releases/download/1.143.17232/vscodium-reh-${os}-${arch}-1.143.17232.tar.gz",
            )
            askpass_sh = fake_app / "extensions/open-remote-ssh/lib/native/askpass.sh"
            self.assertTrue(askpass_sh.stat().st_mode & 0o111)

            zh_manifest = json.loads(
                (fake_app / "extensions/vscode-language-pack-zh-hans/package.json").read_text()
            )
            self.assertEqual(zh_manifest["publisher"], "MS-CEINTL")
            self.assertEqual(zh_manifest["name"], "vscode-language-pack-zh-hans")
            self.assertEqual(zh_manifest["version"], "1.148.0")
            git_translation = fake_app / "extensions/vscode-language-pack-zh-hans/translations/extensions/vscode.git.i18n.json"
            message = json.loads(git_translation.read_text())["contents"]["package"]["view.workbench.scm.missing.linux"]
            self.assertNotIn("git-scm.com/download/linux", message)
            for cmd in ("useHarmonybrewGit", "installGitWithBrew", "chooseGitExecutable"):
                self.assertIn(f"command:harmonyTools.{cmd}", message)
            main_translation = fake_app / "extensions/vscode-language-pack-zh-hans/translations/main.i18n.json"
            dialogs = json.loads(main_translation.read_text())["contents"]["vs/platform/dialogs/electron-browser/dialog"]
            about = dialogs["aboutDetailVSCode2theMoon"]
            self.assertEqual(re.findall(r"\{(\d+)\}", about), list("01234567"))
            self.assertEqual(about.splitlines()[-1], "操作系统：{7}")
            self.assertNotIn("Copilot", about)
            self.assertNotIn("ElectronBuildId", about)

    def test_missing_git_welcome_uses_harmony_tools(self):
        patch_text = (PATCH_ROOT / "0019-VSCode2theMoon-harmonyos-git-and-zero-v8-askpass.patch").read_text()
        self.assertIn("command:harmonyTools.installGitWithBrew", patch_text)
        self.assertIn("command:harmonyTools.useHarmonybrewGit", patch_text)
        self.assertIn("command:harmonyTools.chooseGitExecutable", patch_text)
        self.assertIn("command:workbench.action.reloadWindow", patch_text)

        if _has_app_root():
            nls = json.loads((APP_ROOT / "extensions/git/package.nls.json").read_text())
            message = nls["view.workbench.scm.missing.linux"]["message"]
            self.assertNotIn("Download Git for Linux", message)
            self.assertIn("command:harmonyTools.installGitWithBrew", message)
            self.assertIn("command:harmonyTools.useHarmonybrewGit", message)
            self.assertIn("command:harmonyTools.chooseGitExecutable", message)
            self.assertIn("command:workbench.action.reloadWindow", message)

    def test_source_control_git_setup_view_is_packaged(self):
        manifest = json.loads((REPO_ROOT / "third_party/harmony-tools/package.json").read_text())
        views = manifest["contributes"]["views"]["scm"]
        self.assertIn("harmonyTools.gitSetup", {view["id"] for view in views})
        source = (REPO_ROOT / "third_party/harmony-tools/tool-manager.js").read_text()
        self.assertIn("registerWebviewViewProvider", source)
        self.assertIn("getGitSetupHtml", source)
        self.assertIn("一键指向 Harmonybrew Git", source)
        self.assertIn("用 Harmonybrew 安装 Git", source)
        self.assertIn("选择本地 Git 可执行文件", source)
        self.assertEqual(next(v for v in views if v["id"] == "harmonyTools.gitSetup")["type"], "webview")

        if _has_app_root():
            packaged = json.loads((APP_ROOT / "extensions/harmony-tools/package.json").read_text())
            self.assertIn("harmonyTools.gitSetup", {view["id"] for view in packaged["contributes"]["views"]["scm"]})

    def test_harmony_tools_extension_is_packaged(self):
        src_manifest = json.loads((REPO_ROOT / "third_party/harmony-tools/package.json").read_text())
        commands = {entry["command"] for entry in src_manifest["contributes"]["commands"]}
        self.assertIn("harmonyTools.installGitWithBrew", commands)
        self.assertIn("harmonyTools.chooseGitExecutable", commands)
        self.assertIn("harmonyTools.useHarmonybrewGit", commands)
        self.assertIn("harmonyTools.useHarmonybrewCodex", commands)
        self.assertIn("harmonyTools.installCodexWithBrew", commands)
        self.assertIn("harmonyTools.chooseCodexExecutable", commands)

        if _has_app_root():
            manifest_path = APP_ROOT / "extensions/harmony-tools/package.json"
            self.assertTrue(manifest_path.is_file(), "harmony-tools extension is missing")
            manifest = json.loads(manifest_path.read_text())
            packaged_commands = {entry["command"] for entry in manifest["contributes"]["commands"]}
            self.assertEqual(commands, packaged_commands)

    def test_git_environment_is_not_globally_forced(self):
        patch_text = (PATCH_ROOT / "0016-VSCode2theMoon-harden-upgrade-cache-and-nls.patch").read_text()
        for forbidden in ("GIT_EXEC_PATH", "GIT_TEMPLATE_DIR", "GIT_SSL_CAINFO", "development-tools.org"):
            self.assertNotIn(forbidden, patch_text)
        if _has_vscode_root():
            main_source = (VSCODE_ROOT / "src/mainImpl.ts").read_text()
            for forbidden in ("GIT_EXEC_PATH", "GIT_TEMPLATE_DIR", "GIT_SSL_CAINFO", "development-tools.org"):
                self.assertNotIn(forbidden, main_source)

    def test_optional_development_tools_hnp_contains_arm64_git_and_ssh(self):
        hnp_path = HAP_ROOT / "hnp/arm64-v8a/development-tools.hnp"
        if not hnp_path.is_file():
            self.skipTest("Optional development-tools.hnp is not generated in a clean checkout")
        with zipfile.ZipFile(hnp_path) as package:
            for binary in ("git", "ssh"):
                entry = f"development-tools/bin/{binary}"
                self.assertIn(entry, package.namelist())
                header = package.read(entry)[:20]
                self.assertEqual(header[:4], b"\x7fELF")
                self.assertEqual(int.from_bytes(header[18:20], "little"), 183)

    def test_remote_ssh_extension_is_packaged(self):
        if not _has_app_root():
            self.skipTest("resources/app is generated during build")
        manifest_path = APP_ROOT / "extensions/open-remote-ssh/package.json"
        self.assertTrue(manifest_path.is_file(), "open-remote-ssh is not packaged")
        manifest = json.loads(manifest_path.read_text())
        self.assertEqual(manifest["publisher"], "jeanp413")
        self.assertEqual(manifest["name"], "open-remote-ssh")
        self.assertEqual(manifest["version"], "0.6.2")

    def test_reject_code_oss_commit_before_installing_remote_ssh(self):
        helper = _load_module("prepare_tree", REPO_ROOT / "scripts/prepare-vscode2themoon-tree.py")
        with tempfile.TemporaryDirectory() as tmp:
            app = Path(tmp)
            (app / "product.json").write_text(json.dumps({"commit": "e646868227c3e3a9e3f24277c8c7220be42c0be7"}))
            with self.assertRaisesRegex(SystemExit, "Remote-SSH requires VSCodium build"):
                helper.install_bundled_extensions(app)
            self.assertFalse((app / "extensions").exists())

    def test_remote_ssh_uses_matching_vscodium_server(self):
        if not _has_app_root():
            self.skipTest("resources/app is generated during build")
        manifest_path = APP_ROOT / "extensions/open-remote-ssh/package.json"
        manifest = json.loads(manifest_path.read_text())
        properties = manifest["contributes"]["configuration"]["properties"]
        product = json.loads((APP_ROOT / "product.json").read_text())
        self.assertEqual(product["commit"], "c072cf642cbbadabefa22f39c58cc902a8b7427f")
        self.assertEqual(product["serverApplicationName"], "codium-server")
        self.assertEqual(properties["remote.SSH.serverBinaryName"]["default"], product["serverApplicationName"])
        self.assertEqual(properties["remote.SSH.serverVersion"]["default"], "match")
        self.assertEqual(properties["remote.SSH.serverValidation"]["default"], "strict")
        self.assertEqual(
            properties["remote.SSH.serverDownloadUrlTemplate"]["default"],
            "https://github.com/VSCodium/vscodium/releases/download/1.143.17232/vscodium-reh-${os}-${arch}-1.143.17232.tar.gz",
        )

    def test_openssh_hnp_uses_native_packaging_format(self):
        with zipfile.ZipFile(HAP_ROOT / "hnp/arm64-v8a/openssh.hnp") as package:
            for info in package.infolist():
                self.assertEqual(info.create_system, 0, "HNP was not created with hnpcli-compatible FAT entries")

    def test_new_hnps_have_no_symlink_entries(self):
        for name in ("openssh.hnp", "development-tools.hnp"):
            hnp_path = HAP_ROOT / "hnp/arm64-v8a" / name
            if name == "development-tools.hnp" and not hnp_path.is_file():
                continue
            with zipfile.ZipFile(hnp_path) as package:
                for info in package.infolist():
                    mode = info.external_attr >> 16
                    self.assertFalse(stat.S_ISLNK(mode), f"{name} contains symlink {info.filename}")

    def test_new_hnps_use_container_signing(self):
        script_path = REPO_ROOT / "scripts/hnp-postprocess.py"
        self.assertTrue(script_path.is_file(), "scripts/hnp-postprocess.py is missing")
        script = script_path.read_text()
        self.assertNotIn('zout.open(info, "w")', script)

        module = _load_module("hnp_postprocess", script_path)

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            src_hap = tmp_path / "src.hap"
            dst_hap = tmp_path / "dst.hap"
            hnp_dir = tmp_path / "hnps"
            hnp_dir.mkdir()
            for name in ("electron.hnp", "rg.hnp", "unzip.hnp", "openssh.hnp"):
                (hnp_dir / name).write_bytes(b"PK\x05\x06" + b"\x00" * 18)

            module_json = {
                "module": {
                    "name": "electron",
                    "hnpPackages": [
                        {"package": "electron.hnp", "type": "private"},
                        {"package": "rg.hnp", "type": "private"},
                        {"package": "unzip.hnp", "type": "private"},
                        {"package": "openssh.hnp", "type": "private"},
                    ],
                }
            }
            with zipfile.ZipFile(src_hap, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                zf.writestr("module.json", json.dumps(module_json))
                zf.writestr("resources/resfile/resources/app/out/main.js", b"console.log(1);")
                zf.writestr("resources/resfile/resources/app/out/main.js.map", b"{}")

            summary = module.postprocess_hap(
                src_hap, dst_hap, hnp_dir=hnp_dir, strip_sourcemaps=True
            )
            self.assertEqual(summary["dataDescriptorEntries"], 0)
            self.assertEqual(summary["nonFatEntries"], 0)
            self.assertEqual(summary["compressedEntries"], 0)
            self.assertEqual(summary["symlinkEntries"], 0)
            self.assertEqual(summary["strippedSourceMaps"], 1)

            with zipfile.ZipFile(dst_hap, "r") as zf:
                names = set(zf.namelist())
                self.assertNotIn("resources/resfile/resources/app/out/main.js.map", names)
                for name in ("electron.hnp", "rg.hnp", "unzip.hnp", "openssh.hnp"):
                    self.assertIn(f"hnp/arm64-v8a/{name}", names)
                for info in zf.infolist():
                    self.assertEqual(info.compress_type, zipfile.ZIP_STORED)
                    self.assertEqual(info.create_system, 0)
                    self.assertEqual(info.flag_bits & 0x08, 0)
                packaged_module = json.loads(zf.read("module.json"))
                flags = {
                    pkg["package"]: pkg.get("independentSign", False)
                    for pkg in packaged_module["module"]["hnpPackages"]
                }
                self.assertEqual(
                    flags,
                    {
                        "electron.hnp": True,
                        "rg.hnp": True,
                        "unzip.hnp": False,
                        "openssh.hnp": False,
                    },
                )

    def test_version_tracks_vscode_and_harmonyos_releases(self):
        app_config = (HAP_ROOT / "AppScope/app.json5").read_text()
        self.assertIn('"versionName": "1.143.1-h1.2.012"', app_config)
        self.assertIn('"versionCode": 1000033', app_config)
        if _has_app_root():
            package = json.loads((APP_ROOT / "package.json").read_text())
            self.assertEqual(package["version"], "1.143.1-h1.2.012")
            product = json.loads((APP_ROOT / "product.json").read_text())
            self.assertEqual(product["version"], "1.143.1-h1.2.012")
            for rel, expected in product["checksums"].items():
                actual = (
                    base64.b64encode(hashlib.sha256((APP_ROOT / "out" / rel).read_bytes()).digest())
                    .decode()
                    .rstrip("=")
                )
                self.assertEqual(actual, expected, f"Stale product.json checksum for {rel}")

    def test_modern_workbench_defaults_and_resources(self):
        if _has_vscode_root():
            browser = VSCODE_ROOT / "src/vs/workbench/browser/workbench.contribution.ts"
            self.assertRegex(browser.read_text(), r"\[LayoutSettings.MODERN_UI\]:\s*\{[^}]*'default': true")
        if _has_app_root():
            icons = APP_ROOT / "extensions/theme-modern-icons"
            info = json.loads((icons / "package.json").read_text())["contributes"]["iconThemes"][0]
            self.assertEqual(info["id"], "vscode-modern-icons")
            self.assertTrue((icons / info["path"]).is_file())
            js = (APP_ROOT / "out/vs/workbench/workbench.desktop.main.js").read_text()
            for marker in ("workbench.experimental.modernUI", "vscode.vscode-modern-icons-vscode-modern-icons", "Dark 2026"):
                self.assertIn(marker, js, marker)
            self.assertTrue((APP_ROOT / "out/mainImpl.js").is_file())
            for resource in ("vscode-oniguruma/release/onig.wasm", "@xterm/xterm/lib/xterm.js",
                             "@vscode/tree-sitter-wasm/wasm/tree-sitter.wasm"):
                self.assertTrue((APP_ROOT / "node_modules" / resource).is_file(), resource)

    def test_minify_concurrency_is_bounded(self):
        patch_text = (PATCH_ROOT / "0020-VSCode2theMoon-bounded-minify-and-local-vsix.patch").read_text()
        self.assertIn("mapWithConcurrency", patch_text)
        self.assertIn("VSCODE_MINIFY_CONCURRENCY", patch_text)
        if _has_vscode_root():
            optimize = (VSCODE_ROOT / "build/next/index.ts").read_text()
            self.assertIn("mapWithConcurrency", optimize)
            self.assertIn("VSCODE_MINIFY_CONCURRENCY", optimize)

    def test_upgrade_cache_is_versioned(self):
        patch_text = (PATCH_ROOT / "0016-VSCode2theMoon-harden-upgrade-cache-and-nls.patch").read_text()
        self.assertIn("pkg as unknown as", patch_text)
        self.assertIn("CachedData", patch_text)
        self.assertIn("commit: nlsCommitKey", patch_text)
        self.assertIn("cleanupStaleCachesOnUpgradeSync", patch_text)
        self.assertIn("upgrade-diag.log", patch_text)

        ability_stage = (HAP_ROOT / "web_engine/src/main/ets/application/WebAbilityStage.ets").read_text()
        self.assertIn("UpgradeCleanup.prepareForLaunch", ability_stage)
        upgrade_ets = (HAP_ROOT / "web_engine/src/main/ets/utils/UpgradeCleanup.ets").read_text()
        self.assertIn("arkts-boot.log", upgrade_ets)
        self.assertIn("clearDirectoryContents(cacheDir", upgrade_ets)

        if _has_vscode_root():
            main_source = (VSCODE_ROOT / "src/mainImpl.ts").read_text()
            call_index = main_source.index("cleanupStaleCachesOnUpgradeSync(userDataPath")
            for constant in ("UPGRADE_VERSION_MARKER", "UPGRADE_DIAG_LOG", "REGENERABLE_CACHE_DIRS"):
                self.assertLess(main_source.index(f"const {constant} ="), call_index, constant)

    def test_arkts_new_window_is_synchronous_bounded_and_diagnostic(self):
        adapter_path = HAP_ROOT / "web_engine/src/main/ets/adapter/AppWindowAdapter.ets"
        adapter = adapter_path.read_text()
        create_section = adapter.split("  createWindow(param: NewWindowParam)", 1)[1].split("  closeWindow(id: number)", 1)[0]

        self.assertIn("proxy.isUIAbility()", create_section)
        self.assertIn("mainWindowCount >= 3", create_section)
        self.assertIn("this.ctxAdapter.getActiveContext()", create_section)
        self.assertIn("LaunchHelper.LaunchWithOptions(activeContext, want, options)", create_section)
        self.assertIn("Math.max(400, Math.round(", create_section)
        self.assertIn("Math.max(300, Math.round(", create_section)
        self.assertIn("Number.isFinite(left)", create_section)
        self.assertIn("Number.isFinite(top)", create_section)
        self.assertIn("WindowDiagLog.append", create_section)
        for forbidden in (
            "createPixelMap",
            "processMode",
            "startupVisibility",
            "startWindowIcon",
            "startWindowBackgroundColor",
        ):
            self.assertNotIn(forbidden, create_section)

        logger_path = HAP_ROOT / "web_engine/src/main/ets/utils/WindowDiagLog.ets"
        self.assertTrue(logger_path.is_file(), "Shared window diagnostic logger is missing")
        logger = logger_path.read_text()
        self.assertIn("window-diag.log", logger)
        self.assertIn("fs.OpenMode.APPEND", logger)
        self.assertIn("fs.writeSync", logger)

        for profile_rel in ("electron/build-profile.json5", "web_engine/build-profile.json5"):
            profile_text = (HAP_ROOT / profile_rel).read_text()
            self.assertNotIn('"enable": true', profile_text, f"Obfuscation breaks NAPI bindings in {profile_rel}")

        launch_helper = (HAP_ROOT / "web_engine/src/main/ets/utils/LaunchHelper.ets").read_text()
        self.assertIn("WindowDiagLog.append", launch_helper)
        self.assertIn("startAbility success", launch_helper)
        self.assertIn("startAbility failed", launch_helper)
        self.assertIn("error.code", launch_helper)

    def test_entry_pages_use_multi_window_shared_storage(self):
        for relative_path in (
            "electron/src/main/ets/pages/NodeHandleWindow.ets",
            "electron/src/main/ets/pages/Index.ets",
        ):
            page = (HAP_ROOT / relative_path).read_text()
            self.assertIn("@Entry({ useSharedStorage: true })", page)
            self.assertNotIn("LocalStorage.getShared()", page)
            self.assertNotIn("@Entry(storage)", page)

    def test_browser_process_starts_only_once_across_node_windows(self):
        component = (HAP_ROOT / "web_engine/src/main/ets/components/WebNodeHandleWindow.ets").read_text()
        guard = "if (!WebNodeHandleWindow.browserStarted)"
        self.assertIn("private static browserStarted: boolean = false", component)
        self.assertIn(guard, component)
        self.assertIn("WebNodeHandleWindow.browserStarted = true", component)
        self.assertIn("this.nativeContext.runBrowser(vec_args)", component)
        for registration in (
            "this.nodeHandleManager.addNodeContent(this.xComponentId, this.nodeContent)",
            "this.nativeContext.OnContentLoaded(this.abilityId, this.originWindowId, this.xComponentId, this.nodeContent)",
            "this.contextAdapter.setActiveWindow(this.xComponentId)",
        ):
            self.assertLess(component.index(registration), component.index(guard), registration)

        self.assertIn("this.nativeContext.OnContentUnloaded(this.abilityId, this.originWindowId, this.xComponentId)", component)
        self.assertIn("this.nodeHandleManager.removeNodeContent(this.xComponentId)", component)

    def test_electron_40_runtime_matches_private_hnp(self):
        module = (HAP_ROOT / "electron/src/main/module.json5").read_text()
        args = (HAP_ROOT / "web_engine/src/main/ets/utils/CmdArgsHelper.ets").read_text()
        self.assertNotIn('"--inspect"', args)
        self.assertIn("--extensions-dir=/data/storage/el2/base/files/extensions/", args)
        self.assertIn("--user-data-dir=/data/storage/el2/base/files/", args)
        self.assertIn("--electron-exec-path-ohos=", args)
        self.assertIn("electron_exec_path_ohos", args)
        lib = HAP_ROOT / "electron/libs/arm64-v8a"
        res = HAP_ROOT / "web_engine/src/main/resources/resfile"
        for binary in (lib / "libelectron.so", lib / "libadapter.so", lib / "libffmpeg.so", res / "electron"):
            with binary.open("rb") as stream:
                header = stream.read(20)
            self.assertEqual(header[:4], b"\x7fELF")
            self.assertEqual(int.from_bytes(header[18:20], "little"), 183)
        with zipfile.ZipFile(HAP_ROOT / "hnp/arm64-v8a/electron.hnp") as hnp:
            config = json.loads(hnp.read("electron40/hnp.json"))
            self.assertEqual(config["name"], "electron")
            executable = "/data/app/electron.org/electron_" + config["version"] + "/bin/electron/electron"
            self.assertRegex(module, r'"electron_exec_path_ohos",\s*"value":\s*"' + re.escape(executable) + '"')
            for file in ("electron", "resources.pak", "icudtl.dat", "snapshot_blob.bin",
                         "v8_context_snapshot.bin", "chrome_100_percent.pak", "chrome_200_percent.pak",
                         "locales/en-US.pak", "locales/zh-CN.pak"):
                self.assertEqual(hnp.read("electron40/bin/electron/" + file), (res / file).read_bytes(), file)

    def test_arkts_window_lifecycle_tracks_active_window_and_cleans_up(self):
        ability = (HAP_ROOT / "web_engine/src/main/ets/ability/WebAbility.ets").read_text()
        self.assertIn("window.WindowEventType.WINDOW_ACTIVE", ability)
        self.assertIn("window.WindowEventType.WINDOW_SHOWN", ability)
        self.assertIn("this.contextAdapter?.setActiveWindow(this.xcomponentId)", ability)
        self.assertIn("this.abilityManager?.removeProxy(this.xcomponentId)", ability)
        self.assertIn("this.nativeContext.OnWindowClosed(this.abilityId, this.originWindowId)", ability)
        self.assertIn("WindowDiagLog.append", ability)
        self.assertIn("this.nativeContext.OnWindowEvent(this.xcomponentId, WebAbility.WINDOW_CLOSE)", ability)

        stage = (HAP_ROOT / "web_engine/src/main/ets/application/WebAbilityStage.ets").read_text()
        self.assertIn("want.parameters?.instanceKey", stage)
        self.assertIn("WindowDiagLog.append", stage)
        self.assertIn("onAcceptWant", stage)

    def test_ohos_patch_limits_new_windows_and_keeps_them_visible(self):
        patch_path = PATCH_ROOT / "0021-VSCode2theMoon-enable-multi-window-with-limit.patch"
        self.assertTrue(patch_path.is_file(), "VS Code multi-window patch 0021 is missing")
        patch_text = patch_path.read_text()
        self.assertIn("src/vs/platform/windows/electron-main/windowsMainService.ts", patch_text)
        self.assertIn("src/vs/platform/windows/electron-main/windows.ts", patch_text)
        self.assertIn("const MAX_OHOS_WINDOWS = 3", patch_text)
        limit_check = "isOhos && this.getWindowCount() >= MAX_OHOS_WINDOWS"
        self.assertIn(limit_check, patch_text)
        self.assertLess(
            patch_text.index(limit_check),
            patch_text.index("const state = this.windowsStateHandler.getNewWindowState(configuration)"),
        )
        if _has_vscode_root():
            main_source = (VSCODE_ROOT / "src/vs/platform/windows/electron-main/windowsMainService.ts").read_text()
            self.assertLess(main_source.index(limit_check), main_source.index("this.instantiationService.createInstance(CodeWindow"))
        self.assertIn("this.dialogMainService.showMessageBox", patch_text)
        self.assertIn("up to 3 windows", patch_text)
        self.assertIn("activeWindow.focus()", patch_text)
        self.assertIn("return activeWindow", patch_text)
        self.assertIn("options.show = true", patch_text)
        self.assertIn("options.x = windowState.x + 32", patch_text)
        self.assertIn("options.y = windowState.y + 32", patch_text)

        restore_patch = (PATCH_ROOT / "0010-OHCodium-restore-a-single-window-on-OpenHarmony.patch").read_text()
        self.assertIn("restoreWindows = 'one'", restore_patch)

    def test_openharmony_pack_excludes_sourcemaps_and_includes_window_icon(self):
        patch_text = (PATCH_ROOT / "0003-OHCodium-add-OpenHarmony-app-only-build-target.patch").read_text()
        self.assertIn("!**/*.{js,css}.map", patch_text)
        self.assertIn("platform === 'openharmony'", patch_text)
        self.assertIn("resources/linux/code.png", patch_text)
        if _has_vscode_root():
            gulpfile = (VSCODE_ROOT / "build/gulpfile.vscode.ts").read_text()
            self.assertIn("!**/*.{js,css}.map", gulpfile)
            self.assertIn("platform === 'openharmony'", gulpfile)
            self.assertIn("resources/linux/code.png", gulpfile)

    def test_welcome_does_not_block_startup(self):
        patch_text = (PATCH_ROOT / "0017-VSCode2theMoon-unblock-welcome-announcements.patch").read_text()
        self.assertIn("default: false", patch_text)
        self.assertIn("AbortController", patch_text)
        if _has_vscode_root():
            base = VSCODE_ROOT / "src/vs/workbench/contrib/welcomeGettingStarted/browser"
            contribution = (base / "gettingStarted.contribution.ts").read_text()
            self.assertIn("'default': 'welcomePage'", contribution)
            self.assertIn("'workbench.welcomePage.extraAnnouncements'", contribution)
            extra_section = contribution.split("'workbench.welcomePage.extraAnnouncements'")[1].split("},")[0]
            self.assertIn("default: false", extra_section)
            getting_started = (base / "gettingStarted.ts").read_text()
            self.assertNotIn("await this.buildAnnouncementList()", getting_started)
            self.assertIn("AbortController", getting_started)

    def test_github_sign_in_is_available(self):
        patch_text = (PATCH_ROOT / "0018-VSCode2theMoon-add-github-accounts-signin.patch").read_text()
        self.assertIn("MenuId.AccountsContext", patch_text)
        self.assertIn("workbench.action.signInWithGitHub", patch_text)
        self.assertIn("vscode2themoon.githubSignedIn", patch_text)
        self.assertIn("['repo', 'workflow', 'user:email', 'read:user']", patch_text)
        self.assertIn("updateAllowedExtensions", patch_text)
        self.assertIn("vscode.github", patch_text)
        self.assertIn("registerAction2(SignInWithGitHubAction)", patch_text)
        self.assertIn("_registerGitHubAuthStatusTracking", patch_text)

        src_manifest = json.loads((REPO_ROOT / "third_party/harmony-tools/package.json").read_text())
        commands = {entry["command"] for entry in src_manifest["contributes"]["commands"]}
        self.assertIn("harmonyTools.signInWithGitHub", commands)
        source = (REPO_ROOT / "third_party/harmony-tools/tool-manager.js").read_text()
        self.assertIn("authentication.getSession", source)
        self.assertIn("createIfNone", source)
        self.assertIn("['repo', 'workflow', 'user:email', 'read:user']", source)
        git_setup_html = source.split("function getGitSetupHtml")[1]
        self.assertNotIn("Sign in to GitHub", git_setup_html)

        if _has_vscode_root():
            auth_dir = VSCODE_ROOT / "src/vs/workbench/contrib/authentication/browser"
            action_source = (auth_dir / "actions/signInWithGitHubAction.ts").read_text()
            self.assertIn("['repo', 'workflow', 'user:email', 'read:user']", action_source)
            self.assertIn("updateAllowedExtensions", action_source)
        if _has_app_root():
            nls = json.loads((APP_ROOT / "extensions/git/package.nls.json").read_text())
            self.assertNotIn("command:harmonyTools.signInWithGitHub", nls["view.workbench.scm.missing.linux"]["message"])

    def test_git_askpass_avoids_v8_coderange_crash_on_openharmony(self):
        patch_text = (PATCH_ROOT / "0019-VSCode2theMoon-harmonyos-git-and-zero-v8-askpass.patch").read_text()
        self.assertIn("VSCODE_GIT_ASKPASS_IPC_DIR", patch_text)
        self.assertIn("setupFileIpc", patch_text)
        self.assertIn("--jitless", patch_text)
        self.assertIn("VSCODE_GIT_ASKPASS_NODE_ARGS", patch_text)

        if _has_vscode_root():
            git_src = VSCODE_ROOT / "extensions/git/src"
            askpass_ts = (git_src / "askpass.ts").read_text()
            self.assertIn("VSCODE_GIT_ASKPASS_IPC_DIR", askpass_ts)
            for name in ("askpass.sh", "ssh-askpass.sh"):
                script = (git_src / name).read_text()
                self.assertIn("VSCODE_GIT_ASKPASS_IPC_DIR", script)
                self.assertIn("VSCODE_GIT_ASKPASS_NODE_ARGS", script)
        if _has_app_root():
            for name in ("askpass.sh", "ssh-askpass.sh"):
                packaged = APP_ROOT / "extensions/git/dist" / name
                self.assertTrue(packaged.is_file(), f"Missing packaged {name}")
                self.assertIn("VSCODE_GIT_ASKPASS_IPC_DIR", packaged.read_text())
                self.assertTrue(packaged.stat().st_mode & 0o111, f"{name} is not executable")

    def test_transparent_icon_source_has_alpha(self):
        from PIL import Image

        source = HAP_ROOT / "branding/vscode2themoon-icon-transparent.png"
        self.assertTrue(source.is_file(), "Transparent icon source is missing")
        with Image.open(source) as image:
            self.assertEqual(image.mode, "RGBA")
            self.assertEqual(image.getchannel("A").getextrema()[0], 0)

    def test_custom_icon_is_used(self):
        from PIL import Image

        source = HAP_ROOT / "branding/vscode2themoon-icon.png"
        self.assertTrue(source.is_file(), "Custom icon source is missing")
        code_png = (HAP_ROOT / "branding/code.png").read_bytes()
        self.assertEqual(code_png[:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual(int.from_bytes(code_png[16:20], "big"), 256)

        for name in ("app_icon.png", "startIcon.png", "product_logo_32.png", "ohcodium_icon_foreground.png"):
            path = HAP_ROOT / "AppScope/resources/base/media" / name
            data = path.read_bytes()
            self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n")
            self.assertEqual(int.from_bytes(data[16:20], "big"), 1024)
            self.assertEqual(int.from_bytes(data[20:24], "big"), 1024)
            with Image.open(path) as img:
                self.assertEqual(img.mode, "RGBA")
                self.assertEqual(img.getpixel((0, 0))[3], 0)

        icon_patch = (PATCH_ROOT / "0012-OHCodium-brand-workbench-icons.patch").read_text()
        added_svg_lines = "\n".join(
            line for line in icon_patch.splitlines() if line.startswith("+") and not line.startswith("+++")
        )
        self.assertNotIn("<image", added_svg_lines)
        self.assertIn('viewBox="16 25 224 224"', added_svg_lines)
        self.assertIn("src/vs/sessions/browser/media/vscode-icon.svg", icon_patch)

        if _has_vscode_root():
            for svg_path in (
                VSCODE_ROOT / "src/vs/workbench/browser/media/code-icon.svg",
                VSCODE_ROOT / "src/vs/sessions/browser/media/vscode-icon.svg",
            ):
                content = svg_path.read_text()
                self.assertNotIn("<image", content, f"{svg_path} should be pure vector SVG")
                self.assertIn('viewBox="16 25 224 224"', content)
            self.assertEqual((VSCODE_ROOT / "resources/linux/code.png").read_bytes(), code_png)

        if _has_app_root():
            for svg_path in (
                APP_ROOT / "out/media/code-icon.svg",
                APP_ROOT / "out/media/vscode-icon.svg",
            ):
                content = svg_path.read_text()
                self.assertNotIn("<image", content, f"{svg_path} should be pure vector SVG")
                self.assertIn('viewBox="16 25 224 224"', content)
                self.assertIn("<circle", content)
                self.assertIn("<path", content)
            for variant in ("dark", "light", "hcDark", "hcLight"):
                content = (APP_ROOT / f"out/media/letterpress-{variant}.svg").read_text()
                self.assertNotIn("<image", content)
                self.assertIn('viewBox="16 25 224 224"', content)
                self.assertIn("<circle", content)
            self.assertEqual((APP_ROOT / "resources/linux/code.png").read_bytes(), code_png)

    def test_modified_ts_sources_are_strictly_ascii(self):
        if not _has_vscode_root():
            self.skipTest("External VSCodium source tree is not checked out")
        files = [
            VSCODE_ROOT / "src/mainImpl.ts",
            VSCODE_ROOT / "src/vs/workbench/contrib/welcomeGettingStarted/browser/gettingStarted.contribution.ts",
            VSCODE_ROOT / "src/vs/workbench/contrib/welcomeGettingStarted/browser/gettingStarted.ts",
            VSCODE_ROOT / "src/vs/workbench/contrib/authentication/browser/actions/signInWithGitHubAction.ts",
            VSCODE_ROOT / "src/vs/workbench/contrib/authentication/browser/authentication.contribution.ts",
            VSCODE_ROOT / "extensions/git/src/askpass.ts",
            VSCODE_ROOT / "build/gulpfile.vscode.ts",
            VSCODE_ROOT / "src/vs/platform/windows/electron-main/windowsMainService.ts",
            VSCODE_ROOT / "src/vs/platform/windows/electron-main/windows.ts",
        ]
        for file_path in files:
            data = file_path.read_bytes()
            non_ascii = [b for b in data if b > 0x7F]
            self.assertEqual(non_ascii, [], f"{file_path} contains non-ASCII bytes")

    def test_formal_product_identity_is_vscode2themoon(self):
        app_config = (HAP_ROOT / "AppScope/app.json5").read_text()
        self.assertIn('"bundleName": "com.xinkun.vscode2themoon"', app_config)
        self.assertIn('"vendor": "VSCode2theMoon"', app_config)
        patch_0015 = (PATCH_ROOT / "0015-OHCodium-brand-product-identity.patch").read_text()
        self.assertIn('"nameShort": "VSCode2theMoon"', patch_0015)
        self.assertIn('"dataFolderName": ".vscode2themoon"', patch_0015)
        self.assertIn('"urlProtocol": "vscode2themoon"', patch_0015)
        if _has_app_root():
            product = json.loads((APP_ROOT / "product.json").read_text())
            self.assertEqual(product["nameShort"], "VSCode2theMoon")
            self.assertEqual(product["dataFolderName"], ".vscode2themoon")
            self.assertEqual(product["urlProtocol"], "vscode2themoon")

    def test_github_browser_authentication_is_preserved(self):
        module_text = (HAP_ROOT / "electron/src/main/module.json5").read_text()
        self.assertIn('"scheme": "vscode2themoon"', module_text)
        if _has_app_root():
            manifest_path = APP_ROOT / "extensions/github-authentication/package.json"
            self.assertTrue(manifest_path.is_file(), "GitHub authentication extension is missing")
            product = json.loads((APP_ROOT / "product.json").read_text())
            self.assertEqual(product["urlProtocol"], "vscode2themoon")

    def test_codex_cli_fallback_helper_is_packaged(self):
        source = (REPO_ROOT / "third_party/harmony-tools/tool-manager.js").read_text()
        self.assertIn("openai.chatgpt", source)
        self.assertIn("cliExecutable", source)
        self.assertIn("startCodexFailureMonitor", source)
        self.assertIn("promptCodexCliFallback", source)
        self.assertIn("harmonybrewCodexPath", source)
        self.assertIn("一键指向 Harmonybrew Codex", source)
        if _has_app_root():
            packaged = (APP_ROOT / "extensions/harmony-tools/tool-manager.js").read_text()
            self.assertEqual(packaged, source)

    def test_zh_hans_language_pack_is_bundled_and_default(self):
        vsix_path = REPO_ROOT / "third_party/vsix/MS-CEINTL.vscode-language-pack-zh-hans-1.148.0.vsix"
        self.assertTrue(vsix_path.is_file(), "Simplified Chinese language pack VSIX is not vendored")
        with zipfile.ZipFile(vsix_path) as package:
            names = package.namelist()
            self.assertIn("extension/package.json", names)
            self.assertIn("extension/translations/main.i18n.json", names)

        patch_text = (PATCH_ROOT / "0022-VSCode2theMoon-default-zh-cn-locale.patch").read_text()
        self.assertIn("ensureBuiltinLanguagePacksSync", patch_text)
        self.assertIn("vscode-language-pack-zh-hans", patch_text)
        self.assertIn("return isOhos ? 'zh-cn' : undefined;", patch_text)

        if _has_vscode_root():
            main_source = (VSCODE_ROOT / "src/mainImpl.ts").read_text()
            self.assertIn("ensureBuiltinLanguagePacksSync(userDataPath)", main_source)
            self.assertIn("return isOhos ? 'zh-cn' : undefined;", main_source)

        if _has_app_root():
            zh_dir = APP_ROOT / "extensions/vscode-language-pack-zh-hans"
            self.assertTrue((zh_dir / "package.json").is_file(), "Built-in zh-cn pack missing in APP_ROOT")
            self.assertTrue((zh_dir / "translations/main.i18n.json").is_file())
            manifest = json.loads((zh_dir / "package.json").read_text())
            self.assertEqual(manifest["version"], "1.148.0")

    def test_remote_ssh_license_is_vendored(self):
        vsix_path = REPO_ROOT / "third_party/vsix/jeanp413.open-remote-ssh-0.6.2.vsix"
        self.assertTrue(vsix_path.is_file(), "Remote SSH VSIX is not vendored")
        with zipfile.ZipFile(vsix_path) as package:
            names = package.namelist()
            self.assertIn("extension/package.json", names)
            self.assertTrue(any(name.lower().startswith("extension/license") for name in names))


if __name__ == "__main__":
    unittest.main()
