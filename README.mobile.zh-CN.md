# ModMind Android

接手开发先读[手机端开发手册](android-mobile/DEVELOPMENT.zh-CN.md)：设备连接、最短开发循环、debug / release 验证、兼容性与已知旧脚本边界。根 `AGENTS.md` 已要求每个新对话开始工作前完整读取。

安卓独立仓库：[modmind-mobile](https://github.com/waterpail114514/modmind-mobile)，默认分支 `main`。由原 `codex/mobile` 分支迁移，保留提交历史。

应用显示名为 **ModMind**，当前交付版本 **1.0.0-preview.3**，Android versionCode **30**，安装 ID 为 `dev.modmind`。从旧预览证书轮换到 ModMind 长期签名，OPPO 已通过系统安装器覆盖升级，保留原有项目与设置。首次迁移请直接打开 APK。 此发行包面向原生 ARM64 手机。Google API 35 的 16 KiB x86_64 模拟器可安装并打开界面，ARM 转译层启动内置 Node 时会报错。

[独立 ARM64 APK](release/ModMind-Mobile-1.0.0-preview.3-build30-arm64.apk) · [APK SHA-256](release/ModMind-Mobile-1.0.0-preview.3-build30-arm64.apk.sha256) · [配套源码](release/ModMind-Mobile-1.0.0-preview.3-build30-sources.zip)

已发布的历史 P1 安装包：[ModMind-Mobile-1.0.0-preview.1-arm64.apk](https://github.com/waterpail114514/modmind-mobile/releases/download/1.0.0-preview.1/ModMind-Mobile-1.0.0-preview.1-arm64.apk)，配套.sha256文件位于同目录。release目录不入Git。

## 后台任务期间继续浏览（2026-11-22 开发记录）

应用依赖安装计划时可以继续搜索并查看其他依赖版本，安装目标保持为已确认的计划。导入文件时可以打开其他项目文件。生成整合包时可以切到文件工具，切回导出页后继续查看进度与结果。

手机端和共享源码类型检查均为 0 项诊断。360×764 的隔离窗口使用模拟原生桥接验证了这三项操作，Android 真机与 APK 验证待完成。

## Preview.19 手机待办核对（2026-11-20）

OPPO 实测将 Fabric 1.21.1、Quilt 1.20.1、Forge 1.20.1 和 NeoForge 1.21.1 工程导出、导入为新工程，再用手机 Gradle 离线编译。首次准备 Forge 时从电脑补入经摘要核对的映射依赖，四个目标的离线构建分别耗时 14、22、19、13 秒。 [构建记录](android-mobile/test-results/loader-builds-phone/1795118026203/result.json)

建模、音乐、声音、Iris、皮肤、背景、扩展开发和发布预检已有 OPPO Android 16 的操作记录。功能管理可检查、安装和停用扩展，并向工作台提供随启用状态变化的独立只读工具。账号、图片和 Git 私有配置支持从旧文件迁移到 Android Keystore 保护的本机存储。Windows 与 OPPO 已验证工程及会话双向交接。 [逐项台账](docs/audits/2026-11-19-mobile-backlog/coverage.zh-CN.md) · [真机报告](docs/audits/2026-11-19-mobile-backlog/report.zh-CN.md) · [本地签名 APK](release/ModMind-Mobile-1.0.0-preview.19-arm64.apk)

## 工作台与灵感台 61 项交付（2026-11-15）

灵感台制作提示词支持 Markdown、编辑与交给工作台，交接草稿跨重载保留；结构化问题、建议、知识来源与撤销形成完整流程。工作台补齐视觉和文档附件、联网研究、命令审批、引擎切换、委派、外部 Agent/MCP，并扩展工程初始化、模组/依赖、下载恢复、图片工坊、Git 与建筑编辑。 [61 项覆盖](docs/audits/2026-11-15-workbench-inspiration/coverage.zh-CN.md) · [交付报告与实测边界](docs/audits/2026-11-15-workbench-inspiration/report.zh-CN.md)

debug/release 完整 lint 各 0 错误、7 警告，包内资产/原生库校验通过。OPPO Android 16 实际完成提示词编辑/交接、Git 提交/diff、命令及画布触摸，并覆盖安装正式签名 release，保留 13 个原项目、账号、模型偏好与设置。 [APK](release/ModMind-Mobile-1.0.0-preview.3-arm64.apk) · [SHA-256](release/ModMind-Mobile-1.0.0-preview.3-arm64.apk.sha256)

## Preview.16 云空间（2026-11-13）

从「设置 → 云空间」查看容量进度、剩余下载额度和到期日。点「续期与扩容」弹出规格并读取服务端当前单价，确认规格后显示应扣的 `◈` 站内额度。未确认的报价可以在购买记录里打开，实际扣费在官网确认。

[Preview.16 APK](release/ModMind-Mobile-1.0.0-preview.16-arm64.apk) · [SHA-256](release/ModMind-Mobile-1.0.0-preview.16-arm64.apk.sha256)

## Preview.12 Minecraft 版本适配（2026-11-13）

Fabric 模组和整合包支持 Java 版 1.20.1、1.20.4、1.21.1、1.21.4、1.21.11。新增三版在电脑完成真实构建与离线复建，并在 OPPO 上验证原版服务端启动和停止。整合包可预览目标版本、选择替代 JAR、创建迁移副本及撤销。

插件制作新增 Paper、Spigot 和 Folia 目标。基岩版提供五个引擎档的 Add-On 模板和 `.mcaddon` 打包。网易 PC／手游各提供三个 ModSDK 档及工作台 ZIP。 [交付报告](docs/audits/2026-11-13-minecraft-versions/report.zh-CN.md) · [逐项覆盖](docs/audits/2026-11-13-minecraft-versions/coverage.zh-CN.md)

本地签名包已在 OPPO Android 16 启动并回读设备端 APK 哈希。 [Preview.12 APK](release/ModMind-Mobile-1.0.0-preview.12-arm64.apk) · [SHA-256](release/ModMind-Mobile-1.0.0-preview.12-arm64.apk.sha256)

## Preview.8 本地交付（2026-11-12）

原版物品可同屏对照项目物品，查看版本、堆叠、耐久及贴图来源。简单方块可复用项目内实际表面贴图。资源语言文件及数据包进度支持结构校验，图片快速切换或返回时只显示当前文件的解码结果。

本轮认领 V4 中 30 条待办，27 条通过验收，2 条持续门槛完成本包回归，1 条部分通过。CraftTweaker 专用脚本语法校验待接入。 [交付报告](docs/audits/2026-11-12-mobile-priority-batch/report.zh-CN.md) · [逐项覆盖](docs/audits/2026-11-12-mobile-priority-batch/coverage.zh-CN.md)

本地签名包 `release/ModMind-Mobile-1.0.0-preview.8-arm64.apk` 为 273,213,351 B，SHA-256 `2d7e64b5892121c3f19131a467c006ee24cbc5baa781f90cae2d3082fabc3543`。Debug 与 release 完整 lint 各 0 错误、7 警告。OPPO Android 16 真机完成回归并覆盖安装签名 release，保留 10 个项目、账号、模型偏好和设置。

## Preview.7 本地交付（2026-11-09）

| 入口 | 手机端能力 |
| --- | --- |
| 添加项目内容 → 导出整合包 | 新建 Fabric 1.21.1 自制模组、复制本机同版本项目源码、选择运行侧别、查看源码和本机构建。已验证的 JAR 按侧别写入 `.mrpack`，失败或取消时保留上次同步产物。源码 ZIP 重建项目内关联，缺失的模块可用同标识项目补入。 |
| 构建记录 → 查看日志 | 按任务分页读取日志，跨重启保留结果和截断提示。启用离线构建时区分 Gradle 缓存缺失与普通失败。 |
| 项目文件 → 文件操作 | 将已保存的 UTF-8 文件、分段或编辑器选区加入当前草稿。预览、移除和重开草稿均使用项目相对路径，发送前核对 revision，文件变更时保留草稿。 |
| 添加项目内容 → 数据包 | 识别项目内数据包、新建独立目录、创建带版本规则的条目、打开源码、校验并生成独立 ZIP。 |

项目模块最多 16 个，单个复制上限为 4096 个文件或 64 MiB。同步 JAR 上限 32 MiB，校验标识、Minecraft 版本声明、运行侧别和 SHA-256。任务记录全应用保留最近 16 条，日志保留开头和末尾合计约 64K UTF-16 单元，展开后按页读取。引用最多 3 个，每个 32 KiB，合计 48 KiB。手机单次数据包校验和导出限制 512 个条目和 16 MiB 数据，ZIP 以文件流写出。复用现有 Gradle Wrapper、Modrinth 导出、版本规则和编辑器。 [Gradle 缓存规则](https://docs.gradle.org/current/userguide/dependency_caching.html) · [Fabric 模组元数据](https://wiki.fabricmc.net/documentation%3Afabric_mod_json) · [Modrinth 整合包格式](https://support.modrinth.com/en/articles/8802351-modrinth-modpack-format-mrpack)

MCP 扩展到同一组本地服务。`modmind_mobile_query` 可查询 `modules`、`task_log` 和 `text_reference`。模块修改、数据包创建和校验复用 `modmind_mobile_project`，模块构建复用 `modmind_mobile_task`。跨项目复制源码由手机界面选择。只读会话可以查询、校验及准备引用。

本地安装包为 `release/ModMind-Mobile-1.0.0-preview.7-arm64.apk`，272098145 字节，较 Preview.6 增加约 41 KiB。SHA-256 为 `c31220d37c060f19afc07c28923ebf6b41952bccf94180a87cd916548596de08`。移动类型检查 0 项诊断，共享源 3 项诊断。基础业务 48 项、项目与 MCP 19 项、整批专项 6 项和相关桌面模块回归 19 项通过。320px 检查了文字选区引用、模块侧别和数据包源码及 ZIP 操作。桌面 `modpackService.test.ts` 有 2 项下载清单断言在 HEAD 基线和当前代码均失败。

OPPO PJW110 Android 16 真机从界面完成有缓存的 Fabric 1.21.1 离线构建，Gradle 用时 18 秒。导出包中的客户端 JAR 与已同步产物 SHA-256 一致。实际编译失败可查看日志，旧 JAR 仍可用。数据包 ZIP 回读包含原配方，文字引用完成预览和移除。已检查真机画面并清理测试项目，真机安装同版本签名 release，保留 7 个原有项目、账号、模型绑定和设置。Debug 与 release lint 各 0 错误、5 警告，`NewApi` 和 `InlinedApi` 各 0。

数据包目前通过源码编辑条目。ZIP 导入解包、视觉附件、首次空缓存的 Gradle 下载与恢复、游戏内运行及低版本设备仍待完整验证或接入。服务端和对象存储的交付边界继续见[服务端需求](android-mobile/SERVER-REQUIREMENTS.zh-CN.md)与[对象存储需求](android-mobile/OBJECT-STORAGE.zh-CN.md)。

[电脑端需求清单](android-mobile/CLIENT-REQUIREMENTS.zh-CN.md)用于桌面端对接。手机端开发待办分别见[本地制作](android-mobile/requirements/mobile/01-local-creation.zh-CN.md)、[进阶制作](android-mobile/requirements/mobile/02-advanced-creation.zh-CN.md)与[账号、发布和更新](android-mobile/requirements/mobile/03-online-and-release.zh-CN.md)。

手机远控电脑、工程双向传输和跨设备任务接续见[三条链路的分工与需求入口](android-mobile/COLLABORATION-RESPONSIBILITIES.zh-CN.md)。

## Preview.6 本地交付（2026-11-09）

在「项目文件」进入目标目录，从更多菜单选择「导入文件」。系统选择器每次导入一个文件，上限 64 MiB。同名时保留原件，选择器取消不产生文件。二进制资产可查看大小、移动或回收，已登记的整合包 JAR 仍由模组入口管理。PNG、JPEG、WebP、GIF 和 BMP 在支持的体积与像素范围内按需生成静态预览。工作台可用 `modmind_mobile_query` 的 `asset` 操作查询当前项目内文件的大小和版本。

导入以 64 KiB 原生缓冲流式写入私有暂存区，完整读取后再提交。同一时刻最多暂存一份文件，保留 128 MiB 磁盘空间，未提交文件到期或本地服务重启时回收。图片预览限制为 8 MiB 源文件、16777216 像素和 512 像素长边输出，预览不另存磁盘。沿用 Android 系统选择器和原生解码器，功能本身无新依赖。补齐已有项目 ZIP 和长历史逻辑依赖后，干净的依赖安装可重新构建手机包。 [Android 系统文件选择器](https://developer.android.com/training/data-storage/shared/documents-files) · [Android BitmapFactory](https://developer.android.com/reference/android/graphics/BitmapFactory.Options)

本地安装包为 `release/ModMind-Mobile-1.0.0-preview.6-arm64.apk`（272056439 字节），配套 SHA-256 文件位于同目录。移动类型检查 0 项诊断，共享源有 3 项诊断。基础业务 48 项、项目与 MCP 19 项通过。320px 浏览器通过取消、导入、重名拒绝、预览和返回。Debug 和 release 完整 lint 各 0 错误、5 警告，`NewApi` / `InlinedApi` 各 0。

OPPO Android 16 真机（360px WebView，Chrome 138）验证了系统选择器取消、PNG 落盘及原生解码、系统返回、重名保护和 32 MiB 二进制文件导入。二进制源文件和项目文件的 SHA-256 一致，该样本从点选到完成提示耗时约 1.1 秒。已查看真机画面。Android 的硬链接及跨挂载改名限制通过同挂载暂存与项目写入锁处理。真机已恢复为同版本不可调试的 release，7 个原有项目、账号、三处模型绑定和设置均保留。低版本 Android 和鸿蒙真机待验。

## Preview.5 本地交付（2026-11-08）

本地安装包为 `release/ModMind-Mobile-1.0.0-preview.5-arm64.apk`，配套 SHA-256 文件位于同目录。任务状态、分段上限、只读范围和分层验证见[本轮实现记录](android-mobile/IMPLEMENTATION-20261108-TASK-AND-TEXT.zh-CN.md)。本轮交付范围为本地预览包。

## P3 本地交付与 B00 先导实测（2026-11-03—04）

工作台保留 15px 字号，正文行高由 1.75 调为 1.6，收紧段落和过程间距；每轮只在最后一段回复保留复制按钮。浏览器同内容高度由 428.75px 减至 367.25px，320px、44px 触摸区域及原弹层回归通过，已查看真机画面。本地包为 `release/ModMind-Mobile-1.0.0-preview.3-arm64.apk`，272045063 bytes，SHA-256 `b85abee0be0ca4b5f8d72496cb622f778b131a9806916ad20c045c69000a2c32`；未上传 GitHub Release。

B00 的 RD-01/RD-02 已执行手机构建、真实受控 Minecraft/Fabric 服务端、错误与旧会话污染对照、长历史/模型和中断回落实验，见[完整记录与未验边界](docs/audits/2026-11-03-b00-experiments/report.zh-CN.md)。完整客户端仍需微软账号授权、JRE21/渲染准备及同样本画面对照，整机组合预算尚未通过；这些脚本不代表已经交付 ModMind 游戏运行功能。

## P2 本地交付（历史，2026-11-03）

六项实现、MCP 接口、容量边界和分层证据见[本轮交付记录](android-mobile/IMPLEMENTATION-20261103-RECOVERY.zh-CN.md)。本地 APK 为 `release/ModMind-Mobile-1.0.0-preview.2-arm64.apk`，272045023 bytes，SHA-256 为 `1c5d3bb5afd701a7719fcfe59238e99e58c0247ea7ec517f49957575c3cbdc82`，配套 `.sha256` 同目录；本轮未上传 GitHub Release。

OPPO Android 16 真机完成 `.zs` 快照恢复、实际手机 MCP、目录回收恢复、会话删除和整项目恢复。覆盖安装 P2 后原有 7 个项目、账号、三处模型绑定和设置均保留，最终已恢复不可调试的 release。完整 debug/release lint 各 0 错误、8 警告；低版本安卓/鸿蒙仍未真机验收。文件/项目回收区共用 64 项 / 128 MiB，超限拒绝回收，详细边界见交付记录。

## 开发与打包

实现入口在android-mobile/；src/、部分feature-plugins/与resources/保留安卓实际复用的共享能力及原Git历史。本分支按安卓脚本验收，不表示桌面完整应用的全部开发改动都已迁入。桌面原目录../modmind保留其main分支和其他工作。

本机的根目录和 `android-mobile/` 各自使用独立的依赖目录。新机器在两处分别运行 `npm ci`，随后按 [Android 运行时说明](android-mobile/README.md) 准备原生输入。

```powershell
node android-mobile/scripts/typecheck.mjs
node android-mobile/scripts/build.mjs
node android-mobile/scripts/test.mjs
node android-mobile/scripts/test-settings.mjs
node android-mobile/scripts/test-mobile-motion-browser.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File android-mobile/scripts/build-apk.ps1
```

打包默认生成release；-Variant debug供真机WebView调试，-Variant both生成两者。每个变体先执行完整lint，NewApi/InlinedApi错误阻断打包，报告保存在android-mobile/android/app/build/reports/。既有依赖缓存、SDK/JDK路径和安全暂存规则沿用构建脚本。调试密钥不要提交或公开，签名文件仍在用户原有.android目录。

P1旧安卓启动错误的原因、兼容修复与设备验证边界见[安卓兼容记录](android-mobile/ANDROID-COMPATIBILITY.zh-CN.md)。

历史 P1 修复包为272035939 bytes，SHA-256为761d9fe713753f17837dfa3ac3ffa41771c3dc607eca718ec238ee9a8f5254db；debug/release完整lint均0错误、7项既有警告，NewApi/InlinedApi均为0。未完成低版本安卓或鸿蒙真机验收，OPPO完整发布回归因调试连接超时未完成。

桌面精调提示词中的两段工作流在分支拆分时原样保存为android-mobile/shared/desktopWorkflowSource.ts，避免为提取常量带入桌面主进程入口的其他改动。其余提示词、身份与17类skills来自本分支共享模块/资源，完整指纹仍为8b32286d248f66ead7bb4316a7c9e2d8eb0e23d3e2d22712b62ed6cdbf989b78。将来同步桌面时应明确审阅和更新该工作流源，不自动读取兄弟目录。

## 本轮动画

依照apple-design和animate，复用现有原生dialog与布局，接入Motion 14.9.0（MIT）。底部弹层使用250ms、无回弹的弹簧，沿进入路径退出；设置页面180ms、工作台切换150ms，只处理transform/opacity。关闭动画保留DOM至退出结束并使旧控件inert；键盘操作即时，减少动态效果只保留短淡入淡出。没有增加自动滚动动画、拖拽手势或AI工具。

实现依据：[Motion AnimatePresence](https://motion.dev/docs/react-animate-presence)、[减少动态效果](https://motion.dev/docs/react-accessibility)。主入口JS压缩后增加约49 KiB，没有增加新的原生库。

## 验证与边界

- 新目录手机服务48项、项目导入/快照/MCP18项、设置/skills/MCP7组、AI过程回放8组通过；移动源码类型诊断0，既存外部诊断3。
- 设置浏览器7组、模型浏览器6组、动画浏览器5组通过；动画覆盖中间帧、退出、重复打开关闭、未保存草稿、320px及减少动态效果。
- OPPO Android16真机动画5组通过，观察到多个中间transform帧；Android返回、工作台/灵感台和上下文窗口交互可继续。证据android-mobile/test-results/motion-phone/。
- 首发debug与release资源核对均为36项、86个原生组件。当时仅运行自动的lintVitalRelease，修复了loopback域缺少includeSubdomains属性的问题；该检查没有阻止Path.of的新API调用，完整API兼容检查已在本次修复补入。
- 源码迁移保留桌面其他暂存内容；安卓自身源、原生运行时素材、测试记录已移到本目录。共享源码在桌面侧保留，避免删除其他工作。

真实账号/模型/额度、游戏运行与全部第三方分享接收端并未在本轮重新做完整矩阵；上一轮结果与未实现功能见android-mobile/的既有迁移记录。新动画没有扩大业务覆盖范围。

首发P1（versionCode 8）的发布包已在OPPO覆盖安装：debuggable=false，账号、三处模型偏好、7个项目和全部设置回读一致。原APK为272035915 bytes，SHA-256 fd91dae4cb09647c5728dd4ae4743412e54fa12d8546195e58da8bad43a3f4a8。历史证据android-mobile/test-results/preview-release/result.json，不能代替本次修复包验收。Codex侧栏项目modmind-mobile及本对话归属已核对。
