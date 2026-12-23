# DeepChat 私有信箱接口

[部署与停用](../DEPLOY.md)由项目所有者操作。标准客户端默认不连接信箱。服务接收昵称、好友码、设备公钥、申请与收发关系和加密包，无法替接收端验证包内的发送者与内容。客户端需自行核对配对公钥、消息编号和签名，再决定是否确认收取。

## HTTP 接口

只通过 HTTPS 使用生产服务。启动时会读取 Firestore 设备列表，成功后才开始监听。`GET /health` 返回 `{"ok":true}`，不会反复查询数据库。业务请求使用 `POST /v1/<action>`，请求体为 JSON，最多 18 KiB。成功返回 HTTP 200 和 JSON 对象，失败返回 4xx 或 5xx 及 `{"error":"…"}`。

每次请求将业务对象编码为 UTF-8 JSON，再用无填充 Base64URL 编码得到 `payload`。用设备 Ed25519 私钥签名以下 UTF-8 字符串，各行间用一个 LF，末尾不加换行。

```text
dchat-lite-v1
<action>
<device>
<ts>
<nonce>
<payload>
```

发出 `{device,ts,nonce,payload,signature}`。`ts` 是 Unix 秒数，允许时差 120 秒。`device` 为 32 字节公钥，`nonce` 每次请求新取 16 字节随机值，`signature` 为 64 字节签名，这三个字段均用小写十六进制。重试要重新签名，发送同一条消息时沿用原消息编号。

| action | 业务对象字段 | 结果 |
| --- | --- | --- |
| email_captcha | 空对象 | 返回一次性 captcha 和不含前缀的 Base64 PNG 图形码 |
| email_start | email，数字模式另带 captcha 和 answer，邀请模式另带 invite | 申请登录邮件，返回绑定当前设备的 challenge，数字模式还返回 method 为 code |
| email_login | email, challenge, box, keySig，code 或 link 二选一，可选 name | 验证邮箱，绑定设备并返回目录 |
| revoke | peer | 撤销同账号下另一台设备的访问 |
| enroll | invite, box, keySig, name（可选） | 管理员的十分钟一次性邀请。带昵称时注册并返回目录，旧客户端只登记设备 |
| profile | name | 已登记的设备设置或修改昵称，1 至 20 字符 |
| directory | 无 | 仅返回本人资料、已同意的好友和自己的收发申请 |
| request | code | 按随机分配的 16 位十六进制好友码精确申请 |
| accept / decline | peer, id | 收到申请的一方同意或拒绝 |
| cancel / remove | peer, id | 发起人撤销申请，或任一方删除已有关系 |
| key | peer | 返回对方的 `{box,keySig}`，客户端验证后再加密 |
| send | peer, id, packet | 暂存发给对方的加密包，`id` 为小写 UUID v4，`packet` 用无填充 Base64URL，解码后上限 8 KiB |
| poll | peer | 只取该对方发给本机的消息，按到期时间返回最多 10 条 `{messages:[{id,packet}]}` |
| ack | peer, ids | 确认 1 至 10 个不同编号，移除对应密文并保留短期去重标记 |
| leave | 无 | 注销当前设备，重新加入时无法取回上次登记下的未读消息 |

`peer` 与 `device` 格式相同。`box` 为 X25519 公钥的小写十六进制，`keySig` 是设备对 `dchat-lite-box-v1\n<device>\n<box>` 的 Ed25519 签名，同样使用小写十六进制。服务端只检查包的格式与大小，客户端必须先加密。不要上传明文或文件。

旧版目录格式为 `{me,friends,incoming,outgoing}`。本人信息为 `{peer,name,code}` 或尚未开通时的 `null`，其余列表项为 `{peer,name,id}`。每条关系有单独的 UUID。动作返回更新后的目录。只要任意一方开通资料，双方就必须是好友才能查对方收件密钥、投递、接收和确认。每次重加好友都使用新的收件箱。资料和好友申请保存在信箱管理员可访问的 Firestore 中，请使用不敏感的昵称。没有邀请时不开放公共注册，服务不提供遍历查找功能。

## 邮箱和设备

