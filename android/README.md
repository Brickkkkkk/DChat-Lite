# DeepChat 手机端 · Android

安卓 0.9.0 支持图形验证和 6 位邮箱验证码。好友服务需要启用验证码发信。使用旧版服务时，在「更多方式」中选择「旧版邮件链接登录」。

从 [v0.9.0 发布页](https://github.com/Brickkkkkk/DeepChat/releases/tag/v0.9.0) 下载 `DeepChat-Android-0.9.0.apk`，与[校验清单](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.9.0/SHA256SUMS)核对。需要 Android 9 或更新版本和已更新的 Android System WebView。

**从安卓 0.6.0 升级时，请保留原应用。** 同一签名的正式包可直接覆盖安装。若系统提示签名冲突，请先核对安装包来源，卸载会清除本机身份和配对。

## 独立使用私聊与群聊

1. GitHub 正式安装包首次打开即可用邮箱登录，无需填写服务地址。已配对电脑时点「会话」。聊天无需配对电脑，按返回键可切换到电脑配对页。**桌面 v0.5 老用户请先在原电脑绑定邮箱**，以便保留原有好友。
2. 填写邮箱和图中 4 位数字，点「获取验证码」。图形码 2 分钟内有效，每张只能用一次。看不清时点「换一张」。
3. 在同一台手机上 5 分钟内输入邮件中的 6 位数字，点「验证并登录」。首次验证自动注册，可在「我的设备」修改昵称。没收到邮件时先检查垃圾邮件，等待 60 秒后可重新获取，需再次完成图形验证。切勿转发验证码或交给 AI。
4. 双方私下交换 16 位好友码，核对身份后同意申请。点好友选择对方设备，或点「发起群聊」选择 2 至 7 位好友。聊天界面在前台时，所有会话自动收信并显示未读数。后台需要手动开启提醒。加密留言最长保留 24 小时。昵称和好友同步，密钥和历史留在各自设备。「我的设备」可退出本机或撤销其他设备。
5. 每个邮箱账号最多登录 5 台设备。本机身份绑定原邮箱。发信次数受限，使用前请核对邮箱。[详细限制与隐私](https://github.com/Brickkkkkk/DeepChat/blob/v0.9.0/USAGE.md)

**后台提醒**　打开「会话 → 好友 → 后台提醒」，点「开启」并允许通知。此功能使用安卓的 remoteMessaging 前台服务，无需 Google Play 服务。开启后会保留一条常驻通知，可随时关闭。新消息通知只显示「你有新消息」，点击后才取信。系统深度休眠、限制后台联网或关闭应用进程可能造成延迟。强行停止应用或重启手机后，请重新打开一次。老版本自建服务未提供实时通道时，开关不会显示。

**自建服务**　未预设服务的通用安装包在「会话」中显示「连接好友服务」。填写管理员提供的地址，核对后点「继续」。需要切换时可在登录页点「更多方式」→「服务设置」。开放注册无需邀请，私人名单和邀请制服务仍遵循管理员的设置。升级后已经登录的设备继续使用原服务。

## 单独连接自己的 Agent

1. 在自己的电脑上安装 Node.js 22.12 或更新版本，以及需要的客户端命令行程序，并登录。进入 DeepChat 仓库根目录，运行 `node mobile/start.mjs --check` 检查程序。
2. 手机与电脑均已加入同一 Tailscale 私网且已允许 HTTPS 服务时，在电脑终端运行 `node mobile/start.mjs --tailscale --name Mac`。也可用 `--url` 指定已配置的可信私有 HTTPS 反向代理。保留终端窗口，并让电脑保持唤醒和联网。
3. 在 Android 应用中填入电脑显示的完整 HTTPS 地址和 8 位配对码。配对码 5 分钟内有效，过期可在电脑输入 `p` 后回车重新生成。请勿转发配对码、登录凭据或 API 密钥。
4. 添加其他电脑时，在另一台电脑上重复前两步，点击应用右上角的加号。每台电脑独立授权。相同客户端共用同一计费账户时，可在对应电脑的启动命令中都加上相同别名，例如 `--account codex=个人`。使用不同账户时请分开命名。
5. 断开配对可在「电脑」中选择「移除」。若手机丢失、卸载或电脑离线，请在电脑端输入 `l` 列出授权，再输入 `r 设备编号` 撤销。

Android 应用只加载 APK 内置的界面，网页端配对与应用内配对互相独立。应用入口固定为 `https://appassets.androidplatform.net`，该地址由 Android 本地拦截，不是配对时要填写的电脑地址。电脑只接受已授权手机签名的操作。应用使用系统信任的 HTTPS 证书，不接受明文 HTTP。请勿忽略证书错误或将控制端口直接暴露到公网。

## 从源码构建

在 macOS 或 Linux 安装 JDK 17、Python 3、Node.js 22、npm 和 Android SDK，设置 `ANDROID_HOME` 或 `ANDROID_SDK_ROOT`。需要 SDK Platform 35 和 Build Tools 35.0.0，或更新的稳定版本。脚本选择已安装的最低兼容平台和最新稳定构建工具。构建相同版本时请固定工具链。脚本直接使用 [AAPT2](https://developer.android.com/tools/aapt2)、[D8](https://developer.android.com/tools/d8) 和 [apksigner](https://developer.android.com/tools/apksigner)，无需 Gradle 或构建时登录。

从仓库根目录先按锁文件安装好友界面的构建依赖，再打包。

```sh
npm ci --prefix android/chat --ignore-scripts
bash android/build.sh
```

生成 `android/build/DeepChat-0.9.0-unsigned.apk`。未签名文件无法直接安装。

给特定用户打包时，可在运行 `bash android/build.sh` 前设置环境变量 `DEEPCHAT_DEFAULT_SERVICE`。只接受 Cloud Run 的 HTTPS 根地址，不能包含端口、路径、查询参数或凭据。地址会写入 APK 并可被下载者读取。制作不含预设的通用包前请执行 `unset DEEPCHAT_DEFAULT_SERVICE`。使用预设版前应确认服务已启用邮箱验证码和所需的注册模式。

运行 `node --test android/chat/session.test.js` 检查会话与地址校验。若本机已提供 Playwright 和 Chrome，可运行 `DEEPCHAT_BROWSER_CHANNEL=chrome node android/chat/login-ui.cjs` 离线验证预设登录、已有账号、电脑配对和自建服务流程。

- 本机临时测试运行 `bash android/sign.sh --debug`，输出 `android/build/DeepChat-0.9.0-debug.apk`。每次生成一次性测试密钥并在结束时删除，无法用下一次的测试包覆盖升级。卸载重装会清除手机本地配对。
- 稳定发布使用保存在仓库外的原签名密钥。通过受保护的环境变量传入 `KEYSTORE_PATH`、`KEY_ALIAS`、`KEYSTORE_PASSWORD`，私钥密码与密钥库密码不同时另设 `KEY_PASSWORD`。运行 `bash android/sign.sh` 生成并校验 `android/build/DeepChat-0.9.0.apk`。勿将密钥或密码提交到仓库。
- 发布前核对包名 `io.github.brickkkkkk.deepchat`，确认 `versionCode` 高于上一个正式版和本地测试版，本版为 9。用 `apksigner verify --print-certs` 分别检查上版正式 APK 和新包，确认签名证书的 SHA-256 指纹一致后再发布。
