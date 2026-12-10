# ADR-0015：orkest-go 以分叉 dsh-go 为底座，经 dsh-remote 自建中继连接 Host

日期：2026-11-29
状态：Accepted
关联规格：F044 `spec.md`（§3 范围、FR-001、NFR-003、NFR-006、§7）、`design.md` §0 / §2；F051（转 `parked`）；R-012（dsh-go 功能清单与取舍）；`spikes/orkest-go-transport-probe/README.md`「手机 4G + Clash 到 xa 公网长连接」
取代：ADR-0014（插件自开端口做设备认证代理）

## 背景

- F044 的 orkest-go 是从零搭的 Flutter App，只复制了 dsh-go 的部分组件。2026-11-28 / 29 真机走查后，用户认为完成度「不到 50%」：设置页基本没有，复制来的 dsh-go 组件多数没接入。用户要求「参照 dsh-go 把功能做完整，到 80% 再集中测试」，并定下原则：**「dsh-go 没有的一律不要，不要自己私自加东西，第一步先模仿 dsh-go 让我用起来」**。
- 用户日常已用 dsh-go 经 dsh-remote 连家里的 lab 与 gc 电脑，认为交互好用；本机引擎、手机操控、对话原是 orkest-go 二期内容，用户要求基于 dsh-go「一次性全都搞好」。
- 用户同时想要 Eta 的虚拟桌面。三条路线的摸底（2026-11-29）：Eta 底座 60–95 人日（Kotlin 重写 dsh-remote 客户端、dsh RPC、Orkest 独有界面与外屏）；dsh-go 底座 + 移植 Eta 虚拟桌面 45–75 人日（按移植 Eta 的 agent 估）；两个 App 并存 5–10 人日。用户要求只选一个 App 作底座。摸底发现 dsh-go 自带后台虚拟屏（「不打扰模式」，特权通道 Shizuku / Sui / root / 自连 ADB），用户当日在 MIX Flip 2 上实测：出现预览小窗、任务在后台完成。
- 连接：F044 原方案是 xa 公网网关（nginx mTLS）+ 两条 SSH 路径，F051 / ADR-0014 拟改为插件自开端口做设备认证代理。dsh-remote（ds-harness-remote，MIT）已提供 LAN → P2P → TURN → Relay 选路与 Noise_IK 端到端加密、自建服务端（`apps/server`），但 Host 插件写死了服务白名单（不含 Orkest 方法）。
- xa 实测（2026-11-29，见 spike「手机 4G + Clash」）：80 端口明文 HTTP 被机房劫持成 `404 NOTOK`，带域名的 TLS 握手被重置，**xa 上拿不到 CA 签发的证书**；IP + 自签证书的 TLS 长连接从手机 4G（Clash 常开）可达，空闲 300 s 仍存活。原版 dsh-go 对公网地址只接受 CA 信任的 HTTPS，连不了 xa 上的自建中继。

## 决策

1. **底座**：orkest-go 改为分叉 dsh-go（AGPL-3.0）二次开发。Orkest 独有的收件箱、任务、Room、项目、运行时额度与外屏改版作为新增模式 / 模块，代码隔离在 `lib/orkest/`，对上游文件的改动限于入口与开关；定期合并上游。现有 orkest-go 的自写代码（约 22k 行）与外屏定稿按此迁入。
2. **模仿优先**：第一步照 dsh-go 现有行为做，dsh-go 没有的不加，Orkest 独有模式与用户明确要求的项除外。设计 / 实现任何功能前先查 dsh-go 怎么做。
3. **功能范围**：按 R-012「取舍结果」——414 个功能点去掉 27 项（作者托管的远程登录 / 网页控制台 / 网页隧道 / 署名、创意工坊、论坛社区与 star、匿名统计），其余保留；娱乐类（伙伴、宠物、酒馆）与 DS Bot 按用户裁决保留；新增「本机引擎」总开关，默认关。
4. **去掉 App 锁，保留高风险动作本机认证**：dsh-go 没有 App 锁，F044 NFR-003 中「冷启动与后台超过 5 分钟回到前台须解锁」作废。高风险动作（红线审批的允许、记住规则、总是允许本次派工、允许并切到自动档、批量允许、派工提交）发出前的生物识别 / 锁屏凭据确认 dsh-go 也没有，但**保留**（用户 2026-11-29「高风险动作指纹确认那就加上吧」）——这是「dsh-go 没有的不加」的明确例外。
5. **连接改为 dsh-remote + 自建中继**：
   - 中继用 ds-harness-remote 的 `apps/server`，部署在 xa，以 **IP + 自签证书**对外（SNI 里不出现域名），客户端钉住该证书（与 DERP 同法）；原版 dsh-go 的「公网须 CA 证书」规则在分叉里按此放宽为「钉住的证书」。TURN（coturn）后补，未配置时回落 Relay。
   - Host 侧 ds-harness-remote 插件**自维护一份**，只改服务白名单（放行 Orkest 的方法命名空间），其余跟上游；手机侧客户端白名单同步放行。
   - F044 现有的 xa 网关与 SSH 路径保留作应急，dsh-remote 稳定后下线。
