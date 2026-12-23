# DeepChat · DeepSeek Harness

在本机 DSH 侧边栏打开双人文字私聊。双方各安装一份，互换设备码，默认通过 P2P 收发消息，也可选用自建离线信箱。插件按需启动本地程序，没有为 AI 注册读写私信的工具。

## 从旧版升级

v0.6.1 修复了桌面端误报「请在本机桌面版 DSH 中打开」和内嵌页无法显示的问题。v0.7.0 包含这两项修复。先保存需要的消息，按下方[退出和卸载](#退出和卸载)停止旧服务并移除旧插件，保留 `.dchat-lite` 身份目录，再安装新版。若同机也装了 Codex 或 WorkBuddy 私聊插件，请[一并升级](https://github.com/Brickkkkkk/DeepChat/blob/v0.7.0/INSTALL.md#从-dchat-lite-升级)，以免旧版共享程序先启动。重启 DSH 后，从侧栏打开 DeepChat 即可检查好友面板。

## 从 ZIP 安装

1. 先启动一次桌面版 DeepSeek Harness 初始化配置，然后完全退出。
2. 在 [GitHub Releases v0.7.0](https://github.com/Brickkkkkk/DeepChat/releases/tag/v0.7.0) 下载与系统匹配的 `DeepChat-DSH-Mac-arm64.zip` 或 `DeepChat-DSH-Windows-x64.zip`。先核对[校验清单](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.7.0/SHA256SUMS)，再把整个 ZIP 解压至固定位置，并保留解压目录。
3. Apple 芯片 Mac 运行 `Install.command`，Windows x64 运行 `Install-Windows.cmd`（需可用的 DSH CLI）。插件安装脚本只使用解压后的本地文件。重启 DSH，在左侧导航选择 **DeepChat**。
4. 各自在自己的私聊页面复制设备码，通过已核对身份的渠道互换，然后分别粘贴对方的码。请在私聊面板输入消息，避免发到 AI 提示框。若内嵌页受限，可点“在浏览器打开”，或在本机访问 `http://127.0.0.1:17643/`。

DeepChat 沿用 DChat Lite 的插件标识和设备配对，与更早的 DChat 分开配对。默认模式下，本机加密保存最多 100 条待发消息，即使重启也会保留。双方同时打开私聊页并连接后自动发送。

**与安卓或多位好友私聊**　点「好友」，首次使用先填写双方共用的服务地址。核对地址，输入邮箱和图中 4 位数字，点「发送邮箱验证码」。在原设备上输入邮件里的 6 位验证码，5 分钟内登录。首次登录自动注册。私下交换 16 位好友码，核对身份后同意申请。若对方有多台设备，请选定收件设备。

公开安装包不内置服务地址。新部署默认采用邀请制。管理员[单独部署发件服务](https://github.com/Brickkkkkk/DeepChat/blob/v0.7.0/DEPLOY.md#邮箱验证码)并开启**开放注册**后，拿到地址的人通过图形码和邮箱验证码即可注册，无需邀请或加入允许名单。私人模式下只允许名单中的邮箱登录。

旧版服务可在「更多登录方式」中选择邮件链接。未开通邮箱的邀请制信箱可选「仅用邀请注册单设备账号」。不要将邀请、验证码、链接或私信交给 AI。

已有 v0.5 好友时，先在原电脑绑定邮箱，再登录安卓。昵称和好友会同步，消息和设备密钥各自保留。[使用与迁移](https://github.com/Brickkkkkk/DeepChat/blob/v0.7.0/USAGE.md)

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
