# 登录报错通用文案调整，原因已定位：客户端收到了 authorization_expired，但登录页缺少对应的错误文案，因此显示通用提示。

- 任务：89425073-99f4-4f08-b073-6d2db60ecbdf
- 项目：BISHENG Desktop
- 版本：1.7.0
- 修订：1
- 飞书表格：https://dataelem.feishu.cn/wiki/Y2r3weSpUiiYX5kMpy9cxODfnQd?table=tbliRnSZQdREpK5C&view=vewABxFU9o
- 飞书记录：reczz28ouTpqjn8n
- Sessions：session-83c87011-5e68-4698-8a6f-4610d94f0305

# BISHENG Desktop 1.7.0｜补齐登录页已有错误码的提示

> 已确认范围：仅补齐四个已有错误码的中英文映射，不新增登录状态。

## 背景与目标

用户在浏览器授权页未点击“授权”，等待到期后，客户端已收到 `authorization_expired`，登录页却显示“操作未完成，请检查网络或重新登录。”目标是按已有错误码显示实际原因，不把授权过期误报为网络问题。

## 范围与非目标

只补 V1.7.0 登录服务和控制器已明确输出、独立登录页未映射的错误码。不新增错误码、状态或提示区域。不改等待提示、一次性授权码占位、按钮、验证提示、HTTP 风险提示、现有错误文案、登录流程及超时时间。其他模块词表中的条目不自动纳入。

## 设计结论

按 `V1.7.0@942084e9` 设计。任务 worktree 核对时仍为 `d2ee1989`，开发时以包含独立登录页的版本为准。只在 `packages/dsh-desktop-enterprise/desktop/login-gate-page.ts` 的 `ERROR_COPY.zh/en` 补下表，沿用 `ERRORS[s.error]` 和原有 `#error` 展示位置。

| 已有错误码 | 中文 | English |
| --- | --- | --- |
| `authorization_expired` | 登录授权已过期，请重新登录。 | This sign-in authorization has expired. Sign in again. |
| `access_denied` | 本次登录授权被拒绝。 | Sign-in authorization was denied. |
| `authorization_failed` | 本次登录授权失败，请重新发起登录。 | This sign-in authorization failed. Start sign-in again. |
| `login_action_failed` | 登录操作执行失败。 | The sign-in action failed. |

前三项来自登录服务的授权结果；最后一项来自控制器的操作异常分支，无法据此判断是地址、授权码还是网络问题。只显示该码能确定的事实。客户端主动取消仍按原逻辑处理，不主动生成拒绝或过期提示。

## 备选方案与取舍

不统一替换通用文案，也不把企业账号词表整表搬入登录页。上述错误按码精确匹配，不再命中通用提示。未识别且无法确认含义的异常保留原安全兜底，不直接显示服务端原文或凭据。

## 接口与数据

沿用 `enterprise-service.ts` 的 `completeLoginLocked()` 和 `login-gate-controller.ts` 的快照 `error` 字段。到期由现有 `expirePendingLoginIfDue()` 判定；页面不根据等待时间或用户操作推测错误。不改 API、IPC、控制器或持久化数据。

## 验收标准

1. 点击「在浏览器中登录」后不点击授权。到期前页面保持原样；到期后原错误位置显示“登录授权已过期，请重新登录。”，不出现检查网络的通用提示。重新发起登录仍可正常授权。
2. 在 `test/enterprise-login-gate-view.test.ts` 参照现有网络错误用例，逐项输入表中四个码，断言中英文 `#error` 与表中一致，均不显示原通用文案。
3. 无错误时不增加提示。等待时仍显示“请在浏览器中完成授权，完成后将自动进入。”，一次性授权码占位仍为“可在授权成功页面中复制”。点击「取消本次授权」正常结束等待并清除错误，不显示拒绝或过期。
4. 密码错误仍显示“账号或密码错误”，网络连接失败仍显示“暂时无法连接服务器，请检查网络后重试”。无可重验会话时不显示「重新验证」。所有既有占位和验证提示保持不变，不改相关测试预期。
5. 开发阶段运行登录视图、控制器及企业服务回归，并在桌面端复现未点击授权直到过期的流程。

## 风险与回滚

错误码未提供更细原因时不推断责任方或修复方式。回滚只撤回上述映射和配套视图测试，无需清理用户数据。

## 关联资料

- 飞书截图 1、用户确认的未点击授权流程及本轮范围要求。
- V1.7.0 企业登录服务、控制器、独立登录页及 `test/enterprise-login-gate-controller.test.ts`、`test/enterprise-v131-service.test.ts`。
