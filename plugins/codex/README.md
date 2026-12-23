# DeepChat · Codex

[下载 v0.7.1](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.7.1/DeepChat-Codex-Mac-arm64.zip) · [SHA256SUMS](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.7.1/SHA256SUMS) · [从旧版升级](https://github.com/Brickkkkkk/DeepChat/blob/v0.7.1/INSTALL.md#从-dchat-lite-升级)

适用于 Apple 芯片 Mac 的本机 Codex。将 `DeepChat-Codex-Mac-arm64.zip` 解压到准备长期保留的目录，保留隐藏文件。双击 `Install.command`，它会用 ChatGPT 桌面端内置的 Codex CLI 或已安装的 CLI 注册本地插件市场并安装插件。如果不想用脚本，在这个目录中手动运行以下命令，或添加市场后到桌面端插件目录的「DeepChat 本地插件」下安装。

```sh
codex plugin marketplace add .
codex plugin add dchat-lite@dchat-local
```

重启桌面端，在新会话输入「打开 DeepChat」，点击返回的本机链接。

DeepChat 沿用 DChat Lite 的插件标识和设备配对。默认通过 P2P 聊天。对方未连接时，本机加密保存最多 100 条待发消息，即使重启也会保留。双方同时打开私聊页并连接后自动发送。

**邮箱登录 / 注册**　打开 DeepChat，输入邮箱和图中 **4 位数字**，获取邮件后在原设备输入 **6 位验证码**。首次验证成功自动注册。GitHub 正式安装包已连接公共试用服务，无需填写地址或邀请码。

**登录后的首页**　「我的好友」会显示好友人数、你的好友码、申请和添加入口。新账号从 0 位好友开始。双方使用各自的邮箱注册，私下交换 16 位好友码，一方申请，另一方同意。同一邮箱在多台设备上登录只代表一个账号。支持分别与多位好友聊天，目前没有群聊。

公共试用服务有容量限制。已有账号继续使用原服务。需要连接自建服务时，在邮箱登录页展开「更多选项」，选择「使用自建服务」。

旧版服务可在「更多选项」中选择邮件链接。未开通邮箱的邀请制信箱可选「仅用邀请注册单设备账号」。不要将邀请、验证码、链接或私信交给 AI。

已有 v0.5 好友时，先在原电脑绑定邮箱，再登录安卓。昵称和好友会同步，消息和设备密钥各自保留。[使用与迁移](https://github.com/Brickkkkkk/DeepChat/blob/v0.7.1/USAGE.md)

想让手机上看到的任务回复更短，可在任务开头输入 `$mobile-brief`，或明确要求「手机简报模式」。手机可以[单独配对 Agent 电脑端](https://github.com/Brickkkkkk/DeepChat/blob/v0.7.1/mobile/README.md)，也可使用官方 [远程连接](https://learn.chatgpt.com/docs/remote-connections)。技能只影响回复风格和按需查阅策略，无法限制客户端渲染历史。已有长对话可另开短任务。

如不想经过 AI，进入本目录执行 `./plugins/dchat-lite/bin/dchat-lite start`，手动打开上述网址。仅当要关闭本机所有 DeepChat 入口时执行 `./plugins/dchat-lite/bin/dchat-lite stop`。卸载依次运行 `codex plugin remove dchat-lite@dchat-local` 和 `codex plugin marketplace remove dchat-local`。

[OpenAI 官方本地插件说明](https://developers.openai.com/plugins/build/plugins) · [内置浏览器](https://learn.chatgpt.com/docs/browser)
