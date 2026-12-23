# DeepChat · DeepSeek Harness

在 DSH 侧边栏打开 DeepChat，登录后可以添加好友，分别聊天。也可以互换设备码，直接配对。插件按需启动本地程序，没有为 AI 注册读写私信的工具。

## 从旧版升级

v0.6.1 修复了桌面端误报「请在本机桌面版 DSH 中打开」和内嵌页无法显示的问题。v0.7.1 包含这两项修复。先保存需要的消息，按下方[退出和卸载](#退出和卸载)停止旧服务并移除旧插件，保留 `.dchat-lite` 身份目录，再安装新版。若同机也装了 Codex 或 WorkBuddy 私聊插件，请[一并升级](https://github.com/Brickkkkkk/DeepChat/blob/v0.7.1/INSTALL.md#从-dchat-lite-升级)，以免旧版共享程序先启动。重启 DSH 后，从侧栏打开 DeepChat 即可检查好友面板。

## 从 ZIP 安装

1. 先启动一次桌面版 DeepSeek Harness 初始化配置，然后完全退出。
2. 在 [GitHub Releases v0.7.1](https://github.com/Brickkkkkk/DeepChat/releases/tag/v0.7.1) 下载与系统匹配的 `DeepChat-DSH-Mac-arm64.zip` 或 `DeepChat-DSH-Windows-x64.zip`。先核对[校验清单](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.7.1/SHA256SUMS)，再把整个 ZIP 解压至固定位置，并保留解压目录。
3. Apple 芯片 Mac 运行 `Install.command`，Windows x64 运行 `Install-Windows.cmd`（需可用的 DSH CLI）。插件安装脚本只使用解压后的本地文件。重启 DSH，在左侧导航选择 **DeepChat**。
4. 首次打开就可以用邮箱注册。若只想使用设备码，关闭登录面板后再直接配对。若内嵌页受限，可点「在浏览器打开」。

DeepChat 沿用 DChat Lite 的插件标识和设备配对，与更早的 DChat 分开配对。默认模式下，本机加密保存最多 100 条待发消息，即使重启也会保留。双方同时打开私聊页并连接后自动发送。

**邮箱登录 / 注册**　打开 DeepChat，输入邮箱和图中 **4 位数字**，获取邮件后在原设备输入 **6 位验证码**。首次验证成功自动注册。GitHub 正式安装包已连接公共试用服务，无需填写地址或邀请码。

**登录后的首页**　「我的好友」会显示好友人数、你的好友码、申请和添加入口。新账号从 0 位好友开始。双方使用各自的邮箱注册，私下交换 16 位好友码，一方申请，另一方同意。同一邮箱在多台设备上登录只代表一个账号。支持分别与多位好友聊天，目前没有群聊。

公共试用服务有容量限制。已有账号继续使用原服务。需要连接自建服务时，在邮箱登录页展开「更多选项」，选择「使用自建服务」。

旧版服务可在「更多选项」中选择邮件链接。未开通邮箱的邀请制信箱可选「仅用邀请注册单设备账号」。不要将邀请、验证码、链接或私信交给 AI。

已有 v0.5 好友时，先在原电脑绑定邮箱，再登录安卓。昵称和好友会同步，消息和设备密钥各自保留。[使用与迁移](https://github.com/Brickkkkkk/DeepChat/blob/v0.7.1/USAGE.md)

同一台设备上的适配客户端会共用本地服务。关闭面板不会停止服务。共享电脑的其他进程、浏览器操作工具及屏幕共享可能看到私聊，请留意端侧权限。

## 从仓库开发或用命令安装

仓库根目录是完整的 DSH 插件包，包含 `package.json`、`index.js`、`client.js`、`cordis.patch.yml` 和 `locale/`。`plugins/dsh/` 仅存放面向 ZIP 的安装说明与脚本。发布标签含预编译程序。若在开发分支中缺少原生程序，请构建并将当前平台程序放入根目录的 `bin/dchat-lite`（macOS）或 `bin/dchat-lite.exe`（Windows）。发布 ZIP 已包含对应程序，使用 ZIP 即可跳过手工构建。

进入包含 `package.json` 和 `bin/` 的仓库根目录或解压目录，选择适用命令。

**macOS**

```sh
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile desktop add "$PWD"
```

**Windows PowerShell**

```powershell
dsh plugin --profile desktop add $PWD.Path
```

## 退出和卸载

在插件根目录运行 `./bin/dchat-lite stop`（macOS）或 `.\bin\dchat-lite.exe stop`（Windows）停止共享服务，其他客户端也会断开。可在 DSH 插件管理器移除 `dsh-plugin-dchat-lite`，或运行 `dsh plugin --profile desktop remove dsh-plugin-dchat-lite`。卸载插件不会自动清除本机配对。
