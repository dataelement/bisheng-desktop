# V1.4.0 客户端使用分析采集

本实现对应 BiSheng 服务端 `features/v3.1.0-alpha2/001-client-usage-telemetry/` 的已确认 S1/D1 与 T021～T027。只修改企业插件、企业测试及本文档；不修改 Host、Electron 底座、公共插件或 patches。

## 实际入口与凭证

`packages/dsh-desktop-enterprise/index.js` 的 `apply()` 独立装配采集器，不依赖企业模型已配置或被选中。`usage-harness.js` 观察 Harness 0.2.2-rc.5 的公开事件，`usage-telemetry.js` 管理内存队列、契约校验及 Headless 传输。

| 运行形态 | 实际路径 | 身份边界 |
| --- | --- | --- |
| Desktop | Host 企业插件 → 本地 broker `POST /v1/usage/events` → `EnterpriseService.reportUsageEvents()` → 服务端 | broker capability 仅授权本地调用；上游沿用主进程持有的原 Desktop bearer，前后校验 connectionKey/epoch |
| Headless Web | Host 企业插件 → 原有 `ensureValidSessionAuth()` / `refreshWebSession()` → 服务端 | 沿用当前 enterprise-session 对应的 Desktop bearer，不兑换 Web bridge cookie |

两端均发送 `POST /api/v1/dsh/telemetry/events`。body 只有 `{version:1,events:[...]}`，不传 user_id、tenant_id、正文、工具参数、审批问题或回答。归属由服务端实际 bearer principal 注入。服务端 `resp_200` 的 `data.accepted_count/ingest_status` 解包后才确认发送成功；`queued` 是普通服务端接收确认。

只有 `/dsh/config` 广告 `usage_telemetry:{version:1}` 后才启用。缺失或不支持该字段的旧服务端保持关闭；既有合同版本 `0.5.0` 不变。Desktop 沿用既有元数据刷新，Headless 在建立连接时发现能力。采集器每 30 秒检查当前连接状态；运行中修改服务端能力应触发现有元数据刷新或重新登录。

## 采集事实

| 事件 | 来源 / 必要字段 | 用途 |
| --- | --- | --- |
| `dsh_user_submission` | fresh `agent/inbox/inserted`；submission_id、agent_session_id、accepted_at_ms，能确定时附 root_session_id | 仅统计 source.kind=user 且有新非空文本或附件的接受输入；优先 rpcId，否则 message.id，同 ID 去重。子任务内部 user-shaped 委派输入无 rpcId，不计轮或授予 owner 身份；人工 subagent Remote.prompt 有 rpcId 仍可计数。排队或取消不撤销已接受提交；空 retry、内部消息和纯问答不加轮数 |
| `dsh_agent_span` | span_id、agent_session_id、span_type、observed_at_ms、boundary_kind；已闭合段有 started_at_ms/ended_at_ms | driver/model/tool/wait_user/retry_backoff 分路记录；turn/step/callId/seq 只作关联。不由客户端直接累加绝对或相对时长 |
| `dsh_client_capture` | collector_instance_id、observed_at_ms、runtime=desktop/web | 每个采集实例每日的支持证据，不表示持续在线 |

所有事件带 schema_version=1、capture_version=1。只有 origin=subagent 沿 parentSession 查主根；普通 fork 自成根。冷父会话只通过公开 sessionQuery 获取 header 并释放 lease，不读或重放完整日志。根无法确定时保留 root_unresolved，不猜根。

公开 Session 事件建立 turn、model、tool、retry 区间；公开 pre-step 的 abort signal 截断取消。approval/request、user-questions/request 通过 Cordis prepend observer 及 next/finally 透明观察等待，保持原结果、错误和调用次数。等待带 callId 时只关联该工具，其他并行工具仍保留运行事实。缺 callId 用 wait_unresolved 标记。

