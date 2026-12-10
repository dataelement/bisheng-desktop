# 客户端主动提交正文与附件标记：配套交付

- 日期：2026-12-03；spec S2 / design D1 已确认，代码已实现。
- 本仓基线：`origin/V1.4.0=e2141da3245032affd99897edd75e05932d98fdd`；独立分支 `codex/v140-client-submission-details`。
- BiSheng 基线：`origin/feat/3.1.0-alpha2=017c8976c053a2cad10c6a6709fccae1f932a0e3`；独立分支 `codex/alpha2-client-submission-details`。
- 本轮仅本地开发和验证；此前 S1 文档已推送，两仓本轮代码没有自动推送、合入或部署。

## 1. 规格唯一位置

正式 SDD 文档维护在 `dataelement/bisheng` 配套分支的 `features/v3.1.0-alpha2/002-client-submission-details/`：requirements、spec、design、test-cases、tasks、task-reviews、validation、e2e-report 和 code-review。本文只登记客户端范围与证据，不另建 AC 或接口规格。

本轮是原 [使用分析说明](./bisheng-client-usage-telemetry.md)“仅元数据”范围的限定扩展：**仅用户主动提交事件**增加两个字段。执行跨度及采集检查点仍仅含原元数据；没有模型审计关联。

## 2. 当前实现

| 入口 | 当前行为 |
| --- | --- |
| `packages/dsh-desktop-enterprise/usage-harness.js` | 原 `agent/inbox/inserted` 接受点随同一 submission_id 采集 query_text/has_attachment；不改变 owner、重试、内部消息及会话规则 |
| `usage-telemetry.js/.d.ts` | 两字段为严格必带契约；按事件数及实际 JSON 字节组批，保持原队列预算、TTL、ID、重试及连接代际隔离 |
| 既有 Desktop broker / Headless 传输 | 原 bearer 和协议不变，客户端不能指定租户或用户；不增加正文能力协商、旧端降级或落盘 |

文本块按原顺序连接，并在采集字段提取中移除 Desktop 的规范 `@path` / `@"path with spaces"` 文件引用；file/image 内容块或文件引用任一存在即 has_attachment=true。保留引用之外的中文、空格、换行及标点，不 trim 混合正文；只有文件引用及空白时 query_text=""。邮件、未使用 @文件语法的普通路径以及规范会话引用保留。业务消息不改写、不读取文件；文本无法完整取得则为 null。正文 64 KiB UTF-8、采集端单事件 128 KiB JSON，超限保留元数据和附件布尔值、正文置 null；原批次仍为 32 条/256 KiB。

事件尚未发布，两仓直接采用新版严格契约；缺少两个字段不是需兼容的旧端请求。BiSheng 使用原始埋点及原 T+1 活动表，新增明细按可信租户查询；既有缺/null tenant 仅归租户 1 的规则保留，无历史回填。

所有源码变动均在企业包、企业测试和本文；没有修改上游 Host、公共插件、底座或补丁，没有新增依赖或维护生成包副本。usage-harness 公开方法签名未变，沿用原声明；提交 DTO 声明在 usage-telemetry.d.ts 更新。

## 3. 实际检查

环境：macOS arm64、普通 Node 24.15.0、Python 3.11.13；企业包指向本次工作树源码，锁定 SDK 0.2.2-rc.5。现有依赖通过本工作树自有链接目录复用；本地 file: 包指向本工作树，未修改别的工作树 node_modules。

| 检查 | 结果 |
| --- | --- |
| harness、queue、Desktop bearer transport 三组 | **67 通过**；正文、附件、控制字符/Unicode、大小、实际字节多批、账号切换、真实公开 Agent/Web apply 和随机 loopback broker |
| 跨仓公开插件样本 | 从本次真实 Web apply 生成合成事件，原样经后端接收/T+1/明细 API；新旧两组 API E2E **21 通过**，含在后端 **387 通过/5 跳过**中 |
| `npm run typecheck` | **通过**；本命令不覆盖插件 JS，不能以此代替行为测试 |
| `npm run build` | **通过**，完整 Office/PPT 准备和正式 Desktop 编译 |
| `npm run web:pack` | **通过**，独立生产闭包及 launcher --version 预检成功，四份源码与分发字节一致；实际分发 contract 新字段解析通过 |
| `npm test` | **5269 通过、11 跳过、2 失败**；不是全部通过，见下文 |
| `npm run verify:boundary` | **基线已有失败**；本次相对 V1.4.0 的 7 路径经官方 checkPaths 核验通过 |

全量首次使用到 Python 3.10，signed-test-build 因缺 contextlib.chdir 失败；命令 PATH 改为项目 Python 3.11 后完整复跑通过该项，没有改源码。余下 enterprise-desktop-ui-runtime 缺 UI success marker，enterprise-native-overlay-runtime 出现 UnknownVizError/Native screenshot backing missing；未改动的 V1.4.0=e2141da3 基线和当前树在同样环境串行均复现两项失败。没有改无关 UI 或放宽测试，也未证明真实 Electron GUI 验收已通过。

