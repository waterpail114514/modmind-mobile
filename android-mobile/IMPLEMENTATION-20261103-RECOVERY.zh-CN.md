# P2：文件、恢复和会话容量

2026-11-03，`codex/mobile`，基于 `77ec6a2b749ffa5d2257d52d22165f0f618cf87f` 工作树实现。交付 `1.0.0-preview.2` / Android versionCode **10**。本轮对应 V4 的 B01 中六项；保留原有审计文件和暂存状态，不把这一批记为 B00/B01 全部完成。

## 范围与实现

| 稳定编号 | 本轮结果 | 证据深度 |
| --- | --- | --- |
| MIG-008.06 | 文本编辑与恢复共用格式规则，补入 `.zs`；快照校验内容后恢复，保留 JAR 等未收录文件。 | 隔离服务、浏览器 `.zs` 文件回收、真机 `.zs` 快照恢复 |
| MIG-008.07 | 展示全应用恢复占用、保留策略及可用空间；按 inode 去重；新点容量和空间预检失败时不先删除已有点；恢复和删除操作串行。 | 服务模拟空间/容量不足；共享存储、每项目三点回归；浏览器及手机查看占用 |
| MIG-008.03 | 项目先移入私有回收区；恢复保留 ID、原路径、对话及恢复点关联。永久清除单独确认，并清理关联镜像、知识、执行目录、恢复点与回收文件。 | 隔离服务关联/容量验证；浏览器空项目列表恢复；真机原生触摸删除/恢复项目 |
| MIG-012.05 | 文件回收有持久记录、校验、恢复及永久清除；重名拒绝覆盖，可选择其他恢复路径。 | 服务冲突/校验、浏览器文件删除/恢复；真机目录使用同一回收服务 |
| MIG-012.03 | 独立建目录、移动/改名、目录回收和恢复；整棵目录 revision 校验；拒绝越界、链接、受管路径、自包含移动与失效 revision。 | 服务异常/取消/二进制及空目录往返；浏览器改名；真机触摸创建/回收/恢复和系统返回 |
| MIG-009.03 | 对话历史加入确认删除和全项目容量计数；释放 100 会话限制；运行中会话拒绝删除，项目文件保留。 | 服务双模式总计 100、删除后再创建及运行中拒绝；浏览器与真机触摸确认删除 |

主要入口：`backend/filePolicy.ts`、`backend/recycleBin.ts`、`backend/projectFiles.ts`、`backend/workspace.ts`、`backend/ai.ts`、`backend/server.ts`；页面复用现有 Sheet、交互对话框和菜单，增加 `src/RecyclePanel.tsx`。

快照仍按全应用 **128 MiB**、每项目 **3 点**保留；超限按旧点顺序回收。支持文本和单文件不超过 **4 MiB** 的 PNG；不是完整二进制备份，也不删除恢复点未记录的新文件。完整源码 ZIP 仍使用原有导出入口。

文件、目录和项目共用一个回收区，最多 **64 项 / 128 MiB**，目录扫描不超过 **50,000** 个对象；占用按文件分配量并为记录保留空间，属于保守计量。移动使用同一文件系统内 rename，避免复制整套资源。满额或单项超限时拒绝回收、保留原内容并提示整理/导出；**当前没有绕过回收上限的直接永久删除项目入口**。不自动清空唯一回收内容。进程中断后的 prepared/restoring 状态在启动时核对；不把这一机制扩大宣称为全部 AI/构建中断恢复已完成。

## 复用与 MCP

复用 `snapshotStore` 增量快照、`projectMutation` 修改协调、`scopedFilePath` 项目边界和 `ConversationStore.delete`。新逻辑属于应用私有文件生命周期，不引入新依赖或离线下载。