上海午夜为仍开放的区间发送已确认前缀 day_split，保留后段起点。挂起、午夜 timer 延迟超过 5 秒、时钟逆跳等产生 gap，不把未知尾段延长到当前时间。gap 只带观察点和已知起点，不带断言的 ended_at_ms。T+1 中间表据此归并主子执行并扣除等待/退避，再按根累加绝对时长、按成员跨根归并相对时长。

## Host owner 与账号切换

当前 Headless 企业插件只有一份 account/sessionAuth。`web-auth.js` 的 grant 是同一 Host 企业账户下的插件实例能力，不是每位访问者的企业凭证。公开协议中 owner 表示 Host 的本地拥有者；SessionController 对非 owner Remote 输入记录 source.principal。没有把这种 Remote principal 换成其 Desktop bearer 的现有接缝。

因此只接受已在当前采集世代观察到的 owner 输入，或可追溯到已知 owner 根的执行。显式 foreign principal、未知执行和无法证明归属的 liveshare 不用 Host 账号代发，仅记录本地原因和数量。混合 owner/foreign 的 turn 可以确认 owner 提交；其执行归属不明时发送 metadata-only capture_gap，不能把缺失时长解释为精确零。同根后续明确 owner 的新 turn 可继续采集，保守标记 capture_gap；该共享根下归属不明的子执行仍不采集。不新增多用户凭证池。

`inputOwners` 只证明消息属于哪个采集世代，不能证明执行所有者。`agent/inbox/inserted` 与执行阶段的 claimed/pre-step 观察共用同一直接准入判定：非空 user 输入，或带有效 rpcId 的显式用户 retry。没有 rpcId 的内部 retry、空 user 和内部子委派都不能把无主或受限共享根升级为 owner；内部续跑只能继承已证明的 owner，不能自行建立所有权。原有 foreign principal、旧世代与子委派保护仍在准入外层生效。

换账号、服务器、连接或认证世代时清 pending 和开放 operation，取消在途发送，旧根解析/发送完成不能进入新队列。旧 running turn、旧已接受但稍后才 claim 的消息通过有界内存世代和 ID 记录隔离；旧 turn 结束后，当前 owner 的新接受输入及明确 claim 可继续统计。旧turn即使收到end也保留有界的关闭隔离标记（4096项）；关闭标记不再表示该session仍有旧执行，不污染当前owner正常内部retry。根隔离缓存淘汰后，迟到旧model/tool仍按turn标记拒绝。不把账号间隔离记录落盘。

## 有界发送与失败处理

- 每个实例最多 256 条 / 512 KiB 内存；单批最多 32 条 / 256 KiB。
- 1 秒 flush、5 秒超时、60 秒 TTL；网络/429/5xx 最多两次重试，复用原事件 ID。
- 原凭证 401 仅通过既有鉴权路径刷新一次；第二次拒绝直接失败。身份/内容额外字段、过期连接等不重试。
- 溢出、过期、认证变化、未知归属只汇总诊断计数；不阻塞模型、工具或回答流程。
- 插件卸载清订阅、等待监听、timer、队列和 operation；不保存本地遥测文件。

## 原始实现验证记录（f72e1686，2026-12-02）

开发基线为 V1.4.0 `25173d401471f6e15e5b8cfe3d1d03d913a8ed24`，分支 `codex/v140-client-usage-telemetry`。依赖通过独立工作树完整 `npm ci` 安装，postinstall 的补丁、品牌与 Electron 步骤完成。

