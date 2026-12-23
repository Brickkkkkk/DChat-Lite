# DeepChat · 手机联系自己的 Agent

在安卓的同一个联系人列表中选择「Mac 上的 Codex」「家里 PC 上的 Codex」或另一台电脑上的 DSH、Antigravity。每个客户端有独立的简短对话。联系人页显示可用额度摘要，点「账户余额」看时间窗口、积分和金额。也可在浏览器中使用。

**只想与好友私聊**　安卓 v0.7.0 打开「好友」，首次使用时填写可信的服务地址。输入邮箱和图中 4 位数字，点「获取验证码」，在 5 分钟内填入邮件里的 6 位数字。首次验证成功自动注册。无需安装 Agent 电脑端。已有 v0.5 好友请先在原电脑绑定邮箱，再登录安卓。浏览器版仅提供 Agent 功能。[安卓好友私聊](https://github.com/Brickkkkkk/DeepChat/blob/v0.7.0/android/README.md)

公开安装包不内置服务地址。新部署默认采用邀请制。管理员[另行部署发件服务](https://github.com/Brickkkkkk/DeepChat/blob/v0.7.0/DEPLOY.md#邮箱验证码)并开启**开放注册**后，拿到地址的人通过图形码和邮箱验证码即可注册，无需邀请或加入允许名单。私人模式下只允许名单中的邮箱登录。

若信箱仍用邮件链接，点「更多方式 → 旧版邮件链接登录」。邮箱验证码仅用于好友登录，连接自己的电脑请使用下方的 8 位配对码。

## 先安装，稍后联网

1. 下载 v0.7.0 的 [DeepChat-Android-0.7.0.apk](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.7.0/DeepChat-Android-0.7.0.apk) 和 [DeepChat-Agent-Desktop.zip](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.7.0/DeepChat-Agent-Desktop.zip)，按 [SHA256SUMS](https://github.com/Brickkkkkk/DeepChat/releases/download/v0.7.0/SHA256SUMS) 核对。安卓要求 Android 9 或以上，建议更新系统 WebView。APK 内含手机页面，可离线打开。无需授权读取通讯录、文件、摄像头或短信。
2. 每台电脑解压一份桌面包，准备 Node.js 22.12 或新版和所需的命令行客户端。也可以使用 Git 标签 v0.7.0 下的 mobile 目录。无需 npm install。进入该目录运行 `node start.mjs --check` 查看识别结果。这个命令不尝试登录，也不开放端口。
3. 私网准备好后，Mac 双击 `Start-Mac.command`，Windows 双击 `Start-Windows.cmd`，或运行 `node start.mjs --setup`。给电脑命名、选择要授权的客户端、输入走私网的 HTTPS 根网址。电脑监听本机 127.0.0.1，填写网址不会自动部署代理。留空时仅供在电脑自己的浏览器测试。
4. 保持程序在前台运行。在安卓「添加电脑」中输入电脑显示的完整 HTTPS 地址和 8 位一次性配对码。每台电脑各配一次。请核对网址，配对码在 5 分钟后或尝试 5 次后失效。电脑终端按 p 并回车可换码。不要把配对码交给聊天对象、模型或公开服务。
5. 打开联系人，发「只回复一个字，好」。点「新会话」可重新开始，不加载桌面旧对话。电脑关机、网络不通或程序退出时，联系人会标记离线，手机不会积压或自动执行旧指令。

## 配置客户端

- **Codex** 安装并登录 [Codex CLI](https://developers.openai.com/codex/cli/)。程序使用 [App Server](https://learn.chatgpt.com/docs/app-server) 的标准输入输出接口，要求临时只读会话，禁用自动批准，读取 ChatGPT 限额和可用积分。API 账户和不返回数值的订阅无法推算余额。
- **DSH** 使用 [dsh --profile acp](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cli-help.md)。请在电脑上先确认该配置已选好供应商且可用。查询 DSH 登录钱包时，需在当前用户的 DSH 桌面端安装并启用 v0.7.0 版 DeepChat 侧栏插件并保持登录。插件在本机短暂交换充值和赠金摘要，不向手机发送登录凭据。如实际使用的是 DeepSeek API 账户，可以显式指定 `--dsh-api-env DEEPSEEK_API_KEY`，值取自电脑已设置的同名环境变量，仅向本机 DSH 和 [DeepSeek 官方接口](https://api-docs.deepseek.com/zh-cn/api/get-user-balance/) 提供。请勿把密钥本身放进命令或手机。DSH 切换其它供应商时，DeepSeek 钱包可能与实际扣费账户不同。
- **Antigravity** 需要 [Antigravity CLI](https://antigravity.google/docs/cli/acp/)，推荐 1.6.2。先在电脑终端运行 `agy` 并完成本机授权。对话使用 `agy acp --sandbox`。查询[模型组额度](https://antigravity.google/docs/cli/commands/usage/)需要 CLI 1.5.22 或更新的 1.x 版本。仅在能识别[积分](https://antigravity.google/docs/cli/commands/credits/)时显示额外点数。请核对 CLI 的登录账户与桌面端一致。
- 自动查找 PATH 以及 Mac 的常见程序目录。可用 `--codex`、`--dsh`、`--antigravity` 指定经确认的绝对可执行文件路径。Windows 当前要求原生 .exe，不能直接使用 .cmd 或 PowerShell 包装器。

## 私网和多台电脑

**已有私有 HTTPS 反向代理。** 为每台电脑分配一个独立的 HTTPS 站点，证书须受手机系统信任。将该站点根路径转发至本机 `http://127.0.0.1:17644`，保留 Host 和 Origin，允许 OPTIONS 与 POST，禁用请求和响应正文日志。不要公开到公网，不要转发私聊端口 17643。域名必须由你控制。仅有 VPN 地址时仍需可信 HTTPS。

在每台电脑的 mobile 目录分别运行，以你自己的实际域名替换示例。

```sh
node start.mjs --name Mac --url https://mac.example.test --account codex=个人
node start.mjs --name PC --url https://pc.example.test --account codex=个人
```

**使用 Tailscale 的可选方式。** 电脑与手机在同一私网、已启用 HTTPS 和 MagicDNS 并有 [Serve](https://tailscale.com/docs/reference/tailscale-cli/serve) 权限时，可运行 `node start.mjs --tailscale --name Mac`。使用独立的私网 HTTPS 端口，端口被占用时请用 `--port` 改为其它空闲端口。按 q 退出时停止本次前台转发。不会使用 Funnel。

**浏览器代替 APK。** 先用同一个手机浏览器打开第一台电脑的 HTTPS 网址。选择「添加到主屏幕」后再配对。第二台电脑启动时额外指定 `--phone-origin https://mac.example.test`，填第一台电脑的首页来源，在原页面添加第二台。该首页可操作所有已配对的主机，只使用自己的可信首页。Android APK 使用内置页面，添加其它电脑时无需此参数。

## 设备、用量与权限

- 默认启用可检测的客户端。只开放指定客户端可用 `--agents codex,dsh`。默认工作目录为用户主目录的 `.deepchat-mobile/workspace`，可用 `--workspace` 指定一个项目。路径、程序或授权范围改变后需重新配对。
- 订阅额度、重置时间、积分、充值和赠金按来源显示，不进行币种或积分换算，不将可用总额与其分项相加。手机首次配对和手动刷新时查询，电脑合并 30 秒内的重复请求。不明数据标识为未同步，离线或过期时标识上次记录。
- 默认按电脑分列账户。仅当实际共用额度时，在两台电脑传同一个别名，例如 `--account codex=个人`。同一客户端和别名合并显示一次，聊天保持分开。别名只是显示分组，不能切换登录。登录账户变更时，先撤销旧授权并重启服务。
- Agent 配对密钥存于本机 IndexedDB，私钥不可导出，电脑保存公钥。收到一次性挑战后手机对每次请求签名。网络内容受 HTTPS 保护，可信终端和终止 TLS 的代理仍可看到内容。请在个人设备使用。Agent 页面仅保存授权和上次额度摘要，不把聊天保存到浏览器数据库。电脑服务仅在内存中保留最近 40 条消息，空闲约 30 分钟释放会话，实际客户端与模型供应商可能另存记录。
- 电脑终端按 l 列出已配对设备，用 `r 设备编号` 撤销，q 停止。手机遗失、换机或离线移除后，请在每台电脑撤销旧授权。手机配对与真人私聊完全分开。
- 默认要求三行以内简报。模型可能超过三行，单条显示最多约 2000 字。协议层拒绝额外权限请求，未实现手机审批、文件转发和终端代理。DSH 和 Antigravity 仍能使用各自已授权的工具，工作目录不等于系统级隔离。取消只能停止等待和本机会话，不能撤销已经发生的操作。请不要把私聊消息当作 Agent 指令。
