# Electron 37 稳定版回退

实机验证版本为 1.143.1-h1.1.000，versionCode 1000020，标签 v1.143.1-h1.1.000 指向 b8bd109。保留 Downloads/VSCode2theMoon-1.143.1-h1.1.000.hap，未签名包的 SHA-256 为 1e7198333b202db74038ad8a6e3d5eb3c3de389446edb43c1d442930f62b06db。签名后的文件校验值会变化。

## 直接回退

优先使用保留的 HAP，沿用原签名。若设备拒绝降版本，先备份设备上未同步的设置、密钥和工作区，再决定是否卸载。切换 Git 版本不会更改设备数据。

## 用同一套工具重建

- Ubuntu x86_64，JDK 17，构建主机 Node.js 22.22.1，Command Line Tools 6.0.1.251，SDK 6.0.1.112 API 21，Hvigor 6.21.1，ohpm 6.0.1。旧应用最低 API 17，目标 API 20。
- Electron 37.2.0 内嵌 Node 22.17.0，Chromium 138.0.7204.45。Git LFS 保存了配套 ARM64 库、原生插件、resfile 和四个 HNP。保留 .git/lfs/objects，勿执行 git lfs prune。无需下载或编译 Chromium。
- 工作台使用 VSCodium 1.143.17232 和 Code OSS 1.143.1。工具获取、上游提交、依赖锁文件和打包命令以该标签的 README 第 4 至 10 节为准。

先提交或备份升级分支的改动。以下命令在仓库根执行。切换后可用 `git show upgrade/electron-40:docs/electron37-build.md` 查看本说明。

```bash
source ~/mkcode-build-env.sh
git status --short
git switch -c restore/electron-37 v1.143.1-h1.1.000
git lfs checkout
git lfs fsck --objects HEAD
export REPO_ROOT="$OHCODIUM_ROOT"
export BUILD_ROOT="$OHCODIUM_BUILD_ROOT"
export VSCODIUM_ROOT="$OHCODIUM_BUILD_ROOT/vscodium-1.143.17232"
export VSCODE_SOURCE="$VSCODIUM_ROOT/vscode"
export VSCODIUM_OUTPUT="$VSCODIUM_ROOT/VSCode-openharmony-arm64"
export RELEASE_VERSION=1.143.17232
export BUILD_SOURCEVERSION=c072cf642cbbadabefa22f39c58cc902a8b7427f
export CODIUM_DEB="$VSCODIUM_ROOT/codium_1.143.17232_amd64.deb"
```

若已保留同版本、同补丁的外部源码，执行下列命令同步版本和图标后，从旧版 README 第 8 节重新构建。若补丁不同或外部目录缺失，从第 6 节准备干净目录。不得在已打过补丁的源码上重复执行第 7 节。

```bash
python3 scripts/prepare-vscode2themoon-tree.py prepare --skip-patches --vscode-dir "$VSCODE_SOURCE"
```

注意 Git 不管理 resources/app、oh_modules 和构建缓存。按第 9 节同步应用并安装扩展，确认 package.json 和 product.json 版本均为 1.143.1-h1.1.000。在 ohos_hap 运行 ohpm install 和 hvigorw clean，按第 10 节构建 debug 包并进行 HNP 后处理。输出使用新文件名，勿覆盖已验证的旧 HAP。
