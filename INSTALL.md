# 安装 DeepChat v0.7.1

**只在两台电脑间私聊**　安装下方对应的桌面插件，互换设备码即可直接配对，无需注册或部署服务。已装过旧版请先看[升级步骤](#从-dchat-lite-升级)。

**安卓安装**　安卓 9 或更新版本可安装 [DeepChat-Android-0.7.1.apk](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.7.1/DeepChat-Android-0.7.1.apk)，请先核对[校验清单](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.7.1/SHA256SUMS)。使用同一签名的旧版正式包可直接升级，避免卸载或清除应用数据导致本机身份丢失。[安卓使用说明](android/README.md)

**用邮箱加好友**　打开 DeepChat，输入邮箱和图中 **4 位数字**，获取邮件后在原设备输入 **6 位验证码**。首次验证成功自动注册。GitHub 正式安装包已连接公共试用服务，无需填写地址或邀请码。 [登录与旧版兼容](USAGE.md#邮箱登录和好友)

**登录后的首页**　「我的好友」会显示好友人数、你的好友码、申请和添加入口。新账号从 0 位好友开始。双方使用各自的邮箱注册，私下交换 16 位好友码，一方申请，另一方同意。同一邮箱在多台设备上登录只代表一个账号。支持分别与多位好友聊天，目前没有群聊。

**公共试用限额**　全站最多 80 个账号、120 台设备，每个账号最多 5 台设备。滚动 24 小时内最多发送 30 封验证码邮件、接入 15 台新设备，注册和登录共用发信额度。每个邮箱最多 3 封，间隔至少 60 秒。单账号好友和双向申请合计最多 38 项。达到上限可能暂时无法注册或登录。

**联系自己的 Agent**　另按[手机接入说明](mobile/README.md)安装电脑端并配对。读取 DSH 登录钱包需要 DSH 侧栏插件。

## 真人私聊插件

只为用户要求的客户端安装一种入口。确认操作系统、CPU 和宿主。无法判断宿主时先询问用户。WorkBuddy 使用本地技能，Codex 使用插件市场，DSH 使用桌面侧栏插件。首次安装 DSH 或 WorkBuddy 前请让对应桌面应用先初始化一次。安装 DSH 时需完全退出桌面程序，勿强制结束用户的工作。

## Agent 安装

在新的临时工作目录中运行下列命令。脚本从固定版本的 GitHub Release 下载对应 ZIP，按该版本的 `release/SHA256SUMS` 校验后再安装。无需管理员权限。安装过程中不要更改系统安全设置，遇到校验失败、签名策略拦截或现有版本冲突时停止并说明原因。

```sh
git clone --depth 1 --branch v0.7.1 https://github.com/Brickkkkkk/DeepChat.git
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

DChat Lite v0.1 以来的桌面设备身份和安装标识均可沿用，保留身份即可继续使用原配对。v0.7.1 包含 v0.6.1 的 DSH 兼容性修复。

1. 保存需要的消息，关闭所有私聊窗口，在旧安装目录运行包内程序的 `stop` 命令。停止共享服务会清空内存消息。**保留本机 `.dchat-lite` 身份目录**。
2. 按[卸载说明](#卸载)移除要升级的旧入口，避免同一插件注册两次。Codex 同时移除旧本地市场，WorkBuddy 可将旧技能目录移出扫描路径做备份。DSH 请完全退出后再用命令行安装。
3. 按上表或[手动安装](#手动安装)步骤装入新版。同一台电脑上的私聊插件共用服务，请一起升级，避免旧程序先启动。重启宿主后，在 DSH 侧栏点「DeepChat」，应能看到好友面板并打开邮箱登录表单。

新版仍识别「打开 DChat Lite」。以前添加了 DSH 自定义索引的用户可将地址改为 `https://raw.githubusercontent.com/Brickkkkkk/DeepChat/main/index.json`。安装本身不会启用云资源，按需参考[自建说明](DEPLOY.md)。

**已有 v0.6.x 邮箱账号**　先升级桌面和安卓，再由管理员在原信箱启用验证码。保留原信箱数据、签发密钥和登录邮箱，可沿用已有账号和好友。若服务仍使用旧版邮件链接，请在桌面「更多选项」或安卓「更多方式」中手动选择邮件链接。仅升级客户端不会改变信箱的登录方式。

**已有 v0.5 好友**　保留原信箱配置和本机身份，先升级原电脑及信箱服务。用原电脑的「好友 → 绑定邮箱」把旧资料迁移到尚未在该信箱注册的邮箱，再用同一邮箱登录手机。旧昵称、好友码和好友关系会保留。请勿先退出旧信箱或先在手机用该邮箱创建新账号，两个已存在的账号无法合并。[迁移与登录](USAGE.md)

## 手动安装

从 [v0.7.1](https://github.com/Brickkkkkk/DeepChat/releases/tag/v0.7.1) 下载适用的 ZIP，用 macOS 的 `shasum -a 256` 或 Windows 的 `Get-FileHash -Algorithm SHA256` 与[校验清单](https://github.com/Brickkkkkk/DeepChat/blob/v0.7.1/release/SHA256SUMS) 核对。完整解压，保留目录，按包内 README 操作。WorkBuddy 如未识别本地技能，可通过「添加技能 → 上传技能」导入包内的 `DeepChat-Skill.zip`，或使用自定义 MCP。只选一种。

## 卸载

按 [Codex](plugins/codex/README.md)、[DSH](plugins/dsh/README.md) 或 [WorkBuddy](plugins/workbuddy/README.md) 的说明移除入口。脚本安装的 WorkBuddy 技能可在退出宿主后移走上述技能目录。停止共享服务会影响这台机器上的其他入口。卸载时保留用户身份和配对，详见 [使用说明](USAGE.md)。