全仓边界失败是 `.tmp-work/create_holiday_notice.py`：该路径在 upstream/V0.14.1 存在，在目标 V1.4.0 及当前分支均不存在，本次没有改动；全仓仍阻断，不把增量通过当作全仓通过。

Web 产物：`dist/bisheng-web-runtime-darwin-arm64-1796284286274.tar.gz`，SHA256 `9f8cb5f7e445ca5ec93e52c5647ea84026f1e8ad14ec483eeba8f24d9d513734`。usage-harness.js、usage-telemetry.js、usage-telemetry.d.ts、contract.js 与源码逐字节一致。Desktop main 动态外置导入企业 contract，已核对实际 resolve 属于本工作树，并验证其 DTO，未把 main 内缺字段内联当成分发缺失。没有声称签名安装包或真实 GUI 通过。

实际变动的测试文件是 `test/enterprise-usage-harness.test.mjs`、`test/enterprise-usage-telemetry.test.mjs`、`test/enterprise-usage-transport.test.ts`。对用户提交的旧“所有事件不带正文”断言调整为新版“仅主动提交携带本次正文”，保留模型输出、附件名、技术重试、内部输入和错误身份不泄露/不采集的断言。未改动底座契约测试或原生 UI 测试。

## 4. 复测与交接

按根 AGENTS 使用 Node 24.15.0 和 Python 3.11+ 运行 `npm test`、`npm run typecheck`、`npm run build`、`npm run web:pack`、`npm run verify:boundary` 和 `git diff --check`。公开样本可用 `DSH_USAGE_TEST_EVENTS_OUTPUT` 指定一个新的临时文件生成，再供后端 `E2E_CLIENT_USAGE_OWNER_EVENTS` 使用；只能用合成消息。

当前没有 npm run lint/format:check，不记录不存在的命令通过。Desktop 编译及 Web 打包也不等于真实安装/工作区/Windows 验收。真实服务、登录/FGA、Redis/ES/Celery、双租户实际客户端与 QA 人工验证按 BiSheng 的 e2e-checklist 执行；QA 参考 24 条均待执行。原始消息发送与采集仍为原尽力而为机制，无持久化保证或新增补偿生产链路。

源码本地提交 `35d32366f721864d5d817e359752d73cd17f4bc1`，配套后端源码 `bb43f906db6de0e4979cd59500ca06a567d77cac`。功能复核没有未修复的高优先级代码缺陷；全仓原生 UI/边界既有阻断保留，不据此自动合并或推送。

## 2026-12-03：109 TXT 附件问题修复

原 U07/U09 是客户端采集代码缺陷：Desktop 非图片文件已由输入组件序列化为 @文件引用，原测试只覆盖结构化 file/image，接受点提取器因此漏判 TXT 并采入路径。现按当前文件引用语法仅调整采集字段提取；保留引用外空白，规范会话引用、邮件与普通文本路径不误删，不改业务消息、submission_id 或身份/连接世代。

基线 V1.4.0 `4e2444db8cf1c60d41afdb5c05ee6ace5fa12bb1`；修复分支 `codex/fix-client-usage-attachments-20261203`。新增行为先红测：原代码有 8 项文件引用相关失败，含真实公开 Agent 的纯 TXT 和混合输入；修复后专项 **82/82 通过**。完整 `npm test -- --maxWorkers=4` 复跑 **5286 通过、11 跳过、0 失败**；typecheck 与正式 Desktop 构建通过。

真实构建通过独立测试 Profile 连接 109：纯 TXT 提交 `e3a0a64d-1cbf-4c41-b029-5497f9ec0f1e` 的 query_text=""；文本加 TXT 提交 `2fc164b5-2b7f-4be8-b742-9eebe152b226` 仅含本次正文及一个保留的尾空格。两条服务端原始事件均 has_attachment=true、tenant/user=1，均无文件名和路径；业务分别完成文件读取与 FINAL-MIXED-OK 回复。今日这批数据没有冒称已自然 T+1。

默认并发运行出现过既有登录套件的 1/3 项五秒准备等待超时，失败用例变化；当前单项、原 V1.4.0 整文件 43 项及固定 4 worker 的完整最终复跑均通过，未修改该服务、断言或等待上限。全仓 boundary 仍被基线已有 `.tmp-work/create_holiday_notice.py` 阻断，本次三条路径经官方 checkPaths 全部通过；不修改门禁或无关文件。Web 分发打包遇到本地 ENOSPC，失败暂存已清理，本轮不记录 Web 打包通过。

配套 BiSheng 分支 `codex/enable-client-usage-default-20261203` 将原独立采集开关默认改为 true，保留显式 false；与审计开关独立。109 临时开启只用于本次复测，结束恢复原配置；不等于部署了默认值修复。完整失败分类、原始事件及恢复记录在配套仓 `docs/reviews/dsh109-client-usage-txt-fix-20261203.md`。

复核还将会话引用识别改为顺序扫描，避免重复未闭合标记反复扫描尾部；64 KiB 本机同步诊断由约 947ms 降为约 2.75ms（不是 SLA）。新增括号/引号与长输入 3 项边界后，最终源码重新构建并在 109 完成上述两种实际提交复测。
