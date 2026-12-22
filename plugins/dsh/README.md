# DeepChat · DeepSeek Harness

在本机 DSH 侧边栏打开双人文字私聊。双方各安装一份，互换设备码，默认通过 P2P 收发消息，也可选用自建离线信箱。插件按需启动本地程序，没有为 AI 注册读写私信的工具。

## 从 ZIP 安装

1. 先启动一次桌面版 DeepSeek Harness 初始化配置，然后完全退出。
2. 在 [GitHub Releases](https://github.com/Brickkkkkk/DeepChat/releases) 下载与系统匹配的 `DeepChat-DSH-Mac-arm64.zip` 或 `DeepChat-DSH-Windows-x64.zip`。请把整个 ZIP 解压至固定位置，并保留解压目录。
3. Apple 芯片 Mac 运行 `Install.command`，Windows x64 运行 `Install-Windows.cmd`（需可用的 DSH CLI）。插件安装脚本只使用解压后的本地文件。重启 DSH，在左侧导航选择 **DeepChat**。
4. 各自在自己的私聊页面复制设备码，通过已核对身份的渠道互换，然后分别粘贴对方的码。请在私聊面板输入消息，避免发到 AI 提示框。若内嵌页受限，可点“在浏览器打开”，或在本机访问 `http://127.0.0.1:17643/`。

DeepChat 沿用 DChat Lite 的插件标识和设备配对，与更早的 DChat 分开配对。默认模式下，本机加密保存最多 100 条待发消息，即使重启也会保留。双方同时打开私聊页并连接后自动发送。

也可以点「好友」，使用同一私有信箱管理员分别签发的邀请注册。交换 16 位好友码，一人申请，另一人核对身份后同意。不要将邀请或私信粘贴到 AI 对话中。旧设备请在设置昵称前收完信箱里的旧留言。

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