邮箱登录后的目录另含本人的 `devices`，好友条目的 `devices` 为当前可用的设备公钥列表，空列表表示暂无设备。使用选定的设备公钥查密钥和投递。退出或撤销只移除该设备的信箱权限，保留账号、好友和设备首次绑定关系，不会远程擦除本地数据。安卓内置页面的来源为 `https://appassets.androidplatform.net`，预检放行只用于跨域请求，实际请求仍须签名。

`DCHAT_ACCESS_MODE=open` 必须搭配 `DCHAT_EMAIL_METHOD=code`，验证邮箱后直接注册，不接受旧邀请注册。开放模式单独按 UTC 日为所有签名的验证码请求共享 600 次额度，每次预留 10 次。

`DCHAT_ACCESS_MODE=private` 时拒绝旧邀请，`DCHAT_PRIVATE_IDS` 为空则禁用登录。名单、账号和发信计数按带密钥的邮箱标识记录。登录挑战绑定发起设备，成功后立即作废。不要记录请求体、图形答案、验证码、邮件链接或返回的令牌。

- `DCHAT_EMAIL_METHOD=code` 使用 [Google 发件配置](../DEPLOY.md#邮箱验证码)。先提交图中 4 位数字字符串作为 `answer`，再提交邮件中的 6 位数字字符串作为 `code`，必须保留前导零。图形码 2 分钟内只有一次答题机会，邮件码 5 分钟内错 5 次作废，同设备重发会替换旧码。验证码模式拒绝链接和直接 `enroll`，缺少发件密钥时关闭发信。图形码只用于降低自动化提交频率。
- 旧版 `link` 使用 Firebase，`email_start` 不含图形码，`email_login` 中的 `link` 是邮件原始链接，10 分钟内有效。未配置发件方式的邀请制信箱保留原设备注册流程。

## 额度与保留

以下是自建服务的默认限制。公共试用服务单独启用 `DCHAT_PUBLIC_TRIAL=1`，只影响开放注册。公测设为 80 个账号、120 台设备，每滚动 24 小时最多新增 15 台设备、最多发信 30 封，单设备最多 5 封。校验已发邮件验证码使用独立预算（每天 200 次）。所有模式下每个账号的好友和申请合计最多 38 项。详见[部署说明](../DEPLOY.md#公共试用服务的容量)。

- 滚动 24 小时每地址最多申请 3 封邮件，整个信箱 5 封，同一地址至少间隔 60 秒。调用发信接口前预扣次数，失败也占用额度。最多保留 20 个账号，每个账号最多同时登记 5 台设备。

- 每实例每分钟另有 30 次注册请求限额，超限在读取请求体前拒绝。无效邀请不会触发 Firestore 注册事务。成功新登记按信箱滚动 24 小时最多 5 台，包含旧接口与注销后重注。已有身份改名不额外占名额。
- 每个身份滚动 24 小时最多发起 8 次申请，错误码、重复请求也计数。待收和待发申请各最多 4 条。拒绝或删除后 24 小时内双方不能重复申请，撤回冷却 5 分钟。

- 每个信箱最多登记 20 台设备。按 UTC 自然日，每台最多发送 500 条，合计最多 3,000 条。
- 每个信箱每天最多分配 36,000 个已认证请求名额，按每批 100 个预留。实例关闭后本批剩余名额失效。轮询、确认、重复请求等也可能消耗名额。
- 每个运行实例按自然分钟限制注册以外的业务请求总量 1,200 次，通过身份校验后合计最多 600 次，单设备最多 120 次。实例重启会重置分钟计数。应用额度无法对云账单设置硬上限。
- 24 小时后停止投递，即使 [Firestore TTL](https://docs.cloud.google.com/firestore/native/docs/ttl) 还未执行物理清理。管理员可在 `dchat_control/members` 设置布尔值 `paused=true` 暂停全部业务操作。

## 本地验证

在仓库根目录用 Node.js 22 或更高版本运行 `npm --prefix cloud test`。默认只使用内存测试替身和本机回环地址。可选的实际数据库驱动测试需先[启动本地 Firestore 模拟器](https://firebase.google.com/docs/emulator-suite/connect_firestore)，以下命令假设它在 8080 端口。

```sh
npm ci --prefix cloud --ignore-scripts
FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npm --prefix cloud test
```

模拟器测试使用随机的 `demo-` 项目和命名数据库。生产镜像只包含服务和依赖，不含测试服务器或内存存储。
