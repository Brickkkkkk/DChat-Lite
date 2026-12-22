# DeepChat v0.3.0

DChat Lite 更名为 DeepChat。旧安装可沿用设备码和配对。升级前请用旧版程序的 `stop` 命令退出服务，移除旧插件入口，保留 `.dchat-lite`，再安装新版。

- 对方离线时，默认在本机加密保存最多 100 条待发文字。两边重新打开私聊页并连上后按顺序自动发送。可取消尚未发出的消息。收到回执后移除待发正文，已送达不等于已读。
- 无需部署 Cloud Run。已主动加入私有信箱的用户仍沿用原有投递方式。新版本不会把原本排队的消息转入云端。
- iroh 可能使用外部发现与加密中继。插件不会把私信作为工具结果交给模型。受管理设备上的屏幕、输入和本机流量可能被读取，请在可信的个人设备上使用。
- Apple 芯片 Mac 选 Codex 或 DSH，Windows x64 选 WorkBuddy 或 DSH。下载对应 ZIP 并核对 SHA256SUMS。试用版未做发行签名和公证。

[安装和升级](https://github.com/Brickkkkkk/DeepChat/blob/v0.3.0/INSTALL.md) · [使用和隐私](https://github.com/Brickkkkkk/DeepChat/blob/v0.3.0/USAGE.md) · [可选私有信箱](https://github.com/Brickkkkkk/DeepChat/blob/v0.3.0/DEPLOY.md)
