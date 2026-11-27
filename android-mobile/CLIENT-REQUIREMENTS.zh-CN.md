# ModMind 电脑端需求清单

电脑端需要支持三条链路。手机能新建或接续电脑上的项目与对话并取回产物，能取走工程改完再传回，也能把手机创建的工程交给电脑构建或测试。

| 功能 | 电脑端交付 |
| --- | --- |
| [设备授权与连接](requirements/client/30-device-connection.zh-CN.md) | 管理可连接的手机，显示连接状态和电脑可执行的操作。 |
| [工程与对话交接](requirements/client/31-project-handoff.zh-CN.md) | 导出和接收工程、所选对话或改动，支持差异比较、合并与恢复。 |
| [远程工作台与任务执行](requirements/client/41-remote-workbench.zh-CN.md) | 接收项目、对话和任务请求，在电脑上执行并回传过程、审批与产物。 |
| [云端交接与账号私有空间](requirements/client/32-cloud-handoff.zh-CN.md) | 用户选择云端时，电脑能发送和领取暂存文件，也能用短期授权访问已开通的账号空间。 |
| [工程备份与恢复](requirements/client/42-backup-restore.zh-CN.md) | 支持将指定工程备份到用户选定的桶，并恢复指定版本。 |
