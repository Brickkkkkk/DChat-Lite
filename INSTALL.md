# 安装 DChat Lite v0.1.0

只为用户要求的客户端安装一种入口。确认操作系统、CPU 和宿主。无法判断宿主时先询问用户。WorkBuddy 使用本地技能，Codex 使用插件市场，DSH 使用桌面侧栏插件。首次安装 DSH 或 WorkBuddy 前请让对应桌面应用先初始化一次。安装 DSH 时需完全退出桌面程序，勿强制结束用户的工作。

## Agent 安装

在新的临时工作目录中运行下列命令。脚本从固定版本的 GitHub Release 下载对应 ZIP，按该版本的 `release/SHA256SUMS` 校验后再安装。无需管理员权限。安装过程中不要更改系统安全设置，遇到校验失败、签名策略拦截或现有版本冲突时停止并说明原因。

```sh
git clone --depth 1 --branch v0.1.0 https://github.com/Brickkkkkk/DChat-Lite.git
cd DChat-Lite
```

仅执行与当前设备匹配的一条命令。

| 桌面端 | 命令 |
| --- | --- |
| Codex · macOS arm64 | `bash tools/install-macos.sh codex` |
| DSH · macOS arm64 | `bash tools/install-macos.sh dsh` |
| WorkBuddy · Windows x64 | `powershell.exe -NoProfile -File .\tools\install-windows.ps1 -Target WorkBuddy` |
| DSH · Windows x64 | `powershell.exe -NoProfile -File .\tools\install-windows.ps1 -Target DSH` |

确认安装时，Codex 可检查 `codex plugin list` 中的 `dchat-lite@dchat-local`，DSH 检查 desktop 配置中是否登记 `dsh-plugin-dchat-lite`。WorkBuddy 检查 `%USERPROFILE%\.workbuddy\skills\dchat-lite` 下的 `SKILL.md` 和 `bin\dchat-lite.exe`。文件就位不代表桌面端已加载。结束后简短报告结果和重启入口即可。不要读取设备身份、打开私聊页面、获取设备码、代为配对或收发消息。

## 手动安装

从 [v0.1.0](https://github.com/Brickkkkkk/DChat-Lite/releases/tag/v0.1.0) 下载适用的 ZIP，用 macOS 的 `shasum -a 256` 或 Windows 的 `Get-FileHash -Algorithm SHA256` 与[校验清单](https://github.com/Brickkkkkk/DChat-Lite/blob/v0.1.0/release/SHA256SUMS) 核对。完整解压，保留目录，按包内 README 操作。WorkBuddy 如未识别本地技能，可通过「添加技能 → 上传技能」导入包内的 `DChat-Lite-Skill.zip`，或使用自定义 MCP。只选一种。

## 卸载

按 [Codex](plugins/codex/README.md)、[DSH](plugins/dsh/README.md) 或 [WorkBuddy](plugins/workbuddy/README.md) 的说明移除入口。脚本安装的 WorkBuddy 技能可在退出宿主后移走上述技能目录。停止共享服务会影响这台机器上的其他入口。卸载时保留用户身份和配对，详见 [使用说明](USAGE.md)。
