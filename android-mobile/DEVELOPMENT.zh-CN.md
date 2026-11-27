# ModMind 手机端开发手册

供接手本仓库的开发对话使用。每个新对话开始工作前完整读取本文及根目录设计规范；本文更新后重新读取。最后核对：2026-11-03。命令默认在仓库根目录的 **PowerShell 7.3+（pwsh）** 执行，除非另有说明；内联 Node 示例依赖它保留原生参数中的引号，不直接照搬到 Windows PowerShell 5.1。

## 1. 先确认工作目录与任务范围

```powershell
Get-Location
git status --short
git branch --show-current
git remote -v
git config --get branch.codex/mobile.remote
git config --get branch.codex/mobile.merge
```

- 本机手机目录：`E:\waterpail\桌面\新建文件夹\modmind-mobile`。本地仍是共享 Git 历史的 worktree，分支 `codex/mobile`；其上游为 `mobile/main`，手机远端为 `https://github.com/waterpail114514/modmind-mobile.git`。手机独立远端的默认分支是 `main`，与本地分支名不同。
- 本机 `origin` 指向桌面仓库，兄弟目录 `../modmind` 也属于桌面工作区。不要凭默认 `origin` 或 `main` 名称决定推送目标，不要为了手机任务切换、清理或覆盖桌面工作。新克隆可能只有 `origin/main`，以本次实际检查为准。
- 本机根 `node_modules` 已改为手机工作区的独立依赖目录，手机包的依赖仍在 `android-mobile/node_modules`。其他工作区若用 junction，安装或清理前先检查真实目标。已有可用依赖时不用每轮重新安装。
- 先看任务相关服务与现有测试，再改代码。只做文档时无需连接手机、改安装包、运行收费 AI 或完整构建。保留其他对话的改动及暂存状态。
- 产品主线是模组制作、整合包制作中的工作台和灵感台；图像、模型、文件、构建结果按当前任务接入，设置集中收纳。保持极简。桌面规范中的 1080px 最小窗口不适用于手机；手机需要检查实际窄屏、输入法和系统返回。

## 2. 结构、标识与端口

| 项目 | 当前值 / 入口 |
| --- | --- |
| 应用名 / 安装 ID | ModMind / `dev.modmind` |
| 原生命名空间 / 启动 Activity | `dev.modmind.mobile` / `dev.modmind/dev.modmind.mobile.MainActivity` |
| 系统门槛 | `minSdk 29`，ARM64；`compileSdk` / `targetSdk` 为 35，以 `android/app/build.gradle` 为准 |
| 原生壳 | `android-mobile/android/app/src/main/java/dev/modmind/mobile/` |
| 页面 / 原生桥 | `android-mobile/src/` / `src/bridge.ts` |
| 本地业务与 MCP | `android-mobile/backend/server.ts` 及同目录服务；共用 MCP 入口为根目录 `modmind-mcp-open-source/src/mcp-server.mjs` |
| 打包 / 运行时锁定 | `scripts/build.mjs`、`scripts/build-apk.ps1` / `runtime-lock.json`，均在 `android-mobile/` 内 |
| 页面地址 | `https://appassets.androidplatform.net/assets/web/index.html` |
| 手机本地服务 | 手机 `127.0.0.1:19086`，由应用前台服务启动 |
| 电脑到手机服务 | 电脑 `127.0.0.1:19087` → 手机 `19086`，使用 **adb forward** |
| WebView 检查 | 电脑 `19223` → 当前应用 PID 的 `webview_devtools_remote_<PID>`，由 `phone-page.mjs` 建立 |
| 私有业务数据 | `/data/data/dev.modmind/files/home/.modmind-mobile`，包括项目、历史、账号与缓存 |
| 内置程序逻辑目录 | `/data/data/dev.modmind/files/u`；实际可执行 ELF 来自安装后的 native library 目录 |

页面经受限 Java 桥访问同手机 Node 服务；不依赖电脑服务器、Termux 或云开发容器。AI / 图片仍调用在线模型服务；Gradle、Maven 等首次项目依赖不保证离线齐全。电脑用于开发、调试、打 APK，不是最终用户运行环境。

