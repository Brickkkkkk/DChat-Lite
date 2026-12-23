# DeepChat · Codex

适用于 Apple 芯片 Mac 的本机 Codex。将 `DeepChat-Codex-Mac-arm64.zip` 解压到准备长期保留的目录，保留隐藏文件。双击 `Install.command`，它会用 ChatGPT 桌面端内置的 Codex CLI 或已安装的 CLI 注册本地插件市场并安装插件。如果不想用脚本，在这个目录中手动运行以下命令，或添加市场后到桌面端插件目录的「DeepChat 本地插件」下安装。

```sh
codex plugin marketplace add .
codex plugin add dchat-lite@dchat-local
```

重启桌面端，在新会话输入「打开 DeepChat」。点返回的链接，或按 ⌘T，在内置浏览器输入 http://127.0.0.1:17643/ 。你和对方各自打开本机页面，各自粘贴对方的设备码。不要把设备码或私信输入 AI 对话框。模型的插件工具仅提供入口，不要授权 AI 读取该页面或操作私聊。

DeepChat 沿用 DChat Lite 的插件标识和设备配对。默认通过 P2P 聊天。对方未连接时，本机加密保存最多 100 条待发消息，即使重启也会保留。双方同时打开私聊页并连接后自动发送。

与安卓或多位好友聊天时，点「好友」加入同一个私有信箱。按管理员设置使用邀请或邮箱登录。在邮件中复制登录链接，回到私聊页粘贴。私下交换 16 位好友码，核对身份后同意申请。若对方有多台设备，请选定收件设备。不要将邀请、链接或私信交给 AI。

已有 v0.5 好友时，先在原电脑绑定邮箱，再登录安卓。昵称和好友会同步，消息和设备密钥各自保留。[使用与迁移](https://github.com/Brickkkkkk/DeepChat/blob/v0.6.1/USAGE.md)

想让手机上看到的任务回复更短，可在任务开头输入 `$mobile-brief`，或明确要求「手机简报模式」。手机可以[单独配对 Agent 电脑端](https://github.com/Brickkkkkk/DeepChat/blob/v0.6.1/mobile/README.md)，也可使用官方 [远程连接](https://learn.chatgpt.com/docs/remote-connections)。技能只影响回复风格和按需查阅策略，无法限制客户端渲染历史。已有长对话可另开短任务。

如不想经过 AI，进入本目录执行 `./plugins/dchat-lite/bin/dchat-lite start`，手动打开上述网址。仅当要关闭本机所有 DeepChat 入口时执行 `./plugins/dchat-lite/bin/dchat-lite stop`。卸载依次运行 `codex plugin remove dchat-lite@dchat-local` 和 `codex plugin marketplace remove dchat-local`。

[OpenAI 官方本地插件说明](https://developers.openai.com/plugins/build/plugins) · [内置浏览器](https://learn.chatgpt.com/docs/browser)
