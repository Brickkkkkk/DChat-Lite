# DeepChat · Windows WorkBuddy

[下载 v0.7.1](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.7.1/DeepChat-WorkBuddy-Windows-x64.zip) · [SHA256SUMS](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.7.1/SHA256SUMS) · [从旧版升级](https://github.com/Brickkkkkk/DeepChat/blob/v0.7.1/INSTALL.md#从-dchat-lite-升级)

本包是含技能与 MCP 入口的本地插件市场。先将 `DeepChat-WorkBuddy-Windows-x64.zip` 完整解压到准备长期保留的目录。请选择一种安装方式。若要先试用，可双击 `Open-Windows.cmd`，再从 WorkBuddy 右栏的内置浏览器打开 http://127.0.0.1:17643/ 。

1. **安装插件**。如果你的版本允许添加本地插件市场，请在「插件」里点「＋」，选择解压后含 `.codebuddy-plugin` 的市场根目录，再选择 DeepChat（插件标识 `dchat-lite`）安装。腾讯在 [CodeBuddy CLI 文档](https://www.workbuddy.cn/docs/cli/plugin-marketplaces)中明确支持本地市场路径，[WorkBuddy 桌面文档](https://www.workbuddy.cn/docs/workbuddy/Plugins)仅说明可以添加市场地址，实际入口随版本而异。
2. **上传本地技能**。若桌面端只接受远程市场地址，请按 [WorkBuddy 技能说明](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Skills-Market)，在「专家·技能·连接器 → 技能 → 添加技能 → 上传技能」选择本包内的 `DeepChat-Skill.zip`。请勿上传整个插件市场包。技能通过同一程序打开私聊，不依赖 MCP。
3. **手动连接 MCP**。若技能上传不接受可执行文件，可在「专家·技能·连接器 → 连接器 → 自定义连接器」添加本地 stdio 服务。命令填本包中 `plugins\dchat-lite\skills\dchat-lite\bin\dchat-lite.exe` 的完整绝对路径，参数单独填 `mcp`。仅在设备策略允许此程序运行时使用。参见 [官方连接器文档](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Connector)。

安装后在新的本机任务中输入「打开 DeepChat」。点击返回的链接，或按 Ctrl+T 选择「打开浏览器」，在右侧手动访问 http://127.0.0.1:17643/ 。双方各自打开自己的本机页面，各自粘贴对方设备码。不要把设备码或私信发给 AI。WorkBuddy 可以操作已打开的浏览器，请勿让智能体读取该标签页。

DeepChat 沿用 DChat Lite 的插件标识 `dchat-lite` 和设备配对。默认通过 P2P 聊天。对方未连接时，本机加密保存最多 100 条待发消息，即使重启也会保留。双方同时打开私聊页并连接后自动发送。

**邮箱登录 / 注册**　打开 DeepChat，输入邮箱和图中 **4 位数字**，获取邮件后在原设备输入 **6 位验证码**。首次验证成功自动注册。GitHub 正式安装包已连接公共试用服务，无需填写地址或邀请码。

**登录后的首页**　「我的好友」会显示好友人数、你的好友码、申请和添加入口。新账号从 0 位好友开始。双方使用各自的邮箱注册，私下交换 16 位好友码，一方申请，另一方同意。同一邮箱在多台设备上登录只代表一个账号。支持分别与多位好友聊天，目前没有群聊。

公共试用服务有容量限制。已有账号继续使用原服务。需要连接自建服务时，在邮箱登录页展开「更多选项」，选择「使用自建服务」。

旧版服务可在「更多选项」中选择邮件链接。未开通邮箱的邀请制信箱可选「仅用邀请注册单设备账号」。不要将邀请、验证码、链接或私信交给 AI。

已有 v0.5 好友时，先在原电脑绑定邮箱，再登录安卓。昵称和好友会同步，消息和设备密钥各自保留。[使用与迁移](https://github.com/Brickkkkkk/DeepChat/blob/v0.7.1/USAGE.md)

如不想经过 AI，在本目录用 PowerShell 运行 `& ".\plugins\dchat-lite\skills\dchat-lite\bin\dchat-lite.exe" start`，手动打开上述网址。仅当要关闭本机所有 DeepChat 入口时，把命令末尾的 `start` 换成 `stop`。卸载时在相应的插件、技能或连接器列表中移除。

[WorkBuddy 内置浏览器说明](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Right-Sidebar)
