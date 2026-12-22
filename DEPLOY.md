# 自建 DeepChat 私有离线信箱

默认 P2P 聊天不需要这一步。加入同一信箱后，桌面优先直发，直发失败时才把加密文字交给 Cloud Run。安卓好友聊天直接使用信箱。Firestore 暂存密文，接收端确认后清除消息内容，未收取的消息在 24 小时后停止投递。[Firestore TTL](https://docs.cloud.google.com/firestore/native/docs/ttl) 异步清理过期记录，物理删除可能晚于到期时间。服务能看到注册昵称、好友码、设备公钥、通信关系、时间、密文大小等信息，不处理文件或 AI 指令。手机遥控 Codex 与这个信箱无关。

## 交给 Agent 部署

将 `PROJECT_ID` 替换为自己有权管理的 Google Cloud 项目 ID，再把这段话交给 Agent。

> 请按 https://github.com/Brickkkkkk/DeepChat/blob/v0.6.0/DEPLOY.md 从 v0.6.0 标签为项目 PROJECT_ID 部署我的私有离线信箱。使用现有的 gcloud 登录和结算，区域选东京。只执行 deploy，验证健康检查。不要开通新结算、创建邀请、读取密钥、改客户端或把服务地址发到公开渠道。

建议使用独立项目。需要已启用结算，且当前操作者有权限启用 API、管理项目 IAM 和服务账号、部署 Cloud Run 及创建数据库和密钥。部署脚本不会创建项目、绑定结算账号、切换 gcloud 用户或改变默认项目。

**费用由项目所有者承担。** [命名 Firestore 数据库不享受免费配额](https://docs.cloud.google.com/firestore/native/docs/pricing)，轮询也会产生读取。Cloud Run 用按请求计费，最少 0 个实例，最多设为 1。[实例上限可能短时超出](https://docs.cloud.google.com/run/docs/configuring/max-instances)。构建、镜像、日志、出网、Secret Manager、TTL 删除等也可能产生费用。服务有公网地址才能跨网络收取，应用拒绝未授权请求前仍可能有调用费用。请保管好地址。

## 操作命令

可以使用 [Google Cloud Shell](https://shell.cloud.google.com/) 或装有新版 [Google Cloud CLI](https://docs.cloud.google.com/sdk/docs/install-sdk)、Python 3 和 Bash 的终端。在新目录中取固定版本。

```sh
git clone --depth 1 --branch v0.6.0 https://github.com/Brickkkkkk/DeepChat.git
cd DeepChat
PROJECT_ID=替换成你的项目ID
```

建议先设置可选的**项目级**月度提醒。以下命令适用于美元结算账号，需要预算管理权限。会启用 Budgets API，向默认结算接收人发送 5 美元预算的 50%、90%、100% 提醒。同名预算已存在时不修改。其他币种请用[结算控制台](https://console.cloud.google.com/billing)选择项目与金额。[预算提醒可能延迟，无法封顶或自动停费](https://docs.cloud.google.com/billing/docs/how-to/budgets)。

```sh
bash deploy/cloud.sh budget "$PROJECT_ID"
```

部署只需一条命令。默认区域为东京 `asia-northeast1`。若需其他区域，在命令末尾加上同时支持 Firestore 和 Cloud Run 的区域名，此后沿用这个区域。

```sh
bash deploy/cloud.sh deploy "$PROJECT_ID"
```

看到 `Mailbox ready` 表示新版本就绪且 `/health` 检查通过。首次授权传播可能需要几分钟。失败时查看 Cloud Run 和 Cloud Build 的错误，修正权限后在原项目、原区域重跑。脚本会复用原数据库和密钥。重跑会重新构建、更新服务并恢复自动扩缩，部分完成的资源不会自动回滚。部署不产生邀请。

## 两人私人模式与多端登录

如要用邮箱登录，**用下面的第一条部署命令替换上面的普通部署**。已有信箱也可原地升级。切换即停止旧邀请和未绑定邮箱的设备访问，原账号数据保留。建议先收完旧消息，备份本地身份。

在 [Firebase 控制台](https://console.firebase.google.com/) 为登录单独创建不绑定结算的 [Spark 项目](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans)。在 Authentication 的登录方式里启用电子邮件/密码和电子邮件链接，保留默认的 firebaseapp.com 授权域名。无需启用 Analytics、Gemini 或添加结算。操作者需要有权读取这两个项目的配置及相应密钥。以下示例仍把 Cloud Run 和 Firestore 留在原有 PROJECT_ID 中。

```sh
DCHAT_PRIVATE_MODE=1 bash deploy/cloud.sh deploy "$PROJECT_ID" asia-northeast1
DCHAT_FIREBASE_PROJECT='替换为独立登录项目ID' bash deploy/cloud.sh configure-email "$PROJECT_ID" asia-northeast1 --empty
```

脚本核对独立项目没有绑定结算，读取 Firebase 自动生成的 Browser key。空名单禁止全部 DeepChat 邮箱注册和登录，不发信。`--empty` 不能清空已有名单。准备好两个邮箱后，管理员在自己的交互终端运行下面这条命令，依次输入两个不同地址。输入时无回显。不要把地址写入命令、聊天或仓库。

```sh
bash deploy/cloud.sh configure-email "$PROJECT_ID" asia-northeast1
```

重复运行会替换两人名单，被移除的账号失去信箱访问权，历史绑定仍保留。服务按密钥生成地址标识，勿直接更换签发密钥或登录项目。名单限制的是 DeepChat 的访问，不能限制第三方直接调用 Firebase 的公开认证接口。请同时留意 [Firebase 发信配额](https://firebase.google.com/docs/auth/limits)。

只把服务根地址私下交给另一位使用者。在原电脑先绑定尚未注册的邮箱，再登录新设备。每次在发起登录的设备上粘贴邮件中的完整原始链接，十分钟内完成。不要把链接转发给别人。好友和昵称按邮箱共享，消息只发往选中的设备。使用步骤见[账号与设备](USAGE.md)。

## 仅邀请模式下添加设备

在自己的终端中亲自运行下面的命令。每次得到一份有效期 10 分钟的一次性邀请。两台设备需要各执行一次签发，可在同一台管理员电脑完成。私下传递给对方，勿发送到 Agent 会话、工单或公开仓库。另一台设备无需 Google Cloud 账号。

```sh
bash deploy/cloud.sh invite "$PROJECT_ID"
```

在两端分别打开 DeepChat → 好友，填写昵称和各自的邀请。旧设备请先收完旧信，再补昵称。私下交换好友码并核对身份，一方提出申请，另一方通过后，两人在各自的好友列表打开对方。验收时让接收方先退出服务，发送一条无敏感信息的测试文字。待显示已暂存后，接收方打开聊天页，选择「立即收取」。不再使用时可在两端选择「退出信箱」。

每个信箱滚动 24 小时最多新注册 5 台设备，旧登记接口共用名额，注销不返还当日名额。最多 20 台设备，单设备每天最多发送 500 条离线消息，每份密文包不超过 8 KiB。另有全局限制。邀请码只授予加入这个信箱的权限。

## 管理与停用

- 脚本仅暂存并上传 `cloud/` 中的运行代码、Dockerfile 和 npm 依赖清单。使用 [Cloud Run 源码构建](https://docs.cloud.google.com/run/docs/deploying-source-code)，Cloud Build 构建镜像并存入区域内的 `cloud-run-source-deploy` 仓库。构建身份 `dchat-lite-builder` 使用 [Cloud Run Builder](https://docs.cloud.google.com/run/docs/configuring/services/build-service-account) 项目角色。
- 运行身份 `dchat-lite-runtime` 使用[限定数据库的 IAM 条件](https://docs.cloud.google.com/firestore/native/docs/manage-databases)，只为 `dchat-lite` 命名数据库授予 `roles/datastore.user`，只为 `dchat-lite-invites` 授予读取密钥的角色。随机签发密钥存入 Secret Manager，按版本注入。脚本不写出密钥文件。TTL 覆盖集合组 `dchat_expiring` 的 `expiresAt` 字段。
- 邮箱用户遗失设备时，请从另一台已登录的设备撤销它。仅邀请模式下的旧设备可在 Firestore 的 `dchat_control/members` 文档中仅删除 `devices` 下对应设备公钥的字段。要停收所有业务请求，可在该文档新增布尔字段 `paused=true`，保留其余字段。恢复时设为 `false`。
- 发现异常流量时，用下列命令[暂停 Cloud Run](https://docs.cloud.google.com/run/docs/configuring/services/manual-scaling)。P2P 可继续使用。暂停后仍可能产生存储等费用。

```sh
bash deploy/cloud.sh pause "$PROJECT_ID"
```

确认永久停用后，在控制台核对项目和区域，再按需删除 Cloud Run 服务 `dchat-lite`、同名 Firestore 数据库、上述密钥、两条专用服务账号及对应 IAM 授权和专用预算。删除数据库会丢失未收取消息和设备登记。清理 Artifact Registry 和 Cloud Build 暂存时只删除本服务的镜像和源码对象，保留共享仓库、存储桶和其他项目资源。

本地无云验证可运行 `python3 -m unittest discover -s deploy`，使用模拟 CLI 检查权限范围、重复部署、邀请和暂停流程。真实计费项目的验收以上方两端测试为准。
