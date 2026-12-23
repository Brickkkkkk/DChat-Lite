# DeepChat 手机端 · Android

桌面版 v0.6.1 附带的仍是原签名的安卓 0.6.0。手机已安装此版本时无需更新。

下载 [DeepChat-Android-0.6.0.apk](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.6.1/DeepChat-Android-0.6.0.apk)，与[校验清单](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.6.1/SHA256SUMS)核对。需要 Android 9 或更新版本和已更新的 Android System WebView。正式包沿用原签名证书，可直接覆盖升级。请勿先卸载，以免丢失本机身份和配对。

## 独立使用好友私聊

1. 无需配对电脑。打开「好友」，向管理员索取已启用邮箱登录的信箱地址。私人模式需先加入允许名单，空名单禁止登录。默认邀请制下每次登录都需新邀请。
2. **已有桌面 v0.5 好友时，先在原电脑绑定邮箱，再登录安卓**，避免创建无法合并的第二个账号。输入地址和邮箱，核对后申请邮件。长按邮件中的登录按钮复制链接地址，10 分钟内回到应用粘贴，勿打开、转发或交给 AI。
3. 双方私下交换 16 位好友码，核对身份后同意申请。点好友选择对方设备，在聊天页前台自动收信，也可手动刷新。加密留言最长保留 24 小时。昵称和好友同步，密钥和历史留在各自设备。「我的设备」可退出本机或撤销其他设备。
4. 每个邮箱账号最多登录 5 台设备。本机身份绑定原邮箱。发信次数受限，使用前请确认地址和邮箱。[详细限制与隐私](https://github.com/Brickkkkkk/DeepChat/blob/v0.6.1/USAGE.md)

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

生成 `android/build/DeepChat-0.6.0-unsigned.apk`。未签名文件无法直接安装。

- 本机临时测试运行 `bash android/sign.sh --debug`，输出 `android/build/DeepChat-0.6.0-debug.apk`。每次生成一次性测试密钥并在结束时删除，无法用下一次的测试包覆盖升级。卸载重装会清除手机本地配对。
- 稳定发布使用保存在仓库外的签名密钥。通过受保护的环境变量传入 `KEYSTORE_PATH`、`KEY_ALIAS`、`KEYSTORE_PASSWORD`，私钥密码与密钥库密码不同时另设 `KEY_PASSWORD`。运行 `bash android/sign.sh` 生成并校验 `android/build/DeepChat-0.6.0.apk`。请保留签名密钥用于后续升级，勿将密钥或密码提交到仓库。