比较过 MIT 的 [trash](https://github.com/sindresorhus/trash)：它围绕桌面系统回收站，官方说明 Linux 实现维护不足，没有覆盖本应用 Android 私有工程的 revision、容量和恢复关联约束。采用现有业务服务与 [Node 文件系统 API](https://nodejs.org/api/fs.html)，保留本项目 AGPL-3.0-only 许可，不复制第三方实现。

扩展原 `modmind_mobile_project`，没有按按钮增加工具：`directory_info`、`mkdir`、`move_directory`、`remove_directory`、`recycle`、`restore_recycled`、`purge_recycled`。目录操作携带读取所得 revision，恢复可指定 `to`，危险操作要求 `confirmed=true`，沿用手动审批和绑定项目。只读会话仅可查询，跨项目调用拒绝。整项目删除/回收管理、会话删除和恢复设置仍由用户界面操作。

实际 stdio MCP 在电脑隔离环境和手机内置 Node 上均完成目录查询→回收→恢复→回读，且验证只读拒绝；电脑另覆盖跨项目与参数缺失拒绝。没有调用真实收费模型。

## 验证与包

| 层次 | 本轮实际结果 |
| --- | --- |
| 类型 | `mobileDiagnostics: 0`，`externalDiagnostics: 3`，不称全仓零错误 |
| 隔离后端与 MCP | `test-recovery.mjs` **12 组**通过；模拟空间不足、容量满、revision/重名/路径/链接、取消、重启和会话上限 |
| 浏览器 | `test-recovery-browser.mjs` **5 组**通过；实际 React 与业务服务，360×764，浅深主题、减少动态效果、返回；Android 桥替换为 fixture |
| 原有相关回归 | `test.mjs` **48 项**、`test-projects.mjs` **18 项**、`test-mobile-motion-browser.mjs` **5 组**通过，后者含 320px |
| 真机 | OPPO Reno12 Pro / Android **16/API 36**，WebView **138.0.7204.179**；实际 360×764 / DPR 3，测得 WebView 边界后使用 ADB 原生触摸；`test-recovery-phone.mjs` **5 组**通过，无 pageerror，已看截图 |
| 构建 | debug/release 完整 lint 均 **0 错误、8 警告**，`NewApi/InlinedApi` 均为 0；各包核对 **37 个资源、86 个原生组件** |
| 覆盖升级 | P1/code 9 → P2/code 10 debug 保留账号、三处模型绑定、设置及原有 **7 项目**；同版本 debug→release 再次核对全部保留，确认不可调试 |

真机测试只创建独立 fixture，成功后清除本轮 fixture，并恢复原项目/模式选择。中途 ADB 掉线，最小 shell 亦超时；按手册停止重试，用户重新连接后恢复验证。首轮手机 MCP 探针因测试启动环境退出 126，调整为直接使用内置 Node 路径后，手机实际 MCP 调用通过；并非用电脑调用冒充手机进程。

证据均在忽略目录：`test-results/recovery/`、`recovery-browser/`、`recovery-phone/`、`preview-release/1.0.0-preview.2/`，构建日志 `test-results/recovery-apk-build.log`。这些包含本机路径和设备证据，不提交。

发布 APK：`../release/ModMind-Mobile-1.0.0-preview.2-arm64.apk`，**272045023 bytes**，SHA-256：

```text
1c5d3bb5afd701a7719fcfe59238e99e58c0247ea7ec517f49957575c3cbdc82
```

沿用原有预览签名，使用 `adb install -r` 覆盖安装，不卸载、不清数据。此包已在测试机恢复为 release；没有推送代码或上传 GitHub Release。

## B00 观察与未完成范围

完成当前包/设备/版本记录和一份空闲观察：P2 应用 UID 内 UI 与 Node 两进程 PSS 合计 **316186 KiB**，私有 files 目录 **962872 KiB**（含既有数据及工具链）。这不是全设备/GPU/隔离 WebView 渲染进程的完整开销，也不是峰值或预算通过证据。P1 首次采集未正确匹配 UID，未取得可比较的合计 PSS，已将错误的零占位撤回为不可用；不能声称 P2 比 P1 节省了多少内存。

B00 的完整进程中断/通知/调度/诊断导出和 RD-01/RD-02 重任务资源实验没有在本轮完成。Android 10–13、其他设备/鸿蒙、真实游戏、长时间后台、真机空间不足和无缓存完整工具链离线构建均未验。B01 的大文本分段编辑、一般图片/二进制导入与完整 AI 中断恢复也不在本次六项交付中。
