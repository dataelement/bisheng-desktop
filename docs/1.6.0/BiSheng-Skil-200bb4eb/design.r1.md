# bisheng web 工具code 执行无法在desktop执行

- 任务：200bb4eb-0a65-435c-b305-8e563c0c2de0
- 项目：bisheng-desktop
- 版本：1.6.0
- 修订：1
- 飞书表格：https://dataelem.feishu.cn/wiki/Y2r3weSpUiiYX5kMpy9cxODfnQd?table=tbliRnSZQdREpK5C&view=vewZyIU2au
- 飞书记录：reczz28cxTBDlIHM
- Sessions：session-138f8f30-2eb4-47c8-bc20-8c7ab7fdbe66

# BiSheng Skill 在 Desktop 本地执行兼容方案

## 背景与目标

BiSheng 的 PPT 等 Skill 依赖服务端代码执行器（内部 tool_key：`bisheng_code_interpreter`），Desktop 加载同一技能后，本地 Skill 资源、工作目录和云端解释器工作区并不天然共享，可能导致执行或产物交付失败。具体线上失败根因尚未通过报错和实际部署复现确认。

目标：在 Desktop 使用 BiSheng Skill 时优先利用现有本地执行能力，保持原始 Skill 包不变；对 Desktop 隐藏云端解释器，并以真实 PPT Skill 验证本地执行与产物交付。用户已确认本地执行并认可轻量适配方向。

## 范围与非目标

- 范围：BiSheng 的 Desktop Work 工具目录与调用边界；Desktop 企业 Skill 加载提示；PPT Skill 的端到端验证及必要的最小路径、依赖适配。
- 不修改 BiSheng 原始 Skill 正文、脚本或 Web 使用语义；不全局禁用云端解释器。
- 不新建通用代码执行器或预先建设完整兼容层；不承诺所有依赖云端环境的技能均无条件兼容。其他 Skill 的兼容性按相同原则后续验证。
- 不静默回退云端、不绕过本地沙箱及审批、不自动安装依赖或扩大文件权限。

## 设计结论

1. **服务端限制 Desktop 渠道**：在 BiSheng 的 `WorkCapabilitiesService` Desktop 专用可见工具集合按稳定的预置工具身份 `bisheng_code_interpreter` 过滤，目录不发布它；调用也使用同一过滤边界，旧名称或缓存不能绕过。不得按可编辑展示名或数据库 ID 判断，也不得影响 BiSheng Web 及其他工具。当前 `publish()` 已返回 410，不应假设已有可配置的独立 Desktop 开关；这是需要开发的渠道规则，而非现有后台设置。
2. **Desktop 提供通用本地指引**：在企业 Skill 加载时附加说明：根据当前会话实际可用的本地工具执行代码，使用返回的 Skill resource base 读取脚本与模板，并在授权工作区保存中间文件与产物；服从沙箱和审批，缺工具或依赖时报告，不调用隐藏的云端解释器。沿用现有附加提示接缝，不改包字节、不猜测依赖 ID 的身份；其他未解析依赖仍如实显示不可用。不得声称提示词能强制执行策略；服务端调用边界负责阻断云端工具。
3. **本地执行以实际能力为准**：若会话提供 `run_code`，它是 TypeScript 工具编排入口，不是 Python 解释器；Python 脚本可通过实际可用且获授权的本地执行工具、Python 环境运行。不可假定所有会话均有 `run_code`、Python、特定库或二进制。对相对路径要求，先在受控工作区建立与该次技能实际需要相符的目录和资源引用；资源基于 resource base 读取，不能假设云端和本地共享路径。实际缺口通过 PPT 端到端验证后最小修补，不能把尚未验证的兼容性写成保证。
4. **分层与交付**：BiSheng 服务端 Desktop MCP 规则在 BiSheng 仓库实现；企业 Skill 的本地引导位于 Desktop 企业插件。若发现缺口属于公共 Harness/Host 能力，按上游仓库修复、测试并同步下游，不能越过下游边界门禁。无关企业工具与 Web 运行形态保持不变。

## 备选方案与取舍