| 检查 | 实际结果 |
| --- | --- |
| 新行为先红再绿 | 初始模块不存在、身份交错及子任务内部 user-shaped 输入断言均复现失败后完成实现；最终专项 20 Hook + 7 队列 + 6 Desktop 传输通过 |
| 真公开 Hook | 真 Cordis、SessionStore、AgentLoop 与合成第三方 LlmAdapter 运行产生 submission/model/driver；不选企业模型，不访问真实模型服务 |
| 真企业 apply / Headless owner | 临时 DSH_HOME、Vitest 进程内真实 index.apply + Cordis/AgentLoop，connection 路由注册器及上游 HTTP 是合成 fixture；原 Desktop bearer 发三类事件、runtime=web，卸载后新输入不再上报；未启动完整 Headless 子进程/浏览器 |
| Desktop broker | 临时 vault 与真实随机回环 HTTP：授权/白名单/32 条/256 KiB、一次刷新、二次 401 拒绝、注销取消和迟到结果隔离通过 |
| 类型与语法 | typecheck、三个变更 JS 的 node --check、git diff --check 通过；typecheck 本身不覆盖 JS 实现 |
| Desktop build | npm run build 通过；darwin/arm64，未进行安装包/UI 验收 |
| Web pack | 最终源码使用脚本要求的普通 Node 24.15.0；完整离线 Web 包与 launcher --version 预检通过；归档 SHA256 为 `7ea1aa93e8a2d0b0c92c31557d40e3fe5b35bfebf0b2ef2fff06480eed8dc5df`。一次重跑因 ENOSPC 失败，清理本任务生成的旧 staging 后重试成功，失败日志保留 |
| 完整 npm test 首轮 | Node24.15.0，515 文件：508 通过 / 4 跳过 / 3 失败；5245 用例：5231 通过 / 11 跳过 / 3 失败。系统 Python3.9 缺 contextlib.chdir、缺 upstream/V0.14.1 ref，以及未改动的原生截图路径 UnknownVizError |
| 验证环境修正 | Python3.12.14 下 signed-test-build 的 4 项通过；CAS 新增指向 CI approved SHA 的远端跟踪 ref，不移动任何现有引用/分支/HEAD；第二轮完整结果为 515 文件：510 通过 / 4 跳过 / 1 失败；5245 用例：5233 通过 / 11 跳过 / 1 失败，仅原生截图路径 UnknownVizError |
| 最终源码复验 | 子任务内部来源及其账号交错修正后 typecheck、build、web pack 已通过。最终完整回归：515 文件，510 通过 / 4 跳过 / 1 失败；5248 用例，5236 通过 / 11 跳过 / 1 失败，仅原生截图路径 UnknownVizError。清理 staging 后分发目录仍可导入 enterprise.apply，五个采集相关实现/声明逐一与最终源码字节一致 |
| 原生截图失败复现 | 相关测试、work-ui-client.js helper 和 package-lock.json 相对 25173d40 无差异，完整 npm ci 后独立运行仍为 WebContentsView.capturePage UnknownVizError / Native screenshot backing missing；属于未改动路径独立复现的环境失败，未声称在干净基线跑过全量 |
| 下游边界 | 按 ops/ci/upstream-baseline.json 的 `64c72122a08bf0b2392c62f47a80aadb8b30226f` 运行，唯一失败为 V1.4.0 既有删除 `.tmp-work/create_holiday_notice.py`；不恢复该脚本、不改门禁，本次增量另查白名单 |

本次只完成本地实现和验证。Windows、真实 Electron 用户发送/审批 UI、正式安装产物、生产后端及真实模型网络尚未验收；合成适配器与本地回环验证不能替代这些验收。

## PR #212 第一轮自动评审修复（26e069ab，2026-12-02）

Copilot提出1项High：observeInputs将已登记inputOwners世代的内部retry当成直接owner输入，可能让无主/受限共享根错误归属Host。插入与claimed/pre-step现在共用isOwnerInput，只有非空user或有效RPC retry可以直接准入；generation记录仅隔离账号世代。无对外类型/API变更，不改Host或公共底座。

配对回归覆盖无主/受限根×claimed/pre-step×内部无RPC retry/空user共8拒绝，以及真实user/显式RPC retry共8允许。旧实现8失败/8通过，修复后16通过，pre-step的next只调用一次且结果原样返回。完整套件包含36 Hook、7队列、6 Desktop传输共49项埋点专项。

