# VSCode2theMoon Electron HAP Template

这是 VSCode2theMoon（基于 OHCodium）的 OpenHarmony/HarmonyOS Electron HAP 空包工程。它保留 Electron 运行所需的 ArkTS（含升级前缓存清理 `UpgradeCleanup.ets`）、C/C++ 桥接、Web Engine、私有 HNP、ARM64 原生库和 VSCode2theMoon 品牌资源，但不包含编译后的 VSCodium 应用层代码。

本模板直接随 Git 仓库维护，不再单独提供空包 ZIP。准备 VSCodium、应用补丁、
构建、签名和安装的完整教程位于上级目录的 [`README.md`](../README.md)。
本文只说明 HAP 模板自身的内容和边界。

## 空包边界

- 已包含：`electron`、`account_quick_login` 与 `web_engine` 模块、Electron 动态库、Web Engine 运行资源、OpenHarmony ARM64 原生 Node 模块、VSCode2theMoon 品牌图标。
- 已包含四个私有 HNP：`electron.hnp`、`rg.hnp`、`unzip.hnp` 和 `openssh.hnp`。
- 未包含：VSCodium 的 `resources/app`、可选的大型 `development-tools.hnp`（可用 `../scripts/package-development-tools.py` 按需构建）。
- 源码补丁位于 `../patches/vscodium/`（`0001`–`0033`），建议使用 `../scripts/prepare-vscode2themoon-tree.py` 一键应用并安装内置扩展。

## 注入 VSCodium

流程概览如下，具体命令以上级目录的主教程为准：

1. 克隆本仓库并通过 Git LFS 拉取完整 HAP 运行资源。
2. 拉取指定版本的 VSCodium，并运行 `prepare_vscode.sh` 生成 Code OSS 源码树。
3. 按编号顺序应用 `../patches/vscodium/` 中经过社区版审查的 OpenHarmony 补丁。
4. 按主教程第 8 节使用 esbuild 编译工作台和 Git 扩展，再运行 `package-workbench.py`。
5. 把编译产物中的 `resources/app` 注入本空包。
6. 确认应用树使用本空包携带的 HNP 路径和 ARM64 原生模块，再构建、签名和部署 HAP。

完成 VSCodium 编译后，创建目录：

```text
web_engine/src/main/resources/resfile/resources/app/
```

将 VSCodium 桌面产物中 `resources/app/` 目录的全部内容复制到上述目录。注入后至少应能看到：

```text
web_engine/src/main/resources/resfile/resources/app/package.json
web_engine/src/main/resources/resfile/resources/app/product.json
web_engine/src/main/resources/resfile/resources/app/out/
web_engine/src/main/resources/resfile/resources/app/node_modules/
```

空包中的 ARM64 `.node` 文件位于 `electron/libs/arm64-v8a/node_modules/`，设备内对应路径为 `/data/storage/el1/bundle/libs/arm64/node_modules/`。`../patches/vscodium/0014-*.patch` 会让 VSCodium 应用树中的模块加载器使用这些路径。

四个 HNP 的设备入口如下：

| HNP | 设备入口 | 用途 |
| --- | --- | --- |
| `electron.hnp` | `/data/app/electron.org/electron_1.1/bin/electron/electron` | Electron 启动器和运行资源 |
| `rg.hnp` | `/data/app/bin/rg` | 工作区搜索 |
| `unzip.hnp` | `/data/app/bin/unzip` | 远程开发服务端解压 |
| `openssh.hnp` | `/data/app/bin/ssh` | Remote-SSH 客户端（使用容器签名） |

社区包不会提供 `/data/app/bin/mkcode-agent`，也不会包含 OpenCode 可执行文件。

## 构建

1. 使用 DevEco Studio 配置本机 HarmonyOS SDK 20 和签名。
2. 在 `build-profile.json5` 中补充可用的 `signingConfigs`，并让 `default` product 引用对应签名。
3. 安装工程依赖。
4. 使用 DevEco CLI 构建：

```bash
devecocli build --product default --build-mode debug
```

注意：`electron` 与 `web_engine` 的 `build-profile.json5` 已关闭 ArkGuard 混淆（`ruleOptions.enable: false`），请勿重新开启属性/导出混淆，否则会重命名 `WebAbilityStage` / `OnContentLoaded` 等 NAPI 桥接符号导致启动闪退；如需打包发布产物，建议继续使用 `debug` 模式构建并配合 `../scripts/hnp-postprocess.py` 后处理，再检查签名、ACL 权限、HNP 版本以及所有 OpenHarmony 原生模块的 ABI。

## Git 仓库边界

仓库直接跟踪可复用的 HAP 模板。Electron 动态库、ARM64 原生 Node 模块、
HNP 和 Web Engine 运行资源通过 Git LFS 保存，克隆后应执行：

```bash
git lfs install
git lfs pull
```

下列内容只属于开发者本机，不会进入公开仓库：

- `web_engine/src/main/resources/resfile/resources/app/`：用户自行生成并注入的 VSCodium 应用层；
- `.hvigor/`、`oh_modules/` 和各模块的 `build/`：依赖缓存与构建产物；
- `.p12`、`.cer`、`.p7b`、keystore 和本机签名配置；
- 最终生成的 `.hap`、`.app`、`.har` 和 `.hsp`。

提交前至少执行 `git status --short`、`git diff --cached` 和 `git lfs ls-files`，
确认运行时文件由 LFS 管理，且暂存区不含应用层、签名材料或本机绝对路径。

## 品牌资源

可编辑的 SVG 源文件位于 `branding/`。生成后的 HarmonyOS 图标资源位于 `AppScope/resources/base/media/`：

- `ohcodium_icon_background.png`：纯白背景层。
- `ohcodium_icon_foreground.png`：透明前景层，图形宽度为画布的 50%。
- `ohcodium_layered_icon.json`：分层图标描述。
- `app_icon.png`、`startIcon.png`、`product_logo_32.png`：白底合成图标。

本 fork 使用独立应用名称 `VSCode2theMoon` 和包名 `com.xinkun.vscode2themoon`，避免覆盖或共享其他 MKCode/OHCodium 安装的应用身份与配置。修改包名会影响应用身份、签名和 ACL 申请，后续如需再次调整应统一修改所有引用。