手机端功能优先让用户在 ModMind 内完成配置、运行和结果查看。先查阅电脑端 `main` 的对应实现，沿用适合的模块边界、业务协议与验收口径，再适配 Android 运行层。游戏与服务端测试从 `feature-plugins/testing` 的入口、测试会话和证据格式查起。外部工具可用于先导验证，纳入交付前优先复用已有服务或通过模块接入 ModMind 的任务流程。

基础 APK 保留主界面和通用能力。Java 运行时、游戏渲染器、较大的工具链与资源等优先按需提供，由 ModMind 管理版本、兼容性、完整性、空间、更新与清理。准备完成后的离线能力和首次下载分别验收。

`dev.modmind.mobile.pilot`、电脑 `19085` 和 Termux 是早期方案。不要把它们当作当前默认。`namespace` 与安装 ID 不同也不是错误，不要为“统一名称”改掉它们。

## 3. 连接手机：先验证传输，再验证应用

### 3.1 电脑环境与有超时的 ADB

本机已用过的工具路径如下；换机器先寻找现有 SDK，不要照抄成唯一安装位置。统一使用一个 ADB，避免多个版本争用 server。

```powershell
$env:ADB = 'D:\Codex\UserData\tools\android\adb-36.0.2\platform-tools\adb.exe'
$env:ADB_LIBUSB = '0'
$env:MODMIND_PACKAGE = 'dev.modmind'
$env:MODMIND_PHONE_PORT = '19087'
if (-not (Test-Path -LiteralPath $env:ADB)) { throw '请把 ADB 改为本机已有的 platform-tools/adb.exe 路径' }

# 普通 ADB 操作 10 秒超时；安装前临时调为 120 秒。
function Invoke-MobileAdb {
    node --input-type=module -e 'import {execFileSync} from "node:child_process"; try { execFileSync(process.env.ADB,process.argv.slice(1),{stdio:"inherit",timeout:Number(process.env.MODMIND_ADB_TIMEOUT_MS||10000)}) } catch { process.exitCode=1 }' -- @args
    if ($LASTEXITCODE -ne 0) { throw 'ADB 操作失败或超时，先排查连接，不连续重试业务操作' }
}
Invoke-MobileAdb version
Invoke-MobileAdb devices -l
Invoke-MobileAdb -d get-state
Invoke-MobileAdb -d shell echo modmind-adb-ok
```

`ADB_LIBUSB=0` 是本机既有排查配置，不是所有电脑都必须设置。设备序列号只用于本机选择，不放入公开报告。只有一台 USB 手机时使用 `-d`；多台手机或无线连接时明确选择 `-s <目标序列号>`，现有 helper 的 `-d` 也需要相应调整，不能混用目标。

OPPO 端开启开发者选项和 USB 调试，用可传输数据的线连接，解锁后接受 RSA 调试授权。只在手机确有安装确认或登录授权时请用户操作；开发工具不能代替系统密码验证。USB 调试和应用安装许可是两回事。

### 3.2 分层排查，避免反复让用户换线

| 现象 | 先检查什么 / 下一步 |
| --- | --- |
| 找不到设备 | USB 调试、数据连接模式、Windows 驱动、接口、线缆；本机是否选错 ADB |
| `unauthorized` | 手机解锁并确认 RSA 授权；必要时重新连接。只有这类问题需要手机授权 |
| `offline` 或 shell 超时 | 先保存错误和操作，用同一 ADB 做一次 `-d reconnect`，稍后重试最小 shell 命令 |
| `get-state=device`，shell 仍超时 | 只说明 transport 被登记，不代表命令链路健康；不要据此修改应用或认定是线坏了 |
| shell 正常，应用服务不通 | 检查应用是否启动、服务是否退出、正确端口转发、鉴权和 `runtime.log` |
| RPC 正常，CDP 不通 | 检查是否 debug 包、应用 PID 是否变化、19223 转发是否过期、屏幕与 WebView 是否可响应 |
| 只在切后台 / 锁屏后停止 | 分开记录厂商耗电限制、前台服务和进程回收；不能据此解释全部 ADB 故障 |

