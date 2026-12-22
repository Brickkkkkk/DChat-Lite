# DeepChat v0.4.0

用安卓手机联系不同电脑上的 Codex、DSH 和 Antigravity。每个联系人使用自己的简报会话，点「账户余额」查看剩余用量、重置时间、积分或金额。相同客户端下可用同一个账户别名标记共享额度。新图标是一只蓝色水母。

## 手机与电脑

- 安卓 9 或以上下载 [DeepChat-Android-0.4.0.apk](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.4.0/DeepChat-Android-0.4.0.apk)，安装后可先离线打开，稍后再配对。
- 每台电脑下载 [DeepChat-Agent-Desktop.zip](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.4.0/DeepChat-Agent-Desktop.zip)，需要 Node.js 22.12+ 和对应的已登录命令行客户端。私网 HTTPS 就绪后，双击包内启动脚本并在手机输入一次性配对码。[连接说明](https://github.com/Brickkkkkk/DeepChat/blob/v0.4.0/mobile/README.md)
- 只在你自己的设备上配对。已有私聊好友不会获得远程权限。手机对话遵循客户端的本机授权和计费，无法读取的余额会显示未同步。读取 DSH 登录钱包需启用本版 DSH 插件，API 账户可另外指定。
- 校验安装包请使用 SHA256SUMS。Android 签名证书的 SHA-256 指纹为 `d6e9686f515961fa7a11fd77761189cf5949ffe8bee1ea1c3433855353af79f7`。

## 真人私聊

原来的 Codex、WorkBuddy 与 DSH 插件包继续提供双人私聊和加密待发队列，保留设备配对。升级前先停止旧服务，保留 `.dchat-lite` 并移除旧插件入口。桌面试用包未做发行签名或公证。

[安装与升级](https://github.com/Brickkkkkk/DeepChat/blob/v0.4.0/INSTALL.md) · [使用与隐私](https://github.com/Brickkkkkk/DeepChat/blob/v0.4.0/USAGE.md)
