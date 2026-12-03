# 客户端主动提交正文与附件标记：配套工作登记

- 日期：2026-12-03。
- 状态：Discovery 已由用户本轮指令确认；配套 S1 规格待确认，尚未设计或实现。
- 本仓基线：`origin/V1.4.0` / `80f46957fd338b3cd8cc1e446b0f13586719038d`。
- 本仓独立分支：`codex/v140-client-submission-details`。
- BiSheng 配套基线：`origin/feat/3.1.0-alpha2` / `fa69d0ab1997eaaeb59414e9e828a3cb4097ffda`。
- BiSheng 配套分支：`codex/alpha2-client-submission-details`。

## 1. 跨仓规格的唯一位置

正式 SDD 文档维护在 `dataelement/bisheng` 配套分支的 `features/v3.1.0-alpha2/002-client-submission-details/`。以其中 `requirements.md`、`spec.md` 和后续经确认的 `design.md` 为准。本文件只登记客户端配套范围及核查证据，不复制另一套 AC 或维护独立的接口真相。

## 2. 本轮已确认范围

用户要求直接随原 `submission_id` 采集本次主动提交正文和附件存在标记，由 BiSheng 沿用 T+1 中间表提供授权提交明细。

客户端只扩展现有企业采集链路，覆盖 Desktop 与 Headless Web；原有输入接受时点、身份绑定和提交去重规则继续生效。文本只限本次用户实际输入，附件只记录存在信息，不采附件字节、名称、工具参数或凭证。旧记录缺内容/附件状态应为未知，纯附件的已知空正文不能与未采正文混淆。

本轮扩展原 [客户端使用分析说明](./bisheng-client-usage-telemetry.md) 的“仅元数据”范围，原说明描述已合入基线，本登记不将计划功能描述为已实现。

## 3. 当前代码核查结果

| 已核查入口 | 当前能力及待补缺口 |
| --- | --- |
| `packages/dsh-desktop-enterprise/usage-harness.js` | 已观察公开 `agent/inbox/inserted`，已有提交身份、接受时间和会话；本次正文及附件标记尚未采集 |
| `packages/dsh-desktop-enterprise/usage-telemetry.js` 及声明 | 严格元数据字段白名单及普通内存队列；新字段和新旧能力协商需在设计中明确 |
| `packages/dsh-desktop-enterprise/contract.js` 及声明 | 当前仅协商 `usage_telemetry.version=1`，不能默认旧服务端接受额外字段 |
| 既有 Desktop broker / Headless 传输 | 复用现有 bearer 和连接代际隔离，不让客户端指定用户或租户 |

## 4. 后续约束与阶段

- S1 确认后再明确公开消息文本/附件结构、传输契约及容量边界；设计确认后实现。不得通过改写上游 Host、公共插件或补丁来绕过下游边界。
- 基于同一提交身份采集；本轮不从模型审计正文、模型请求历史或会话日志反推历史数据。
- 新客户端连旧服务端时保留原有发送和元数据采集，新服务端仍兼容旧客户端。
- 实现阶段扩展企业行为测试，验证正文原样、纯附件、重试去重、身份切换和能力协商，并按仓库规则完成边界、类型、双形态打包及回归；当前尚未运行这些功能检查。
- 当前只新增本文档，未修改采集、传输、依赖、底座代码或生成发布产物，也未推送或部署。
