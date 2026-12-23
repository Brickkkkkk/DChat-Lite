# DeepChat v0.7.0 · 邮箱验证码登录

桌面插件和安卓现在都支持邮箱验证码登录。打开「好友」，首次连接时先核对服务地址。输入邮箱和图中 **4 位数字**，再填邮件里的 **6 位验证码**。首次验证成功自动注册，昵称可以稍后修改。

[安卓 APK](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.7.0/DeepChat-Android-0.7.0.apk) · [Codex Mac](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.7.0/DeepChat-Codex-Mac-arm64.zip) · [WorkBuddy Windows](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.7.0/DeepChat-WorkBuddy-Windows-x64.zip) · [DSH Mac](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.7.0/DeepChat-DSH-Mac-arm64.zip) · [DSH Windows](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.7.0/DeepChat-DSH-Windows-x64.zip) · [Agent 电脑端](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.7.0/DeepChat-Agent-Desktop.zip) · [SHA256SUMS](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.7.0/SHA256SUMS)

**管理员可以选择开放注册。** 公开安装包不内置服务地址，新部署仍默认采用邀请制。管理员开启开放注册后，拿到服务地址的人通过图形码和邮箱验证码即可注册，无需邀请或加入允许名单。

开放注册适合小范围使用。图形码只能阻挡部分简单脚本。每滚动 24 小时全服务最多发 5 封登录邮件，每个邮箱最多 3 封。全服务最多 20 个账号、合计 20 台设备，每个账号最多 5 台。

## 启用邮箱验证码

**自建服务请使用 [Google Apps Script 兼容修正版 Code.gs](https://github.com/Brickkkkkk/DeepChat/blob/388ffa5ba58300c8078dc579657f27620d354100/deploy/google-mail/Code.gs)**。初版源码的数字分隔符会导致脚本编辑器报告第 25 行语法错误。已发布的桌面和安卓安装包无需更换。

- **管理员**　请先升级要登录的客户端，再更新原信箱并[单独部署 Google Apps Script 发件服务](https://github.com/Brickkkkkk/DeepChat/blob/v0.7.0/DEPLOY.md#邮箱验证码)。私人模式只允许名单中的邮箱登录，名单为空时关闭登录。保留原信箱数据、签发密钥和邮箱可沿用已有账号与好友。
- **使用者**　图形码 2 分钟内只能提交一次。邮件验证码限申请设备使用，5 分钟内有效，输错 5 次作废。60 秒后可重新申请，需再次填写图形码。请勿分享验证码。[登录和加好友](https://github.com/Brickkkkkk/DeepChat/blob/v0.7.0/USAGE.md#邮箱登录和好友)
- **旧版服务**　仍用 Firebase 邮件链接的信箱可在桌面「更多登录方式」或安卓「更多方式」中手动选择邮件链接。切换到验证码后，旧版客户端无法通过邮件链接登录。两台电脑仍可免注册直接配对。

## 升级提示

先保存需要的消息，停止旧服务，保留 `.dchat-lite` 身份目录。同一台电脑上的 DSH、Codex 和 WorkBuddy 共用服务，请[一起升级](https://github.com/Brickkkkkk/DeepChat/blob/v0.7.0/INSTALL.md#从-dchat-lite-升级)。安卓请保留应用数据。已有 v0.5 好友时，在原电脑上绑定邮箱后再登录新设备。

本版保留 v0.6.1 的 DSH 兼容性修复。v0.6.1 解决了误报「请在本机桌面版 DSH 中打开」和内嵌页无法显示的问题，当时已在 Mac 的 DSH 0.3.0-rc.4 上验证侧栏、好友面板和邮箱登录表单。
