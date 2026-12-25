<img src="mobile/public/logo.png" width="88" alt="DeepChat 蓝色水母">

# DeepChat · 消息、好友和个人 Agent

**和好友聊天**，安卓直接点「会话」，通过双方共用的信箱收发文字，无需配对电脑。桌面端支持 **Codex、WorkBuddy 和 DeepSeek Harness（DSH）**，两台电脑也可以免注册直接配对。

**联系自己的 Agent**，在安卓的「联系人」中选择不同电脑上的 Codex、DSH 或 Antigravity，查看余额与重置时间。每台电脑需单独授权。登录好友账号不会开放电脑控制。

[下载安卓 APK](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.9.0/DeepChat-Android-0.9.0.apk) · [桌面私聊插件](https://github.com/Brickkkkkk/DeepChat/releases/tag/v0.9.0) · [Agent 电脑端](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.9.0/DeepChat-Agent-Desktop.zip) · [安卓安装与构建](android/README.md)

**邮箱登录 / 注册**　打开 DeepChat，输入邮箱和图中 **4 位数字**，获取邮件后在原设备输入 **6 位验证码**。首次验证成功自动注册。GitHub 正式安装包已连接公共试用服务，无需填写地址或邀请码。 [登录步骤](USAGE.md#邮箱登录和好友)

**实时提醒**　私聊、群聊共用一个实时连接，收件无需点开好友。安卓登录后点「会话 → 好友 → 后台提醒 → 开启」，允许通知即可。常驻提醒可以关闭，无需 Google Play 服务。锁屏不显示正文，深度休眠或限制后台联网会影响及时性。[查看说明](USAGE.md#群聊和未读消息)

**登录后的首页**　「会话」按最近消息排序，私聊和群聊分别显示未读数。点「好友」查看自己的好友码，和朋友交换 16 位好友码，一方申请、另一方同意。点「建群」或「发起群聊」，选择 2 至 7 位好友，输入群名即可创建。

**公共试用限额**　全站最多 80 个账号、120 台设备，每个账号最多 5 台设备。滚动 24 小时内最多发送 30 封验证码邮件、接入 15 台新设备，注册和登录共用发信额度。每个邮箱最多 3 封，间隔至少 60 秒。单账号好友和双向申请合计最多 38 项。达到上限可能暂时无法注册或登录。

## 消息与好友

- **两台电脑直接聊**　打开各自的私聊页，互换 64 位设备码，双方确认即可。对方离线时，本机会加密保存待发文字，双方打开私聊页并连上后自动发送。免注册，无需 Cloud Run。
- **手机与电脑跨端聊**　双方加入同一信箱。点「好友」，使用邮箱登录，私下交换 16 位好友码，申请并同意。对方有多台设备时，选择具体收件设备。信箱内的加密留言最多可领取 24 小时。
- **同一账号多端登录**　同步昵称、好友码和好友关系。密钥、聊天记录和待发队列留在各台设备上。已有 v0.5 桌面好友时，先在原电脑绑定邮箱，再登录手机。[使用与迁移](USAGE.md)

DeepChat 原名 DChat Lite，插件标识和程序名仍使用 `dchat-lite`。同一台电脑上的私聊插件共用本地服务，请[一起升级](INSTALL.md#从-dchat-lite-升级)，保留设备码和配对。v0.9.0 包含 v0.6.1 的 DSH 兼容性修复。

DeepChat adds direct messages, group chats and unread counts to the DeepSeek Harness (DSH) sidebar. Chat with people using DSH, Codex, WorkBuddy or Android. Two desktops can also pair without an account for P2P text chat with an encrypted local outbox.

[在 DSH 中搜索和安装](#在-dsh-中搜索) · [Install in DSH](#在-dsh-中搜索)

## 交给 Agent 安装

把下面这句话发给要安装的桌面端 Agent。

> 请按 https://github.com/Brickkkkkk/DeepChat/blob/v0.9.0/INSTALL.md 为当前客户端安装 DeepChat。校验安装包，装好就停，不要打开私聊、配对或读取消息。

| 客户端 | 支持的电脑 | 安装后 |
| --- | --- | --- |
| [Codex](plugins/codex/README.md) | macOS · Apple 芯片 | 新会话说「打开 DeepChat」，点击本机链接 |
| [WorkBuddy](plugins/workbuddy/README.md) | Windows x64 | 重启后说「打开 DeepChat」，在右侧浏览器打开 |
| [DeepSeek Harness](plugins/dsh/README.md) | macOS · Apple 芯片，Windows x64 | 在桌面侧栏点击 DeepChat |

[下载 v0.9.0 安装包](https://github.com/Brickkkkkk/DeepChat/releases/tag/v0.9.0) · [手动安装与卸载](INSTALL.md) · [配对和隐私说明](USAGE.md)

## 什么时候需要自建信箱

使用官方安装包聊天不需要部署服务器。需要单独管理注册、服务容量或数据时，可以[自建服务](DEPLOY.md)。

| 注册模式 | 如何加入 |
| --- | --- |
| 邀请制（默认） | 向管理员索取一次性邀请。 |
| 私人模式 | 管理员先把允许登录的邮箱加入名单，名单为空时关闭登录。 |
| 开放注册 | 可用邮箱注册，预设了地址的客户端会直接进入登录页。 |

**自建服务的默认上限。** 图形码只能阻挡部分简单脚本。每滚动 24 小时整个信箱最多发 5 封登录邮件，每个邮箱最多 3 封。信箱最多容纳 20 个账号、合计 20 台设备，每个账号最多 5 台。加入信箱后仍要互加好友才能私聊。请勿公开邀请、验证码、登录链接、密钥或身份目录。云资源可能产生费用。[部署、预算与停用](DEPLOY.md)

仅需部署基础信箱时，可把下面这句话交给 Agent。启用验证码还要完成上述发信配置。

> 请按 https://github.com/Brickkkkkk/DeepChat/blob/v0.9.0/DEPLOY.md 使用已启用结算的项目 PROJECT_ID 部署私有信箱。验证服务后停止，不要新开结算、创建邀请或读取密钥。

## 手机联系 Agent

在每台电脑运行独立的 Node.js 22.12+ 服务，通过可信私网 HTTPS 与手机配对。默认新开简报会话，不载入桌面旧对话。[配置和配对](mobile/README.md)

> 请按 https://github.com/Brickkkkkk/DeepChat/blob/v0.9.0/mobile/README.md 安装 DeepChat Agent 电脑端。核对发布包并运行 --check 即可，不要配置网络或代我配对。

## 在 DSH 中搜索

在支持[自定义插件索引](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.zh.md)的版本中，启用该实验性插件，进入「插件 → 发现 → 添加索引源」，粘贴下面的地址。此源由本项目维护，仅含 DeepChat。

```text
https://raw.githubusercontent.com/Brickkkkkk/DeepChat/main/index.json
```

搜索 `DeepChat`、`群聊` 或 `WorkBuddy`。有同名插件时，请核对作者 `Brickkkkkk`、仓库 `Brickkkkkk/DeepChat` 和包名 `dsh-plugin-dchat-lite`。如果已经安装，无需再添加。通过命令行安装前请先初始化桌面配置并完全退出 DSH。

On Apple silicon Macs and Windows x64, add the URL above as a custom index under Plugins → Discover, or close DSH Desktop and run the command below. Check that the source is `Brickkkkkk/DeepChat`.

```sh
dsh plugin --profile desktop add github:Brickkkkkk/DeepChat#v0.9.0
```

**插件使用的 DSH 服务**　客户端通过 `@deepseek-ai/dsh-client-ui-slots` 注册侧栏和面板。打开面板时，插件通过宿主 `webServer` 的本机认证接口启动随包提供的聊天程序。可选的 `deepseekAccount` 服务用于响应已配对手机发起的 DSH 余额查询。

## 使用边界

- 免注册模式保留一个固定 P2P 配对。登录后可与多位好友私聊、创建 3 至 8 人的文字群聊。打开聊天界面即可实时收取各会话的消息，安卓可选常驻后台提醒。支持文字，暂不支持文件。已读历史只留在内存，未读信箱消息最多加密缓存 100 条、24 小时。桌面端另可保存 100 条本机待发消息。
- 私信请在私聊页输入。插件只提供打开入口，不能防止获得屏幕、浏览器或本机访问权限的程序看到页面。配对后使用 [iroh 的第三方发现和中继服务](https://docs.iroh.computer/deployment/security-privacy)，中继转发加密数据，网络地址和通信时间等元数据仍可能可见。受管理的电脑上，屏幕、输入和本机 HTTP 流量可能被读取。敏感聊天请用个人设备。
- 如果需要接续已有的桌面会话，也可以使用 [Codex 官方远程连接](https://learn.chatgpt.com/docs/remote-connections)。在手机专用的新会话输入 `$mobile-brief`，默认要求少读上下文并用三行以内答复。该技能不控制客户端的历史加载。
- 安卓 APK 升级前请核对签名和[校验清单](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.9.0/SHA256SUMS)。桌面安装包未做发行签名和公证。Windows 宿主加载与异地网络连接请按实际环境验证。请保留系统安全检查。

开发与测试见 [源码与验证](USAGE.md#源码与验证)。GitHub Release 工作流负责在 macOS 和 Windows 构建、测试并将两个平台的原生程序放入仓库根插件的 `bin/`。安装无需编译或运行 npm 构建脚本。