6. **F051 转 `parked`，ADR-0014 由本 ADR 取代**：配对与设备管理改用 dsh-remote 自带的账号 / 设备体系（自建服务端的设备列表与吊销），不再自建设备认证代理。
7. **虚拟桌面**：用 dsh-go 自带的后台虚拟屏，不从 Eta 移植。与 Eta 相比缺的「预览小窗点按接管」「移回主屏」等以后按需补，补之前同样先确认 dsh-go 上游是否已有。

## 替代方案

| 方案 | 不选的理由 |
|---|---|
| 继续从零搭 orkest-go | 用户实测完成度不足；dsh-go 已有的设置、对话、本机引擎、手机操控要逐个重做 |
| Eta 底座（Kotlin / Compose，GPL-3.0） | 60–95 人日；dsh-remote 客户端、dsh RPC、Orkest 界面与外屏都要用 Kotlin 重写；Eta 不接受外部 PR、上游变动快；Eta 的 agent 与 Orkest（dsh 生态）不是同一体系 |
| 两个 App 并存（Eta + orkest-go） | 用户要求只用一个 App |
| dsh-go 底座 + 移植 Eta 虚拟桌面 | dsh-go 自带后台虚拟屏且已在用户手机上实测可用，不必移植 |
| 插件自开端口做设备认证代理（ADR-0014 / F051） | dsh-remote 已提供选路、端到端加密、设备体系与自建服务端，自建一套重复且无 P2P |
| 原版 dsh-go + 作者托管的 dsh.r2049.cn | Orkest 方法不在 Host 白名单里；账号与中继依赖第三方 |
| 自建中继用域名 + CA 证书 | xa 机房按 SNI 域名重置握手、劫持明文 HTTP，拿不到证书；换境外 VPS 另议 |

## 后果

- 正面：功能一次补齐到 dsh-go 水平；连接获得 LAN / P2P 直连与端到端加密；手机本机引擎与手机操控可用；Orkest 与 dsh-go 同属 dsh 生态，以后手机上的 dsh 可作 Orkest 成员。
- 负面 / 风险：
  - **上游合并成本**：dsh-go 变动很快（快照后 6 天约 518 个提交）、维护者实际 1 人；缓解：改动隔离在 `lib/orkest/` 与少数入口，按开关关闭不要的功能而不删代码。
  - **许可**：dsh-go 为 AGPL-3.0，orkest-go 一旦分发须按 AGPL 开源。
  - **targetSdk 28**：dsh-go 为在 App 私有目录执行 Linux 程序固定 targetSdk 28，HyperOS 可能提示「为旧版 Android 打造」；跟随上游。
  - **体积与功耗**：F044 NFR-006（APK ≤ 60 MB、守候关闭时后台不保持连接）须按 dsh-go 的实际体积与后台行为重订；本机引擎默认关以控制耗电。
  - **自维护 Host 插件**：白名单补丁随上游升级重放；Orkest 新增方法须同步登记，漏登即该方法经 dsh-remote 静默不可用。
  - **只能配自己的客户端**：自建中继用自签证书，原版 dsh-go 与 dsh-remote 的其它客户端连不上（作者环境可接受；开源他人自部署时可用域名 + CA，届时再定）。
  - F044 `spec.md` / `design.md` 的连接层、配对、NFR-003、NFR-006、范围与任务排期都要按本 ADR 改版（F044 T049）。

## 修订记录

（暂无）
