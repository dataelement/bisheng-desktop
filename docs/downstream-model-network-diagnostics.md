# 企业模型网络与 adapter 诊断

企业层已增加请求追踪、持久日志、模型流失败归一化和按ID汇总事件的本地工具；不改变 adapter 路由撤销、鉴权或目录可用性。结构化网络失败通过既有 LlmError.failure.requestId 传到终止事件，不依赖修改公共底座。已核对源码存在以下机制，但历史故障的唯一触发原因仍需要对应时段日志证明：

模型目录请求或 Token 刷新失败 → modelsAvailable=false / degraded → 企业状态发布 → registration.replace([]) → 后续会话可能在进入 adapter 前报 NO_ADAPTER。

## 事件与用途

| 来源 | 事件 | 主要字段 |
| --- | --- | --- |
| Desktop HTTP transport | http_start / http_headers / http_failed | traceId、operation、originHash、routeHash、method、status、durationMs、upstreamTraceId、requestId、outcome、networkCode |
| JSON 请求正文读取 | http_body_failed | traceId、upstreamTraceId、requestId、status、networkCode |
| Desktop service | catalog_unavailable | code、status、requestId |
| Desktop model broker | chat_start / chat_headers / chat_retry / chat_failed / chat_finished / chat_timeout / chat_cancelled / chat_caller_aborted | traceId、clientRequestId、requestId、upstreamTraceId、attempt、phase、bytes、durationMs、networkCode、errorEventWritten |
| Desktop service | enterprise_state_transition | old/newPhase、old/newModelsAvailable、old/newModelCount、revision、requestId、errorCode |
| Host 企业插件 | enterprise_adapter_transition | action、provider、reason、instanceId、registrationId、phase、modelsAvailable、modelCount、revision、requestId、errorCode |
| Host 企业插件 | broker_state_failed / adapter_ingest_failed / enterprise_adapter_disposed | instanceId、registrationId、安全错误 code/requestId、状态摘要 |
| 模型 adapter（Chat 与 Responses） | model_start / model_response_headers / model_first_event / model_finished / model_failed / model_cancelled | operationId、protocol、model、sessionId、purpose、durationMs、code、status、requestId、traceId、networkCode、networkCategory |

状态转换日志仅在 phase、模型可用性或模型数量变化时输出。adapter 更新日志也按状态摘要去重，避免相同快照轮询反复输出。HTTP 事件按真实尝试记录，不逐流式 chunk 输出。

model_first_event 表示第一个 adapter 输出事件，可为 block-start、usage 或 finish，不能作为首 token 指标。http_headers 的耗时只到响应头，不能作为整个流结束耗时。模型 finish 带业务 failure 时记录 model_failed；取消和消费方提前结束单独记录 model_cancelled。broker 的 chat_finished + outcome=body_eof 仅表示字节流EOF，模型是否协议完整仍由adapter判断；HTTP200和broker EOF均不能独立证明模型成功。

## X-Trace-ID 与 ID 语义

- adapter 每次调用生成 UUID v4 operationId；它也是初始 x-trace-id，贯穿Host→broker→BiSheng。
- Desktop 模型 broker 每次真实HTTP尝试生成独立 clientRequestId，发送到 x-request-id；401原有重试保持相同traceId、增加attempt并更换requestId。非模型JSON请求通常两个header使用同一UUID。
- Web模型直连同时发送 x-trace-id 与 x-request-id，值取adapter提供的trace；服务端仍可能返回不同ID。底层fetch为其他企业请求补trace，但不意味着所有服务都采用相同requestId协议。
- HTTP 头大小写不敏感，x-trace-id 即 X-Trace-ID。
- http_headers.traceId 为本地发送值；upstreamTraceId 为服务端返回值；requestId 为服务端 x-request-id。服务端覆盖 ID 时两者同时保留，不能认为它们天然相同。
- Desktop 网络失败、无响应头时，EnterprisePlatformError.requestId 保留本地请求 UUID，因此目录失败、状态降级与 Host adapter 转换仍能关联原始 http_failed。
- Desktop broker 的 SSE 响应保留本地逻辑 trace。服务端返回的 trace 单独记为 upstreamTraceId。Web 直连将服务端 trace 写入 adapter 调用上下文，operationId 仍保留最初的本地值。
- 普通 SSE 业务错误优先使用服务端 x-request-id，其次使用正文 request_id。安全拦截继续优先使用正文 request_id。服务端没有返回请求头编号时，broker 用单独的 x-dsh-client-request-id 传递本次尝试编号，仅在服务端两处编号都缺失时兜底。终态日志用 diagnosticRequestId 记录最终交付给用户的编号，保留与本次请求的关联。
- adapter 直接遇到原生网络异常时区分 STREAM_CLOSED、TRANSPORT 和 TIMEOUT。只有明确的超时证据才归为 TIMEOUT。
- instanceId / registrationId仅代表插件/注册句柄；诊断工具不会用它们扩张到同实例全部模型调用。已有401重试会记录attempt，未引入OpenTelemetry。
- 自定义 provider 的网络追踪、Harness 通用 adapter_lookup_miss、注册表实例 ID、服务端日志接收与 trace 回显不在本次实现范围。

