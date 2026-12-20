# VSCode2theMoon for OpenHarmony / HarmonyOS PC

**VSCode2theMoon**（包名 `com.xinkun.vscode2themoon`）是基于 **MKCode / OHCodium** 与 **VSCodium** 的 HarmonyOS / OpenHarmony PC 代码编辑器移植。本仓库采用“HAP 外壳 + 原子补丁 + 辅助脚本 + 内置扩展源”的方式组织：克隆仓库并拉取 Git LFS 运行时资源后，任何人都可以按本文步骤在一台 x86_64 Linux 主机上完整复现编译与 HAP 打包。

> 当前开发基线为 VSCodium `1.143.17232`（Code OSS `1.143.1`），对应发行版本 `1.143.1-h1.2.012`（`versionCode: 1000033`）。补丁按该版本制作，不保证可直接用于其他版本。

默认启用新版工作台圆角布局（`workbench.experimental.modernUI`）和 `vscode-modern-icons` 文件图标，保留显式设置。新版内置 Dark 2026、Light 2026 主题。本分支采用 [CPF-Electron 40 正式发行包](https://gitcode.com/CPF-Electron/Electron/releases/tag/v40.0.1)，沿用同一版本的 VSCodium Server。旧版实机验证记录与回退说明见 [Electron 37 稳定版](docs/electron37-build.md)。

## v1.143.1-h1.2.012 发布说明

“帮助 → 关于”已通过鸿蒙 PC 实机验证。补丁 0033 将中英文显示和复制内容统一为八个字段，修复了操作系统信息错位及部分字段显示 `undefined` 的问题。缺失的运行时版本以 `—` 显示。

### 已知问题与后续计划

- [ ] **恢复智能体窗口中的提供程序。** 实机确认将 `chat.disableAIFeatures` 设为 `false`、`chat.agent.enabled` 设为 `true` 后，可从命令面板运行“打开智能体窗口”（`workbench.action.openAgentsWindow`），但智能体列表为空。当前 VSCodium 基线移除了内置 Codex 和 Claude 提供程序的注册逻辑。
- 后续优先验证 Codex 与 Harmonybrew CLI 的集成，再评估 Claude 的自定义 API 供应商支持。验收时需能在独立窗口中选择智能体、发送请求并恢复会话。现阶段请在主窗口使用 OpenAI 扩展，详见 [VS Code 智能体窗口说明](https://code.visualstudio.com/docs/agents/run/agents-window)。

## v1.143.1-h1.2.011 实机验证记录

本轮 Electron 40 升级已在鸿蒙 PC 上分阶段验证。该版本确认内置 SSH 可以独立建立反向转发，远端 Git 能通过鸿蒙本地代理执行 `git pull`，无需再开一个终端 SSH 会话。

- **编辑器与 Git**　已验证启动、多窗口、扩展运行、GitHub 登录、覆盖升级保留登录状态及克隆仓库。
- **集成终端**　已验证多窗口 Zsh 和原生补全弹窗。默认关闭 SmartShell 的预测与补全，保留命令历史和 Shell Integration。
- **Remote-SSH**　已验证 Linux 连接及 ARM64 服务端下载安装。首次连接需要获取对应架构的服务端，耗时取决于网络。HAP 不内置服务端，支持镜像下载、断点续传和离线导入。

### 让远端 Git 使用鸿蒙本地代理

如果鸿蒙上的代理监听 `127.0.0.1:7890`，在本机 `~/.ssh/config` 对应的 `Host` 段内加入以下一行，然后重新连接。

```sshconfig
    RemoteForward 127.0.0.1:7890 127.0.0.1:7890
```

第一个地址是远端监听地址，第二个地址是鸿蒙上的代理地址。远端 Git 仍需配置为使用该代理。连接前请关闭占用同一远端端口的其他 SSH 会话。可在 Remote-SSH 输出中搜索 `[RemoteForward]` 确认监听结果。当前仅支持回环地址上的固定 TCP 端口。

## 1. 仓库内容与边界

本仓库直接包含：

- `ohos_hap/`：不含 VSCodium 应用层的 Electron HAP 工程模板，包含 ArkTS 升级清理（`UpgradeCleanup.ets`）、Web Engine、ARM64 原生 `.so` / `.node` 模块、VSCode2theMoon 品牌图标源与分层图标；
- `ohos_hap/hnp/arm64-v8a/`：默认包所需的四个私有 HNP（Git LFS 托管）：`electron.hnp`、`rg.hnp`、`unzip.hnp`、`openssh.hnp`；
- `patches/vscodium/`：按序号 `0001`–`0033` 顺序应用的 OpenHarmony 与 VSCode2theMoon 原子补丁（涵盖应用层打包、覆盖升级缓存隔离、非阻塞 Welcome 页、Accounts 菜单 GitHub 登录、零 V8 进程开销的 Git Askpass IPC、纯矢量工作台图标、内存受限压缩、最多三个窗口的多窗口支持、关闭所有窗口后的单窗口恢复以及默认简体中文语言包自举）；
- `third_party/harmony-tools/`：内置的 Harmony Tools 扩展（支持 Harmonybrew / 本地 Git 选择与检测，以及 Codex 插件启动失败时一键切换为 Harmonybrew/本地 Codex CLI 后端）；
- `third_party/vsix/`：内置的 `jeanp413.open-remote-ssh` `0.6.2` 与 `MS-CEINTL.vscode-language-pack-zh-hans` `1.148.0` VSIX；
- `scripts/`：
  - `prepare-vscode2themoon-tree.py`：一键应用 `0001`–`0033` 补丁、同步窗口图标与版本号、安装内置扩展（含简体中文语言包）；
  - `hnp-postprocess.py`：注入 HNP、配置 `electron.hnp` / `rg.hnp` 的 `independentSign` 标记、剔除 sourcemap，并以 Hvigor 原生无 Data Descriptor 的 FAT `ZIP_STORED` 头重写 HAP；
  - `package-openssh.py`、`package-development-tools.py`：用于重新构建 `openssh.hnp` 或可选 `development-tools.hnp`；
- `tests/`：仓库完整性、补丁、扩展与 HAP 后处理自动化测试。

本仓库不跟踪：

- 已编译的 VSCodium `resources/app`（由下文流程编译生成）；
- 可选的大型 `ohos_hap/hnp/arm64-v8a/development-tools.hnp`（默认 HAP 不依赖，如需自行构建请运行 `scripts/package-development-tools.py`）；
- 本机签名材料（`.p12` / `.cer` / `.p7b`）、Hvigor 缓存与最终 `.hap` 产物。

当前固定版本如下：

| 组件 | 版本 |
| --- | --- |
| VSCode2theMoon | `1.143.1-h1.2.012` (`versionCode: 1000033`) |
| Bundle Name | `com.xinkun.vscode2themoon` |
| VSCodium | `1.143.17232` |
| VSCodium commit | `ca7f7b44b5e5c3faa663f6cdc043998f71936653` |
| Code OSS | `1.143.1` |
| Code OSS commit | `e646868227c3e3a9e3f24277c8c7220be42c0be7` |
| Node.js | `22.22.1` |
| Electron 运行时 | `40.1.0`（Electron-OH `v40.0.1`） |
| 运行时 Node.js / Chromium | `24.11.1` / `144.0.7559.76` |
| 设备架构 | OpenHarmony ARM64 |
| HAP 最低及目标 SDK | HarmonyOS `6.0.0(20)` |

## 2. 构建模型

```text
克隆本仓库并拉取 Git LFS 运行资源
        |
        v
获取 VSCodium 1.143.17232 并运行 get_repo.sh + prepare_vscode.sh
        |
        v
运行 scripts/prepare-vscode2themoon-tree.py prepare（应用 0001–0033 补丁、图标、版本）
        |
        v
用 esbuild 编译桌面工作台和 Git 扩展，再运行 package-workbench.py
        |
        v
rsync -ac --delete 注入 resources/app 并安装内置扩展（install-extensions）
        |
        v
Hvigor / DevEco CLI 构建 HAP -> scripts/hnp-postprocess.py 后处理 -> 签名安装
```

Linux 主机只负责生成 JavaScript、内置扩展和应用资源；设备侧 ARM64 Electron、`.node` 与命令行程序由 `ohos_hap/` 提供，切勿使用 Linux x86_64 主机产物替代。

## 3. 克隆仓库并拉取 Git LFS

大型二进制（Electron `.so`、ARM64 `.node`、四个 HNP 与 Web Engine 资源）由 Git LFS 管理，克隆后请拉取完整资源：

```bash
git lfs install
git lfs pull
```

仓库目录结构：

```text
VSCode2theMoon/
├── README.md
├── patches/
│   └── vscodium/
│       ├── 0001-....patch
│       └── ... 0033-....patch
├── scripts/
│   ├── prepare-vscode2themoon-tree.py
│   ├── hnp-postprocess.py
│   ├── package-openssh.py
│   └── package-development-tools.py
├── third_party/
│   ├── harmony-tools/
│   └── vsix/
├── tests/
│   └── test_development_features.py
└── ohos_hap/
    ├── AppScope/
    ├── branding/
    ├── electron/
    ├── hnp/
    └── web_engine/
```

配置路径并检查 LFS 资源是否拉取完整：

```bash
export REPO_ROOT="$PWD"
export HAP_ROOT="$REPO_ROOT/ohos_hap"
export BUILD_ROOT="$(dirname "$REPO_ROOT")/ohcodium-build"
mkdir -p "$BUILD_ROOT"

test -f "$HAP_ROOT/build-profile.json5"
test -f "$HAP_ROOT/electron/libs/arm64-v8a/libelectron.so"
test -f "$HAP_ROOT/electron/libs/arm64-v8a/node_modules/node-pty/build/Release/pty.node"
test -f "$HAP_ROOT/hnp/arm64-v8a/electron.hnp"
test -f "$HAP_ROOT/hnp/arm64-v8a/rg.hnp"
test -f "$HAP_ROOT/hnp/arm64-v8a/unzip.hnp"
test -f "$HAP_ROOT/hnp/arm64-v8a/openssh.hnp"
```

## 4. 准备 Linux 构建环境

建议使用 Ubuntu 22.04/24.04（x86_64），至少 12–16 GB 内存（推荐 32 GB）与 35 GB 可用磁盘空间：

```bash
sudo apt-get update
sudo apt-get install -y \
  build-essential ca-certificates curl git git-lfs jq pkg-config python3 python3-pil rsync \
  unzip zip zstd fakeroot rpm dpkg \
  libx11-dev libxkbfile-dev libsecret-1-dev libkrb5-dev \
  openjdk-17-jdk
```

确认 JDK 17 与 Node.js `22.22.1`：

```bash
java -version
# 使用 nvm 安装 Node.js 22.22.1
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
export NVM_DIR="$HOME/.nvm"
. "$NVM_DIR/nvm.sh"
nvm install 22.22.1
nvm use 22.22.1
node --version   # 必须输出 v22.22.1
```

> 不要设置 `npm_config_arch=arm64`：VSCodium 的 npm 依赖需要在 x86_64 构建主机上编译，设备侧 ARM64 原生模块由 `ohos_hap/` 单独提供。

## 5. 配置 HarmonyOS 命令行工具

本次构建使用 HarmonyOS Command Line Tools 6.0.1.251（SDK 6.0.1.112，API 21，Hvigor 6.21.1）。设置环境变量：

```bash
export DEVECO_CLI_CLT_PATH=/opt/harmonyos/command-line-tools
export JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64
export PATH="$JAVA_HOME/bin:$DEVECO_CLI_CLT_PATH/bin:$PATH"
```

如需使用 `devecocli`：

```bash
npm install -g @deveco/deveco-cli
devecocli --version
```

## 6. 获取并准备 VSCodium 1.143.17232

在仓库外的独立构建目录中拉取 VSCodium 并运行上游准备脚本（如需中国大陆镜像，可按需配置 `npm_config_registry`、`VSCODIUM_REPOSITORY_URL` 等环境变量）：

```bash
export VSCODIUM_ROOT="$BUILD_ROOT/vscodium-1.143.17232"
export VSCODIUM_REPOSITORY_URL="${VSCODIUM_REPOSITORY_URL:-https://github.com/VSCodium/vscodium.git}"

git clone --branch 1.143.17232 --depth 1 \
  "$VSCODIUM_REPOSITORY_URL" "$VSCODIUM_ROOT"

git -C "$VSCODIUM_ROOT" rev-parse HEAD
# 必须为 ca7f7b44b5e5c3faa663f6cdc043998f71936653
cat "$VSCODIUM_ROOT/upstream/stable.json"
# tag 必须为 1.143.1，commit 必须为 e646868227c3e3a9e3f24277c8c7220be42c0be7

cd "$VSCODIUM_ROOT"
export SHOULD_BUILD=yes
export SHOULD_BUILD_REH=no
export CI_BUILD=no
export OS_NAME=linux
export VSCODE_ARCH=arm64
export VSCODE_QUALITY=stable
export RELEASE_VERSION=1.143.17232
export MAX_OLD_SPACE_SIZE=4096

. ./get_repo.sh
# 保留上游源码补丁和产品配置，跳过面向桌面 Electron 的原生依赖编译。
sed '/^# {{{ install dependencies/,/^# }}}/d' prepare_vscode.sh > prepare-app.sh
bash prepare-app.sh
export VSCODE_SOURCE="$VSCODIUM_ROOT/vscode"
export CODIUM_DEB="$VSCODIUM_ROOT/codium_1.143.17232_amd64.deb"
curl -fL "https://github.com/VSCodium/vscodium/releases/download/$RELEASE_VERSION/$(basename "$CODIUM_DEB")" -o "$CODIUM_DEB"
echo "988330df203f4d2dbfb9ee0052a0356a27af7c0a2a7ff606424c531ae4a7b538  $CODIUM_DEB" | sha256sum --check - || exit 1
npm install --prefix "$VSCODIUM_ROOT/packaging" --ignore-scripts @electron/asar@3.4.1
cd "$VSCODE_SOURCE"
for dir in . build extensions/git; do
  (cd "$dir" && npm ci --legacy-peer-deps --ignore-scripts --no-audit --no-fund) || exit 1
done
mkdir -p extensions/node_modules
ln -s ../../build/node_modules/esbuild extensions/node_modules/esbuild
dpkg-deb --fsys-tarfile "$CODIUM_DEB" | tar -x --strip-components=6 ./usr/share/codium/resources/app/extensions/node_modules/typescript
```

## 7. 应用 VSCode2theMoon 补丁、图标与版本

使用仓库自带脚本一次性应用 `patches/vscodium/0001`–`0033`、复制 256×256 窗口图标 `resources/linux/code.png`，并将 `vscode/package.json` 的版本号同步为 `ohos_hap/AppScope/app.json5` 中的 `versionName`：

```bash
python3 "$REPO_ROOT/scripts/prepare-vscode2themoon-tree.py" prepare \
  --vscode-dir "$VSCODE_SOURCE"
```

如需验证无尾随空格等补丁问题，可检查：

```bash
git -C "$VSCODE_SOURCE" diff --check
```

## 8. 编译和打包工作台

Electron-OH 40 实机上 `utilityProcess.fork` 会丢失传入的环境变量。补丁 0026 使用应用私有目录中的一次性文件传递启动环境，命令行仅附带随机标识。子进程读取后删除文件，主进程在启动失败、进程退出或 60 秒超时时尝试清理。

源码编译桌面工作台、扩展宿主、Git 扩展和终端补全扩展。其余内置扩展、JavaScript 依赖和授权文件取自同版 VSCodium 官方 deb。打包脚本校验 deb 的 SHA-256，排除 Linux 原生二进制，应用鸿蒙加载路径，并重算工作台校验值与本地化缓存标识。设备继续使用 HAP 内的 ARM64 原生库。

```bash
cd "$VSCODE_SOURCE"
export BUILD_SOURCEVERSION=c072cf642cbbadabefa22f39c58cc902a8b7427f
export VSCODIUM_OUTPUT="$VSCODIUM_ROOT/VSCode-openharmony-arm64"
cp node_modules/@vscode/codicons/dist/codicon.ttf src/vs/base/browser/ui/codicons/codicon/
node extensions/git/esbuild.mts --production
node extensions/terminal-suggest/esbuild.mts --production
GOMAXPROCS=2 GOGC=40 VSCODE_MINIFY_CONCURRENCY=1 NODE_OPTIONS=--max-old-space-size=3600 \
  node build/next/index.ts bundle --out out-vscode-min --target desktop --minify --nls
python3 "$REPO_ROOT/scripts/package-workbench.py" --vscode-dir "$VSCODE_SOURCE" \
  --deb "$CODIUM_DEB" --output "$VSCODIUM_OUTPUT" \
  --asar "$VSCODIUM_ROOT/packaging/node_modules/.bin/asar"
```

## 9. 注入 `resources/app` 并安装内置扩展

务必使用 `rsync -ac --delete`（`-c` 按内容校验和比对，避免因 Gulp 保留 `product.json` 的修改时间且字节数不变而跳过同步）：

```bash
export APP_ROOT="$HAP_ROOT/web_engine/src/main/resources/resfile/resources/app"
mkdir -p "$APP_ROOT"
rsync -ac --delete "$VSCODIUM_OUTPUT/resources/app/" "$APP_ROOT/"

python3 "$REPO_ROOT/scripts/prepare-vscode2themoon-tree.py" install-extensions \
  --app-dir "$APP_ROOT"
```

运行仓库自动化验证（校验版本号、`product.json` 校验和、内置扩展、矢量图标、Git Askpass IPC、HNP 格式与后处理脚本）：

```bash
cd "$REPO_ROOT"
python3 -m unittest discover -s tests -v
node --test third_party/harmony-tools/test/tool-manager.test.js
node tests/bootstrap-node22.test.cjs
node tests/utility-env.test.cjs
node tests/ohos-shell.test.cjs
node tests/ohos-pty-host.test.cjs
node tests/zsh-integration.test.cjs
node tests/terminal-suggest.test.cjs
node tests/window-restore.test.cjs
node tests/optional-platform-apis.test.cjs
node tests/remote-ssh.test.cjs
```

鸿蒙本地 zsh 默认使用 VS Code 原生终端建议。检测到 SmartShell 时，启动脚本关闭它的预测与补全，保留已有的钩子、历史和用户配置。将 `terminal.integrated.ohos.disableSmartShell` 设为 `false` 并新建终端可恢复系统行为。命令和参数自动建议分别由 `terminal.integrated.suggest.quickSuggestions` 中的 `commands` 和 `arguments` 控制。输入法占用 Ctrl+Space 时，可在命令面板查找终端触发建议命令（`workbench.action.terminal.triggerSuggest`）。

鸿蒙默认启用 `terminal.integrated.shellIntegration.environmentReporting`，让补全扩展获取终端初始化后的 PATH。主进程把常用系统目录和 Harmonybrew 目录中的可执行文件名写入应用私有索引，补全扩展只合并当前 PATH 下的条目。鸿蒙本地 zsh 内建命令使用随扩展打包的列表，不会另起 zsh 枚举自定义别名。测试使用模拟的鸿蒙环境和 SmartShell 钩子，实机已确认补全弹窗正常，切换输入法时的快捷键行为取决于系统设置。

终端测试会用本机的 `node-pty` 启动 zsh，并核对 `$0`、`$ZSH_VERSION` 和 `$SHELL`。如果 zsh 位于非标准目录，可设置 `TEST_ZSH` 指向其绝对路径。未找到 zsh 时会跳过这项实进程测试，请检查测试汇总中的跳过数。鸿蒙端的系统路径与执行权限仍需在设备上验证。

多窗口建窗或销毁异常时，可在应用集成终端直接执行 `cat /data/storage/el2/base/haps/electron/files/window-diag.log`，查看 `createWindow` 参数、`StartOptions`、`startAbility` 错误码、`onAcceptWant` 与窗口销毁记录。

补丁 0030 将鸿蒙本地终端服务放在应用主进程中，窗口仍通过 MessagePort 使用同一个服务，实际 shell 仍是独立子进程。这样终端可以使用主进程可见的系统工具目录。代价是原生 PTY 模块发生崩溃时可能影响整个应用。SSH 远端的终端服务保持原样。

## 10. 构建、后处理与签名 HAP

### Electron 40 运行资源

仓库通过 Git LFS 保存实际运行文件。上游附件为 `v40.0.1.20261028.2-release.zip`，SHA-256 为 `5268fe3c994ec2ce48a999fd6b5029d9cb0e409b07c0395e2a6072e50cb3e1ac`。仅使用其中的 `libelectron/ohos_hap`，不需要 `lib.unstripped`。应用使用配套的 libelectron、libadapter、libffmpeg、Chromium 资源、ArkTS 桥接与本地 account_quick_login 模块。沿用原工程的 libc++_shared 和 Node-API 插件。

已提交的 electron.hnp 与 resfile 同源。更换运行资源后在仓库根运行 `python3 scripts/package-electron-hnp.py`，再按下面步骤编译。检查 electron 模块的 `electron_exec_path_ohos` 与私有 HNP 版本一致。较新系统的窗口图标、亮度查询、托盘提示、后台运行锁和直接打印接口由 OptionalPlatformApis.ts 按设备能力调用，缺少直接打印时回到系统 PDF 打印对话框。

### 10.1 使用 Hvigor / DevEco CLI 编译未签名（或调试）HAP

先使用 `ohpm` 安装工程依赖，再构建 `electron` 模块：

```bash
cd "$HAP_ROOT"
ohpm install
hvigorw assembleHap --mode module -p module=electron@default -p product=default -p buildMode=debug --no-daemon
```

> 若使用 `devecocli`，也可以参考 `devecocli signature generate` + `devecocli build --product default --build-mode debug`。注意：`ohos_hap/{electron,web_engine}/build-profile.json5` 已显式关闭 ArkGuard 混淆（`enable: false`），避免误混淆 `WebAbilityStage` / `OnContentLoaded` / `runBrowser` 等原生 NAPI 桥接入口导致启动闪退。

未签名产物默认位于：

```text
ohos_hap/electron/build/default/outputs/default/electron-default-unsigned.hap
```

### 10.2 HNP 注入与覆盖升级兼容后处理（关键步骤）

Linux 版 Command Line Tools / Hvigor 默认不会自动把 `hnp/arm64-v8a/*.hnp` 打包进 HAP，或可能缺少 `independentSign` 标记与流式 ZIP 头兼容处理。**在签名之前**务必运行 `scripts/hnp-postprocess.py`：

```bash
python3 "$REPO_ROOT/scripts/hnp-postprocess.py" \
  "$HAP_ROOT/electron/build/default/outputs/default/electron-default-unsigned.hap" \
  "$HAP_ROOT/electron/build/default/outputs/default/electron-default-ready.hap" \
  --hnp-dir "$HAP_ROOT/hnp/arm64-v8a" \
  --strip-sourcemaps \
  --force
```

该脚本会自动完成并校验：
1. 注入 `electron.hnp`、`rg.hnp`、`unzip.hnp`、`openssh.hnp`；
2. 仅为 `electron.hnp`、`rg.hnp` 设置 `independentSign: true`（`unzip.hnp` 与 `openssh.hnp` 使用容器签名）；
3. 剔除 `.js.map` / `.css.map` 缩小包体；
4. 以全 `ZIP_STORED`、FAT (`create_system=0`)、无 Data Descriptor (`flag_bits & 0x08 == 0`) 重写 ZIP 头，避免 HarmonyOS BMS 覆盖升级解压异常。

### 10.3 签名与安装

使用自己的 HarmonyOS 签名证书与 Profile（需覆盖 `ohos_hap/electron/src/main/module.json5` 中的 ACL 权限）对 `electron-default-ready.hap` 进行签名（可用 `hap-sign-tool`、DevEco CLI 或小白助手等设备端签名工具），再安装到 HarmonyOS PC。

签名前后可校验包完整性：

```bash
unzip -tqq "$HAP_ROOT/electron/build/default/outputs/default/electron-default-ready.hap"
```

## 11. 最小设备回归清单

1. **覆盖安装**：从旧版本直接覆盖安装新版本，应用能正常打开且保留 GitHub 登录态与用户设置。
2. **多窗口**：应用内“新建窗口”与 Dock 栏新建窗口均能拉起独立主窗口，最多可同时打开 3 个窗口，超限时给出友好提示，关闭窗口后可重新新建。最后关闭一个未打开文件夹的空窗口，再从桌面启动，应直接显示一个可用窗口，无需从 Dock 新建窗口。
3. **默认简体中文**：全新安装默认呈现简体中文界面，且仍可通过“配置显示语言”切回英文或其他已安装语言包。
4. **品牌与图标**：桌面图标、启动页、窗口左上角标题栏图标和空编辑器水印均正确显示 VSCode2theMoon 图标。
5. **Welcome 页面**：默认打开 Welcome 页面加载流畅不卡死。
6. **GitHub 登录与 Git 操作**：在左下角 Accounts 菜单登录 GitHub 一次即可，Welcome 页克隆私有仓库与 Source Control 的 `git pull` / `git clone` 均不再重复要求登录或报认证/CodeRange 错误。
7. **终端与搜索**：集成终端可正常启动，工作区文本搜索可调用 `rg.hnp`。
8. **Harmonybrew Git 与 Codex CLI 助手**：可在 Source Control 的 Git Setup 视图选择或安装 Harmonybrew Git；当 Codex 扩展内置后端在鸿蒙 PC 启动失败时，右下角可弹出标准引导并一键配置 Harmonybrew / 本地 Codex CLI。
9. **Remote-SSH**：使用内置扩展连接远程主机并打开文件夹，确认远程扩展主机持续运行。客户端与 VSCodium `1.143.17232` 服务端的构建号须一致，默认启用严格校验。内置扩展使用 `match` 跳过发行版列表查询，下载地址固定完整发行版号，按远端系统和架构选择服务包。若扩展主机以代码 55 退出，请核对两端 `product.json` 的 `commit`。
   - 默认 ssh2 后端在登录后读取匹配当前主机的多条 `RemoteForward`，例如 `RemoteForward 127.0.0.1:7890 127.0.0.1:7890`。仅支持回环 TCP 固定端口，远端省略地址时绑定 127.0.0.1。支持 `ClearAllForwardings yes` 跳过转发及 `ExitOnForwardFailure yes` 在监听失败时退出。连接断开后释放转发。不要让另一个 SSH 会话同时占用相同的远端端口。可在 SSH 输出中查找 `[RemoteForward]`。
   - 默认 Linux 连接先使用已有的 `~/.vscode2themoon-server/bin/<commit>`。没有本项目的服务端时，检查 `~/.vscodium-server/bin/<commit>` 中的 VSCodium Server。构建号、架构和运行环境匹配时直接使用已有程序，日志出现 `Reusing VSCodium Server`。连接令牌、PID 和启动日志独立存放。连接后选择子目录作为项目，窗口重载时应直接复用已有的服务进程。日志中的 `Reconnecting to running VSCodium Server` 表示重连成功匹配到已有进程。
   - 找不到兼容程序时，默认 `ssh2` 后端优先复用本机缓存，再尝试远端下载。远端低速、下载失败、缺少下载工具或压缩包损坏时，本机会按远端架构通过 HTTPS 下载，并沿已登录的 SSH 连接回传。输出面板的 `[local-download]` 表示已触发回传。微软的 `~/.vscode-server` 不参与复用。自定义安装目录优先。
   - `remote.SSH.localServerDownload` 默认值为 `auto`。远端无法访问 GitHub 时可设为 `always`，直接由本机下载并回传。设为 `off` 则只允许远端下载。已有兼容服务端时，三种设置都优先复用。
   - `remote.SSH.slowDownloadThreshold` 默认 500 KiB/s。自动模式下，每 10 秒检查一次远端平均速度，低于阈值时切换到本机下载。设为 0 可关闭低速切换。状态栏和 SSH 输出显示下载、回传进度和速率，已知总大小时显示预计剩余时间。
   - 本机下载的服务包保存在 `~/.vscode2themoon/server-cache/`，按构建号、系统和架构隔离。当前 Linux x64、ARM64 版本通过 SHA-256 校验后才回传。HTTP 下载中断后重连可续传，若服务器不支持 Range 会重新下载。SSH 回传中断后可以从本机缓存重新发送。
   - 对当前锁定的 Linux ARM64 和 x64 官方版本，本机下载失败后依次尝试 [SourceForge 独立镜像](https://sourceforge.net/projects/vscodium.mirror/files/) 和 GitHub Releases API。只有大小和 SHA-256 都匹配的包才会回传。若向这些站点的网络请求均失败，可将官方原包按原文件名放入鸿蒙用户的 Documents、Download 或 Downloads 目录后重连。程序只检查对应的已知文件名，例如 `vscodium-reh-linux-arm64-1.143.17232.tar.gz`，校验后导入缓存。离线文件无需解压，HAP 不含服务端压缩包。
   - `remote.SSH.serverDownloadMirror` 默认为空，使用自动选择。指定自定义镜像时不再自动切换到其他站点。可填可信 HTTPS 镜像根地址，例如 `https://mirror.example.com/releases/download`。该目录下须按 `1.143.17232/vscodium-reh-linux-arm64-1.143.17232.tar.gz` 的结构存放官方原包。使用镜像时保留默认的 `remote.SSH.serverDownloadUrlTemplate`。

## 12. 致谢与开源许可（Acknowledgments & Licenses）

VSCode2theMoon 建立在众多优秀开源项目与社区贡献者的工作之上。向以下上游项目、作者与社区致以诚挚感谢，各组件均遵循其原始开源许可证（仓库中保留了对应的版权声明与许可文件）：

| 上游项目 / 组件 | 贡献与用途 | 许可证 |
| --- | --- | --- |
| **MKCode / OHCodium**（作者：`MikannQAQ` / [HanversionOvO](https://github.com/HanversionOvO)，本仓库初始提交 `6a52cc1`） | 特别致谢 MKCode 作者开源的 OHCodium 项目，提供最初的 OpenHarmony / HarmonyOS VSCodium 移植框架、HAP 工程模板、Electron/HNP 适配思路及 `0001`–`0015` 基础平台补丁（本分支仅基于其公开社区版，不包含 MKCode 闭源/专有组件） | 遵循其初始仓库与各组件原始开源许可 |
| **OpenHarmony Electron & Web Engine**（Huawei Device Co., Ltd.） | 提供 `ohos_hap/` 中的 ArkTS 窗口壳、C++ 桥接与 OpenHarmony ARM64 Electron 运行时适配 | BSD-3-Clause / Apache-2.0（以各源码文件头及模块声明为准） |
| **[VSCodium](https://github.com/VSCodium/vscodium)**（`1.143.17232`） | 提供无遥测的社区构建配置、发行基线与 Open VSX 扩展生态配置 | MIT License |
| **[Microsoft Code - OSS / Visual Studio Code](https://github.com/microsoft/vscode)**（`1.143.1`） | 提供上游编辑器核心源代码 | MIT License |
| **[Zsh 5.9](https://github.com/zsh-users/zsh/tree/zsh-5.9/Functions/Misc)** | 原样内置 `is-at-least` 和 `add-zsh-hook`，供鸿蒙的终端 Shell Integration 离线使用。构建时将函数和许可文件复制到 `scripts/zsh-functions/`。 | [Zsh 原始许可证](third_party/zsh-5.9/LICENCE) |
| **[VS Code Chinese (Simplified) Language Pack](https://github.com/Microsoft/vscode-loc)**（`MS-CEINTL.vscode-language-pack-zh-hans` `1.148.0`，经由 Open VSX 获取） | 提供内置简体中文界面本地化资源 | MIT License |
| **[Open Remote - SSH](https://github.com/jeanp413/open-remote-ssh)**（`0.6.2`） | 提供内置开源 Remote-SSH 扩展（完整 `LICENSE.txt` 随 VSIX 保留） | MIT License |
| **OpenSSH / OpenSSL / zlib**（`openssh.hnp`） | 提供 Remote-SSH 客户端所需的独立 SSH 工具链（完整许可文本随包保存在 `openssh/licenses/`）；打包结构参考了 **Termony** 的 OpenHarmony ARM64 交叉编译封装方案 | OpenSSH (BSD-style) / OpenSSL (Apache-2.0) / zlib License |
| **Electron**、`ripgrep`、`Info-ZIP UnZip` | 分别以 `electron.hnp`、`rg.hnp`、`unzip.hnp` 形式提供运行时、工作区高速搜索与解压工具 | Electron (MIT) / ripgrep (MIT & Unlicense) / Info-ZIP License |
| **ARM64 原生 Node 模块** | `node-pty`、`@parcel/watcher`、`@vscode/spdlog`、`@vscode/sqlite3`、`@vscode/deviceid`、`@vscode/native-watchdog`、`@vscodium/native-keymap`、`@vscodium/policy-watcher`、`kerberos`、`native-is-elevated` 等设备侧 `.node` 原生插件 | 各自遵循其原始开源许可证 |
| **Harmonybrew & Open VSX Registry** | 感谢 Harmonybrew 社区为 HarmonyOS PC 提供 Git、Codex CLI 等命令行工具生态，以及 Eclipse Open VSX 提供开放的扩展注册表 | — |

### 商标与免责声明（Trademark & Non-Affiliation Disclaimer）

- **独立社区项目**：VSCode2theMoon 为个人/社区维护的开源衍生版本，使用独立应用名称与包名（`com.xinkun.vscode2themoon`），与 **MKCode / OHCodium 原作者（MikannQAQ / HanversionOvO）**、Microsoft Corporation、华为技术有限公司 / 华为终端有限公司（Huawei）、OpenAI、GitHub 或 VSCodium 均无官方隶属、赞助或背书关系。
- **商标归属**：本仓库与发布说明中提及的 “MKCode”、“OHCodium”、“Visual Studio Code”、“VS Code”、“HarmonyOS”、“OpenHarmony”、“GitHub”、“OpenAI / Codex” 等名称与商标均归其各自合法权利人所有，仅用于说明兼容性与上游来源。
- **版权与合规反馈**：本仓库尽可能完整保留并标注了所有上游开源项目的署名与许可证；如您发现任何遗漏、署名不当或合规问题，请通过 GitHub Issue 告知，我们将在第一时间核实并修正或移除相关内容。