重连和普通命令必须有超时，安装一般最多等 120 秒；同一故障连续两次仍无进展，就停止高成本重试，继续电脑端检查并标注真机未验。不要同时启动多个安装、重启或端口转发任务。不要无差别杀光 Java / Node / ADB；`kill-server` 会影响其他调试会话，仅在确认影响范围后作为后续排查。

有线确实不稳定时，可在支持无线调试的设备上按[官方 ADB 配对流程](https://developer.android.com/tools/adb#connect-to-a-device-over-wi-fi)连接；需要手机显示的配对信息，不猜地址、不关闭鉴权、不把本地服务开放到局域网。无线连接后现有 `-d` 脚本不能直接沿用。

### 3.3 启动与鉴权健康检查（debug 包）

确认当前没有需要保留的运行中 AI、构建或图片任务，再重启应用。`force-stop` 会中断这些任务。

```powershell
Invoke-MobileAdb -d shell am force-stop dev.modmind
Invoke-MobileAdb -d shell am start -n dev.modmind/dev.modmind.mobile.MainActivity
Invoke-MobileAdb -d forward tcp:19087 tcp:19086
```

应用可能需要解包和启动，先轮询健康检查，不能启动后立即调用 RPC 就宣布失败。以下示例不输出 token 或账号内容，最多约 30 秒：

```powershell
node --input-type=module -e '
import {phoneToken} from "./android-mobile/scripts/phone-rpc.mjs";
const token=phoneToken();
let ready=false;
for(let i=0;i<20;i++){
  try{
    const response=await fetch("http://127.0.0.1:"+process.env.MODMIND_PHONE_PORT+"/health",{headers:{"x-modmind-token":token},signal:AbortSignal.timeout(1000)});
    if(response.status===401)throw Error("本地鉴权失败");
    if(response.ok){const value=await response.json();console.log(JSON.stringify({connected:value.connected,version:value.version,platform:value.platform}));ready=true;break}
  }catch(error){if(error.message==="本地鉴权失败")throw error}
  await new Promise(resolve=>setTimeout(resolve,500));
}
if(!ready)throw Error("本地服务未就绪；检查原生启动错误、日志和 ADB 链路");
'
```

`/health` 同样需要 `x-modmind-token`。`phoneToken()` 从 debug 应用的私有 SharedPreferences 读取；当前文件名是 `shared_prefs/mobile.MainActivity.xml`，由 helper 处理，不手写另一套解析。不要打印该文件、`runtime.json`、账号配置或 token；helper 可以在进程内使用凭据。发布包拒绝 `run-as` 是预期行为。

排查启动错误时，只取当前应用有关的日志并脱敏。debug 下可读取 `files/home/.modmind-mobile/runtime.log`；Node 启动前的异常可能仅出现在页面 `environment.message` 或 Logcat，不一定写入该日志。

### 3.4 页面检查与截图

debug 安装并打开应用后，复用 `scripts/phone-page.mjs` 的 `phonePage()` 连接实际 WebView；它按当前 PID 建立 CDP 转发，选择 appassets 页面，结束时 `close()`。重启 / 覆盖安装后重新连接，不能复用旧 PID。官方说明见 [WebView 调试](https://developer.android.com/develop/ui/views/layout/webapps/debugging)。

优先使用可访问名称定位控件，检查 `pageerror`、当前 DOM 和布局，再执行少量真实触摸验证。旧 OPPO 脚本采用 DPR=3、状态栏偏移 120 个物理像素；这是单设备参数，换设备 / 横屏 / 沉浸布局必须重新测量，不能照抄坐标。原生返回用 `input keyevent 4`，检查页面、弹层、系统选择器分别是否正确退出。

CDP 截图超时不等于应用业务失败。可在连接正常时改用原生截图并拉回本机：

```powershell
New-Item -ItemType Directory -Path android-mobile/test-results/current -Force | Out-Null
Invoke-MobileAdb -d shell screencap -p /data/local/tmp/modmind-current.png
Invoke-MobileAdb -d pull /data/local/tmp/modmind-current.png android-mobile/test-results/current/screen.png
```

实际查看图片后才能写视觉通过。账号页截图、消息内容、`inspect-phone.mjs` 打印的完整页面文本可能包含隐私，不能直接公开或提交。

## 4. 最顺畅的开发循环

### 4.1 先在电脑完成小循环

依赖缺失的新环境可分别在根目录、`android-mobile` 执行 `npm ci`；不要因手机开发去运行根 `npm run dev` 或根 `npm run build`，那是 Electron 工作流。已有本机 Node 24 可沿用，SDK/JDK 以构建配置要求为准。

本机 `build-apk.ps1` 默认工具根目录为 `D:\Codex\UserData\tools\android`，SDK 在其 `sdk` 子目录，Gradle 缓存在 `gradle-cache`，安全暂存目录为 `build/modmind-mobile-native`。脚本支持 `-ToolRoot` / `-SdkRoot`，以及 `MODMIND_ANDROID_TOOLS` / `ANDROID_SDK_ROOT` 环境变量。需要 Android SDK / Build Tools 35 和兼容 wrapper / AGP 的构建机 JDK；手机内置 JDK 不负责电脑打 APK。新机器的原生输入按 [README 的运行时准备](README.md#构建和复现)办理，不要只装 npm 包就声称具备全部离线打包环境。首次 SDK 或 Gradle 下载与日常复用缓存分开计时。

同机多个对话不要同时运行 APK 构建：脚本会重建同一个暂存目录，也会写同一套 `dist` / assets。先确认已有构建已结束。部分测试使用固定本地端口，同一脚本也不要并发运行；不要为端口冲突杀掉不属于本次任务的进程。

1. 找到业务服务、已有组件和测试；需要 AI 操作的能力同时考虑 MCP 发现、schema、只读 / 项目边界、回读验证。纯 UI 动效不新增工具。
2. 修改源码后执行移动类型检查。业务变更先跑相关隔离服务测试；纯视觉变更跑对应浏览器交互测试。
3. 浏览器测试依赖当前 `dist`，按“完成 build → 运行测试”顺序执行。不要在测试读取 `dist/web` 时并行 build：构建会清理输出，可能造成假白屏 / 丢资源。
4. 电脑检查稳定后再打 debug APK、安装真机。一次集中验证相关交互，避免每改一行就传二百多 MB 的包。

```powershell
node android-mobile/scripts/typecheck.mjs
node android-mobile/scripts/build.mjs
node android-mobile/scripts/test.mjs
```

类型脚本会分别输出 `mobileDiagnostics` 和 `externalDiagnostics`，退出 0 只表明移动诊断为 0。此前有“移动 0 / 外部 3”的记录；每轮使用实际输出，不将其描述为全仓零错误。

### 4.2 按变更选择测试，不机械全跑

| 改动 | 优先验证 |
| --- | --- |
| 项目、导入、归档、恢复点、权限 | `scripts/test.mjs`；另在 **android-mobile 目录**运行 `node scripts/test-projects.mjs`，后者部分路径依赖 cwd |
| 设置、账号作用范围、提示词 / Skills | `scripts/test-settings.mjs`、`scripts/test-settings-browser.mjs`；扫描 / 模型 UI 再看 `scripts/test-model-picker-browser.mjs` |
| AI 活动 / 时间线 | `scripts/test-activity.mjs`，再验证实际事件链和停止 / 重载 |
| 弹层、设置切换、动画 | `scripts/test-mobile-motion-browser.mjs`，再检查真机触摸、返回、键盘、减少动态效果 |
| Java、Manifest、权限、原生程序 | 完整 lint + APK 核验 + 真机启动 / 对应原生交互；浏览器 fixture 不能代替 |
| 导出 / 分享 | 实际文件导出与哈希核对、系统分享 URI 与接收目标；不能把“已打开分享面板”写作“已发送微信 / QQ” |

表中 `scripts/` 均指 `android-mobile/scripts/`。普通电脑脚本使用隔离 fixture；手机脚本可能改模型偏好、创建项目、写文件甚至发起真实在线 AI。运行前读脚本头部、前置条件和恢复逻辑。不要把全部 `test-*.mjs` 一次性执行，不自动运行收费模型或图片生成。

### 4.3 打包、覆盖安装 debug

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File android-mobile/scripts/build-apk.ps1 -Variant debug
$env:MODMIND_ADB_TIMEOUT_MS = '120000'
try {
    Invoke-MobileAdb -d install -r android-mobile/android/app/build/outputs/apk/debug/app-debug.apk
} finally {
    Remove-Item Env:MODMIND_ADB_TIMEOUT_MS -ErrorAction SilentlyContinue
}
```

脚本已运行资源 build、完整 `lintDebug`、Gradle assemble 和 `verify-apk.mjs`，无需前后重复全量 build。随后按第 3 节重启、等待健康检查，再验证页面。`adb install -r` 用于保留数据的重装，见[官方安装参数](https://developer.android.com/tools/adb#pm)。不要先 uninstall、`pm clear`，也不要为安装失败自动使用 `-d` 降级版本或更换 applicationId。

当前用 APK 资源发布页面，页面只允许 appassets 源；普通电脑 HTTP 页面没有原生桥。浏览器测试用 fixture 替代桥，不等于可以在手机随意打开 Vite 地址热更新。**没有经验证的独立版热更新捷径**，原生 / 页面 / 服务交付都应重新构建并核对 APK。

### 4.4 完成后恢复 release，再交付

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File android-mobile/scripts/build-apk.ps1 -Variant both
```

维护者环境生成 debug / release，并执行各自完整 lint。未配置维护者签名脚本的源码检出默认生成 debug。主要输出：

- `android-mobile/android/app/build/outputs/apk/{debug,release}/app-*.apk`。
- `android-mobile/android/app/build/reports/lint-results-{debug,release}.{xml,html}`。
- `release/ModMind-Mobile-<versionName>-build<versionCode>-arm64.apk` 及 `.sha256`，供交付。

`scripts/verify-preview-release-phone.mjs` 需要**先安装、启动同一版本的 debug 包并完成 19087 转发**。它先在内存读取本地 token 与账号 / 三处模型绑定 / 项目 ID / 设置基线，再覆盖 release、重启、等待服务、比较基线，并检查包不含 DEBUGGABLE。安装 release 后不要再次调用 `phoneToken()`：release 不允许 `run-as`。版本不同的旧 debug 包不满足脚本当前健康检查前提。

```powershell
node android-mobile/scripts/verify-preview-release-phone.mjs
```

脚本开始前确认无运行任务。build 30 起，结果在 `test-results/preview-release/<versionName>-build<versionCode>/result.json`。它验证 debug → release 的保留，不自动证明全部历史版本升级。发布包保持不可调试、关闭 WebView 检查；若恢复安装失败，明确告诉用户测试机可能仍是 debug，不能写“发布版真机验收完成”。

旧预览证书到正式证书的迁移在这台 OPPO 上已经完成。后续调试包使用隔离测试机或模拟器，保有用户数据的主设备继续通过同一正式签名升级。

用户指定本次显示版本为 `1.0.0-preview.3`，Android 构建号为 30。后续更新按 versionCode 比较，打包时由 Gradle 校对移动端版本并生成后端构建号。APK 名称包含构建号以区分旧版同名 Preview。正式发行使用 ModMind 长期证书；从旧 Preview 首次迁移可用系统安装器直接覆盖，账户与项目保留。构建入口为 `android-mobile/scripts/build-apk.ps1 -Variant release`。签名步骤读取当前用户的本机凭据，也支持由环境提供密钥库、证书轮换记录与口令。长期备份应包含密钥库、可单独恢复的口令及轮换记录；签名材料存放在源码树外。

发布流程由维护者单独运行。公开源码中的构建入口生成本地 APK。

## 5. 工具和旧脚本的边界

| 工具 | 使用要求 |
| --- | --- |
| `phone-rpc.mjs` | 调用前设 `MODMIND_PACKAGE=dev.modmind`、`MODMIND_PHONE_PORT=19087`、`ADB`；默认仍可能是 pilot / 19085。优先 import 后只打印脱敏摘要，不直接打印账号完整响应 |
| `phone-page.mjs` | 设置安装 ID / ADB；仅 debug；每次重启重新取得 PID，结束关闭 CDP |
| `inspect-phone.mjs` | 可用于 debug 页面定位；输出完整正文，日志可能包含账号与对话，需要脱敏 |
| `refresh-phone.mjs` | **旧 Termux / pilot 刷新方案**，不能用于当前独立版；`--backend-only` 也会操作旧环境 |
| `check-phone-liveness.mjs`、`verify-phone-artifacts.mjs` | 仍有 19085 等旧假设，先读实现并适配，不能仅设环境变量就认为端口都已更新 |
| `final-phone-snapshot.mjs` | 固定早期版本与 fixture 的历史验收脚本，不是当前通用收尾入口 |
| `build.mjs --backend-only` | 只产出部分电脑 dist 文件，不同步完整 APK assets，也不安装手机；不作为发布构建 |
| `RuntimeProbeActivity` | debug Manifest 才导出的原生工具探针；适合原生运行时变更，需检查每个命令退出码，不进入 release 启动流程 |

手机已有的测试项目名 / namespace 不是每台新机都有。遇到 fixture 缺失，建立独立测试项目或调整测试前提；不要改用户真实项目来凑脚本通过。

## 6. 兼容性必须分层验证

| 层面 | 要遵守的规则与实际验证 |
| --- | --- |
| Android Java API | 以 minSdk 而非电脑 JDK 判断可用性。完整 `lintDebug` / `lintRelease` 必跑；`NewApi` / `InlinedApi` 不能压掉或只用 lintVital 代替。新 API 采用旧系统等价实现或正确的 SDK 分支 |
| 系统 ART 与内置 JDK | Java Activity / Service 在系统 ART 上执行；项目构建用内置 JDK 21，两套不是同一核心库。P1 曾因 `Path.of()` 只在 API 34 起可用而在旧安卓启动失败，已改 `File.toPath()`。详见[兼容纠错](ANDROID-COMPATIBILITY.zh-CN.md)及[官方 Path API](https://developer.android.com/reference/java/nio/file/Path#of(java.lang.String,%20java.lang.String...)) |
| WebView / JS / CSS | Android 版本不等于 WebView 内核版本。记录实际 provider 与内核；Vite 转译语法不等于补齐所有浏览器 API。关注 `crypto.randomUUID`、dialog、inert、触摸事件、WebGL、字体与动态视口；能力不足要降级或明确提示，不能只在电脑 Chromium 通过 |
| ABI 与 ELF | 当前只有 arm64-v8a。桌面 Windows / Linux Node、JDK 二进制不能直接放手机；核验锁文件、依赖库、链接器、符号与最低运行要求。lint 不检查 native ELF 或整个 Node / JDK 的旧系统行为 |
| 程序路径 / targetSdk | 复用 native library 安装目录、链接和 `runtime-paths.c` 适配；不要改写 V8 快照、降低 targetSdk 或改为可写目录直接执行来掩盖问题 |
| 权限与系统行为 | 继续沿用已有通知权限、前台服务版本分支；验证拒绝通知、返回应用、进程被回收和重启恢复。厂商后台策略需要真机测试，不承诺锁屏永久运行 |
| 文件与分享 | 用系统选择器、MediaStore 和受限 FileProvider；检查取消、重名、越界、URI 只读授权。微信 / QQ 是否出现取决于接收端安装与系统选择器；未真实发送不能宣称送达 |
| 内存、存储与离线 | 首次解包、Gradle / Maven 缓存、构建峰值内存都要实际测。恢复点受数量 / 总量限制。无缓存首次离线构建与已缓存构建分别记录；AI / 图片网络失败不能破坏本地编辑 |
| Windows 构建 | 中文路径可能触发 Gradle / aapt 等工具问题；沿用脚本安全校验后的 ASCII 暂存目录。不能拼接跨 shell 删除，不删除未经校验的目录。不要把旧暂存 APK 当最新产物 |
| 鸿蒙 | 记录具体机型、系统版本、是否支持当前 Android APK、可用 Android API 与 WebView。具备 Android 兼容环境的设备也要逐机验证；不支持该安装格式 / 运行环境的设备不在当前 APK 交付范围，不能把一处 API 修复称为原生鸿蒙适配 |

最低系统门槛不是测试通过证明。原生启动或兼容修复至少争取 API 29、30–33、34+ 的实际覆盖，并记录具体版本；不能用 Android 16 OPPO 的一次成功代表 Android 10–13 全通过。鸿蒙单独列设备结果。模拟器可以验证框架、权限与页面，但普通 x86_64 模拟器无法自然覆盖当前仅 ARM64 的整套程序；没有匹配 ABI 的运行环境时如实标记，不能用浏览器模拟器冒充本地工具链验收。

目前完整运行证据主要来自 OPPO Reno12 Pro / Android 16。P1 修复的完整 lint 和 APK 静态核验已通过，低版本安卓 / 鸿蒙真机未在上一轮完成验收；具体以兼容记录与本轮新增证据为准。每次都记录当前事实，不把历史通过计数自动继承到新包。

## 7. 数据、提示词、证据与收尾

- 真机测试沿用账号、项目和历史，使用隔离 fixture，失败保留输入。不要为清环境卸载、清数据、重建账号、删除缓存；有破坏性需求时先核对用户授权和可恢复导出。
- 提示词、Skills 从当前分支的共享源和 `android-mobile/shared/desktopWorkflowSource.ts` 生成；不要读取兄弟桌面目录来偷偷同步。改源后运行准备 / 构建流程，核对指纹与资源数量，验证模型作用范围和只读边界。不要手改生成的 `dist/runtime/desktop-ai.json` 作为长期修复。
- UI 动效任务读取本仓库可用的 apple-design / animate 等技能，沿用已有 Sheet 和 Motion；验证退出、快速重复操作、草稿、原生返回和减少动态效果。截图静态正确不能代替交互通过。
- 证据放 `android-mobile/test-results/<主题>/`，保留版本、versionCode、APK 哈希、设备 API / WebView、命令退出码、实际步骤、失败与未验范围；此目录和 `state/` 不提交。纯文档任务做链接 / 路径 / 示例语法核对即可，不必重跑业务矩阵。
- token、账号密钥、私有对话、签名文件、完整私有诊断不提交，不输出到公开文档。在线调用先核对范围和成本；只读目录查询与真实收费生成分开记录。游戏测试需真的启动对应游戏，静态检查、Gradle test / JUnit 与成功编译不是游戏内验证。
- 收尾确认没有由本次测试遗留的运行任务，恢复本次改过的偏好和唤醒设置；移除本次自己建立的 19087 / 19223 转发，关闭自己的浏览器 / 服务。恢复 release 后确认不可调试。关机、锁机或发送到真实联系人只按用户当前有效要求执行，不继承已经完成的历史关机指令。
- 最终交付简述：改变了什么、在哪个包 / 设备实际通过、哪些仍未验、APK 路径和覆盖安装方式。连接失败要明确写失败，不用“应该没问题”替代结果。

需要细查时阅读：[功能与运行时准备](README.md)、[当前分支与发布说明](../README.mobile.zh-CN.md)、[迁移差集](MIGRATION-GAPS.zh-CN.md)、[设置与 AI 同步](SETTINGS-AI-SYNC.zh-CN.md)、[历史验证与纠错](VERIFICATION.md)。审计任务另按根 `AGENTS.md` 读取审计约定，不以本文替代审计记录。目前手机工作树缺少原入口所指的 `docs/audits/README.zh-CN.md`；做审计时应核对并恢复相应约定与已有记录，不能把桌面侧的审计状态直接作为手机端证据。
