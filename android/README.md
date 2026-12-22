# DeepChat 手机端 · Android

**可以先安装，私网准备好后再配对。** 下载 [GitHub Release](https://github.com/Brickkkkkk/DeepChat/releases) 中已签名的 APK，核对发布页的 SHA-256 校验值并按系统提示安装。需要 Android 9 或更高版本，以及已更新的 Android System WebView。打开后可离线进入配对页。未连接电脑时无法运行 Agent 或刷新余额。

## 连接电脑

1. 在自己的电脑上安装 Node.js 22 或更新版本，以及需要的客户端命令行程序，并登录。进入 DeepChat 仓库根目录，运行 `node mobile/start.mjs --check` 检查程序。
2. 手机与电脑均已加入同一 Tailscale 私网且已允许 HTTPS 服务时，在电脑终端运行 `node mobile/start.mjs --tailscale --name Mac`。也可用 `--url` 指定已配置的可信私有 HTTPS 反向代理。保留终端窗口，并让电脑保持唤醒和联网。
3. 在 Android 应用中填入电脑显示的完整 HTTPS 地址和 8 位配对码。配对码 5 分钟内有效，过期可在电脑输入 `p` 后回车重新生成。请勿转发配对码、登录凭据或 API 密钥。
4. 添加其他电脑时，在另一台电脑上重复前两步，点击应用右上角的加号。每台电脑独立授权。相同客户端共用同一计费账户时，可在对应电脑的启动命令中都加上相同别名，例如 `--account codex=个人`。使用不同账户时请分开命名。
5. 断开配对可在「电脑」中选择「移除」。若手机丢失、卸载或电脑离线，请在电脑端输入 `l` 列出授权，再输入 `r 设备编号` 撤销。

Android 应用只加载 APK 内置的界面，网页端配对与应用内配对互相独立。应用入口固定为 `https://appassets.androidplatform.net`，该地址由 Android 本地拦截，不是配对时要填写的电脑地址。电脑只接受已授权手机签名的操作。应用使用系统信任的 HTTPS 证书，不接受明文 HTTP。请勿忽略证书错误或将控制端口直接暴露到公网。

## 从源码构建

在 macOS 或 Linux 安装 JDK 17、Python 3 和 Android SDK，设置 `ANDROID_HOME` 或 `ANDROID_SDK_ROOT`。需要 SDK Platform 35 和 Build Tools 35.0.0，或更新的稳定版本。脚本选择已安装的最低兼容平台和最新稳定构建工具。构建相同版本时请固定工具链。脚本直接使用 [AAPT2](https://developer.android.com/tools/aapt2)、[D8](https://developer.android.com/tools/d8) 和 [apksigner](https://developer.android.com/tools/apksigner)，无需 Gradle、在线依赖解析或构建时登录。

从仓库根目录运行 `bash android/build.sh`，生成 `android/build/DeepChat-0.4.0-unsigned.apk`。未签名文件无法直接安装。

- 本机临时测试运行 `bash android/sign.sh --debug`，输出 `android/build/DeepChat-0.4.0-debug.apk`。每次生成一次性测试密钥并在结束时删除，无法用下一次的测试包覆盖升级。卸载重装会清除手机本地配对。
- 稳定发布使用保存在仓库外的签名密钥。通过受保护的环境变量传入 `KEYSTORE_PATH`、`KEY_ALIAS`、`KEYSTORE_PASSWORD`，私钥密码与密钥库密码不同时另设 `KEY_PASSWORD`。运行 `bash android/sign.sh` 生成并校验 `android/build/DeepChat-0.4.0.apk`。请保留签名密钥用于后续升级，勿将密钥或密码提交到仓库。