- **继续云端执行并桥接文件**：可复用云端环境，但须设计身份、工作区与文件往返；不符合已确认的本地执行方向。
- **修改每个原始 Skill**：容易针对个例适配，但影响 Web、升级维护困难，故不采用为默认方案。
- **仅在后台隐藏工具、不附加任何指引**：改动更少，但技能可能继续要求不可用工具；采用通用本地指引，仍以真实运行验证为准。
- **完整模拟云端解释器/文件协议**：可能覆盖更多技能，但范围和安全成本较高；只有实测证明必要时另行设计。

## 接口与数据

- 现有 MCP `tools/list` 不暴露该预置 tool_key；`tools/call` 使用相同可见集合拒绝旧调用。技能目录与依赖 ID 接口保持兼容，不能因依赖被隐藏而无法加载 Skill；保持已有鉴权、账号变更与缓存刷新语义。
- Skill bundle 及其校验哈希不变。加载返回的 `resourceBase` 指向本地技能目录；会话工作区内的输入、脚本、产物均按实际授权访问，不把云端路径当成本地路径。
- 默认使用现有工具调用、权限与产物交付契约，不引入新公共 API。超过本地授权范围、运行依赖缺失、执行失败、取消或超时均如实反馈；不将密钥及完整敏感内容写入日志。

## 验收标准

1. 同一已授权用户的 Desktop MCP 列表不含该预置解释器；直接调用其旧名称被拒绝，缓存刷新后不再可选；其他被授权工具仍可发现和调用，未授权工具仍受限制。
2. BiSheng Web 原有解释器可见性及执行行为不受该 Desktop 专用过滤影响；验证使用真实权限组合，不能仅通过字符串断言。
3. 带解释器依赖的企业 Skill 可正常加载，原始包及内容哈希不变；缺失工具依赖可见且不误报为已加载。本地工具不可用、依赖缺失、拒绝审批时可定位失败，不调用云端或擅自升级权限。
4. 在隔离的真实 Desktop 会话，使用实际 BiSheng PPT Skill 和经授权的本地运行环境，读取技能资源及用户输入，执行必要脚本，生成可打开的 PPT 产物并通过现有交付方式访问；验证临时目录、路径、权限、依赖、取消和错误分支。记录环境与验证过的具体 Skill 版本；未验证其他 Skill 不得声称全面兼容。
5. 补充服务端过滤及旧名称调用、Desktop Skill 加载与账号/缓存变化的行为回归；按影响运行相关测试及边界门禁，并分别注明真实桌面、打包安装和目标操作系统的验证结果，不以单元测试替代真实流程。

## 风险与回滚

- 模型可能忽略指引或技能硬编码云端路径；基于失败证据针对性适配，不默认为全部技能已兼容。
- Skill 可能缺少本地 Python 库、字体、Node 或转换程序；明确报缺失，不自动安装或改变运行环境。执行生成代码必须遵守会话沙箱及审批；不以云端路径隔离假定本地安全。
- 服务端代码基于本机 BiSheng `main` 的 `72eac61575` 阅读，目标部署版本与具体报错待核实；在实际目标版本核对后实施。
- 可分别回滚 Desktop 附加指引和服务端 Desktop 过滤；回滚过滤会重新暴露云端工具，须明确告知该行为并评估权限。保留用户文件、会话与 Skill 原包，不通过清理 Profile 回滚。

## 关联资料

- Desktop 企业技能加载与依赖映射：`packages/dsh-desktop-enterprise/work-skills.js`；MCP 工具发现与调用：`packages/dsh-desktop-enterprise/work-capabilities.js`。
- BiSheng：`src/backend/bisheng/dsh/domain/services/work_capabilities.py`、`src/backend/bisheng/dsh/work_mcp.py`、`src/backend/bisheng_langchain/gpts/tools/code_interpreter/tool.py`、`base_executor.py`。
- 任务资料：bisheng web 工具 code 执行无法在 desktop 执行；目标版本 BS 1.4.0（日期与部署版本未核验）。
- 本方案为设计草稿；未执行真实服务、工具或 PPT 端到端验证。
