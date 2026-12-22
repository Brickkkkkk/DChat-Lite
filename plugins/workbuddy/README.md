# DeepChat · Windows WorkBuddy

本包是含技能与 MCP 入口的本地插件市场。先将 `DeepChat-WorkBuddy-Windows-x64.zip` 完整解压到准备长期保留的目录。请选择一种安装方式。若要先试用，可双击 `Open-Windows.cmd`，再从 WorkBuddy 右栏的内置浏览器打开 http://127.0.0.1:17643/ 。

1. **安装插件**。如果你的版本允许添加本地插件市场，请在「插件」里点「＋」，选择解压后含 `.codebuddy-plugin` 的市场根目录，再选择 DeepChat（插件标识 `dchat-lite`）安装。腾讯在 [CodeBuddy CLI 文档](https://www.workbuddy.cn/docs/cli/plugin-marketplaces)中明确支持本地市场路径，[WorkBuddy 桌面文档](https://www.workbuddy.cn/docs/workbuddy/Plugins)仅说明可以添加市场地址，实际入口随版本而异。
2. **上传本地技能**。若桌面端只接受远程市场地址，请按 [WorkBuddy 技能说明](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Skills-Market)，在「专家·技能·连接器 → 技能 → 添加技能 → 上传技能」选择本包内的 `DeepChat-Skill.zip`。请勿上传整个插件市场包。技能通过同一程序打开私聊，不依赖 MCP。
3. **手动连接 MCP**。若技能上传不接受可执行文件，可在「专家·技能·连接器 → 连接器 → 自定义连接器」添加本地 stdio 服务。命令填本包中 `plugins\dchat-lite\skills\dchat-lite\bin\dchat-lite.exe` 的完整绝对路径，参数单独填 `mcp`。仅在设备策略允许此程序运行时使用。参见 [官方连接器文档](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Connector)。

安装后在新的本机任务中输入「打开 DeepChat」。点击返回的链接，或按 Ctrl+T 选择「打开浏览器」，在右侧手动访问 http://127.0.0.1:17643/ 。双方各自打开自己的本机页面，各自粘贴对方设备码。不要把设备码或私信发给 AI。WorkBuddy 可以操作已打开的浏览器，请勿让智能体读取该标签页。

DeepChat 沿用 DChat Lite 的插件标识 `dchat-lite` 和设备配对。默认通过 P2P 聊天。对方未连接时，本机加密保存最多 100 条待发消息，即使重启也会保留。双方同时打开私聊页并连接后自动发送。

与安卓或多位好友聊天时，点「好友」加入同一个私有信箱。按管理员设置使用邀请或邮箱登录。在邮件中复制登录链接，回到私聊页粘贴。私下交换 16 位好友码，核对身份后同意申请。若对方有多台设备，请选定收件设备。不要将邀请、链接或私信交给 AI。

已有 v0.5 好友时，先在原电脑绑定邮箱，再登录安卓。昵称和好友会同步，消息和设备密钥各自保留。[使用与迁移](https://github.com/Brickkkkkk/DeepChat/blob/v0.6.0/USAGE.md)

如不想经过 AI，在本目录用 PowerShell 运行 `& ".\plugins\dchat-lite\skills\dchat-lite\bin\dchat-lite.exe" start`，手动打开上述网址。仅当要关闭本机所有 DeepChat 入口时，把命令末尾的 `start` 换成 `stop`。卸载时在相应的插件、技能或连接器列表中移除。

[WorkBuddy 内置浏览器说明](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Right-Sidebar)
