# ADR-0014：插件自开监听端口做设备认证代理，并代为注入 dsh cookie

日期：2026-11-25
状态：Superseded（2026-11-29 由 ADR-0015 取代：连接改为 dsh-remote + 自建中继，F051 转 parked）
关联规格：F051 `spec.md`（FR-005、NFR-001、§7）、`design.md` §0 / §2 / §7；F044 `spec.md` FR-001、`design.md` §2「配对」、§7；ADR-0006、ADR-0009、ADR-0010

## 背景

- F044 的手机接入把设备认证放在公网网关 xa（nginx 校验客户端证书 + 允许名单），局域网与网关备路走 SSH；配对靠在 xa 上跑 `enroll.sh` 生成「加密私钥的二维码 + 16 位解锁码」，再手工粘贴 dsh 启动令牌换 cookie。2026-11-25 真机走查后用户认为太复杂，并要求兼顾开源后他人自部署（多数没有公网网关）与将来多用户。
- dsh 的认证只有一种：`GET /?token=` 换 HMAC 签名的 cookie（持久密钥、缺省 30 天），所有被接纳的请求都代表同一个操作者（`connection/README.zh.md:45`）；cookie 无法按设备吊销。
- 插件注册的 dsh fetch 路由也先过 `admit`、必须带 cookie（`connection/src/rpc-host.ts:182`）：尚未配对的手机进不了 dsh，配对入口无法放在 dsh web 里。
- 插件可经 `ctx.connection.authenticatedUrl(baseUrl)`（`rpc-host.ts:121`）取得带令牌的地址。dsh 上游有插件自开服务端口的先例：`packages/ssh/ssh/src/helper-processes.ts:424`、`packages/host/webserver/src/index.ts:243`；但这不是正式扩展点。

## 决策（提议）

1. Orkest 以一个可选插件在**独立端口**上提供 TLS 服务，承担两件事：
   - **配对受理**：`/pair` 免设备证书，只在有有效一次性票据时受理，需电脑端「允许」；
   - **设备认证代理**：其余路径必须出示未吊销的设备证书，校验后由插件**代为附上 dsh cookie**（插件经 `authenticatedUrl()` 取令牌自行换得、在本机保管）转发到本机 dsh web。
2. 手机不持有、不接触 dsh cookie 与启动令牌；按设备吊销由插件的设备登记实现。
3. 远程访问只需一个不终止 TLS 的纯 TCP 转发（作者环境的 xa 改为 nginx `stream`；开源用户可用任意 VPS / frp / Tailscale），转发端不持密钥。

## 替代方案

| 方案 | 不选的理由 |
|---|---|
| 配对 broker 放在公网网关 xa（F051 立项前的方案 A） | 开源用户多数没有公网网关；批准卡要跨机器通道；cookie 仍在手机上、无法按设备吊销 |
| dsh-remote（ds-harness-remote） | 主机插件写死服务白名单（约 100 个 dsh 端点，无 Orkest；dsh-go `packages/dsh_remote/lib/src/carrier/tunnel_carrier.dart:20-102`）；网页隧道经第三方解密转发；依赖托管账号 |
| 手机装 Tailscale 直连 | 作者手机唯一 VPN 位被 Clash 占用；对开源用户可作为可选转发形态之一，而非唯一前提 |
| 保留 F044 网关 mTLS + 只简化 UI | 仍要终端签发与粘贴令牌，自部署门槛不变 |

## 后果

- 正面：只装 Orkest 即可在局域网配对与使用；远程转发零密钥；移除设备即时彻底生效；配对码被拍到无害；为多用户留下唯一认证入口。
- 负面 / 风险：
  - **新的全权凭据入口**：设备证书经代理即等于 operator 权限（dsh 单操作者）；缓解：代理是唯一入口、按设备吊销、日志。
  - **局域网多一个对外端口**：未出示证书的请求只能到 `/pair` 且仅票据有效期内；限速与体积上限。
  - **依赖非正式扩展点**：dsh 升级可能改变插件生命周期或端口约束；须在 F051 T002 核实并加上游契约测试。
  - **CA 私钥在后端本机**：泄露即需轮换并全部重新配对（存放与备份见 F051 Q-002）。
  - F044 已交付的网关 mTLS 与两条 SSH 路径将被替换（迁移见 F051 design §7）。
