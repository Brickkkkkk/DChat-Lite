# DChat Lite 私有信箱接口

[部署与停用](../DEPLOY.md)由项目所有者操作。标准客户端默认不连接信箱。服务接收设备公钥、收发关系和加密包，无法替接收端验证包内的发送者与内容。客户端需自行核对配对公钥、消息编号和签名，再决定是否确认收取。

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
| enroll | invite, box, keySig | 凭管理员签发的一次性邀请登记本机，邀请有效期 10 分钟 |
| key | peer | 返回对方的 `{box,keySig}`，客户端验证后再加密 |
| send | peer, id, packet | 暂存发给对方的加密包，`id` 为小写 UUID v4，`packet` 用无填充 Base64URL，解码后上限 8 KiB |
| poll | peer | 只取该对方发给本机的消息，按到期时间返回最多 10 条 `{messages:[{id,packet}]}` |
| ack | peer, ids | 确认 1 至 10 个不同编号，移除对应密文并保留短期去重标记 |
| leave | 无 | 注销当前设备，重新加入时无法取回上次登记下的未读消息 |

`peer` 与 `device` 格式相同。`box` 为 X25519 公钥的小写十六进制，`keySig` 是设备对 `dchat-lite-box-v1\n<device>\n<box>` 的 Ed25519 签名，同样使用小写十六进制。服务端只检查包的格式与大小，客户端必须先加密。不要上传明文或文件。

## 额度与保留

- 每个信箱最多登记 20 台设备。按 UTC 自然日，每台最多发送 500 条，合计最多 3,000 条。
- 每个信箱每天最多分配 36,000 个已认证请求名额，按每批 100 个预留。实例关闭后本批剩余名额失效。轮询、确认、重复请求等也可能消耗名额。
- 每个运行实例按自然分钟限制业务请求总量 1,200 次，通过身份校验后合计最多 600 次，单设备最多 120 次。实例重启会重置分钟计数。应用额度无法对云账单设置硬上限。
- 24 小时后停止投递，即使 [Firestore TTL](https://docs.cloud.google.com/firestore/native/docs/ttl) 还未执行物理清理。管理员可在 `dchat_control/members` 设置布尔值 `paused=true` 暂停全部业务操作。

## 本地验证

在仓库根目录用 Node.js 22 或更高版本运行 `npm --prefix cloud test`。默认只使用内存测试替身和本机回环地址。可选的实际数据库驱动测试需先[启动本地 Firestore 模拟器](https://firebase.google.com/docs/emulator-suite/connect_firestore)，以下命令假设它在 8080 端口。

```sh
npm ci --prefix cloud --ignore-scripts
FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npm --prefix cloud test
```

模拟器测试使用随机的 `demo-` 项目和命名数据库。生产镜像只包含服务和依赖，不含测试服务器或内存存储。
