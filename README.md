<img src="mobile/public/logo.png" width="88" alt="DeepChat 蓝色水母">

# DeepChat · 个人 Agent 通讯录和好友私聊

把不同电脑上的 **Codex、DSH、Antigravity** 分别加入安卓联系人。点开即可聊天，查看所属账户的剩余额度、重置时间、积分或余额。共用套餐的设备可以使用同一账户别名。

[下载 Android 安装包](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.4.0/DeepChat-Android-0.4.0.apk) · [下载电脑端](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.4.0/DeepChat-Agent-Desktop.zip) · [配置和配对](mobile/README.md) · [Android 构建](android/README.md)

手机可以先安装，私网配好再连接。每台电脑启动一次独立的 Node.js 22.12+ 服务，通过可信私网 HTTPS 与手机配对。使用各客户端自己的本机登录，默认新开简报会话，不载入原聊天记录。安装旧版私聊插件不会自动开放电脑控制。

> 请按 https://github.com/Brickkkkkk/DeepChat/blob/v0.4.0/mobile/README.md 安装 DeepChat 电脑端。核对发布包并运行 --check 即可，不要配置网络或代我配对。

## 好友私聊

在 **DeepSeek Harness（DSH）侧栏、Codex 和 WorkBuddy 内置浏览器**里与好友单独发文字消息。默认可直接交换设备码进行 P2P 配对。接入自己的私有信箱后，还可以用一次性邀请注册、按好友码申请、同意或拒绝、切换好友和删除关系。聊天内容不会作为本插件的工具结果返回给模型。

**对方离线时，照常点发送。** DeepChat 会在本机加密保存待发文字。下次两边都打开私聊页并连上时，消息会按顺序自动发出。无需配置 Cloud Run。

DeepChat 原名 DChat Lite。旧用户请先[按升级说明停止旧服务](INSTALL.md#从-dchat-lite-升级)，保留设备码和配对。插件标识和程序名仍使用 `dchat-lite`。

Lightweight one-to-one P2P text chat for DeepSeek Harness, Codex and WorkBuddy. Messages wait in an encrypted local queue and send automatically when both chat panels reconnect.

## 交给 Agent 安装

把下面这句话发给要安装的桌面端 Agent。

> 请按 https://github.com/Brickkkkkk/DeepChat/blob/main/INSTALL.md 为当前客户端安装 DeepChat。校验安装包，装好就停，不要打开私聊、配对或读取消息。

| 客户端 | 支持的电脑 | 安装后 |
| --- | --- | --- |
| [Codex](plugins/codex/README.md) | macOS · Apple 芯片 | 新会话说「打开 DeepChat」，点击本机链接 |
| [WorkBuddy](plugins/workbuddy/README.md) | Windows x64 | 重启后说「打开 DeepChat」，在右侧浏览器打开 |
| [DeepSeek Harness](plugins/dsh/README.md) | macOS · Apple 芯片，Windows x64 | 在桌面侧栏点击 DeepChat |

[下载 v0.5.0 安装包](https://github.com/Brickkkkkk/DeepChat/releases/tag/v0.5.0) · [手动安装与卸载](INSTALL.md) · [配对和隐私说明](USAGE.md)

## 什么时候需要自建信箱

默认不注册账号。需要添加多位好友或异步收信时，可以自建私有信箱。两人只需一方在自己的项目部署一次。可直接把下面这句话交给 Agent，并替换项目 ID。

> 请按 https://github.com/Brickkkkkk/DeepChat/blob/v0.5.0/DEPLOY.md 使用我已登录且已启用结算的项目 PROJECT_ID 部署私有信箱。验证服务后停止，不要新开结算、创建邀请或读取密钥。

在「好友」中用各自的十分钟一次性邀请和昵称注册。双方私下核对好友码与设备身份后，再接受申请。每台设备对应一个账户，手机号、短信和密码都不需要。只会向指定信箱注册，没有全网用户目录。加入后新消息优先直发，失败时才尝试把密文交给信箱，最多可领取 24 小时。已经在本机排队的消息不会转交信箱。Cloud Run 和命名 Firestore 数据库等可能产生费用。[部署、预算与停用说明](DEPLOY.md)

## 在 DSH 中搜索

在支持[自定义插件索引](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.zh.md)的版本中，启用该实验性插件，进入「插件 → 发现 → 添加索引源」，粘贴下面的地址。此源由本项目维护，仅含 DeepChat。

```text
https://raw.githubusercontent.com/Brickkkkkk/DeepChat/main/index.json
```

搜索 `DeepChat`、`私聊` 或 `WorkBuddy`。核对安装来源是 `Brickkkkkk/DeepChat`。也可通过已初始化的桌面配置直接安装，先完全退出 DSH。

```sh
dsh plugin --profile desktop add "github:Brickkkkkk/DeepChat#v0.5.0"
```

## 使用边界

- 免注册模式保留一个固定 P2P 配对。自建信箱可有多位好友，只有当前会话会主动连接与收信。最近 100 条收发记录只存内存，服务退出后清空。另可保存 100 条待发消息，可在开始发送前逐条取消。只支持文字，不提供文件传输或群聊。
- 私信请在私聊页输入。插件只提供打开入口，不能防止获得屏幕、浏览器或本机访问权限的程序看到页面。配对后使用 [iroh 的第三方发现和中继服务](https://docs.iroh.computer/deployment/security-privacy)，中继转发加密数据，网络地址和通信时间等元数据仍可能可见。受管理的电脑上，屏幕、输入和本机 HTTP 流量可能被读取。敏感聊天请用个人设备。
- 如果需要接续已有的桌面会话，也可以使用 [Codex 官方远程连接](https://learn.chatgpt.com/docs/remote-connections)。在手机专用的新会话输入 `$mobile-brief`，默认要求少读上下文并用三行以内答复。该技能不控制客户端的历史加载。
- 试用版未做发行签名和公证。Windows 宿主加载与异地网络连接请按实际环境验证。请保留系统安全检查。

开发与测试见 [源码与验证](USAGE.md#源码与验证)。GitHub Release 工作流负责在 macOS 和 Windows 构建、测试并将两个平台的原生程序放入仓库根插件的 `bin/`。安装无需编译或运行 npm 构建脚本。
