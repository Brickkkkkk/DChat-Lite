# DChat Lite · 双人私聊

在 **DeepSeek Harness（DSH）侧栏、Codex 和 WorkBuddy 内置浏览器**里与一位好友发文字消息。双方各用自己的设备和账号，手动配对。聊天内容不会作为本插件的工具结果返回给模型。

Lightweight one-to-one P2P text chat for DeepSeek Harness, Codex and WorkBuddy. Direct chat by default. For offline delivery, invite both devices to a private mailbox on your own Google Cloud project.

## 交给 Agent 安装

把下面这句话发给要安装的桌面端 Agent。

> 请按 https://github.com/Brickkkkkk/DChat-Lite/blob/main/INSTALL.md 为当前客户端安装 DChat Lite。校验安装包，装好就停，不要打开私聊、配对或读取消息。

| 客户端 | 支持的电脑 | 安装后 |
| --- | --- | --- |
| [Codex](plugins/codex/README.md) | macOS · Apple 芯片 | 新会话说「打开 DChat Lite」，点击本机链接 |
| [WorkBuddy](plugins/workbuddy/README.md) | Windows x64 | 重启后说「打开 DChat Lite」，在右侧浏览器打开 |
| [DeepSeek Harness](plugins/dsh/README.md) | macOS · Apple 芯片，Windows x64 | 在桌面侧栏点击 DChat Lite |

[下载 v0.2.0 安装包](https://github.com/Brickkkkkk/DChat-Lite/releases/tag/v0.2.0) · [手动安装与卸载](INSTALL.md) · [配对和隐私说明](USAGE.md)

## 可选的离线留言

默认不注册账号，不连接本项目维护者的服务器。两边同时在线时用 P2P。需要错开时间留言时，两人只需一方在自己的项目部署一次。可直接把下面这句话交给 Agent，并替换项目 ID。

> 请按 https://github.com/Brickkkkkk/DChat-Lite/blob/v0.2.0/DEPLOY.md 使用我已登录且已启用结算的项目 PROJECT_ID 部署私有信箱。验证服务后停止，不要新开结算、创建邀请或读取密钥。

两台设备分别使用不同的十分钟一次性邀请，在「聊天设置 → 私有离线信箱」中核对域名后加入。设备码仍须各自核对。直发失败时，客户端才会把加密文字交给自建信箱，最多可领取 24 小时。Cloud Run 和命名 Firestore 数据库等可能产生费用。[部署、预算与停用说明](DEPLOY.md)

## 在 DSH 中搜索

在支持[自定义插件索引](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.zh.md)的版本中，启用该实验性插件，进入「插件 → 发现 → 添加索引源」，粘贴下面的地址。此源由本项目维护，仅含 DChat Lite。

```text
https://raw.githubusercontent.com/Brickkkkkk/DChat-Lite/main/index.json
```

搜索 `DChat Lite`、`私聊` 或 `WorkBuddy`。核对安装来源是 `Brickkkkkk/DChat-Lite`。也可通过已初始化的桌面配置直接安装，先完全退出 DSH。

```sh
dsh plugin --profile desktop add "github:Brickkkkkk/DChat-Lite#v0.2.0"
```

## 使用边界

- 两人在各自的私聊页交换并核对设备码。每台设备只绑定一位联系人。本机只保留最近 100 条内存消息。只支持文字，不提供文件传输或群聊。
- 私信请在私聊页输入。插件只提供打开入口，不能防止获得屏幕、浏览器或本机访问权限的程序看到页面。配对后使用 iroh 的网络发现与中继，可能涉及设备标识与网络地址。
- 手机控制电脑沿用 [Codex 官方远程连接](https://learn.chatgpt.com/docs/remote-connections)。在手机专用的新会话输入 `$mobile-brief`，默认要求少读上下文并用三行以内答复。该技能不控制客户端的历史加载。
- 试用版未做发行签名和公证。Windows 宿主加载与异地网络连接请按实际环境验证。请保留系统安全检查。

开发与测试见 [源码与验证](USAGE.md#源码与验证)。GitHub Release 工作流负责在 macOS 和 Windows 构建、测试并将两个平台的原生程序放入仓库根插件的 `bin/`。安装无需编译或运行 npm 构建脚本。
