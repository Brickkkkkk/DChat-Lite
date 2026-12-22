# 安装 DeepChat v0.5.0

使用手机联系自己的 Agent 时，请按[手机接入说明](mobile/README.md)安装 Android APK 和电脑端。无需为手机另装真人聊天插件，但读取 DSH 登录钱包需要本版 DSH 插件。

## 真人私聊插件

只为用户要求的客户端安装一种入口。确认操作系统、CPU 和宿主。无法判断宿主时先询问用户。WorkBuddy 使用本地技能，Codex 使用插件市场，DSH 使用桌面侧栏插件。首次安装 DSH 或 WorkBuddy 前请让对应桌面应用先初始化一次。安装 DSH 时需完全退出桌面程序，勿强制结束用户的工作。

## Agent 安装

在新的临时工作目录中运行下列命令。脚本从固定版本的 GitHub Release 下载对应 ZIP，按该版本的 `release/SHA256SUMS` 校验后再安装。无需管理员权限。安装过程中不要更改系统安全设置，遇到校验失败、签名策略拦截或现有版本冲突时停止并说明原因。

```sh
git clone --depth 1 --branch v0.5.0 https://github.com/Brickkkkkk/DeepChat.git
cd DeepChat
```

仅执行与当前设备匹配的一条命令。

| 桌面端 | 命令 |
| --- | --- |
| Codex · macOS arm64 | `bash tools/install-macos.sh codex` |
| DSH · macOS arm64 | `bash tools/install-macos.sh dsh` |
| WorkBuddy · Windows x64 | `powershell.exe -NoProfile -File .\tools\install-windows.ps1 -Target WorkBuddy` |
| DSH · Windows x64 | `powershell.exe -NoProfile -File .\tools\install-windows.ps1 -Target DSH` |

确认安装时，Codex 可检查 `codex plugin list` 中的 `dchat-lite@dchat-local`，DSH 检查 desktop 配置中是否登记 `dsh-plugin-dchat-lite`。WorkBuddy 检查 `%USERPROFILE%\.workbuddy\skills\dchat-lite` 下的 `SKILL.md` 和 `bin\dchat-lite.exe`。文件就位不代表桌面端已加载。结束后简短报告结果和重启入口即可。不要读取设备身份、打开私聊页面、获取设备码、代为配对或收发消息。

## 从 DChat Lite 升级

DChat Lite v0.1.0、v0.2.0、DeepChat v0.3.0 和 v0.4.0 可沿用身份、联系人和安装标识。不要把新旧版本作为两套插件并行安装。先保存需要的消息并关闭所有私聊窗口。共享服务退出会清空本机内存消息。用旧包内程序的 `stop` 命令完全停止旧版，再按下方卸载说明移除旧入口。Codex 同时移除原本的本地市场，WorkBuddy 可将旧技能目录移出扫描路径做备份。保留 `.dchat-lite`，安装新版并重启宿主即可沿用设备码和配对。若同一台电脑有多个入口，请一起升级，避免旧版先启动。旧版仍能收发在线消息，两台设备都升级后才能各自使用本机待发功能。新版仍识别「打开 DChat Lite」。以前添加了 DSH 自定义索引的用户可将地址改为 `https://raw.githubusercontent.com/Brickkkkkk/DeepChat/main/index.json`。安装本身不会启用云资源，按需参考[自建说明](DEPLOY.md)。

## 手动安装

从 [v0.5.0](https://github.com/Brickkkkkk/DeepChat/releases/tag/v0.5.0) 下载适用的 ZIP，用 macOS 的 `shasum -a 256` 或 Windows 的 `Get-FileHash -Algorithm SHA256` 与[校验清单](https://github.com/Brickkkkkk/DeepChat/blob/v0.5.0/release/SHA256SUMS) 核对。完整解压，保留目录，按包内 README 操作。WorkBuddy 如未识别本地技能，可通过「添加技能 → 上传技能」导入包内的 `DeepChat-Skill.zip`，或使用自定义 MCP。只选一种。

## 卸载

按 [Codex](plugins/codex/README.md)、[DSH](plugins/dsh/README.md) 或 [WorkBuddy](plugins/workbuddy/README.md) 的说明移除入口。脚本安装的 WorkBuddy 技能可在退出宿主后移走上述技能目录。停止共享服务会影响这台机器上的其他入口。卸载时保留用户身份和配对，详见 [使用说明](USAGE.md)。