## 流错误与用户反馈

模型请求返回 401 后，刷新接口的业务拒绝保留原 HTTP 状态、业务码、消息和请求编号。例如账号被禁用时返回 403 和 user_disabled，停止本次重试。SSE 内的业务错误保留原有 failure.status=200，终态由 failure 和事件类型判断。

Desktop broker 在响应头前遇到原生网络错误时，HTTP 状态仍为 400，但适配器保留 `network_error`，不再归为普通 `PROVIDER_ERROR`。`model_failed` 另记白名单内的 networkCode 和 networkCategory。broker 自身的响应头计时器到期仍返回 504 和 `upstream_timeout`。

Chat 与 Responses 由 Harness 的 `llm-retry` 在同一步内统一退避，当前首次约 500 ms、最多重试 5 次。除底座默认码外，企业策略允许断流、网关超时、网络错误、上游及内部服务故障、并发繁忙和临时限流。无明确业务码的 HTTP 408、429 和 5xx 分别按超时、限流和服务端故障处理。额度、鉴权、内容安全、参数拒绝不因 HTTP 状态而重放；用户取消会中止等待。

每次重试是新的模型请求，不是断点续传，可能产生额外用量。每次调用都有独立 trace；用会话中的 `llm/retry` 和 `llm/retry-started` 关联同一步的尝试。不要在 broker 或 Responses SDK 再叠加生成重试。

新网络错误使用可读摘要并附“诊断 ID”，既有失败对象公开requestId不会在Harness归一化中消失；中英文摘要沿现有运行时语言读取。暂不新增专用错误详情面板或复制按钮，也不扩展公共LlmFailure的trace/cause字段。正常输出和原有安全/额度/鉴权错误分类保留，用户取消维持原行为。

broker记录响应头、首块、流idle及总时限阶段。原有时限分别为300s、300s、60s、30分钟；本次让总时限覆盖流阶段，未延长时限。完整SSE帧边界可尝试写event:error携安全code/request_id/trace_id；半帧无法安全拼接时destroy并记录errorEventWritten=false。true只表示已调用response.end写入，不证明对端消费。原生socket失败可查networkCode（如UND_ERR_SOCKET），不能据此直接判断是哪一跳关闭连接。

## 日志保存

Desktop 产品运行时把主进程 HTTP 事件和 service note 写入 Electron logs 目录下的 enterprise-network.log；单段上限约 4 MiB，保留上一段 .1，队列最多 256 条。写入带 ISO 时间，正常退出等待队列完成。磁盘失败或队列溢出只报告固定 diagnostic_log_unavailable，不改变业务请求结果。异常退出可能丢失尚未落盘的队列记录。

Host 中的 enterprise-llm / enterprise-model console 事件沿现有 Host stdout 路径进入 Harness 日志。Web 模型事件进入 Web 服务进程 console，应由部署环境收集。JSON 正文读取失败的 http_body_failed 当前输出到当前进程 console，相关 network_error 与 requestId 仍会进入状态持久日志。

新增日志采用字段白名单，不记录 Authorization、Cookie、token、connectionKey、capability、请求正文、图片、工具参数、远端自由文本、URL 查询参数。HTTP 域名和路径只保存 hash；operation 仅输出固定已知接口名称。其他存量日志不代表已经完成全仓脱敏审计。

## 按诊断ID汇总本地事件

从仓库运行以下命令。替换示例路径为实际日志；不会连接服务器，不读取Profile凭据或请求正文：

~~~bash
node packages/dsh-desktop-enterprise/diagnose-model.mjs <诊断ID> /path/to/harness.log /path/to/enterprise-network.log
~~~