| 检查 | 本轮实际结果 |
| --- | --- |
| 完整回归 | 真正的Node24.15.0、已准备的Python3.12.14，npm test -- --maxWorkers=2：515文件中511通过/4跳过；5264用例中5253通过/11跳过/0失败。先前原生截图用例本轮通过 |
| 环境错误记录 | 默认node及名为node@24的系统链接实际均为Node25.6.1；该环境首轮有11个localStorage相关失败，另一次误指向同一链接的重复运行已停止。没有为此修改产品或断言；使用此前任务下载并确认版本的真实Node24复测后完整通过 |
| 类型/语法 | Node24下typecheck、usage-harness.js的node --check、git diff --check通过；typecheck不覆盖JS实现 |
| Desktop build | Node24下npm run build通过；仅编译构建，不等同正式安装/UI验收 |
| Web pack | Node24下npm run web:pack与内置launcher --version通过；新归档bisheng-web-runtime-darwin-arm64-1796192279751.tar.gz，SHA256为6c5a6a60af1ddb7f8260c0d8b557a70202422a2efff8c00cf373321c8d63be2b |
| 最终打包输入 | 分发目录中harness/telemetry/contract/index的8份JS与声明均逐字节匹配当前源码；使用包内Node可导入enterprise.apply，归档SHA复核一致 |
| 跨仓链路 | 本轮真实公开Hook/apply产生的原始DTO交给BiSheng校验后等量平移时间，实际SDK/HTTP隔离E2E16项通过；不使用真实模型/生产数据 |
| PR增量边界 | 相对V1.4.0的14文件全部通过官方checkPaths白名单；完整upstream边界仍有V1.4.0既有.tmp-work/create_holiday_notice.py删除，未恢复个人脚本或修改门禁 |
| 云端CI | 现有workflow未包含V1.4.0，PR为0项checks；不能称云端CI通过。本地完整回归覆盖其核心选择；未改触发规则或分支保护 |

运行证据：/private/tmp/bisheng-pr212-ownership-{red,green}-20261202.log、bisheng-pr212-node24-full-test-20261202.log、bisheng-pr212-node24-typecheck-20261202.log、bisheng-pr212-final-{build,webpack}-20261202.log、bisheng-pr212-final-package-inputs-20261202.json。新dist归档保留本地，不随源码发布。已有自动意见本地重审关闭；推送后自动复审结果与配额限制以PR当前页面为准，不把请求已发出当成完成。

T078测试、T079私有owner判定、T080说明与复验均PASS：企业层文件边界、透明调用、元数据隐私、普通账号与旧世代隔离不变；无SQL/SPA规则适用。Windows、完整Headless浏览器、正式Electron安装/UI及真实后端中间件验收仍待测试环境。

## Lite补充复审与迟到隔离（2026-12-02）

新增High已复现并修复：turn/end删除旧turn marker后，普通样本仍会被根隔离保护，但2048项根缓存淘汰且新owner重新证明同根后，旧turn迟到model/tool可能串入新账号。现以null保留已关闭turn的4096项有界marker，has仍拒绝所有迟到片段；晚到claim不重开已关闭marker，且closed marker不把新owner续跑标作旧执行。无新API/持久化/额外状态框架。

8个根缓存保留/淘汰×重复旧end×当前turn结束前/后组合，旧实现4失败/4通过，修复后44项Hook通过（队列7、Desktop传输6，埋点专项共57项）。每组同时验证当前owner非空输入、内部retry及model/driver继续可用。

最新完整npm test（真实Node24.15.0、Python3.12.14、maxWorkers=2）为5272用例：5260通过/11跳过/1失败；515文件：510通过/4跳过/1失败。唯一失败是未改动的原生sidebar resize fallback拖拽，pointerdown到达但move/up未到、等待宽度变化超时。未改该测试/生产helper/依赖，也未跳过或放宽断言；随后将V1.4.0的package.json/vitest配置/测试/helper四份输入导出（与当前逐字节一致），共享同一依赖和Node24串行运行：基线2通过，当前2通过。仅证明该原生输入时序失败本轮未稳定复现，未在干净基线跑全套；不能将全套1失败改写成全套通过。前一提交26e069ab的完整5253通过记录仍保留上节。

