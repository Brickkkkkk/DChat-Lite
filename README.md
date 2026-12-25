<img src="mobile/public/logo.png" width="88" alt="DeepChat 蓝色水母">

# DeepChat · 和好友聊天，也能联系自己的 Agent

在 **DeepSeek Harness（DSH）、Codex 或 WorkBuddy** 里打开 DeepChat，就能和好友私聊、建群。你用 Mac 上的 Codex，对方用 Windows 上的 WorkBuddy，也能直接聊。出门后，安卓手机既能收发好友消息，也能联系家里电脑上的 Agent。

[下载桌面插件](https://github.com/Brickkkkkk/DeepChat/releases/tag/v0.9.0) · [下载安卓 APK](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.9.0/DeepChat-Android-0.9.0.apk) · [在 DSH 中安装](#在-dsh-中搜索) · [让 Agent 帮我安装](#交给-agent-安装)

## 消息与好友

**邮箱登录，交换好友码就能聊。** 首次用邮箱验证码登录会自动注册，无需邀请码或服务地址。打开「好友」，交换 16 位好友码，一方申请、另一方同意即可。好友有多台设备时，可以选择把私信发到对方的电脑还是手机。

- **会话列表和未读提醒。** 只要聊天界面开着，所有会话都会实时收消息，无需逐个点开好友。最近有消息的会话排在最上面，私聊和群聊分别显示未读数。
- **随手建个小群。** 点「发起群聊」，选 2 至 7 位好友，输入群名，就能开始 3 至 8 人的文字群聊。
- **安卓后台提醒。** 在「会话 → 好友 → 后台提醒」中开启。通知只显示「你有新消息」，不显示正文。无需 Google Play 服务，常驻提醒随时可关。系统休眠或限制联网时提醒可能延迟。
- **多端登录。** 同一个邮箱登录后，昵称、好友和群成员身份会同步。聊天记录和已读状态按设备分开。在「我的设备」里可以让其他设备退出。
- **两台电脑免注册直连。** 双方互换设备码并确认后即可 P2P 私聊。对方离线时，待发文字会加密保存在本机，双方重新打开聊天页并连上后自动发送。

目前支持文字消息。已读历史只保留在内存中，退出服务后会清空。公共试用期间注册和验证码有数量限制。[登录与加好友](USAGE.md#邮箱登录和好友) · [群聊、提醒与使用限额](USAGE.md#群聊和未读消息) · [直连配对](USAGE.md#两台电脑免注册直接配对)

## 手机联系 Agent

把不同电脑上的 **Codex、DSH 和 Antigravity** 加到安卓「联系人」。即使两台电脑都在用 Codex，也能分别点开「Mac 上的 Codex」和「家里 PC 上的 Codex」，各聊各的。

> **发给 Mac 上的 Codex**　帮我看一下这个项目最近一次提交改了什么，三行说完。

- **简短回复。** 默认开启独立会话，不载入桌面旧对话，要求 Agent 在三行内回答。Codex 使用临时只读会话。
- **查看余额。** 联系人页显示可用额度摘要。点「账户余额」查看各来源提供的剩余比例、重置时间、积分或金额。客户端没有返回的数据会标为未同步。
- **按电脑授权。** 每台电脑单独配对，可随时撤销。好友聊天无需配对电脑，添加好友也不会开放电脑访问权限。

[下载 Agent 电脑端](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.9.0/DeepChat-Agent-Desktop.zip) · [配置私网 HTTPS 和手机配对](mobile/README.md) · [安卓安装说明](android/README.md)

## 交给 Agent 安装

把下面这句话发给要安装的桌面端 Agent。

> 请按 https://github.com/Brickkkkkk/DeepChat/blob/v0.9.0/INSTALL.md 为当前客户端安装 DeepChat。校验安装包，装好就停，不要打开私聊、配对或读取消息。

| 客户端 | 支持的电脑 | 安装后 |
| --- | --- | --- |
| [Codex](plugins/codex/README.md) | macOS · Apple 芯片 | 新会话说「打开 DeepChat」，点击本机链接 |
| [WorkBuddy](plugins/workbuddy/README.md) | Windows x64 | 重启后说「打开 DeepChat」，在右侧浏览器打开 |
| [DeepSeek Harness](plugins/dsh/README.md) | macOS · Apple 芯片，Windows x64 | 在桌面侧栏点击 DeepChat |

[下载 v0.9.0 安装包](https://github.com/Brickkkkkk/DeepChat/releases/tag/v0.9.0) · [手动安装与卸载](INSTALL.md) · [配对和隐私说明](USAGE.md)

## 在 DSH 中搜索

在 [dsh.fish](https://dsh.fish/a/dsh-plugin-dchat-lite) 搜索 `DeepChat`，或在 DSH 中启用[自定义插件索引](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.zh.md)，进入「插件 → 发现 → 添加索引源」，粘贴下面的地址。

```text
https://raw.githubusercontent.com/Brickkkkkk/DeepChat/main/index.json
```

搜索 `DeepChat`、`群聊` 或 `WorkBuddy`。有同名插件时，请核对作者 `Brickkkkkk`、仓库 `Brickkkkkk/DeepChat` 和包名 `dsh-plugin-dchat-lite`。如果已经安装，无需再添加。通过命令行安装前请先初始化桌面配置并完全退出 DSH。

On Apple silicon Macs and Windows x64, add the URL above as a custom index under Plugins → Discover, or close DSH Desktop and run the command below. Check that the source is `Brickkkkkk/DeepChat`.

```sh
dsh plugin --profile desktop add github:Brickkkkkk/DeepChat#v0.9.0
```

## 升级与隐私

- DeepChat 原名 DChat Lite，沿用原设备身份和插件标识。同一台电脑上的插件请[一起升级](INSTALL.md#从-dchat-lite-升级)，保留原配对。
- 和好友聊天时，请在 DeepChat 面板里输入消息。插件不会把聊天正文交给 Agent。能读取屏幕、键盘输入或本机流量的程序仍可能看到内容。[隐私说明](USAGE.md#私密性边界)
- 安装前请核对[校验清单](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.9.0/SHA256SUMS)。桌面安装包未做发行签名和公证，请保留系统安全检查。

<details>
<summary>DSH 插件权限和开发说明</summary>

**插件使用的 DSH 服务**　客户端通过 `@deepseek-ai/dsh-client-ui-slots` 注册侧栏和面板。打开面板时，插件通过宿主 `webServer` 的本机认证接口启动随包提供的聊天程序。可选的 `deepseekAccount` 服务用于响应已配对手机发起的 DSH 余额查询。

[源码与验证](USAGE.md#源码与验证)

</details>
