# Antigravity Theme

[![CI Gates](https://github.com/Django9944/antigravity-theme/actions/workflows/ci.yml/badge.svg)](https://github.com/Django9944/antigravity-theme/actions/workflows/ci.yml)
[![GitHub Release](https://img.shields.io/github/v/release/Django9944/antigravity-theme?label=Release&color=1666aa)](https://github.com/Django9944/antigravity-theme/releases)
[![npm 版本](https://img.shields.io/npm/v/%40django9944%2Fantigravity-theme?label=npm&color=cb3837)](https://www.npmjs.com/package/@django9944/antigravity-theme)
[![Live Preview Workbench](https://img.shields.io/badge/Live_Preview-3--Pane_Workbench-005697)](https://django9944.github.io/antigravity-theme/preview/)
[![Accessibility](https://img.shields.io/badge/Contrast-APCA_%2B_WCAG_2.1_Verified-00753f)](./tests/contrast.test.ts)
[![Color Space](https://img.shields.io/badge/Tokens-OKLCH_%2B_W3C_DTCG-6355a2)](./src/palettes/)
[![License: MIT](https://img.shields.io/badge/License-MIT-383f47.svg)](./LICENSE)

> [English](./README.md) | **简体中文** · **[在线打开三栏交互仿真预览台 ↗](https://django9944.github.io/antigravity-theme/preview/)**
>
> **[产品愿景 (Vision)](./VISION.md) · [Agent 协作指南 (Agents)](./AGENTS.md) · [贡献指南 (Contributing)](./CONTRIBUTING.md) · [安全策略 (Security)](./SECURITY.md) · [行为准则 (Code of Conduct)](./CODE_OF_CONDUCT.md) · [社区讨论 (Discussions)](https://github.com/Django9944/antigravity-theme/discussions)**

**Antigravity Theme**（`@django9944/antigravity-theme`）是一套专为 **Antigravity 2.0 Agent 桌面端应用** 打造的开源 **OKLCH 磨砂与极光玻璃主题系统 + 跨平台免重签桌面安装器**（覆盖 **7 大主题色系 × Dark/Light 共 14 款变体 + 一键还原 `Stock` 原版**，支持 `macOS` 与 `Windows`）。双击脚本即可安装，**不改动主二进制、`Info.plist` 与 `_CodeSignature`，依托宿主 `designated requirement` 保留 macOS TCC 系统权限与正常启动**（修改 `app.asar` 会使整包 `CodeResources` 封印校验失效，卸载可恢复；详见 [代码签名影响](./SECURITY.md#code-signature-impact)），并可在应用右上角悬浮胶囊菜单随时实时切换色系或导出一整套标准 Design Token。

> [!NOTE]
> **适用范围边界**：本项目仅面向 **Antigravity 2.0 Agent 桌面端应用**（左侧边栏 · 对话画布 · 右侧辅助面板），并非代码编辑器主题（不包含 Antigravity IDE、VS Code 及其他编辑器）。

<div align="center">
  <a href="https://django9944.github.io/antigravity-theme/preview/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./preview/hero-dark.svg" />
      <img src="./preview/hero-light.svg" alt="Antigravity Theme — 7 大 OKLCH 主题色系与三栏桌面端预览" width="100%" />
    </picture>
  </a>
</div>

## 桌面端 30 秒快速上手（macOS & Windows）

### 三步一键启用

1. **下载安装包**：前往 [GitHub Releases](https://github.com/Django9944/antigravity-theme/releases) 下载对应系统的 **`antigravity-theme-v0.5.15-macos.zip`** 或 **`antigravity-theme-v0.5.15-windows.zip`** 并解压。
2. **双击脚本一键操作**：

| 操作 | macOS (`Antigravity.app`) | Windows (`%LOCALAPPDATA%\Programs\Antigravity`) |
| :--- | :--- | :--- |
| **一键安装 / 启用主题** | 双击 `install.command` | 双击 `install.bat` |
| **在线校验更新** | 双击 `检查更新.command` | 双击 `检查更新.bat` |
| **彻底卸载 / 还原原厂** | 双击 `uninstall.command` | 双击 `uninstall.bat` |

3. **在客户端内实时切换主题与外观偏好**：重启 Antigravity（首次安装默认启用旗舰 **Orbital 星轨** 主题）。将鼠标移至窗口**右上角悬浮主题胶囊**，即可实时切换 7 大色系，或通过底部开关切换**外观模式（`外观: 跟随系统` / `外观: 跟随宿主`）**与**毛玻璃强度（`标准` / `柔和` / `纯色`，当系统开启 `prefers-reduced-transparency: reduce` 时自动以纯不透明层兜底）**，亦可随时点击 **`Stock`** 无痕切回官方原版外观。默认情况下明暗外观自动跟随宿主 `Settings -> Appearance`。

### 进阶命令行与自动自愈（CLI）

适合终端进阶用户、只读兼容性排查，或在宿主客户端升级后自动恢复主题钩子：

**macOS（`install.sh` — `Hook v4`）**

```bash
./install.sh --install                    # 备份原厂 app.asar、注入 Hook v4 并分发 current.{css,js}（默认 notify 模式）
./install.sh --doctor                     # 只读诊断当前 Antigravity 的锚点兼容性与 SHA-256 完整性
./install.sh --enable-auto-heal           # 切换至 auto 模式，本机生成 Helper App 并注册 LaunchAgent
./install.sh --disable-auto-heal          # 切换回 notify 模式并移除 LaunchAgent（保留日志与 Helper App）
./install.sh --rebuild-auto-heal-helper   # 强制重建并重签 AntigravityThemeAutoHeal.app（会变更 CDHash）
./install.sh --update                     # 拉取最新 Release、校验 SHA256SUMS.txt.sig，智能热更新或重注入
./install.sh --uninstall                  # 字节级还原原厂 app.asar 并移除 LaunchAgent、Helper App、引擎与主题目录
```

**Windows（`install.ps1` — `Hook v4`）**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1                     # 一键安装与分发载荷
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Doctor             # 只读 ASAR 兼容诊断
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -EnableAutoHeal     # 注册登录触发 + 每 4 小时巡检自愈计划任务
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -DisableAutoHeal    # 仅移除自动自愈计划任务（保留已安装主题）
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Update             # 校验签名与 SHA256 在线更新
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall          # 还原原厂 ASAR 并清理任务、引擎与主题目录
```

> [!TIP]
> **偏好记忆**：通过右上角悬浮胶囊选中的色系、系统深浅色跟随开关（`followSystemColorScheme`）与毛玻璃强度（`glassIntensity`）会同步持久化至宿主 `localStorage` 与 `window.nativeStorage`（在 `--update` 更新与自动自愈后持续保留），CLI 侧策略（`payload.policy` 与 `autoheal`）则持久化在 `<themeDir>/prefs.json` 中。

### 首次运行说明

- **macOS Gatekeeper 隔离属性**：从网络下载并解压的压缩包带有 `com.apple.quarantine` 标记。首次双击 `install.command` 可通过「右键 -> 打开」确认运行，或在终端对解压目录执行：

```bash
  xattr -dr com.apple.quarantine ./antigravity-theme-*-macos
```
- **macOS「App 管理」权限与后台自愈说明**：修改 `/Applications/Antigravity.app` 需要在 **系统设置 -> 隐私与安全性 -> App 管理** 中允许终端（或启动器）。此外，macOS 会限制后台 `LaunchAgent` 直接写入 `/Applications/*.app`：当 Antigravity 升级覆盖 `app.asar` 后，后台自愈若受限会在日志记录 `PERMISSION_DENIED`；此时重新双击 `install.command` 或运行 `./install.sh --install` 即可恢复。
- **Windows 下载解除锁定（Mark-of-the-Web）**：解压 `antigravity-theme-v<ver>-windows.zip` **之前**，请右键压缩包 -> **属性** -> 勾选底部的 **解除锁定（Unblock）** -> 确定（或在 PowerShell 中运行 `Unblock-File .\antigravity-theme-v*-windows.zip`），避免触发反复权限确认或 SmartScreen 拦截。

### 写入位置与完全卸载

Antigravity Theme（`Hook v4`）仅写入以下位置，且绝不改动 `Info.plist` 与 `_CodeSignature`：

| 写入内容 / 用途 | macOS 路径 | Windows 路径 |
| :--- | :--- | :--- |
| **宿主样式加载入口（`app.asar`）** | `/Applications/Antigravity.app/Contents/Resources/app.asar` | `%LOCALAPPDATA%\Programs\Antigravity\resources\app.asar` |
| **主题运行时载荷（`current.{css,js}`）** | `~/Library/Application Support/Antigravity/custom-theme/` | `%APPDATA%\Antigravity\custom-theme\` |
| **原厂纯净备份与元数据（`app.asar.stock{,.json}`）** | `~/Library/Application Support/Antigravity/custom-theme-backup/` | `%APPDATA%\Antigravity\custom-theme-backup\` |
| **稳定自愈引擎副本（`engine/`）** | `~/Library/Application Support/antigravity-theme/engine/` | `%LOCALAPPDATA%\antigravity-theme\engine\` |
| **macOS 自愈薄壳 Helper App** | `~/Library/Application Support/antigravity-theme/AntigravityThemeAutoHeal.app` | — |
| **后台自动恢复触发器** | `~/Library/LaunchAgents/com.django9944.antigravity-theme.autoheal-helper.plist` | 计划任务：`AntigravityTheme-AutoHeal` 与 `AntigravityTheme-AutoHeal-Periodic` |
| **自愈运行日志与通知状态** | `~/Library/Application Support/Antigravity/{custom-theme-autoheal.log,autoheal-notify.state}` | `%APPDATA%\Antigravity\{custom-theme-autoheal.log,autoheal-notify.state}` |

运行 `--uninstall`（macOS）或 `-Uninstall`（Windows）会从当前 `app.asar` 剥离注入钩子（仅当 `app.asar.stock.json` 校验版本与 SHA-256 一致且剥离失败时才使用原厂备份回退，绝不用旧版备份覆盖新版客户端），同时自动清理 `custom-theme/`、自愈 `engine/` 目录以及新旧版 LaunchAgent / 计划任务。如需连同原厂备份与历史日志一并手动清除，可在卸载后执行：

```bash
# macOS 可选：清理原厂备份目录与自愈日志
rm -rf ~/Library/Application\ Support/Antigravity/custom-theme-backup ~/Library/Application\ Support/Antigravity/custom-theme-autoheal.log ~/Library/Application\ Support/Antigravity/autoheal-notify.state ~/Library/Application\ Support/antigravity-theme
```

```powershell
# Windows 可选：清理原厂备份目录与自愈日志
Remove-Item -Recurse -Force "$env:APPDATA\Antigravity\custom-theme-backup", "$env:APPDATA\Antigravity\custom-theme-autoheal.log", "$env:APPDATA\Antigravity\autoheal-notify.state", "$env:LOCALAPPDATA\antigravity-theme" -ErrorAction SilentlyContinue
```

### 常见问题与排错

- **第一步先做只读体检**：运行 `./install.sh --doctor`（macOS）或 `install.ps1 -Doctor`（Windows），只读检查注入状态、锚点匹配、4 MB 分块完整性、Fuse 状态、自愈模式状态以及最近 5 条自愈日志。
- **遇到 `PERMISSION_DENIED` / `Operation not permitted`（退出码 `3`）**：请在 macOS「系统设置 -> 隐私与安全性 -> App 管理」中授权终端；Windows 请先完全退出 Antigravity 以释放 `app.asar` 文件占用；同时确保 Antigravity 安装在可写目录而非只读 DMG 挂载卷中。
- **宿主升级后提示 `ANCHOR_MISSING`（退出码 `2`）**：说明新版 Antigravity 修改了窗口启动锚点。请运行 `--update` / `-Update` 更新适配版本，或查看 [GitHub Releases](https://github.com/Django9944/antigravity-theme/releases)。
- **诊断输出 `Fuse Integrity: Enabled (BLOCKED)`**：说明官方客户端已启用 Electron ASAR 完整性 Fuse；为防止修改后应用闪退，安装器会主动拒绝注入。
- **签名或校验和验证失败（退出码 `4`）**：系统会安全中止且不覆盖本地文件。请从官方 [GitHub Releases](https://github.com/Django9944/antigravity-theme/releases) 重新下载对应 ZIP、`SHA256SUMS.txt` 与 `SHA256SUMS.txt.sig`，并参照 [`SECURITY.md`](./SECURITY.md#release-signing-keys) 手动核验。
- **ASAR 协议版本不匹配（`PROTOCOL_MISMATCH`，退出码 `5`）**：当前 `app.asar` 内置 Hook 协议版本高于本安装器上限（`proto > SUPPORTED_PROTOCOL`），写操作（注入/剥离）已安全拒写并透传退出码 `5`，请使用新版发布包升级或卸载；只读 `--doctor` / `inspect` 仍可继续输出诊断信息。
- **本地载荷完整性校验阻断（`block` 策略，退出码 `6`）**：在 `--payload-policy=block`（`-PayloadPolicy block`）下，`current.css` 或 `current.js` 与 `<themeDir>/integrity.json` 的 SHA-256 不一致，安装器或更新器已在修改 `app.asar` 前回滚并终止。

#### 四种自愈模式说明与 macOS Helper App 授权指南

新装默认采用 **`notify`（通知提醒）模式**，不会擅自创建后台 `LaunchAgent` 或计划任务；此前已显式开启 `auto` 模式的旧用户升级重装时会自动保留 `auto`。

| 展示模式（`Auto-Heal Mode`） | 语义与持久化状态 | 触发时机与行为 | 风险与取舍 |
| :--- | :--- | :--- | :--- |
| **`notify`** | 安装后写入 `<themeDir>/prefs.json`（`autoheal.mode = "notify"`） | 运行 `--check-update` / `-CheckUpdate` 或手动 `--auto-heal` / `-AutoHeal` 检测到宿主被重置（`CLEAN` / `PATCHED_LEGACY`）时，写入 `event=autoheal.pending` 日志并提示一键重装命令，**不修改 `app.asar`**；`--doctor` / `-Doctor` 严格只读展示状态 | 无后台驻留与静默写入；宿主大版本更新后需手动运行一次安装恢复 |
| **`notify (on-demand)`** | 未生成 `prefs.json` 且无后台任务/LaunchAgent 时的默认展示态 | 与 `notify` 一致，仅在显式检查或手动调用时触发诊断与 pending 记录 | 零后台进程、零预建触发器 |
| **`auto`** | `prefs.json` 为 `auto`（或重装时检测到既有已开启的 LaunchAgent / 计划任务而保留） | macOS 通过 `AntigravityThemeAutoHeal.app` + `LaunchAgent`（`WatchPaths`），Windows 通过登录 + 每 4 小时计划任务，在宿主升级覆盖 `app.asar` 后自动重新注入 | 会在后台自动修改 `app.asar`；若 macOS 未授予「App 管理」权限则会安全报错并退出（`PERMISSION_DENIED`，退出码 `3`） |
| **`notify (legacy-off)`** | 执行 `--disable-auto-heal` / `-DisableAutoHeal` 后记录 `disabledByUser = true` | 卸载后台触发器并切回 `notify`，**保留历史日志与 `AntigravityThemeAutoHeal.app`** | 再次开启无需重新在 macOS「App 管理」中勾选授权 |

- **模式切换命令**：开启自动修复请运行 `./install.sh --enable-auto-heal`（Windows：`install.ps1 -EnableAutoHeal`）；停用请运行 `./install.sh --disable-auto-heal`（Windows：`install.ps1 -DisableAutoHeal`）。
- **macOS `AntigravityThemeAutoHeal.app` App Management 一次性授权步骤**：
  1. 执行 `--enable-auto-heal` 时，安装器会在本机现场生成薄壳 `~/Library/Application Support/antigravity-theme/AntigravityThemeAutoHeal.app`（优先调用本机 Xcode CLT `clang` 编译极简启动器，未装 CLT 时自动回退 `/usr/bin/osacompile` 并以标识符 `com.django9944.antigravity-theme.autoheal-helper` 做本机 ad-hoc 签名），发布包内绝不包含预编译 Mach-O 二进制。
  2. 前往 **系统设置 -> 隐私与安全性 -> App 管理**，勾选启用 **AntigravityThemeAutoHeal.app**（仅需首次授权一次）。
  3. 后续 `--update` 与常规重装都会复用既有 `.app` 保持 CDHash 不变以保活授权；仅显式传入 `--rebuild-auto-heal-helper` 时才会重建重签。`--auto-heal` 执行前会校验 `engine/` 目录必须为 `0700` 且归属当前用户，否则拒绝执行（退出码 `3`，记录 `event=autoheal.unsafe_engine_dir`）。

#### Python 回退引擎（`core/asar_patcher.py`）支持范围

- **macOS（`install.sh`）**：优先使用系统 `node` 或客户端内置 Electron 运行时（`ELECTRON_RUN_AS_NODE=1`），无可用 Node.js 时自动回退至 `python3 core/asar_patcher.py` 完成全部离线 ASAR 操作（`inspect`、`inject`、`strip`、`verify-patched`、`verify-clean`、`doctor`）；在线更新与 Ed25519 验签（`--update`）强制依赖 Node.js（`core/updater.js`）。
- **Windows（`install.ps1`）**：使用宿主内置 Electron 运行时或系统 `node`，Windows 发布包不携带 `core/asar_patcher.py`；CI 双实现一致性测试在 Windows 缺少 `python3` 时显式标记跳过（`skipped`）。

#### 安装器与补丁引擎退出码说明

| 退出码 | 含义 | 常见触发原因 |
| :---: | :--- | :--- |
| `0` | 成功 | 安装/更新/卸载或只读诊断正常完成 |
| `1` | 通用失败 | 参数错误、依赖文件缺失或写路径互斥锁等待超时（`30s`） |
| `2` | 诊断不通过 / 锚点缺失 | `app.asar` 找不到启动锚点、宿主启用 ASAR Integrity Fuse 或完整性越界 |
| `3` | 权限受限 | macOS TCC `EPERM`、只读 DMG 卷（`EROFS`）或文件锁/ACL 受限（`EACCES`） |
| `4` | 远端发布包验证失败 | Ed25519 签名、`SHA256SUMS.txt` 或平台文件白名单校验未通过 |
| `5` | 协议版本不匹配 | 写操作（`inject`/`strip`）遇到 `proto > SUPPORTED_PROTOCOL` |
| `6` | 本地载荷完整性校验失败 | `block` 策略下在修改 `app.asar` 前发现载荷被篡改或缺失 |

## 主题色系矩阵（7 大色系 × Dark / Light = 14 款变体 + `Stock`）

| 色系 (`Family`) | 暗色 ID（中文名） | 亮色 ID（中文名） | 主色调 (`OKLCH`) | 视觉气质与材质 |
| :--- | :--- | :--- | :--- | :--- |
| **Orbital（星轨 · 旗舰）** | `antigravity-dark`（星轨暗夜） | `antigravity-light`（星轨云瓷） | `255°` 无重钴蓝 | 星轨岩板 / 云瓷磨砂玻璃 |
| **Prism（棱光）** | `antigravity-prism-dark`（暗夜棱光） | `antigravity-prism-light`（流光棱镜） | `256°` 四点极光 | 靛蓝岩板与净白瓷面 · 四点光谱极光 |
| **Zenith（天穹）** | `antigravity-zenith-dark`（天穹深蓝） | `antigravity-zenith-light`（天穹澄蓝） | `236°` 深空蔚蓝 | 深空天穹澄澈蔚蓝极光玻璃 |
| **Lagoon（沧澜）** | `antigravity-lagoon-dark`（沧澜暗青） | `antigravity-lagoon-light`（沧澜青瓷） | `184°` 翡翠暗青 | 沧澜暗青与青瓷矿石玻璃 |
| **Solar（日珥）** | `antigravity-solar-dark`（日珥暮橙） | `antigravity-solar-light`（曦光暖橙） | `42°` 黑曜暮琥珀 | 日珥暮橙与曦光暖珀玻璃 |
| **Nova（绯星）** | `antigravity-nova-dark`（绯星绛夜） | `antigravity-nova-light`（绯星初霞） | `16°` 勃艮第玫红 | 绯星绛夜与初霞玫红玻璃 |
| **Nebula（星云）** | `antigravity-nebula-dark`（星云夜紫） | `antigravity-nebula-light`（星云霞紫） | `294°` 暮光薰衣草紫 | 星云夜紫与浅薰衣草霞紫玻璃 |
| **Stock（官方原版）** | `stock` | `stock` | 原厂默认 | `current.js` 运行时无痕剥离恢复 |

前往 **[三栏交互仿真预览台 ↗](https://django9944.github.io/antigravity-theme/preview/)** 在线体验全套 14 款变体、极光网格背景、Settings 弹窗与透明 Portal 下拉框、嵌套子菜单、`alertdialog` 确认弹窗、内置浏览器分屏、`#FFFFFF` / `#000000` 极限壁纸对比度测试及 `Reduced Transparency` 实机效果。

## 为什么选择 Antigravity Theme？（核心架构与安全亮点）

- **科学对比度门禁（`OKLCH` + `APCA`/`WCAG 2.1`）**：全部 14 套变体均在纯白 `#FFFFFF` 与纯黑 `#000000` 极端壁纸下通过自动化 `APCA`（`L1 ≥ 75`、`L2 ≥ 60`、`L3 ≥ 45`）与 `WCAG 2.1` 校验，并提供不透明 `@media (prefers-reduced-transparency: reduce)` 降级保护。
- **跨平台免重签 ASAR 引擎（`core/asar-patcher.js`，`Hook v4`）**：精确重算 ASAR 头部 JSON 偏移与文件级 / 4 MB 分块 `SHA-256` 校验和，不改动主二进制、`Info.plist` 与 `_CodeSignature`，依托宿主 `designated requirement` 保留正常启动与 macOS 辅助功能、录屏等 TCC 权限；完整应用包 `CodeResources` 封印校验（seal verification）在补丁期间会提示资源已修改，运行 `--uninstall` 可字节级恢复。
- **自动自愈与安全热更新（`core/updater.js`）**：更新前强制核验 `SHA256SUMS.txt`；当 `hookVersion` 不变时执行免重启热替换 `current.{css,js}`；执行 `--uninstall` 可字节级还原 `app.asar.stock`。
- **双路官方上游自动巡检**：`.github/workflows/upstream-sync.yml` 每周监测官方更新日志 CSS 变量，`.github/workflows/antigravity-watch.yml` 每日拉取官方 Electron 安装包实测真实 `app.asar` 注入兼容性。
- **单一管线多端 Design Token 导出（`@django9944/antigravity-theme`）**：同一份 TypeScript `SemanticIR` 确定性编译生成 `theme.json`（W3C DTCG）、`variables.css`（`--color-*` 与 `--agy-*`）、`code-theme.json`（Shiki）、`mermaid.json` 与桌面端运行时 `dist/runtime/current.{css,js}`。

### 代码签名影响与受影响部署场景

修改 `app.asar` 会使宿主应用包 `Contents/_CodeSignature/CodeResources` 封印校验（seal verification）报告资源变更（详见 [`SECURITY.md#code-signature-impact`](./SECURITY.md#code-signature-impact)）。以下三类受严格签名校验约束的场景不建议部署 ASAR 注入：

| 受影响部署场景 | 影响与说明 |
| :--- | :--- |
| **MDM 管控设备** | 强制执行 `codesign --verify --deep --strict` 合规策略的 MDM 环境会将 `app.asar` 变更判为封印校验失败。 |
| **依赖签名校验的安全软件** | 对完整应用包执行 `CodeResources` 完整性巡检的 EDR / 安全代理可能会拦截或隔离已打补丁的应用。 |
| **需公证分发的二次分发** | Apple 公证（Notarization）要求整包密封签名完整，修改后的 `.app` 无法直接通过公证或二次分发。 |

## Release 三端产物与 NPM 子路径导出

| 资产文件名 | 适用场景 | 包含内容 |
| :--- | :--- | :--- |
| `antigravity-theme-v<ver>.zip` | 设计系统与工具链集成 | 完整 `dist/`（14 套 DTCG/CSS/Shiki/Mermaid + `runtime/`）、`LICENSE`、`README*`、`CHANGELOG.md` |
| `antigravity-theme-v<ver>-macos.zip` | macOS 桌面用户 | `install.sh`、`lib/*.sh`、`i18n/*.sh`、`*.command`、`manifest.json`、`engine-files.json`、`core/{package.json,asar-patcher.js,asar_patcher.py,hook-body.js,updater.js}`、`dist/runtime/` |
| `antigravity-theme-v<ver>-windows.zip` | Windows 桌面用户 | `install.ps1`、`lib/*.ps1`、`i18n/*.ps1`、`*.bat`、`manifest.json`、`engine-files.json`、`core/{package.json,asar-patcher.js,hook-body.js,updater.js}`、`dist/runtime/` |
| `SHA256SUMS.txt` | 全局完整性校验 | 统一收录以上 3 个 ZIP 压缩包的 SHA-256 哈希值 |
| `SHA256SUMS.txt.sig` | 需要核验下载的用户 | 对 `SHA256SUMS.txt` 原始字节的 Ed25519 签名（一行 base64） |

### 核验下载文件

带签名的版本会附带 `SHA256SUMS.txt.sig`，每个 ZIP 和 npm 包还有 GitHub 构建来源证明。公钥列在 [`SECURITY.md`](./SECURITY.md#release-signing-keys) 和仓库 [`manifest.json`](./manifest.json) 的 `releaseSigningKeys` 中。请从仓库获取公钥，不要用待核验压缩包里的公钥。在下载文件所在的目录运行：

```bash
# 1) 验证签名（Node.js 18+），把 <publicKey> 换成 SECURITY.md 中的 base64 公钥
node -e 'const c=require("crypto"),f=require("fs");const k=c.createPublicKey({key:Buffer.from(process.argv[1],"base64"),format:"der",type:"spki"});const s=Buffer.from(f.readFileSync("SHA256SUMS.txt.sig","utf8").trim(),"base64");const ok=c.verify(null,f.readFileSync("SHA256SUMS.txt"),k,s);console.log(ok?"OK":"BAD");if(!ok)process.exitCode=1' '<publicKey>'

# 2) 核对已下载压缩包的校验和
shasum -a 256 -c SHA256SUMS.txt --ignore-missing    # Linux：sha256sum -c SHA256SUMS.txt --ignore-missing

# 3) 查看构建来源证明（GitHub CLI）
gh attestation verify antigravity-theme-v<ver>-macos.zip --repo Django9944/antigravity-theme
```

也可以用 OpenSSL 3（macOS 自带的是 LibreSSL，不支持 Ed25519，可用 `brew install openssl@3` 安装）。把 `SECURITY.md` 中的 PEM 公钥保存为 `release-signing.pub.pem`，然后运行 `base64 -d < SHA256SUMS.txt.sig > sig.bin && openssl pkeyutl -verify -pubin -inkey release-signing.pub.pem -rawin -in SHA256SUMS.txt -sigfile sig.bin`。

在线更新器已强制校验 Ed25519 签名（`SHA256SUMS.txt.sig`，基于本地已安装的 `releaseSigningKeys`）、`SHA256SUMS.txt` 校验和、精确平台包名及文件白名单；密钥轮换与从旧版 `0.2.x` 升级时的一次性自举窗口见 [`SECURITY.md`](./SECURITY.md#release-signing-keys)。

- **NPM 包主页**：[`@django9944/antigravity-theme`](https://www.npmjs.com/package/@django9944/antigravity-theme)（`pnpm add @django9944/antigravity-theme`）
- **NPM 索引清单**：[`dist/manifest.json`](./dist/manifest.json)（`@django9944/antigravity-theme/manifest.json`）
- **NPM 桌面运行时**：`@django9944/antigravity-theme/runtime/current.css` · `@django9944/antigravity-theme/runtime/current.js`
- **NPM 分变体 Token**：`@django9944/antigravity-theme/<variant-id>/{variables.css,theme.json,code-theme.json,mermaid.json}`

## 当前项目状态与本地开发

- **当前版本**：`v0.5.15`
- **发布渠道**：[GitHub Releases](https://github.com/Django9944/antigravity-theme/releases) 与 [npm（`@django9944/antigravity-theme`）](https://www.npmjs.com/package/@django9944/antigravity-theme)
- **开源协议**：[MIT License](./LICENSE)

### 已知可用版本矩阵

| 宿主版本 | 主题版本 | 最低可直升版本 | 验证日期 | 来源 |
| :--- | :--- | :--- | :--- | :--- |
| `2.38.0` | `v0.5.0` | `v0.3.5` | `2026-12-07` | macOS 真机实测 + `antigravity-watch.yml` |
| `2.38.0` | `v0.4.0` | `v0.3.5` | `2026-12-07` | macOS 真机实测 + `antigravity-watch.yml` |
| `2.38.0` | `v0.3.5` | `v0.2.8` | `2026-12-06` | macOS 真机实测 + `antigravity-watch.yml` |
| `2.38.0` | `v0.3.4` | `v0.2.8` | `2026-12-04` | `antigravity-watch.yml` (PR #66) |

```bash
pnpm install
pnpm typecheck
pnpm build            # 编译 14 套 OKLCH 主题与 dist/runtime/current.{css,js}
pnpm lint             # 对 src/、core/、scripts/、tests/ 执行 Biome 静态检查与零增量抑制门禁
pnpm audit:css        # 宿主 CSS 选择器双向审计（命中率与透明 Portal 防误命中）
pnpm check:docs       # 校验文档中代码签名、TCC 与 1.0 门槛表述准确性
pnpm test             # 运行 DTCG/CSS Schema、APCA/WCAG 对比度、Shiki 与脚本回归测试（Vitest）
pnpm test:asar        # 运行零外部依赖的跨平台 ASAR 与沙盒安装器测试
pnpm test:summary     # 输出 Vitest 与 ASAR 双行测试统计汇总
pnpm doctor           # 一键诊断本机 Antigravity 客户端 app.asar 兼容性
pnpm check:host-compat -- --json
pnpm pack:release     # 打包标准包、macOS 包、Windows 包及 SHA256SUMS.txt
pnpm sync:readme      # 从 CHANGELOG.md 同步发版历史到中英文 README
pnpm preview          # 在 http://127.0.0.1:4173/preview/ 启动三栏交互仿真预览台
```

## 版本迭代记录（Release History & Iteration Log）

> 每次版本迭代发布（`pnpm sync:readme` / `pnpm ci:version`）时自动从 [`CHANGELOG.md`](./CHANGELOG.md) 同步生成。

<!-- RELEASE_HISTORY:START -->

### [v0.5.15](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.15) （当前最新版本 / Latest）

- 自动补丁发版：build(deps-dev): bump the dev-dependencies group with 2 updates (#176) (`a3ceb84`)

### [v0.5.14](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.14)

- 自动补丁发版：fix(runtime): support localized and tiling maximized side-pane occlusion (#173) (`2e214eb`)

### [v0.5.13](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.13)

- 自动补丁发版：fix(autoheal): release write lock in finally block on Windows (#170) (`f7dd77c`)

### [v0.5.12](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.12)

- 自动补丁发版：chore(host): sync verifiedHostVersion to 2.43.0 (#164) (`116248a`)

### [v0.5.11](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.11)

- 自动补丁发版：fix(runtime): unify autoheal contracts, eliminate streaming rAF wakeups, and parallelize ASAR tests (#158) (`a6fbdd0`)

### [v0.5.10](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.10)

- 自动补丁发版：feat(runtime): add bilingual switcher i18n, platform alert commands, and migrate switcher styles to CSS (#156) (`1b9102a`)

### [v0.5.9](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.9)

- 自动补丁发版：chore(host): sync verifiedHostVersion to 2.41.3 (#146) (`241ec53`)

### [v0.5.8](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.8)

- 自动补丁发版：fix(runtime): move Windows/Linux fallback capsule to bottom-right and flip dropdown upward (#143) (`a51ce3b`)

### [v0.5.7](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.7)

- 自动补丁发版：refactor(runtime): deepen Token-First slimming in host-surfaces.css (#141) (`37efdf2`)

### [v0.5.6](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.6)

- 自动补丁发版：chore(host): sync verifiedHostVersion to 2.41.1 (#135) (`db1190d`)

### [v0.5.5](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.5)

- 自动补丁发版：feat(runtime): surface macOS auto-heal TCC alerts in theme switcher (#133) (`3696628`); refactor(core): split oversized runtime, palette, adapter, and test helper modules (#130) (`3c23076`)

### [v0.5.4](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.4)

- 自动补丁发版：refactor(runtime): fix 2.40.0 pane.maximize health, expand DOM fixtures, zero-warning lint, and polish doctor UX (#123) (`1664a4e`)

### [v0.5.3](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.3)

- 自动补丁发版：chore(host): sync verifiedHostVersion to 2.40.0 (#116) (`3386ce1`); fix(installer): guard missing Uninstall registry properties under StrictMode (#115) (`118b2d0`)

### [v0.5.2](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.2)

- 自动补丁发版：fix(installer): upgrade legacy 1.0.0 auto-heal helper app on reinstall (#110) (`0573ceb`)

### [v0.5.1](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.1)

- 自动补丁发版：perf(runtime): compress embedded host CSS with lossless dictionary (OPT-18) (#105) (`1bb1b6b`)

### [v0.5.0](https://github.com/Django9944/antigravity-theme/releases/tag/v0.5.0)

- f356dcf: feat(runtime): add OS color-scheme auto-follow and lightweight appearance preferences (OPT-15)

### [v0.4.2](https://github.com/Django9944/antigravity-theme/releases/tag/v0.4.2)

- 自动补丁发版：refactor(css): consolidate host dark overrides via Token-First variables (OPT-14) (#98) (`746bb7b`)

### [v0.4.1](https://github.com/Django9944/antigravity-theme/releases/tag/v0.4.1)

- 自动补丁发版：refactor(runtime): modularize engine-template into build-time modules (OPT-13) (#96) (`a61c684`)

### [v0.4.0](https://github.com/Django9944/antigravity-theme/releases/tag/v0.4.0)

- 36b6616: Phase 3 milestone release (`v0.4.0`): Hook v4 with payload SHA-256 integrity & write locks, L1/L2 selector health monitoring & graceful fallback, ASAR protocol versioning (`proto=4`) with JS/Python parity, modular macOS/Windows installers derived from `engine-files.json`, default `notify` auto-heal mode, and locally signed macOS `AntigravityThemeAutoHeal.app`.

### [v0.3.12](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.12)

- 自动补丁发版：feat(autoheal): default to notify mode and add macOS Helper App (#91) (`5c28c9a`)

### [v0.3.11](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.11)

- 自动补丁发版：feat(installer): modularize install scripts and derive manifests from engine-files.json (#89) (`3545b3e`)

### [v0.3.10](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.10)

- 自动补丁发版：feat(core): enforce ASAR protocol version and cross-engine parity (#87) (`d582ebd`)

### [v0.3.9](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.9)

- 自动补丁发版：feat(runtime): split selector registry, add health probe and L1/L2 degradation (#85) (`445af33`)

### [v0.3.8](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.8)

- 自动补丁发版：feat(core): upgrade to Hook v4 (proto=4) and add payload trust boundary (#83) (`235344e`)

### [v0.3.7](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.7)

- 自动补丁发版：test(asar): add negative corruption tests and dual-line test summary (#78) (`058e43b`)

### [v0.3.6](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.6)

- 99c2896: Allow transitional `engine-files.json`, single-level `lib/*.{sh,ps1}`, and `i18n/*.{sh,ps1}` files across all updater allowlist checkpoints (`assertStagingAllowlist`, `applyUpdate`, and `copyDirContents`) so `>= v0.3.5` installations can self-update cleanly to `v0.5.0`.

### [v0.3.5](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.5)

- 8d91671: Prevent floating portal rules from painting transparent Settings dropdown backdrops, overlays, and positioner wrappers opaque while keeping dropdown menus and submenus 100% opaque.

### [v0.3.4](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.4)

- 自动补丁发版：chore(host): sync verifiedHostVersion to 2.38.0 (#66) (`903f31c`)

### [v0.3.3](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.3)

- 734c512: Unify all floating menus, submenus, popovers, dropdowns, and confirmation modals to 100% opaque surfaces and restore visible hover/focus backgrounds on secondary modal buttons such as Cancel.

### [v0.3.2](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.2)

- 5e9382f: Prevent confirmation dialogs and nested Base UI submenus from bleeding background text through by excluding dialog popups from `[data-base-ui-portal]` popover rules and raising modal/popover surface opacity.

### [v0.3.1](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.1)

- ae706a6: Harden Windows `install.ps1`: enable `Set-StrictMode -Version Latest`, quote empty arguments as `""` in `Format-CmdArg`, decode OEM output for Windows system commands (`schtasks.exe`), relaunch using the current PowerShell host executable (`Get-CurrentPowerShellExe`), align the running-client close prompt default to `Y` with `install.sh`, unregister scheduled tasks before deleting theme/engine directories even if theme files are locked, and separate final-verify rollback execution from failure reporting.
- 6baf136: Skip full-document modal and maximize-button `querySelectorAll` scans in `structObs` during streaming frames unless added or removed nodes match modal or maximize-pane selectors, and merge the duplicate maximize-button queries into `syncMaximizeControls`.
- 5b36ce4: Replace the boolean runtime singleton guard with versioned `window.__antigravityThemeEngine` lifecycle management (`dispose()` via `AbortController`, observer disconnects, timer/DOM/guard cleanup, and `pagehide` listener) and consolidate repeated toolbar and modal DOM selectors.

### [v0.3.0](https://github.com/Django9944/antigravity-theme/releases/tag/v0.3.0)

- fc81f60: Upgrade desktop ASAR hook to `v3`: resolve theme payloads strictly from absolute `electron.app.getPath('userData')` and platform `HOME`/`APPDATA` paths instead of `process.resourcesPath`, stop writing `Resources/custom-theme` into the Antigravity application bundle, and clean up legacy bundle theme directories during install/uninstall so subsequent hot-updates require zero bundle write privileges.
- 9c79d30: Add English default CLI output with automatic Chinese (`zh*`) localization to `install.sh` and `install.ps1` (overridable via `AGT_LANG`), and ship English `check-update.command` / `check-update.bat` launchers alongside `检查更新.command` / `检查更新.bat`.
- 136a4f6: Write stock ASAR backups atomically with hash verification and metadata backfill, fsync rebuilt ASAR archives before closing, and report truthful rollback results without rolling back an unmodified `app.asar`.
- f63a9a9: Classify `install.sh` bundle write failures into `EPERM`, `EROFS`, and `EACCES` (exiting with code `3`) with actionable macOS App Management (`系统设置 → 隐私与安全性 → App 管理`), read-only volume/SIP, and `sudo` guidance instead of prompting with a generic error.
- 9df21a2: Require explicit `AGT_NODE_OK` token and a 10-second timeout during installer JS runtime probes, probe runtimes only in engine modes, parse `core/updater.js --format env` in a single invocation, and report `RunAsNode` fuse state in `doctor`.
- 2124ee2: Make hot updates transactional in `core/updater.js` (`applyUpdate` stages and verifies all target files before swapping them, commits `manifest.json` strictly last, and rolls back swapped files in reverse order on failure) and check target write permissions prior to downloading updates in `install.sh` and `install.ps1`.
- 5826d71: Register Windows auto-heal scheduled tasks using `Register-ScheduledTask` with interactive current-user logon + 4-hour triggers, battery execution settings, a 10-minute execution limit, and `conhost.exe --headless` support on Windows 11 22H2+, migrating prior `schtasks` definitions cleanly.
- ee7fdd8: Populate host base/dark stylesheets lazily on first activation, deduplicate constant tokens across variants, and compact embedded CSS in `current.js`.
- 19d424a: Route all frosted-glass `backdrop-filter` declarations through custom properties cleared under `prefers-reduced-transparency: reduce`, including the theme switcher dropdown.
- 6ba5bff: Revalidate cached, fetched, and DOM-stored release URLs against `https://github.com/<owner>/<repo>/releases...` before rendering or opening the update banner, falling back to the repository's `/releases/latest` page.
- 60a9e1f: Leave native titlebar, theme color, and modal chrome untouched while in Stock mode, restore once on Stock switch, and add `oklch()` / `lab()` support to runtime color parsing.
- eaa5d2c: Restore a visible `:focus-visible` ring on the titlebar theme switcher button and menu items, and include the update banner as a keyboard-reachable `menuitem` in the dropdown menu.

### [v0.2.8](https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.8)

- 92f9937: Enforce Ed25519 release signature verification, exact platform asset matching, ZIP central-directory safety checks, manifest schema validation, and platform file allowlists in `core/updater.js` (fail closed on verification failure with exit code 4).

### [v0.2.7](https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.7)

- baa06ad: GitHub releases now include `SHA256SUMS.txt.sig`, an Ed25519 signature over `SHA256SUMS.txt`, plus build provenance attestations for every ZIP and the npm tarball. The desktop `manifest.json` lists the public keys in `releaseSigningKeys`, and the README explains how to verify a download by hand. The updater does not require the signature yet.

### [v0.2.6](https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.6)

- e9ab75a: Auto-heal now runs from a stable engine directory (`~/Library/Application Support/antigravity-theme/engine` on macOS, `%LOCALAPPDATA%\antigravity-theme\engine` on Windows) that every install refreshes, and existing LaunchAgents and scheduled tasks, including legacy ones, are repointed at it. This fixes macOS auto-heal failing silently with `Operation not permitted` and stale tasks restoring old theme files after a reinstall. Each run logs one timestamped result, a missing anchor is retried, and `--doctor` reports the auto-heal status.
- a2cda43: Uninstall no longer restores a stale `app.asar.stock` over an updated Antigravity host: it strips the hook from the current `app.asar`, uses the backup only when `app.asar.stock.json` confirms the same host version and SHA-256, and otherwise leaves `app.asar` untouched.

### [v0.2.5](https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.5)

- 自动补丁发版：fix(scripts): normalize CHANGELOG preamble after changeset version (`d9df3ed`); test(scripts): add preview server security tests, parity gates, and align bilingual docs (`4c0005c`); perf(core): stream-parse ASAR headers, unify Windows backup path, and smooth auto-heal (`9791674`); fix(runtime): add WAI-ARIA menu keyboard nav, reduced-motion rules, and strict Stock scoping (`9dd3c65`); fix(installer): add Fuse guard to Python fallback, protect PS1 BOM, and unify check-update (`b127009`); fix(core): harden updater HTTPS redirect allowlist, payload caps, and staging tree checks (`a46698d`)

### [v0.2.4](https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.4)

- 修复打开内置浏览器侧边栏（`data-has-browser-hole="true"`）时极光网格（Aurora Mesh）主题背景消失的问题，将 `--shell` 变量同步至主题顶栏色，并修复深浅模式下 `[data-testid="browser-omnibox-pill"]` 选择器优先级冲突。

### [v0.2.3](https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.3)

- 自动补丁发版：优化 F16 语音呼吸动画为纯合成层渲染并新增 F20 Windows 每 4 小时定时自愈巡检（`73af415`）；修复 F9 xterm 终端桥接对 Proxy 根样式声明的捕获（`54e7dc6`）；为 F9 属性桥接增加快速路径并优化 F6 选区选择器（`e240f58`）；同步 `verifiedHostVersion` 至 `2.36.0`（`223a440`）。

### [v0.2.2](https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.2)

- 自动补丁发版：提升确认弹窗（Confirmation Modal）背景不透明度与毛玻璃模糊度（`b9ad054`）。

### [v0.2.1](https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.1)

- **桌面运行时质感与性能打磨**：改用纯黑悬浮投影与主题色系磨砂玻璃弹窗，解除总览面板与弹窗退场动画阻塞，优化折叠态模糊卸载与引擎体积，并完成 Hook v2 去重与安装器加固。
- **自适应首页预览与文档对齐**：新增明暗自适应 SVG 首页预览图与本地化发版历史同步，明确独立项目定位与安全/贡献治理规范。
- **上游 `2.35.2` 兼容校验与全自动发版链路**：验证 Antigravity `2.35.2` 实机 `app.asar` 注入与字节级剥离完全兼容，同步 `verifiedHostVersion` 与上游基线，支持官方发版后自动更新、小改动自动补丁发版（`v0.2.x`）与自动提 PR。

### [v0.2.0](https://github.com/Django9944/antigravity-theme/releases/tag/v0.2.0)

- **7 大主题色系 × Dark / Light（14 款 OKLCH 变体）+ `Stock` 还原**：在旗舰 `Orbital`（`antigravity-dark`、`antigravity-light`）基础上新增 6 大天文极光色系（`prism`、`zenith`、`lagoon`、`solar`、`nova`、`nebula` × Dark/Light），全量通过 APCA 与 WCAG 2.1 对比度门禁并支持无痕切回 `stock`。
- **模块化语义桌面运行时（`dist/runtime/current.{css,js}`）**：新增由 SemanticIR 编译的桌面运行时，提供极光多层网格玻璃、右上角悬浮主题胶囊切换器、双媒体胶囊、xterm ANSI 桥接及弹窗质感优化。
- **跨平台零重签 ASAR 安装器、自动自愈与安全热更新**：新增 `core/asar-patcher.js`、`core/updater.js`、macOS（`install.sh`、`*.command`、LaunchAgent 自愈）及 Windows（`install.ps1`、`*.bat`、计划任务自愈），支持 SHA-256 校验与字节级原厂还原。
- **升级版三栏预览工作台与三端发版流水线**：在 `preview/` 新增 7 色系选择器、极光网格背景舞台与仿真悬浮胶囊；`pack-release.ts` 同步输出标准包、`-macos.zip`、`-windows.zip` 与统一 `SHA256SUMS.txt`，并新增每日 `antigravity-watch.yml` CI 巡检。

### [v0.1.0](https://github.com/Django9944/antigravity-theme/releases/tag/v0.1.0)

- 初始 OKLCH Design Token 编译器与确定性多格式适配器（`theme.json`、`variables.css`、`code-theme.json`、`mermaid.json`）。
- Option A（`ADR-006`）高不透明度磨砂玻璃调色板：**Antigravity Dark（星轨岩板）** 与 **Antigravity Light（星轨云瓷）**。
- 交互式 Antigravity 2.0 Agent 桌面端三栏预览工作台（`preview/`）。
- 自动化 Schema、宿主 CSS 覆盖率、极限玻璃对比度（`APCA` + `WCAG 2.1`）、L5 聚焦环/边框、DOM 堆叠 Diff 及 Shiki Tier-1 代码高亮回归测试套件。

<!-- RELEASE_HISTORY:END -->

## 工程治理、安全边界与社区规范

| 目标 | 入口 |
| :--- | :--- |
| 产品愿景与不合并边界（`What We Will Not Merge`） | [`VISION.md`](./VISION.md) |
| AI Agent 协作与架构分层守则 | [`AGENTS.md`](./AGENTS.md) |
| 贡献指南与人类所有权签字规范（Human Ownership Policy） | [`CONTRIBUTING.md`](./CONTRIBUTING.md) |
| 安全模型、ASAR 信任边界与漏洞上报 | [`SECURITY.md`](./SECURITY.md) |
| 维护者职责与交接清单 | [`MAINTAINERS.md`](./MAINTAINERS.md) |
| 社区行为准则（Contributor Covenant v2.1） | [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md) |
| 第三方开源组件声明 | [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) |

## 开源协议

- Copyright (c) 2026 Django9944 and Antigravity Theme Contributors（[MIT License](./LICENSE) · [第三方组件声明](./THIRD_PARTY_NOTICES.md)）。
- **免责声明**：本项目为独立的非商业开源社区主题工具，与 Google 或 Antigravity 官方无关联。ASAR 补丁仅在本地修改 `app.asar` 样式入口且不改动 `Info.plist` 与 `_CodeSignature`，随时可通过 `--uninstall` 字节级恢复原厂状态。