[查询工具](../packages/dsh-desktop-enterprise/diagnose-model.mjs)以diagnosticRequestId、operationId、traceId、requestId、clientRequestId、upstreamTraceId关联事件，输出schemaVersion=1的JSON时间线。保留已知 HTTP operation（包括 chat/completions）和网络分类。只输出字段白名单、source序号，不输出原日志行、路径、正文或原始错误message。无匹配时返回空events，不伪造原因。

限制：最多4个显式文件，每个不超过16MiB、最多50000条可识别记录、默认200条输出；较大日志先按时段导出。文件不足或ID未记录时会缺链，truncated=true表示结果数量超限。只覆盖enterprise-*既定日志，不替代BiSheng服务器查trace。启动标记diagnostics_ready含schemaVersion和desktopVersion，便于区分旧版本是否具有该能力。

## 排查顺序

1. 在故障时刻前后查 enterprise_adapter_transition，确认是否 action=remove、modelsAvailable=false。用 instanceId / registrationId 排除另一个插件实例或释放事件。
2. 用 revision、requestId 对照 enterprise_state_transition / catalog_unavailable / refresh_degraded，判断目录失败、刷新失败、空目录、退出登录等状态来源。
3. 用 requestId / traceId 查询 http_failed 或 http_headers。检查 outcome、networkCode、status、durationMs，区分本地 DNS/TLS/连接异常、超时、主动取消、HTTP 业务拒绝。
4. 拿 X-Trace-ID 到网关与后端查询；网关应记录收到的 trace、返回 trace / requestId、上游状态、耗时和服务实例。服务器无该 trace 只能说明未观测到对应请求，需结合网络侧证据判断。
5. 若无 model_start 而出现 NO_ADAPTER，优先查看路由转换；若已有 model_start，则用 operationId 查响应头、首事件及最终结果，区分 HTTP 与 SSE 协议阶段。

## 回归与验证记录

- [HTTP 诊断回归](../test/enterprise-http-diagnostics.test.ts)：trace 生成/保留、响应 ID 映射、网络 cause 白名单、超时/取消与正文中断。
- [模型事件回归](../test/enterprise-model-diagnostics.test.mjs)：Chat / Responses 生命周期、业务失败、消费者提前退出、日志异常隔离。
- [adapter 诊断回归](../test/enterprise-adapter-diagnostics.test.mjs)：注册/移除/恢复、去重、poll 错误分类、Web trace。
- [service 诊断回归](../test/enterprise-service-diagnostics.test.ts)：真实 mock 登录、目录 503/恢复/网络异常与 broker JSON/SSE trace 转发。
- [Desktop note 回归](../test/enterprise-desktop-diagnostics.test.ts)：状态字段序列化保留 false / 0。
- [持久日志回归](../test/enterprise-diagnostic-log.test.ts)：顺序、滚动、flush / close 与写入失败隔离。
- [runtime 集成回归](../test/enterprise-desktop-runtime.test.mjs)：新增 logs 路径 mock 及 note 落盘接线/退出 drain 断言；保留原启动/IPC/窗口行为测试。

- [模型失败上下文](../test/enterprise-model-failure-context.test.mjs)覆盖 Chat 和 Responses 的错误码、状态、ID 优先级、网络分类和取消行为。
- [真实 broker 流诊断](../test/enterprise-broker-stream-diagnostics.test.ts)覆盖本地 HTTP、401 刷新拒绝、响应头前网络失败、SSE 断流和超时。
- [按 ID 查询](../test/enterprise-diagnostic-query.test.mjs)覆盖请求关联、接口名称、网络分类和输出白名单。

使用 `npm test -- test/enterprise-*diagnos* test/enterprise-model-failure-context.test.mjs test/enterprise-openai-adapter.test.mjs test/enterprise-v131-service.test.ts test/enterprise-desktop-runtime.test.mjs` 运行相关回归。构建、完整回归和线上验收状态见对应 PR 的验证记录。

## 后续行为修复与上游边界

推荐后续单独评审 adapter 生命周期与临时目录可用性解耦：保留 provider 路由，让 adapter / broker 返回明确的暂时不可用、登录过期或无模型权限错误。只去掉 replace([]) 不足以恢复服务，broker 的 modelsAvailable 检查与目录解析也要一并评审；不得跳过鉴权或复用另一账户目录。

旧快照覆盖与 dispose 后在途轮询属于独立竞态，应有行为回归再修改。本次日志不修复这些机制。公共 LLM 注册表诊断需要在上游完成测试与合入后同步，本仓库未修改公共底座或安装包。