Medium“每30秒远程拉能力”意见不适用：本说明自原f72版本已明确30秒检查当前连接状态，运行中服务端能力变化需现有元数据刷新或重新登录；index.js在连接建立时协商，Desktop轮询已有broker状态，Headless成功后不反复拉远端config。没有承诺热刷新周期，本次不增加该行为。原设计的关闭服务端采集仍能拒绝上报，统计查询不受开关影响。

本轮typecheck、JS语法、Desktop build、Web pack与launcher预检通过。最终归档bisheng-web-runtime-darwin-arm64-1796193667357.tar.gz，SHA256为23566aebc4f231b27602f657518b9e8f1b303caa61720feed65bc3a932b81896。8份入口/契约/声明逐字节匹配源码；只移除本任务可重建staging后，使用分发包内Node仍可导入enterprise.apply。最新跨仓DTO/SDK隔离样本包含于后端602通过/27跳过的组合。证据：/private/tmp/bisheng-pr212-late-turn-{red,green,full-test,typecheck,build,webpack}-20261202.log、bisheng-pr212-resize-baseline-20261202.json。T087～T090在BiSheng SDD追溯；不改变41条AC，QA仍待测试环境执行。

## T021～T027 L1 回执

依据服务端 task-review 七项清单执行；本仓库为独立 Node 企业插件，后端分层/ORM/数据库及两套 SPA 专属条款不适用。前置任务 T006/T020 的 DTO、HTTP 和能力已由服务端 Owner 实现；总 tasks 勾选及 design 汇总由主 Owner 维护。

| 任务 | 1 架构分层 | 2 命名 | 3 序列化 | 4 数据库 | 5 前端约定 | 6 信息泄漏 | 7 设计同步 | 证据 / 元数据 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| T021 企业采集器测试 | N/A | PASS | N/A | N/A | N/A | PASS | N/A | 两个声明的企业测试文件；合成 fixture、AC 标注；缺模块/交错红测后绿；无范围越界 |
| T022 公开运行适配 | N/A | PASS | N/A | N/A | N/A | PASS | PASS | usage-harness.js + .d.ts；公开 rc.5 hook、透明 next、根/午夜/gap/归属；配对 T021 已通过，D1 §4.3/§5/修订历史已同步内部委派与 owner 边界 |
| T023 内存批次 | N/A | PASS | N/A | N/A | N/A | PASS | PASS | usage-telemetry.js + .d.ts；协商、capture、界限/TTL/重试/世代；配对 T021 已通过，符合 D1 §4.4 |
| T024 传输 DTO | N/A | PASS | N/A | N/A | N/A | PASS | PASS | contract.js + .d.ts；严格 allowlist 与可选能力、旧版本字段保留；与 Python DTO 对齐 |
| T025 凭证测试 | N/A | PASS | N/A | N/A | N/A | PASS | N/A | enterprise-usage-transport.test.ts；AC 标注；真实 broker 回环与临时 vault、合成上游 |
| T026 Desktop 上报 | N/A | PASS | N/A | N/A | N/A | PASS | PASS | credential-broker.ts + enterprise-service.ts；原 bearer、世代、取消/5s/401；配对 T025 已通过，符合 D1 §4.4 |
| T027 双运行装配 | N/A | PASS | N/A | N/A | N/A | PASS | PASS | index.js + .d.ts；独立于企业模型装配；真 apply/owner/卸载已验，D1 §4.3/§5/修订历史已同步单 Host 企业账户边界 |

文件范围均在任务声明和企业文档白名单内；未改底座。T021～T027 L1 均 PASS，配对测试及实现依赖有运行证据；总 tasks 勾选由主 Owner 维护。原始实现的完整回归失败由上方历史表保留；26e069ab完整回归通过；最新迟到修复全套5260通过/11跳过/1原生时序失败，基线与当前串行各2通过，全分支边界仍有既有失败。不能将其称为所有云端/环境门禁通过；环境验收及特性级审查由主 Owner 合并本轮最新证据。
