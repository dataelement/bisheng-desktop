window.__ModuleLoader__.load({
  id: 'dsh-desktop-enterprise',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const { createElement: h, useCallback, useEffect, useRef, useState, useSyncExternalStore } = React
    let primitives = {}
    try {
      primitives = require('@deepseek-ai/dsh-client-ui-primitives/client') || {}
    } catch {
      // Harness 0.2.2 registered the primitives under the package name.
      try { primitives = require('@deepseek-ai/dsh-client-ui-primitives') || {} } catch { /* Keep the existing local UI fallbacks. */ }
    }
    const Fallback = ({ children, ...props }) => h('div', props, children)
    const FallbackButton = ({ children, ...props }) => h('button', props, children)
    const FallbackIcon = (props) => h('span', { 'aria-hidden': 'true', ...props })

    const Button = primitives.Button || FallbackButton
    const SegmentedControl = primitives.SegmentedControl || Fallback
    const Tooltip = primitives.Tooltip || (({ children }) => children)
    const Menu = primitives.Menu || Fallback
    const MenuItemButton = primitives.MenuItemButton || FallbackButton
    const Modal = primitives.Modal || Fallback

    const IconSettingsOutlineRegular = primitives.IconSettingsOutlineRegular || FallbackIcon
    const IconChecklistOutlineRegular = primitives.IconChecklistOutlineRegular || FallbackIcon
    const IconChecklistOutlineMedium = primitives.IconChecklistOutlineMedium || FallbackIcon
    const IconPaperPlaneOutlineMedium = primitives.IconPaperPlaneOutlineMedium || FallbackIcon
    const IconAlarmClockOutlineMedium = primitives.IconAlarmClockOutlineMedium || FallbackIcon
    const IconGaugeOutlineMedium = primitives.IconGaugeOutlineMedium || FallbackIcon
    const IconApiOutlineMedium = primitives.IconApiOutlineMedium || FallbackIcon
    const IconInfoOutlineMedium = primitives.IconInfoOutlineMedium || FallbackIcon
    const IconUserOutlineMedium = primitives.IconUserOutlineMedium || FallbackIcon
    const IconChevronDownOutlineRegular = primitives.IconChevronDownOutlineRegular || FallbackIcon
    const IconCloseOutlineRegular = primitives.IconCloseOutlineRegular || FallbackIcon
    const LAST_BASE_KEY = 'dshDesktopEnterprise.lastBase'
    const MANUAL_FALLBACK_DELAY_MS = 8_000
    const ENTERPRISE_SECTION_ID = 'enterprise-account'
    const LEARN_MORE_URL = 'https://dshdesktop.com/zh/enterprise/deployment/'
    const OPEN_SETTINGS_SECTION_EVENT = 'dsh-desktop:open-settings-section'
    const BISHENG_PROVIDER_ROUTE = 'bisheng-enterprise'
    const productName = typeof window.__DSH_PRODUCT_NAME__ === 'string' && window.__DSH_PRODUCT_NAME__.trim()
      ? window.__DSH_PRODUCT_NAME__ : 'BISHENG'
    const NS = 'settings.desktopEnterprise'
    const SAFETY_NS = 'enterprise.contentSafety'
    const safetyCopy = {
      zh: {
        CONTENT_FILTERED: '内容包含敏感词，本次请求已停止。',
        CONTENT_CHECK_UNAVAILABLE: '暂时无法检查内容，请稍后重试。'
      },
      en: {
        CONTENT_FILTERED: 'This request was stopped because sensitive words were detected.',
        CONTENT_CHECK_UNAVAILABLE: 'Content checking is temporarily unavailable. Try again later.'
      },
      ja: {
        CONTENT_FILTERED: '制限された語句が検出されたため、このリクエストを停止しました。',
        CONTENT_CHECK_UNAVAILABLE: '現在、コンテンツを確認できません。しばらくしてから再試行してください。'
      }
    }

    function bindContentSafetyLocale(locale) {
      // Cookies are not port scoped; include the full authority in this display-only bridge.
      const name = 'dshEnterpriseSafetyLocale_' + encodeURIComponent(window.location.host.toLowerCase())
      const t = locale.bind(SAFETY_NS)
      const attributes = '; Path=/; SameSite=Strict' + (window.location.protocol === 'https:' ? '; Secure' : '')
      const owner = window.crypto.randomUUID()
      let owned
      let publishedCopy
      const publish = () => {
        const messages = {
          CONTENT_FILTERED: t('CONTENT_FILTERED'),
          CONTENT_CHECK_UNAVAILABLE: t('CONTENT_CHECK_UNAVAILABLE')
        }
        const copy = JSON.stringify(messages)
        if (copy === publishedCopy) return
        const value = encodeURIComponent(JSON.stringify({ owner, messages }))
        document.cookie = name + '=' + value + attributes
        owned = value
        publishedCopy = copy
      }
      publish()
      const unsubscribe = locale.subscribe(publish)
      return () => {
        unsubscribe()
        const current = document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith(name + '='))
        if (current === name + '=' + owned) document.cookie = name + '=; Max-Age=0' + attributes
      }
    }

    const zh = {
      ratioBase: '基准',
      ratioFree: '免费',
      ratioHint: '积分倍率：按输入与输出 3:1 估算，相对企业设置的基准模型；实际按每次用量扣积分。',
      seat_not_assigned: '当前服务版本不支持直接登录，请联系管理员升级平台。',
      seat_revoked: '当前登录已失效，请重新登录。',
      seat_limit_reached: '当前平台仍启用了旧版接入限制，请联系管理员升级。',

      nav: '账号与用量',
      title: '账号与用量',
      managedModels: '企业提供的模型',
      defaultModel: '默认模型',
      defaultModelHint: '新建会话时使用，对话和工作共用',
      defaultModelLast: '不设置',
      defaultModelChecking: '正在确认新会话可用的模型',
      defaultModelFallbackPending: '设置的默认模型暂不可用，尚未确认新会话将使用哪个模型',
      defaultModelCompany: '（公司默认）',
      defaultModelUnavailableOption: '{model}（暂不可用）',
      defaultModelUnknown: '已设置的模型',
      defaultModelNoTenant: '公司未设置默认模型',
      defaultModelTenantHidden: '公司默认模型对你不可用',
      defaultModelUnavailable: '你设置的 {model} 暂不可用，新会话将使用 {fallback}',
      defaultModelUnavailableUnnamed: '你设置的默认模型暂不可用，新会话将使用 {fallback}',
      defaultModelSaved: '已设为默认模型，新会话生效',
      defaultModelSaveFailed: '保存失败，请重试',
      defaultModelConflict: '设置已在别处更新，已显示最新设置',
      defaultModelConflictUnconfirmed: '设置已在别处更新，本次修改未保存。请刷新后重试',
      defaultModelNotice: '新会话现在默认使用 {model}。想换成别的，可以在 设置 → 账号与用量 里设置默认模型，或选「不设置」沿用上次使用的模型。',
      defaultModelNoticeAck: '知道了',
      accountLabel: '当前账号',
      platform: '企业平台地址',
      signInTitle: '登录企业账号',
      signInIntro: '登录后可使用聊天，以及企业为你授权的模型、工具和技能。',
      platformHelp: '填写你平时访问企业平台的地址，也可以向管理员获取。',
      browserHelp: '下一步将在浏览器中打开企业平台登录页。',
      authorizationHelp: '请在浏览器中完成登录并授权，再回到客户端继续。',
      manualHelp: '已经在浏览器中完成授权？也可以粘贴页面提供的一次性登录码。',
      login: '在浏览器中登录',
      loginAgain: '重新登录',
      loggingIn: '等待浏览器授权…',
      learnMore: '了解企业版',
      openWorkspace: '进入企业工作台',
      unlimitedUsage: '不限额度',
      usedCredits: '已消耗积分',
      totalCredits: '总分配额度',
      vision: '视觉',
      visionHint: '企业已开启图片输入',
      usageLabel: '剩余积分',
      creditsHelp: 'Chat 和 Work 共用积分，每月重置。',
      ticket: '一次性登录码',
      submitTicket: '完成登录',
      refresh: '刷新',
      logout: '退出登录',
      models: '可用模型',
      modelAvailable: '可用',
      noModels: '暂无可用模型，请联系管理员授权。',
      usageUnavailable: '用量暂不可用',
      limitZero: '剩余 0 分',
      secureUnavailable: '系统安全存储不可用，企业登录已停用。',
      confirmTitle: '确认企业平台',
      confirmLead: '确认后将切换到以下企业平台，并在浏览器中登录。',
      insecureTitle: '确保服务地址可信',
      insecureLead: '登录信息会明文传输，确保以下服务地址由可信来源提供。',
      confirm: '确认并登录',
      insecureConfirm: '确认为可信来源',
      cancel: '取消',
      invalid_grant: '本次登录授权已失效，请重新发起登录。',
      pkce_verification_failed: '登录验证失败，请重新发起登录。',
      authorization_expired: '登录授权已过期，请重新登录。',
      authorization_conflict: '本次登录状态发生冲突，请重新发起登录。',
      invalid_access_token: '登录凭证已失效，请重新登录。',
      invalid_refresh_token: '登录已失效，请重新登录。',
      refresh_token_reused: '登录状态已失效，请重新登录。',
      session_expired: '登录会话已过期，请重新登录。',
      session_revoked: '本次登录会话已失效，请重新登录。',
      license_invalid: '平台客户端授权无效，请联系管理员。',
      license_expired: '平台客户端授权已过期，请联系管理员。',
      dsh_disabled: '管理员已关闭客户端功能，请联系管理员。',
      user_disabled: '当前账号不可用，请联系管理员。',
      tenant_unavailable: '账号所属组织暂不可用，请联系管理员。',
      authorization_unavailable: '平台授权服务暂不可用，请稍后重试。',
      too_many_requests: '操作过于频繁，请稍后重试。',
      internal_error: '平台服务异常，请稍后重试或联系管理员。',
      access_denied: '你已取消本次登录授权。',
      authorization_failed: '本次登录授权失败，请重新发起登录。',
      network_error: '无法连接企业平台，请检查地址和网络。',
      invalid_response: '平台响应异常，请检查服务地址或联系管理员。',
      contract_incompatible: '客户端与平台版本不兼容，请联系管理员更新。',
      model_not_allowed: '当前模型未获授权或已不可用，请刷新模型列表或联系管理员。',
      vault_decrypt_failed: '企业登录凭证无法解密。'
    }

    const en = {
      ratioBase: 'Base',
      ratioFree: 'Free',
      ratioHint: 'Credit ratio, estimated at 3:1 input to output against the base model set by your organization. Each call is charged by its actual usage.',
      seat_not_assigned: 'This server uses a legacy sign-in policy. Ask your administrator to upgrade the platform.',
      seat_revoked: 'Your sign-in is no longer valid. Sign in again.',
      seat_limit_reached: 'This server still enforces a legacy access limit. Ask your administrator to upgrade.',

      nav: 'Account and usage',
      title: 'Account and usage',
      managedModels: 'Models provided by your enterprise',
      defaultModel: 'Default model',
      defaultModelHint: 'Used for new sessions in both Chat and Work',
      defaultModelLast: 'Not set',
      defaultModelChecking: 'Checking which model is available for new sessions',
      defaultModelFallbackPending: 'Your default model is unavailable. The model for new sessions is still being checked.',
      defaultModelCompany: ' (company default)',
      defaultModelUnavailableOption: '{model} (unavailable)',
      defaultModelUnknown: 'The model you set',
      defaultModelNoTenant: 'Your organization has not set a default model',
      defaultModelTenantHidden: 'The company default model is not available to you',
      defaultModelUnavailable: '{model} is unavailable right now. New sessions will use {fallback}.',
      defaultModelUnavailableUnnamed: 'The default model you set is unavailable right now. New sessions will use {fallback}.',
      defaultModelSaved: 'Default model saved. It applies to new sessions.',
      defaultModelSaveFailed: 'Could not save. Try again.',
      defaultModelConflict: 'The setting was changed elsewhere. The latest one is shown now.',
      defaultModelConflictUnconfirmed: 'The setting changed elsewhere. Your change was not saved. Refresh and try again.',
      defaultModelNotice: 'New sessions now use {model} by default. To change it, set a default model in Settings → Account and usage, or choose "Not set" to keep using the last model you used.',
      defaultModelNoticeAck: 'Got it',
      accountLabel: 'Current account',
      platform: 'Enterprise platform URL',
      signInTitle: 'Sign in to your enterprise account',
      signInIntro: 'Sign in to use Chat and the models, tools, and skills authorized by your organization.',
      platformHelp: 'Enter the URL you normally use for your enterprise platform, or ask your administrator for it.',
      browserHelp: 'The next step opens the enterprise platform sign-in page in your browser.',
      authorizationHelp: 'Complete sign-in and authorization in your browser, then return to the app to continue.',
      manualHelp: 'Already authorized in your browser? You can also paste the one-time code provided on that page.',
      login: 'Sign in in browser',
      loginAgain: 'Sign in again',
      loggingIn: 'Waiting for browser authorization…',
      learnMore: 'Learn about Enterprise',
      openWorkspace: 'Open Enterprise Workspace',
      unlimitedUsage: 'Unlimited',
      usedCredits: 'Used Credits',
      totalCredits: 'Total Allocation',
      vision: 'Vision',
      visionHint: 'Image input enabled by your enterprise',
      usageLabel: 'Credits remaining',
      creditsHelp: 'Chat and Work share credits, reset monthly.',
      ticket: 'One-time code',
      submitTicket: 'Complete sign-in',
      refresh: 'Refresh',
      logout: 'Sign out',
      models: 'Available models',
      modelAvailable: 'Available',
      noModels: 'No models are available. Ask your administrator to authorize one.',
      usageUnavailable: 'Usage unavailable',
      limitZero: 'Limit is 0; model calls are disabled',
      secureUnavailable: 'Operating-system secure storage is unavailable. Enterprise sign-in is disabled.',
      confirmTitle: 'Confirm enterprise platform',
      confirmLead: 'Continue to switch to this enterprise platform and sign in through your browser.',
      insecureTitle: 'Make sure the service URL is trusted',
      insecureLead: 'Sign-in details will be sent in cleartext. Make sure the following service URL comes from a trusted source.',
      confirm: 'Confirm and sign in',
      insecureConfirm: 'Confirm as a trusted source',
      cancel: 'Cancel',
      invalid_grant: 'This sign-in authorization is no longer valid. Start sign-in again.',
      pkce_verification_failed: 'Sign-in verification failed. Start sign-in again.',
      authorization_expired: 'This sign-in authorization has expired. Sign in again.',
      authorization_conflict: 'This sign-in conflicted with another attempt. Start sign-in again.',
      invalid_access_token: 'Your sign-in credential is no longer valid. Sign in again.',
      invalid_refresh_token: 'Your sign-in is no longer valid. Sign in again.',
      refresh_token_reused: 'Your sign-in state is no longer valid. Sign in again.',
      session_expired: 'Your sign-in session has expired. Sign in again.',
      session_revoked: 'This sign-in session is no longer valid. Sign in again.',
      license_invalid: 'The platform client license is invalid. Contact your administrator.',
      license_expired: 'The platform client license has expired. Contact your administrator.',
      dsh_disabled: 'An administrator has turned off the client. Contact your administrator.',
      user_disabled: 'This account is unavailable. Contact your administrator.',
      tenant_unavailable: 'Your organization is temporarily unavailable. Contact your administrator.',
      authorization_unavailable: 'The authorization service is temporarily unavailable. Try again later.',
      too_many_requests: 'Too many attempts. Try again later.',
      internal_error: 'The platform service failed. Try again later or contact an administrator.',
      access_denied: 'You cancelled this sign-in.',
      authorization_failed: 'This sign-in authorization failed. Start sign-in again.',
      network_error: 'Could not reach the enterprise platform. Check the service address and your network.',
      invalid_response: 'The platform returned an unexpected response. Check the service address or contact your administrator.',
      contract_incompatible: 'This client is incompatible with the platform. Ask your administrator to update it.',
      model_not_allowed: 'This model is not authorized or is unavailable. Refresh the model list or contact your administrator.',
      vault_decrypt_failed: 'Enterprise credential vault could not be decrypted.'
    }

    function installStyles() {
      let style = document.getElementById('dsh-desktop-enterprise-style')
      if (!style) {
        style = document.createElement('style')
        style.id = 'dsh-desktop-enterprise-style'
        document.head.appendChild(style)
      }
      style.textContent = `
        .dshEnterprise {
          max-width: 720px;
          color: var(--dsw-alias-label-primary);
        }
        .dshEnterpriseTitleRow {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 12px;
          margin: 0 0 12px;
        }
        .dshEnterpriseTitleRow h2 {
          margin: 0;
          flex: 0 0 auto;
          width: auto;
          color: var(--dsw-alias-label-primary);
          font-size: 18px;
          font-weight: 600;
          line-height: normal;
        }
        .dshEnterpriseLoginIntro { margin: 0 0 24px; font-size: 14px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }
        .dshEnterpriseLoginHelp { margin: 8px 0 0; font-size: 13px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }
        .dshEnterprisePendingCopy { flex: 1; }
        .dshEnterpriseManagedModels { margin: 16px 0; }
        .dshEnterpriseDefaultModel { margin: 0 0 18px; }
        .dshEnterpriseDefaultModelRow { display: flex; align-items: center; gap: 16px; }
        .dshEnterpriseDefaultModelLabel { display: flex; flex: 1; flex-direction: column; gap: 4px; min-width: 0; }
        .dshEnterpriseDefaultModelLabel strong { font-size: 14px; font-weight: 500; line-height: 22px; }
        .dshEnterpriseDefaultModelHint { color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); font-size: 12px; line-height: 18px; }
        .dshEnterpriseDefaultModelSelector { display: inline-flex; align-items: center; gap: 8px; max-width: 320px; height: 34px; padding: 0 12px; border: none; border-radius: var(--dsw-radius-md); color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-module-platform); font-family: inherit; font-size: 13px; font-weight: 400; line-height: 1.5; cursor: pointer; }
        .dshEnterpriseDefaultModelSelector:disabled { cursor: default; opacity: .6; }
        @media (hover: hover) { .dshEnterpriseDefaultModelSelector:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); } }
        .dshEnterpriseDefaultModelCurrent { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .dshEnterpriseDefaultModelChevron { flex: none; width: 12px; height: 12px; }
        .dshEnterpriseDefaultModelReason, .dshEnterpriseDefaultModelWarning, .dshEnterpriseDefaultModelSaved, .dshEnterpriseDefaultModelError { margin: 6px 0 0; font-size: 12px; line-height: 1.5; }
        .dshEnterpriseDefaultModelReason { color: var(--dsw-alias-label-secondary); }
        .dshEnterpriseDefaultModelWarning { color: var(--dsw-alias-state-warn-primary); }
        .dshEnterpriseDefaultModelSaved { color: var(--dsw-alias-state-success-primary); }
        .dshEnterpriseDefaultModelError { color: var(--dsw-alias-state-error-primary); }
        .dshEnterprise h3 {
          margin: 0 0 8px;
          font-size: 14px;
          font-weight: 500;
          line-height: 22px;
        }
        .dshEnterpriseHint {
          color: var(--ds-text-secondary, #6d7178);
          line-height: 1.55;
        }
        .dshEnterpriseLabel {
          display: grid;
          gap: 7px;
          font-size: 13px;
          font-weight: 650;
        }
        .dshEnterpriseInput {
          box-sizing: border-box;
          width: 100%;
          height: 38px;
          padding: 0 11px;
          border: 1px solid var(--ds-border, #ccd0d5);
          border-radius: 9px;
          color: inherit;
          background: transparent;
          font: inherit;
        }
        .dshEnterpriseActions {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          margin-top: 14px;
        }
        .dshEnterpriseButton {
          min-height: 36px;
          padding: 7px 13px;
          border: 1px solid var(--ds-border, #ccd0d5);
          border-radius: 9px;
          color: inherit;
          background: var(--ds-bg-primary, #fff);
          cursor: pointer;
          font: inherit;
          font-weight: 650;
        }
        .dshEnterpriseButton.login {
          border-color: var(--ds-border, #ccd0d5);
          color: var(--ds-text-primary, #202124);
          background: transparent;
        }
        .dshEnterpriseButton.primary {
          border-color: #2468f2;
          color: #fff;
          background: #2468f2;
        }
        .dshEnterpriseButton.danger {
          color: #b42318;
        }
        .dshEnterpriseButton:disabled,
        .dshEnterpriseIconButton:disabled {
          opacity: .5;
          cursor: default;
        }
        .dshEnterpriseWorkspaceBtn {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          height: 24px;
          padding: 0 6px;
          border: 0;
          border-radius: var(--dsw-radius-sm, 6px);
          color: var(--dsw-alias-label-secondary);
          background: transparent;
          font-size: 12px;
          font-weight: 400;
          line-height: 24px;
          text-decoration: none;
          cursor: pointer;
          white-space: nowrap;
          transition: background .15s ease, color .15s ease;
        }
        .dshEnterpriseWorkspaceBtn:hover {
          color: var(--dsw-alias-label-primary);
          background: var(--dsw-alias-interactive-bg-hover);
        }
        .dshEnterpriseWorkspaceBtn:active {
          background: var(--dsw-alias-interactive-bg-active, rgba(0, 0, 0, .08));
        }
        .dshEnterpriseWorkspaceBtn:focus-visible {
          outline: 2px solid var(--dsw-alias-label-primary);
          outline-offset: 2px;
        }
        .dshEnterpriseWorkspaceIcon {
          display: inline-flex;
          align-items: center;
          font-size: 11px;
          opacity: .75;
        }
        .dshEnterpriseLearnMoreShell {
          display: inline-flex;
        }
        .dshEnterpriseLearnMore {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          height: 24px;
          padding: 0 6px;
          border: 0;
          border-radius: var(--dsw-radius-sm, 6px);
          color: var(--dsw-alias-label-secondary);
          background: transparent;
          font: inherit;
          font-size: 12px;
          font-weight: 400;
          line-height: 24px;
          cursor: pointer;
          white-space: nowrap;
          transition: background .15s ease, color .15s ease;
        }
        .dshEnterpriseLearnMore:hover {
          color: var(--dsw-alias-label-primary);
          background: var(--dsw-alias-interactive-bg-hover);
        }
        .dshEnterpriseLearnMore:focus-visible,
        .dshEnterpriseLogout:focus-visible,
        .dshEnterpriseIconButton:focus-visible {
          outline: 2px solid var(--dsw-alias-label-primary);
          outline-offset: 2px;
        }
        .dshEnterpriseIdentity {
          display: flex;
          align-items: center;
          flex-direction: column;
          gap: 12px;
          padding: 20px 0 28px;
          text-align: center;
        }
        .dshEnterpriseAvatar {
          display: grid;
          place-items: center;
          flex: none;
          width: 64px;
          height: 64px;
          border-radius: 50%;
          font-size: 22px;
          font-weight: 500;
          color: var(--dsw-alias-label-secondary);
          background: var(--dsw-alias-interactive-bg-hover);
        }
        /* Keep sign-out as the final, explicitly destructive account action. */
        .dshEnterprise .dshEnterpriseLogout {
          margin: 16px 0 8px;
          color: var(--dsw-alias-state-error-primary);
        }
        .dshEnterprise .dshEnterpriseLogout:hover:not(:disabled),
        .dshEnterprise .dshEnterpriseLogout:focus-visible:not(:disabled) {
          background: var(--dsw-alias-interactive-bg-hover-danger);
        }
        .dshEnterpriseAccount {
          display: grid;
          gap: 4px;
          min-width: 0;
          font-size: 14px;
          overflow-wrap: anywhere;
        }
        .dshEnterpriseAccountLabel {
          color: var(--dsw-alias-label-secondary);
          font-size: 12px;
        }
        .dshEnterpriseSectionHeader {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          margin-top: 18px;
        }
        .dshEnterpriseSectionHeader h3 {
          margin: 0;
        }
        .dshEnterpriseIconButton {
          display: inline-flex;
          width: 32px;
          height: 32px;
          align-items: center;
          justify-content: center;
          padding: 0;
          border: 0;
          border-radius: 6px;
          color: var(--dsw-alias-label-secondary);
          background: transparent;
          cursor: pointer;
          font: 18px/1 system-ui;
        }
        .dshEnterpriseIconButton:hover {
          color: var(--dsw-alias-label-primary);
          background: var(--dsw-alias-interactive-bg-hover);
        }
        .dshEnterprisePending {
          display: flex;
          align-items: center;
          gap: 8px;
          margin-top: 14px;
        }
        .dshEnterprisePendingSpinner {
          display: inline-block;
          color: var(--dsh-enterprise-loading-color,var(--dsw-alias-state-business-primary));
          font: 18px/1 system-ui;
          animation: dshEnterprisePendingSpin .8s linear infinite;
        }
        @media (prefers-reduced-motion: reduce) {
          .dshEnterprisePendingSpinner {
            animation: none;
          }
        }
        @keyframes dshEnterprisePendingSpin {
          to { transform: rotate(360deg); }
        }
        .dshEnterpriseModels {
          display: grid;
          gap: 8px;
          margin: 12px 0 0;
          padding: 0;
          list-style: none;
        }
        .dshEnterpriseModels li {
          box-sizing: border-box;
          min-width: 0;
          border: .5px solid var(--dsw-alias-settings-card-stroke);
          border-radius: var(--dsw-radius-xl);
          background: var(--dsw-alias-settings-card-fill);
          padding: 12px 14px;
          font-size: 14px;
          line-height: 22px;
        }
        .dshEnterpriseModelIdentity {
          display: grid;
          gap: 2px;
          min-width: 0;
        }
        .dshEnterpriseModelTitle {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 8px;
        }
        .dshEnterpriseModelStatus {
          display: inline-block;
          flex: 0 0 8px;
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: var(--dsw-alias-state-success-primary);
        }
        .dshEnterpriseModelDetails {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 10px;
        }
        .dshEnterpriseModelProvider {
          color: var(--dsw-alias-label-secondary);
          font-size: 12px;
          line-height: 18px;
        }
        .dshEnterpriseModelName {
          min-width: 0;
          overflow-wrap: anywhere;
          font-weight: 500;
        }
        .dshEnterpriseModelVision {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          flex: none;
          color: var(--dsw-alias-label-secondary);
          font-size: 12px;
          line-height: 18px;
          white-space: nowrap;
        }
        .dshEnterpriseModelRatio { color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;font-variant-numeric:tabular-nums;white-space:nowrap }
        .dshEnterpriseModelVision svg {
          flex: none;
        }
        .dshEnterpriseModels.paused {
          opacity: .5;
        }
        .dshEnterpriseManual {
          margin-top: 18px;
        }
        .dshEnterpriseError {
          margin-top: 12px;
          padding: 10px 12px;
          border-radius: 9px;
          color: #b42318;
          background: #fef3f2;
          font-size: 13px;
          line-height: 1.45;
        }
        .dshEnterpriseConfirm {
          margin-top: 18px;
          padding: 18px;
          border: 1px solid #8fb2ff;
          border-radius: 14px;
          background: #edf4ff;
        }
        .dshEnterpriseConfirm strong {
          display: block;
          margin: 12px 0 4px;
          overflow-wrap: anywhere;
        }
        body[data-ds-dark-theme] .dshEnterpriseInput,
        body[data-ds-dark-theme] .dshEnterpriseButton {
          color: #f2f3f5;
          background: #1f2024;
          border-color: #50535c;
        }
        body[data-ds-dark-theme] .dshEnterpriseWorkspaceBtn {
          color: var(--dsw-alias-label-secondary);
          background: transparent;
        }
        body[data-ds-dark-theme] .dshEnterpriseWorkspaceBtn:hover {
          color: var(--dsw-alias-label-primary);
          background: var(--dsw-alias-interactive-bg-hover);
        }
        body[data-ds-dark-theme] .dshEnterpriseError {
          color: #ffb4ab;
          background: #421b1b;
        }
        body[data-ds-dark-theme] .dshEnterpriseConfirm {
          background: #17294a;
          border-color: #4779d8;
        }
      `
    }

    const ACCOUNT_CHANGED_EVENT = 'dsh-desktop:enterprise-account-changed'

    const marketZh = {
      tab: '企业市场', summary: '浏览和管理企业提供的插件。', intro: '安装企业提供的插件，供当前企业账号使用。', refresh: '刷新',
      loading: '正在读取企业插件…', empty: '企业暂未提供插件，请联系管理员导入。',
      failed: '暂时无法读取企业插件，请重试或联系管理员。',
      protocolMismatch: '当前客户端需要更新后的企业市场，请联系管理员升级服务端。',
      authorizationUnavailable: '企业插件需要桌面授权服务，请在桌面客户端中打开市场或联系管理员。',
      endpointUnavailable: '企业市场接口不可用，请检查企业插件是否已加载或联系管理员。',
      install: '安装', update: '更新',
      installed: '已安装', uninstall: '卸载', enable: '启用', disable: '停用', disabled: '已停用',
      version: '版本', incompatible: '当前系统或版本暂不支持',
      installing: '安装中…', updating: '更新中…', enabling: '启用中…', disabling: '停用中…', uninstalling: '卸载中…', unsupported: '暂不支持', setup: '企业市场暂未就绪，可联系管理员完成配置。'
    }
    const marketEn = {
      tab: 'Enterprise Market', summary: 'Browse and manage plugins provided by your enterprise.', intro: 'Install plugins provided for your current enterprise account.', refresh: 'Refresh',
      loading: 'Loading enterprise plugins…', empty: 'Your enterprise has no plugins yet. Contact your administrator.',
      failed: 'Enterprise plugins are unavailable. Try again or contact your administrator.',
      protocolMismatch: 'This Desktop requires a newer enterprise market. Ask an administrator to upgrade the server.',
      authorizationUnavailable: 'Enterprise plugins require the desktop authorization service. Open the market in the desktop app or contact your administrator.',
      endpointUnavailable: 'The enterprise market endpoint is unavailable. Check that the enterprise plugin is loaded or contact your administrator.',
      install: 'Install', update: 'Update',
      installed: 'Installed', uninstall: 'Uninstall', enable: 'Enable', disable: 'Disable', disabled: 'Disabled',
      version: 'Version', incompatible: 'Unsupported system or Desktop version',
      installing: 'Installing…', updating: 'Updating…', enabling: 'Enabling…', disabling: 'Disabling…', uninstalling: 'Uninstalling…', unsupported: 'Unavailable', setup: 'The enterprise market is not ready. Contact your administrator.'
    }

    let marketTranslate
    let accountTranslate
    let settingsTranslate = (key) => key
    function marketLabels() { return Object.fromEntries(Object.keys(marketEn).map(key => [key, marketTranslate(key)])) }
    function marketStatusCopy(cause) {
      const code = typeof cause?.errorCode === 'string' ? cause.errorCode : ''
      if (code === 'protocol_mismatch') return marketLabels().protocolMismatch
      if (code === 'authorization_unavailable') return marketLabels().authorizationUnavailable
      if (code === 'market_endpoint_unavailable') return marketLabels().endpointUnavailable
      if ((code === 'seat_revoked' || code === 'session_expired') && accountTranslate) {
        const known = accountErrorCopy(code, accountTranslate)
        if (known) return known
      }
      return ''
    }

    function installMarketStyles() {
      if (document.getElementById('dsh-enterprise-market-style')) return
      const style = document.createElement('style')
      style.id = 'dsh-enterprise-market-style'
      style.textContent = `
        .dshEnterpriseMarket{color:var(--dsw-alias-label-primary);display:grid;gap:18px;min-width:0;container-type:inline-size}
        .dshEnterpriseMarketHead{display:flex;justify-content:space-between;align-items:flex-start;gap:16px}.dshEnterpriseMarketHead strong{font-size:15px;overflow-wrap:anywhere}.dshEnterpriseMarket p{margin:0;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.6}.dshEnterpriseMarketHead p{margin-top:5px}.dshEnterpriseMarketHead button{flex-shrink:0}
        .dshEnterpriseMarketList{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:stretch}.dshEnterpriseMarketCard{box-sizing:border-box;min-width:0;min-height:180px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:16px;background:var(--dsw-alias-bg-layer-3);display:flex;flex-direction:column;gap:12px}.dshEnterpriseMarketCardHead{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}.dshEnterpriseMarketCardTitle{min-width:0;flex:1}.dshEnterpriseMarketCard h3{margin:2px 0 4px;font-size:15px;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.dshEnterpriseMarketPublisher{font-size:12px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dshEnterpriseMarketCardControls{display:flex;flex-direction:column;align-items:flex-end;flex-shrink:0;gap:6px}.dshEnterpriseMarketCardControls>.primary{min-width:62px;text-align:center}.dshEnterpriseMarketDescription{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden;min-height:42px}.dshEnterpriseMarketCardFooter{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:auto}.dshEnterpriseMarketVersion{font-size:11px;color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l2);border-radius:4px;padding:2px 6px}.dshEnterpriseMarketInstalled{font-size:12px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
        .dshEnterpriseMarketActions{display:flex;align-items:center;gap:6px}.dshEnterpriseMarket button{font:inherit;font-size:12px;cursor:pointer;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;padding:7px 12px;background:transparent;color:inherit}.dshEnterpriseMarket button.primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);border-color:transparent}.dshEnterpriseMarket button:disabled{opacity:.5;cursor:default}.dshEnterpriseMarket button:focus-visible{outline:2px solid var(--dsw-alias-border-l3);outline-offset:2px}.dshEnterpriseMarket .dshEnterpriseMarketError{color:var(--dsw-alias-state-error-primary);font-size:12px;overflow-wrap:anywhere}.dshEnterpriseMarketActions button{padding:4px 8px;white-space:nowrap}
        @container(max-width:480px){.dshEnterpriseMarketList{grid-template-columns:minmax(0,1fr)}}
      `
      document.head.appendChild(style)
    }

    // The market API identifies owners by base, tenant and user. Never equate
    // incomplete identities: the entry may remain visible, but data cannot be bound safely.
    function marketIdentity(account) {
      const parts = [account?.base, account?.tenant?.id, account?.user?.id]
      return account?.connected === true && parts.every(value => typeof value === 'string' && value.length > 0 && !value.includes('|'))
        ? JSON.stringify(parts) : null
    }

    function EnterpriseMarketTab({ account }) {
      const marketCopy = marketLabels()
      const [catalog, setCatalog] = useState(null)
      const [loading, setLoading] = useState(true)
      const [operations, setOperations] = useState({})
      const pendingPlugins = React.useRef(new Set())
      const [error, setError] = useState('')
      const request = React.useRef(null)
      const mounted = React.useRef(true)
      const stateRequest = React.useRef(null)
      const identity = marketIdentity(account)
      const refresh = useCallback(async () => {
        request.current?.abort(); stateRequest.current?.abort()
        const controller = new AbortController(); request.current = controller
        setLoading(true); setError('')
        if (!identity) { setCatalog(null); setError(marketCopy.setup); setLoading(false); return }
        try {
          let page = 1, all = [], next
          do {
            if (page > 100) throw new Error('Enterprise catalog page limit exceeded.')
            next = await api(`/api/enterprise.market.catalog?page=${page}`, undefined, controller.signal)
            if (!Array.isArray(next.data) || !Number.isSafeInteger(next.total) || next.total < 0 || next.total > 10000) throw new Error('Invalid enterprise catalog pagination.')
            if (!identity || marketIdentity(next) !== identity) throw new Error(marketCopy.failed)
            all.push(...next.data); page += 1
          } while (all.length < next.total && next.data.length)
          if (mounted.current && !controller.signal.aborted) setCatalog({ ...next, data: all })
        } catch (cause) {
          if (mounted.current && !controller.signal.aborted) { setCatalog(null); setError(marketStatusCopy(cause) || marketCopy.failed) }
        } finally { if (mounted.current && !controller.signal.aborted) setLoading(false) }
      }, [identity])
      useEffect(() => {
        mounted.current = true; void refresh()
        return () => { mounted.current = false; request.current?.abort(); stateRequest.current?.abort() }
      }, [refresh])
      useEffect(() => {
        const updateRuntimeState = async () => {
          if (!identity || pendingPlugins.current.size || stateRequest.current) return
          const controller = new AbortController(); stateRequest.current = controller
          try {
            const next = await api('/api/enterprise.market.state', undefined, controller.signal)
            if (mounted.current && !controller.signal.aborted && !pendingPlugins.current.size && next.connected && Array.isArray(next.installed) &&
                identity && marketIdentity(next) === identity) {
              setCatalog(current => current && ({ ...current, installed: next.installed }))
            }
          } catch {
            // Keep the last plugin state until a later focus or explicit refresh succeeds.
          } finally { if (stateRequest.current === controller) stateRequest.current = null }
        }
        const onFocus = () => { void updateRuntimeState() }
        window.addEventListener('focus', onFocus)
        return () => {
          window.removeEventListener('focus', onFocus)
          stateRequest.current?.abort(); stateRequest.current = null
        }
      }, [identity])
      async function operate(action, plugin, version) {
        if (pendingPlugins.current.has(plugin.id)) return
        pendingPlugins.current.add(plugin.id)
        setOperations(current => ({ ...current, [plugin.id]: { action } }))
        try {
          const result = await api('/api/enterprise.market.action', { action, plugin_id: plugin.id, ...(version ? { version_id: version.id } : {}) })
          if (!identity || marketIdentity(result) !== identity) throw new Error(marketCopy.failed)
          if (mounted.current) {
            // A completed operation supersedes catalog requests started earlier.
            request.current?.abort(); stateRequest.current?.abort(); setLoading(false)
            const local = result.installed.find(item => item.plugin_id === plugin.id)
            setCatalog(current => current && ({ ...current, tenant: result.tenant, user: result.user,
              installed: [...current.installed.filter(item => item.plugin_id !== plugin.id), ...(local ? [local] : [])] }))
          }
        } catch (cause) {
          if (mounted.current) setOperations(current => ({ ...current, [plugin.id]: { error: marketStatusCopy(cause) || cause.message || marketCopy.failed } }))
        } finally {
          pendingPlugins.current.delete(plugin.id)
          if (mounted.current) setOperations(current => {
            if (current[plugin.id]?.error) return current
            const next = { ...current }; delete next[plugin.id]; return next
          })
        }
      }
      const installed = new Map((catalog?.installed || []).map(item => [item.plugin_id, item]))
      const available = new Set((catalog?.data || []).map(item => item.id))
      const rows = [...(catalog?.data || []), ...(catalog?.installed || []).filter(item => !available.has(item.plugin_id)).map(item => ({ id: item.plugin_id, display_name: item.display_name, description: item.description, versions: [], installedOnly: true }))]
      const showEmpty = !loading && catalog && !rows.length
      return h('section', { className: 'dshEnterpriseMarket' },
        h('div', { className: 'dshEnterpriseMarketHead' },
          h('div', null, h('strong', null, catalog?.tenant?.name || account.tenant?.name || marketCopy.tab), showEmpty ? null : h('p', null, marketCopy.intro)),
          h('button', { type: 'button', disabled: loading, onClick: refresh }, marketCopy.refresh)),
        loading ? h('p', { role: 'status' }, marketCopy.loading) : null,
        error ? h('div', { role: 'alert', className: 'dshEnterpriseMarketError' }, error) : null,
        catalog && !catalog.installReady && catalog.failureCode === 'authorization_unavailable'
          ? h('p', { role: 'alert', className: 'dshEnterpriseMarketError' }, marketCopy.authorizationUnavailable)
          : catalog && !catalog.installReady && !showEmpty ? h('p', null, marketCopy.setup) : null,
        showEmpty ? h('p', null, marketCopy.empty) : null,
        h('div', { className: 'dshEnterpriseMarketList' }, rows.map(plugin => {
          const current = plugin.versions.find(version => version.id === plugin.current_version_id)
          const local = installed.get(plugin.id)
          const metadata = current?.manifest?.plugin
          const supported = current?.compatible === true
          const update = local && current && local.version_id !== current.id
          const operation = operations[plugin.id]
          const activeAction = operation?.action
          const busy = Boolean(activeAction)
          return h('article', { key: plugin.id, className: 'dshEnterpriseMarketCard' },
            h('div', { className: 'dshEnterpriseMarketCardHead' },
              h('div', { className: 'dshEnterpriseMarketCardTitle' },
                h('h3', { title: plugin.display_name }, plugin.display_name),
                metadata?.publisher ? h('div', { className: 'dshEnterpriseMarketPublisher', title: metadata.publisher }, metadata.publisher) : null),
              h('div', { className: 'dshEnterpriseMarketCardControls' },
                (!local || update) && current ? h('button', { type: 'button', className: 'primary', title: supported ? undefined : marketCopy.incompatible, disabled: busy || !supported || !catalog.installReady, 'aria-busy': activeAction === 'install', onClick: () => operate('install', plugin, current) }, activeAction === 'install' ? (update ? marketCopy.updating : marketCopy.installing) : supported ? (update ? marketCopy.update : marketCopy.install) : marketCopy.unsupported) : null,
                local ? h('div', { className: 'dshEnterpriseMarketActions' },
                  h('button', { type: 'button', disabled: busy || (!local.enabled && !catalog.installReady), 'aria-busy': activeAction === 'enable' || activeAction === 'disable', onClick: () => operate(local.enabled ? 'disable' : 'enable', plugin) }, activeAction === 'enable' ? marketCopy.enabling : activeAction === 'disable' ? marketCopy.disabling : local.enabled ? marketCopy.disable : marketCopy.enable),
                  h('button', { type: 'button', disabled: busy, 'aria-busy': activeAction === 'uninstall', onClick: () => operate('uninstall', plugin) }, activeAction === 'uninstall' ? marketCopy.uninstalling : marketCopy.uninstall)) : null)),
            h('p', { className: 'dshEnterpriseMarketDescription', title: plugin.description }, plugin.description),
            (operation?.error || local?.error) ? h('p', { role: 'alert', className: 'dshEnterpriseMarketError' }, operation?.error || local.error) : null,
            h('div', { className: 'dshEnterpriseMarketCardFooter' },
              h('span', { className: 'dshEnterpriseMarketVersion' }, `${marketCopy.version} ${current?.version || local?.version || '—'}`),
              local ? h('span', { className: 'dshEnterpriseMarketInstalled' }, local.enabled ? marketCopy.installed : marketCopy.disabled) : null))

        })))
    }

    function bindEnterpriseMarketTab(ctx) {
      let disposeTab, identity, currentAccount, expiryTimer, retryTimer, retries = 0, disposed = false, revision = 0
      const sync = async () => {
        const currentRevision = ++revision
        window.clearTimeout(retryTimer)
        let retryable = true, stage = 'account-state', status
        try {
          const response = await fetch('/api/enterprise.state', { credentials: 'same-origin', cache: 'no-store' })
          status = response.status
          retryable = response.status !== 401 && response.status !== 403
          if (!response.ok) throw new Error(`Enterprise state unavailable (HTTP ${response.status})`)
          const account = await response.json()
          if (disposed || currentRevision !== revision) return
          const sessionExpires = account.sessionExpiresAt ? Date.parse(account.sessionExpiresAt) : undefined
          const notExpired = sessionExpires === undefined || sessionExpires > Date.now()
          const next = account.connected === true && notExpired ? marketIdentity(account) || `incomplete:${currentRevision}` : null
          currentAccount = account
          window.clearTimeout(expiryTimer)
          if (next && sessionExpires !== undefined) expiryTimer = window.setTimeout(() => { void sync() }, Math.min(sessionExpires - Date.now() + 1, 2_147_483_647))
          if (identity === next) { retries = 0; return }
          stage = 'entry-registration'
          disposeTab?.(); disposeTab = undefined; identity = next
          if (next) disposeTab = ctx.slots.inject('plugins.tab', () => ctx.slots.register({
            name: 'plugins.tab', id: 'enterprise-market', order: -20, label: () => marketLabels().tab
          }, () => h(EnterpriseMarketTab, { key: next, account: currentAccount })))
          retries = 0
        } catch {
          if (!disposed && currentRevision === revision) {
            disposeTab?.(); disposeTab = undefined; identity = null
            console.warn('[enterprise-market] Enterprise market entry unavailable', { stage, status, retry: retryable && retries < 3 })
            // Recover startup/network failures without requiring a focus event.
            // Authentication failures wait for the existing account-change signal.
            if (retryable && retries < 3) retryTimer = window.setTimeout(() => { void sync() }, 1000 * 2 ** retries++)
          }
        }
      }
      const focus = () => { if (document.visibilityState === 'visible') void sync() }
      const unsubscribe = window.dshEnterpriseChat?.subscribe?.(() => { void sync() })
      window.addEventListener(ACCOUNT_CHANGED_EVENT, sync)
      window.addEventListener('focus', focus)
      document.addEventListener('visibilitychange', focus)
      void sync()
      return () => {
        disposed = true; revision += 1; disposeTab?.(); unsubscribe?.(); window.clearTimeout(expiryTimer); window.clearTimeout(retryTimer)
        window.removeEventListener(ACCOUNT_CHANGED_EVENT, sync)
        window.removeEventListener('focus', focus)
        document.removeEventListener('visibilitychange', focus)
      }
    }

    function bindAuditIndicator(ctx) {
      return ctx.inject?.(['slots', 'locale', 'sessions', 'modelDirectories'], scoped => {
        let disposed = false, cleanup
        import('/api/enterprise.workbenches/audit-indicator-client.js').then(module => {
          if (disposed) return
          cleanup = module.mountAuditIndicator(scoped, {
            React, Tooltip, provider: BISHENG_PROVIDER_ROUTE, accountEvent: ACCOUNT_CHANGED_EVENT,
            readState: signal => api('/api/enterprise.audit.policy', undefined, signal)
          })
        }).catch(() => {
          if (!disposed) console.warn('[enterprise-audit] Indicator module unavailable')
        })
        return () => { disposed = true; cleanup?.() }
      })
    }

    function bindEnterpriseWorkUi(ctx) {
      return ctx.inject?.(['slots', 'locale', 'remote', 'remote.session', 'sessions', 'uiWorkspace', 'layout'], scoped => {
        let disposed = false
        let stopMobileHome
        // Without a slot owner the sidebar exposes its native plugin-only More
        // menu. The async enterprise navigation would unmount that open menu.
        // Keep its seat inert on both cold startup and reload until the real
        // navigation (including account-controlled items) can take over.
        const pending = [scoped.slots.inject('sidebar.primaryNavigation', () => scoped.slots.register({
          name: 'sidebar.primaryNavigation', id: 'enterprise-sidebar-loading'
        }, ({ wide }) => h('div', { 'aria-hidden': true, style: { gridArea: '3 / 2', height: wide ? 116 : 144 } })))]
        try {
          const saved = JSON.parse(window.sessionStorage?.getItem('dsh.enterprise.navigation.v1') || 'null')
          if (saved?.scope && (saved.mode === 'work' || saved.mode === 'chat')) {
            pending.push(scoped.slots.inject('desktop.mode.content', () => scoped.slots.register({
              name: 'desktop.mode.content', id: 'enterprise-navigation-loading'
            }, () => h('div', { role: 'progressbar', style: { gridColumn: '2 / -1' } }))))
          }
        } catch { /* Storage may be disabled. Leave the normal workspace available. */ }
        const release = () => {
          window.clearTimeout(deadline)
          for (const dispose of pending.splice(0)) dispose()
        }
        // Keep the fallback usable if the optional module never settles.
        const deadline = window.setTimeout(release, 10000)
        import('/api/enterprise.workbenches/work-ui-client.js').then(module => {
          release()
          if (disposed) return
          const navigation = module.createWorkUi(React, primitives).apply(scoped)
          stopMobileHome = observeMobileHome(navigation)
          if (window.dshEnterpriseChat && navigation) return import('/api/enterprise.workbenches/work-files-client.js').then(files => {
            if (disposed) return
            files.installWorkFiles(scoped, React, primitives, navigation)
            navigation.enableWorkFiles()
          })
        }).catch(error => {
          release()
          if (!disposed) console.error('[enterprise-work-ui] Client module failed to load', error)
        })
        return () => { disposed = true; stopMobileHome?.(); release() }
      })
    }

    function bindEnterpriseWelcomeCases(ctx) {
      let disposed = false, cleanup
      const controller = new AbortController()
      import('/api/enterprise.workbenches/welcome-cases-client.js').then(async module => {
        if (disposed) return
        const response = await fetch('/api/enterprise.workbenches/welcome-cases.json', { signal: controller.signal })
        if (!response.ok) throw new Error('Welcome catalog unavailable.')
        const catalog = await response.json()
        if (!disposed) cleanup = module.mountWelcomeCases(React, ctx, catalog)
      }).catch(error => { if (!disposed) console.error('[enterprise-welcome] Client module failed to load', error) })
      return () => { disposed = true; controller.abort(); cleanup?.() }
    }

    function bindEnterpriseWorkbenchCollection(ctx) {
      // ``layout``: a card's 「打开」 opens a workbench only if no navigation started since the click.
      return ctx.inject?.(['desktopWorkbenches', 'layout'], scoped => {
        let disposed = false, cleanup
        import('/api/enterprise.workbenches/client.js').then(module => {
          if (!disposed) cleanup = module.mountCollections(React, scoped, scoped.desktopWorkbenches)
        }).catch(error => { if (!disposed) console.error('[enterprise-workbench] Client module failed to load', error) })
        return () => { disposed = true; cleanup?.() }
      })
    }

    function createPricingHintStore() {
      let hints = new Map()
      let version = 0
      const listeners = new Set()
      return {
        ingest(state) {
          const next = new Map()
          if (state?.connected === true && Array.isArray(state.models)) {
            for (const model of state.models) {
              if (typeof model?.id === 'string' && model.pricing_hint) next.set(model.id, model.pricing_hint)
            }
          }
          const unchanged = next.size === hints.size && [...next].every(([id, hint]) => {
            const current = hints.get(id)
            return current?.ratio === hint.ratio && current.base === hint.base && current.free === hint.free
          })
          if (unchanged) return
          hints = next
          version += 1
          for (const listener of [...listeners]) listener()
        },
        get: (id) => hints.get(id),
        entries: () => hints.entries(),
        get size() { return hints.size },
        version: () => version,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        }
      }
    }

    // Tag primitive palettes (dsh-client-ui-primitives Tag.module.css), applied to generated content.
    const RATIO_TONES = {
      neutral: 'background: var(--dsw-alias-bg-module-platform); color: var(--dsw-alias-label-secondary);',
      info: 'background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent); color: var(--dsw-alias-state-business-primary);',
      success: 'background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); color: var(--dsw-alias-state-success-primary);'
    }
    const MODEL_RATIO_STYLE_ID = 'dsh-desktop-enterprise-model-ratio'

    /** A CSS string literal; ids and copy come from the server and the locale, never raw into CSS. */
    function cssString(value) {
      return `"${String(value).replace(/[\\"]/g, '\\$&').replace(/[\n\r\f]/g, ' ')}"`
    }

    /** Ratio badges for BiSheng model names, keyed by the picker's provider and model attributes. */
    function modelRatioCss(hints, t) {
      const owner = `[data-provider-id=${cssString(BISHENG_PROVIDER_ROUTE)}]`
      const rules = []
      for (const [id, hint] of hints.entries()) {
        // The picker is narrow: the base model reads a plain "1.00x" here; the account page names it.
        const badge = hint && !hint.free && hint.ratio ? { text: `${hint.ratio}x`, tone: hint.base ? 'info' : 'neutral' } : pricingHintBadge(hint, t)
        if (!badge) continue
        rules.push(`${owner}[data-model-id=${cssString(id)}]::after { content: ${cssString(badge.text)}; ${RATIO_TONES[badge.tone]} }`)
      }
      if (!rules.length) return ''
      return `${owner}[data-model-id]::after { display: inline-block; margin-left: 6px; padding: 1px 8px; border-radius: 999px; font-size: 11px; line-height: 17px; font-weight: 500; white-space: nowrap; vertical-align: baseline; font-variant-numeric: tabular-nums; }\n${rules.join('\n')}`
    }

    /**
     * Show the credit ratio after BiSheng model names in the Work model picker. The label slot is
     * single-kind and the bundled DeepSeek 1017 badge lives there, so the ratio does not take the slot:
     * the picker wraps every name in `data-provider-id` / `data-model-id`, which its README offers for
     * styling without replacing the component. Both badges therefore show; signed out, on an older
     * BiSheng server, or without enterprise models the style is empty.
     */
    function bindModelPricingLabel(locale, hints) {
      const t = locale.bind(NS)
      const update = () => {
        let style = document.getElementById(MODEL_RATIO_STYLE_ID)
        if (!style) {
          style = document.createElement('style')
          style.id = MODEL_RATIO_STYLE_ID
          style.setAttribute('data-plugin-css', 'dsh-desktop-enterprise')
          document.head.appendChild(style)
        }
        const css = modelRatioCss(hints, t)
        if (style.textContent !== css) style.textContent = css
      }
      const unsubscribeHints = hints.subscribe(update)
      const unsubscribeLocale = locale.subscribe?.(update)
      update()
      return () => { unsubscribeHints(); unsubscribeLocale?.(); document.getElementById(MODEL_RATIO_STYLE_ID)?.remove() }
    }

    const DEFAULT_MODEL_ROUTE = '/api/enterprise.default-model'
    const DEFAULT_MODEL_LAST = 'last'
    // Platform answer when the setting changed elsewhere since it was read (12-16).
    const DEFAULT_MODEL_CONFLICT = '26130'
    const DEFAULT_MODEL_NOTICE_KEY = 'dshDesktopEnterprise.defaultModelNotice.v1'
    const DEFAULT_MODEL_STYLE_ID = 'dsh-desktop-enterprise-default-model'
    const DEFAULT_MODEL_CSS = `
      .dshDefaultModelNotice { position: fixed; z-index: 1000; display: flex; gap: 10px; align-items: flex-start; box-sizing: border-box; max-width: 340px; padding: 10px 12px; border: .5px solid var(--dsw-alias-border-l3, transparent); border-radius: var(--dsw-radius-md, 10px); color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-3); box-shadow: var(--dsw-elevation-prominent); font-size: 13px; line-height: 1.5; }
      .dshDefaultModelNotice[hidden] { display: none; }
      .dshDefaultModelNotice button { flex: none; padding: 0; border: 0; color: var(--dsw-alias-state-business-primary); background: transparent; font: inherit; font-weight: 500; cursor: pointer; }
    `

    /**
     * What a default-model control needs from one account state: its models, the server state and
     * the login (connectionKey + generation) a save from it is bound to. Older servers send no
     * defaultModel: null, and no entry is shown.
     */
    function defaultModelSnapshot(state) {
      if (state?.connected !== true || state.modelsAvailable !== true || !state.defaultModel) return null
      return {
        models: Array.isArray(state.models) ? state.models : [],
        defaultModel: state.defaultModel,
        view: state.defaultModelView,
        connectionKey: state.connectionKey,
        ...(Number.isSafeInteger(state.defaultModelEpoch) ? { epoch: state.defaultModelEpoch } : {})
      }
    }

    /** Default-model account snapshot for the one-time notice. */
    function createDefaultModelStore() {
      let snapshot = null
      let key = 'null'
      let revision = -1
      const listeners = new Set()
      return {
        get: () => snapshot,
        ingest(state) {
          // Snapshots arrive from several reads; revisions keep increasing across logins, so a
          // late one (this login or an earlier one) never replaces a newer one.
          if (Number.isFinite(state?.revision)) {
            if (state.revision < revision) return
            revision = state.revision
          }
          const next = defaultModelSnapshot(state)
          const nextKey = JSON.stringify(next)
          if (nextKey === key) return
          snapshot = next
          key = nextKey
          for (const listener of [...listeners]) listener()
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        }
      }
    }
    const defaultModelStore = createDefaultModelStore()

    // /model and the composer use the same public directory. Selecting its current model
    // succeeds without a session event, so report that success with the originating session.
    function bindModelReselection(ctx, store) {
      let watched, unsubscribe
      const sync = () => {
        const list = ctx.sessions.list.getSnapshot()
        const row = Object.values(list.byId ?? {}).find(item => (item.retainedBy?.mainView ?? 0) > 0)
        // Started sessions too: a repeat pick there saves "last used" without any session event.
        const id = store.get() && row?.id ? row.id : undefined
        if (watched === id) return
        unsubscribe?.()
        watched = undefined
        if (!id) return
        let directory
        try { directory = ctx.modelDirectories.directoryFor(id).store } catch { return }
        watched = id
        let repeat
        unsubscribe = directory.subscribe(() => {
          const { current, status, pending } = directory.getSnapshot()
          if (status === 'selecting' && pending) {
            const login = store.get()
            repeat = login && pending.provider && current?.provider === pending.provider &&
              current.model === pending.model && current.reasoningEffort === pending.reasoningEffort
              ? { sessionId: id, selection: pending, connectionKey: login.connectionKey, epoch: login.epoch } : undefined
          } else if (!pending && repeat) {
            const choice = repeat
            repeat = undefined
            if (status === 'ready' && choice.connectionKey === store.get()?.connectionKey && choice.epoch === store.get()?.epoch) {
              void api('/api/enterprise.model.reselected', choice).catch(() => {})
            }
          }
        })
      }
      const stopSessions = ctx.sessions.list.subscribe(sync)
      const stopAccount = store.subscribe(sync)
      sync()
      return () => { stopSessions(); stopAccount(); unsubscribe?.() }
    }
    const catalogListeners = new Set()
    const enterpriseModelRoute = id => `bisheng:${id}`

    function defaultModelId(choice) {
      const match = /^bisheng:([1-9][0-9]*)$/u.exec(choice)
      const id = match && Number(match[1])
      return Number.isSafeInteger(id) ? id : null
    }

    /** PUT body for one choice. Choosing the current company default follows future company changes (mode: null). */
    function defaultModelRequest(choice, defaultModel) {
      if (choice === DEFAULT_MODEL_LAST) return { mode: 'last' }
      const id = defaultModelId(choice)
      if (id === null) return null
      return defaultModel.tenant.visible && defaultModel.tenant.model_id === id ? { mode: null } : { mode: 'model', model_id: id }
    }

    /** The settings dropdown: the effective setting, its options and the explanatory copy. */
    function defaultModelSettingView(snapshot, t) {
      const { models, defaultModel, view } = snapshot
      const nameOf = modelId => models.find(model => model.id === modelId)?.display_name
      const selection = view?.selection
      const current = selection
        ? (selection.provider === BISHENG_PROVIDER_ROUTE ? nameOf(selection.model) : undefined) ?? selection.model
        : undefined
      const { personal, tenant, effective } = defaultModel
      const company = tenant.model_id !== null && tenant.visible ? enterpriseModelRoute(tenant.model_id) : undefined
      const hidden = tenant.model_id != null && !tenant.visible ? enterpriseModelRoute(tenant.model_id) : undefined
      let value
      let reason
      if (personal.mode === 'model') value = enterpriseModelRoute(personal.model_id)
      else if (personal.mode === 'last') value = DEFAULT_MODEL_LAST
      else if (effective.source === 'tenant' && nameOf(enterpriseModelRoute(effective.model_id))) value = enterpriseModelRoute(effective.model_id)
      else if (effective.source === 'tenant') {
        // Visible on the platform but filtered out of Work (credit policy): new sessions fall back.
        value = DEFAULT_MODEL_LAST
        reason = t('defaultModelTenantHidden')
      } else {
        // Never set, and nothing to follow: shown as "last", saved as nothing, so a later company default applies.
        value = DEFAULT_MODEL_LAST
        reason = t(tenant.model_id === null ? 'defaultModelNoTenant' : 'defaultModelTenantHidden')
      }
      const options = [{
        value: DEFAULT_MODEL_LAST,
        label: t(value === DEFAULT_MODEL_LAST && view?.pending ? 'defaultModelChecking' : 'defaultModelLast')
      }]
      for (const model of models) {
        if (defaultModelId(model.id) === null || model.id === hidden || (personal.unavailable && model.id === value)) continue
        // Like the Work picker: a plain ratio, where 1.00x already means the base model.
        const hint = model.pricing_hint
        const ratio = hint?.free ? t('ratioFree') : hint?.ratio ? `${hint.ratio}x` : undefined
        options.push({ value: model.id, label: `${model.display_name}${ratio ? ` · ${ratio}` : ''}${model.id === company ? t('defaultModelCompany') : ''}` })
      }
      let warning
      if (personal.mode === 'model' && (personal.unavailable || !nameOf(value))) {
        const name = nameOf(value) ?? personal.display_name
        options.push({ value, disabled: true, label: t('defaultModelUnavailableOption', { model: name ?? t('defaultModelUnknown') }) })
        warning = view?.pending ? t('defaultModelFallbackPending') : name
          ? t('defaultModelUnavailable', { model: name, fallback: current ?? '—' })
          : t('defaultModelUnavailableUnnamed', { fallback: current ?? '—' })
      }
      return { value, options, reason, warning }
    }

    /** Whether a request would store what is already stored (the dropdown value can differ). */
    function sameStoredDefault(body, personal) {
      return body.mode === personal.mode && (body.mode !== 'model' || body.model_id === personal.model_id)
    }

    async function saveDefaultModel(body, snapshot) {
      // Bound to the login this snapshot was rendered for, and to the setting version it showed.
      const version = snapshot.defaultModel.personal.version
      const next = await api(DEFAULT_MODEL_ROUTE, {
        connectionKey: snapshot.connectionKey,
        ...(snapshot.epoch === undefined ? {} : { epoch: snapshot.epoch }),
        request: version === undefined ? body : { ...body, version }
      })
      defaultModelStore.ingest(next)
      return next
    }

    /**
     * The settings page's default model control. It renders from the same account state as the rest
     * of the page (never from a separately refreshed store), so the account shown is the account a
     * save is bound to; the page remounts it when that account changes.
     */
    function DefaultModelSetting({ t, account, onState }) {
      const snapshot = defaultModelSnapshot(account)
      const [pending, setPending] = useState(null)
      const [result, setResult] = useState(null)
      const [open, setOpen] = useState(false)
      useEffect(() => {
        if (result?.kind !== 'saved') return undefined
        const timer = window.setTimeout(() => setResult(null), 2500)
        return () => window.clearTimeout(timer)
      }, [result])
      if (!snapshot) return null
      // A foreground refresh can overtake the save response, or arrive while the success
      // message is visible. Compare with the same accepted state as the selector.
      const status = result?.kind === 'saved' && !sameStoredDefault(result.request, snapshot.defaultModel.personal)
        ? { kind: 'error', text: t('defaultModelConflict') } : result
      const view = defaultModelSettingView(snapshot, t)
      const change = async (choice) => {
        setOpen(false)
        if (pending !== null || !view.options.some(option => option.value === choice && !option.disabled)) return
        const body = defaultModelRequest(choice, snapshot.defaultModel)
        if (!body || sameStoredDefault(body, snapshot.defaultModel.personal)) return
        setPending(choice)
        setResult(null)
        try {
          const next = await saveDefaultModel(body, snapshot)
          onState?.(next)
          setResult({ kind: 'saved', request: body, text: t('defaultModelSaved') })
        } catch (cause) {
          // The selector falls back to the unchanged effective value.
          console.warn('[enterprise-default-model] Save failed', cause)
          if (cause?.errorCode === DEFAULT_MODEL_CONFLICT) {
            // A conflict alone says nothing about whether the reload reached this page.
            setResult({ kind: 'error', text: t('defaultModelConflictUnconfirmed'), conflictVersion: snapshot.defaultModel.personal.version })
            void api('/api/enterprise.models.refresh', {}).then(next => onState?.(next)).catch(() => {})
          } else {
            setResult({ kind: 'error', text: t('defaultModelSaveFailed') })
          }
        } finally {
          setPending(null)
        }
      }
      const value = pending ?? view.value
      const current = view.options.find(option => option.value === value)?.label ?? ''
      // Same Menu selector as the General settings rows (dsh-client-ui-settings-general DesktopChannelRow).
      return h('div', { className: 'dshEnterpriseDefaultModel' },
        h('div', { className: 'dshEnterpriseDefaultModelRow' },
          h('div', { className: 'dshEnterpriseDefaultModelLabel' },
            h('strong', { id: 'dsh-enterprise-default-model-title' }, t('defaultModel')),
            h('span', { className: 'dshEnterpriseDefaultModelHint' }, t('defaultModelHint'))),
          h(Menu, {
            open,
            onClose: () => setOpen(false),
            portal: true,
            align: 'end',
            minWidthFromAnchor: true,
            maxVisibleRows: 8,
            selectedId: value,
            items: view.options.map(option => ({ id: option.value, label: option.label, disabled: option.disabled })),
            onSelect: id => { void change(id) },
            listClassName: 'dshEnterpriseDefaultModelMenu',
            anchor: h('button', {
              id: 'dsh-enterprise-default-model',
              type: 'button',
              className: 'dshEnterpriseDefaultModelSelector',
              title: current,
              disabled: pending !== null,
              'aria-busy': pending !== null,
              'aria-labelledby': 'dsh-enterprise-default-model-title dsh-enterprise-default-model',
              'aria-haspopup': 'menu',
              'aria-expanded': open,
              'data-value': value,
              onClick: () => setOpen(previous => !previous)
            }, h('span', { className: 'dshEnterpriseDefaultModelCurrent' }, current), h(IconChevronDownOutlineRegular, { className: 'dshEnterpriseDefaultModelChevron' }))
          })),
        view.reason ? h('p', { className: 'dshEnterpriseDefaultModelReason' }, view.reason) : null,
        view.warning ? h('p', { className: 'dshEnterpriseDefaultModelWarning', role: 'status' }, view.warning) : null,
        status ? h('p', {
          className: status.kind === 'error' ? 'dshEnterpriseDefaultModelError' : 'dshEnterpriseDefaultModelSaved',
          role: status.kind === 'error' ? 'alert' : 'status'
        }, status.conflictVersion !== undefined && snapshot.defaultModel.personal.version > status.conflictVersion
          ? t('defaultModelConflict') : status.text) : null)
    }

    function defaultModelNoticeSeen() {
      try {
        return localStorage.getItem(DEFAULT_MODEL_NOTICE_KEY) === '1'
      } catch {
        // Without storage the notice could never be dismissed for good; do not show it.
        return true
      }
    }

    /**
     * Spec 4.5: tell once, next to the Work model picker, that new sessions no longer follow the
     * last model. The picker keeps its upstream rendering; its trigger is found through the
     * `data-provider-id` / `data-model-id` attributes the picker documents for styling.
     */
    function bindDefaultModelNotice(ctx, store) {
      const t = ctx.locale.bind(NS)
      const style = document.createElement('style')
      style.id = DEFAULT_MODEL_STYLE_ID
      style.setAttribute('data-plugin-css', 'dsh-desktop-enterprise')
      style.textContent = DEFAULT_MODEL_CSS
      document.head.appendChild(style)
      let node
      let timer
      const close = () => {
        window.clearInterval(timer)
        timer = undefined
        window.removeEventListener('resize', update)
        node?.remove()
        node = undefined
      }
      // The Work composer stays in the DOM, hidden, while Chat is shown.
      const visible = element => element.isConnected &&
        (typeof element.checkVisibility !== 'function' || element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) &&
        element.getBoundingClientRect().width > 0
      // The viewed Work session, as the Work UI tracks it (sessions list, mainView retention).
      let currentSession
      const disposeSessions = ctx.inject?.(['sessions'], scoped => {
        const watch = () => {
          let seen
          const read = () => {
            const list = scoped.sessions.list.getSnapshot()
            const row = Object.values(list.byId ?? {}).find(item => (item.retainedBy?.mainView ?? 0) > 0)
            // Re-read when the viewed session changes or stops being blank: the host decides and
            // ends the notice at those moments.
            const key = row ? `${row.id}:${row.blank === true}` : ''
            if (key === seen) return
            seen = key
            // Only an unused session can still show it: the first message ends the notice.
            currentSession = row?.blank === true ? row.id : undefined
            // A missing notice can still be undecided. Only an explicit host decision ends the reads.
            const snapshot = store.get()
            if (snapshot && snapshot.view?.noticeDone !== true && !defaultModelNoticeSeen()) {
              void api('/api/enterprise.state').then(state => store.ingest(state)).catch(() => {
                // Keep the last snapshot and retry on the next session change.
              })
            }
            update()
          }
          const unsubscribe = scoped.sessions.list.subscribe(read)
          read()
          return () => { unsubscribe(); currentSession = undefined }
        }
        return typeof scoped.effect === 'function' ? scoped.effect(watch, 'enterprise: default model notice session') : watch()
      })
      const findTrigger = model => [...document.querySelectorAll(`[data-provider-id=${cssString(BISHENG_PROVIDER_ROUTE)}][data-model-id=${cssString(model)}]`)]
        .find(element => !element.closest('[role="menu"], [role="menuitemradio"]') && visible(element))
      function update() {
        // The host marks the notice for the first new Work session after the upgrade, and only
        // while that session is unused; the trigger must show the model it names.
        const notice = store.get()?.view?.notice
        const due = Boolean(notice && notice.session === currentSession && !defaultModelNoticeSeen())
        if (!due) { close(); return }
        if (!timer) {
          timer = window.setInterval(update, 500)
          window.addEventListener('resize', update)
        }
        const anchor = findTrigger(notice.model)
        const name = store.get().models.find(model => model.id === notice.model)?.display_name ?? notice.model
        if (!node) {
          node = document.createElement('div')
          node.className = 'dshDefaultModelNotice'
          node.setAttribute('role', 'status')
          const copy = document.createElement('span')
          const button = document.createElement('button')
          button.type = 'button'
          button.addEventListener('click', () => {
            try { localStorage.setItem(DEFAULT_MODEL_NOTICE_KEY, '1') } catch { /* Shown again next time; harmless. */ }
            close()
          })
          node.append(copy, button)
          document.body.appendChild(node)
        }
        node.firstChild.textContent = t('defaultModelNotice', { model: name })
        node.lastChild.textContent = t('defaultModelNoticeAck')
        node.hidden = !anchor
        if (!anchor) return
        // Below the model button, right-aligned to it, so the composer's own controls stay
        // visible; above it only when the window has no room underneath.
        const rect = (anchor.closest('button') ?? anchor).getBoundingClientRect()
        const below = rect.bottom + 8 + node.offsetHeight <= window.innerHeight - 8
        node.style.left = `${Math.max(8, Math.min(rect.right - node.offsetWidth, window.innerWidth - node.offsetWidth - 8))}px`
        node.style.top = `${below ? rect.bottom + 8 : Math.max(8, rect.top - 8 - node.offsetHeight)}px`
      }
      const unsubscribe = store.subscribe(update)
      update()
      return () => {
        unsubscribe()
        if (typeof disposeSessions === 'function') disposeSessions()
        close()
        style.remove()
      }
    }

    let accountActionEpoch = 0
    let pendingAccountEpoch
    const actionOwner = {}
    function finishAccountAction(epoch, state) {
      if (epoch !== accountActionEpoch || pendingAccountEpoch !== epoch) return
      pendingAccountEpoch = undefined
      window.dispatchEvent(new CustomEvent(ACCOUNT_CHANGED_EVENT, {
        detail: { actionFinished: true, signedOut: state?.connected === false, connectionKey: state?.connectionKey }
      }))
    }
    const observeAction = event => {
      if (event.detail?.actionStarted && event.detail.source !== actionOwner) {
        pendingAccountEpoch = undefined
        accountActionEpoch++
      }
    }
    const staleAccountAction = () => Object.assign(new Error('Account action superseded.'), { staleAccountAction: true })
    function pricingHintBadge(hint, t) {
      if (!hint) return null
      if (hint.free) return { text: t('ratioFree'), tone: 'success' }
      if (!hint.ratio) return null
      return hint.base
        ? { text: `${hint.ratio}x · ${t('ratioBase')}`, tone: 'info' }
        : { text: `${hint.ratio}x`, tone: 'neutral' }
    }

    function EnterpriseAvatar({ nickname, src, attempt, onImageError }) {
      const [failed, setFailed] = useState(null)
      useEffect(() => setFailed(null), [src, attempt])
      const showImage = src && failed !== src
      return h('span', { className: 'dshEnterpriseAvatar', 'data-avatar-variant': showImage ? 'image' : 'initial', 'aria-hidden': 'true' }, showImage
        ? h('img', { key: `${src}:${attempt}`, src, alt: '', referrerPolicy: 'no-referrer', style: { width: '100%', height: '100%', objectFit: 'cover', borderRadius: 'inherit' }, onError: () => { setFailed(src); onImageError(src) } })
        : (Array.from(nickname?.trim() ?? '')[0] ?? '?').toUpperCase())
    }

    function openEnterpriseSettingsSection() {
      if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
      const dispatch = () => window.dispatchEvent(
        new CustomEvent(OPEN_SETTINGS_SECTION_EVENT, { detail: { id: ENTERPRISE_SECTION_ID } })
      )
      dispatch()
      window.setTimeout(dispatch, 0)
    }

    function bindEnterpriseModelSync(onState) {
      let pending, disposed = false, resync = false
      const sync = () => {
        if (disposed || document.visibilityState !== 'visible' || pending) return
        const controller = new AbortController()
        const timeout = window.setTimeout(() => controller.abort(), 30_000)
        pending = { controller, timeout }
        void api('/api/enterprise.models.refresh', {}, controller.signal).then(state => {
          if (!disposed) onState?.(state)
        }).catch(error => {
          if (!disposed && !controller.signal.aborted) console.warn('[enterprise-models] Catalog refresh failed', error)
        }).finally(() => {
          window.clearTimeout(timeout)
          if (pending?.controller === controller) pending = undefined
          if (resync && !disposed) { resync = false; sync() }
        })
      }
      const accountChanged = () => { if (pending) resync = true; else sync() }
      window.addEventListener('focus', sync)
      document.addEventListener('visibilitychange', sync)
      window.addEventListener(ACCOUNT_CHANGED_EVENT, accountChanged)
      sync()
      return () => {
        disposed = true
        pending?.controller.abort()
        window.clearTimeout(pending?.timeout)
        window.removeEventListener('focus', sync)
        document.removeEventListener('visibilitychange', sync)
        window.removeEventListener(ACCOUNT_CHANGED_EVENT, accountChanged)
      }
    }

    async function api(path, body, signal) {
      const authorization = path === '/api/enterprise.login.start' || path === '/api/enterprise.deep-link.confirm'
      const mutation = authorization || ['/api/enterprise.logout', '/api/enterprise.refresh', '/api/enterprise.login.manual'].includes(path)
      const actionEpoch = mutation ? ++accountActionEpoch : accountActionEpoch
      let latest
      if (mutation) {
        pendingAccountEpoch = actionEpoch
        window.dispatchEvent(new CustomEvent(ACCOUNT_CHANGED_EVENT, { detail: { actionStarted: true, source: actionOwner } }))
      }
      try {
        const response = await fetch(path, {
          method: body === undefined ? 'GET' : 'POST',
          credentials: 'same-origin',
          signal,
          headers: body === undefined ? {} : { 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) })
        })
        let invalidJson = false
        const payload = await response.json().catch(() => { invalidJson = true; return {} })
        if (!response.ok || payload.ok === false) {
          if (mutation && actionEpoch !== accountActionEpoch) throw staleAccountAction()
          const failure = new Error(payload.error || `Request failed (${response.status})`)
          if (typeof payload.errorCode === 'string' && payload.errorCode) failure.errorCode = payload.errorCode
          else if (invalidJson && response.status === 404 && path.startsWith('/api/enterprise.market.')) failure.errorCode = 'market_endpoint_unavailable'
          throw failure
        }
        if (mutation) {
          if (signal?.aborted || actionEpoch !== accountActionEpoch) throw staleAccountAction()
          // Authorization has its own success contract. Notify readers independently;
          // a failed display-state read must never discard a usable login URL.
          if (authorization) return payload
          try {
            latest = await api('/api/enterprise.state', undefined, signal)
          } catch (cause) {
            if (signal?.aborted || actionEpoch !== accountActionEpoch) throw staleAccountAction()
            // A confirmed sign-out must clear the identity even if its display read fails.
            // Connected refresh/manual snapshots are not safe substitutes for a fresh read.
            if (path !== '/api/enterprise.logout' || payload.connected !== false) throw cause
            latest = payload
          }
          if (signal?.aborted || actionEpoch !== accountActionEpoch) throw staleAccountAction()
          // Prefer authoritative current state; only confirmed logout has a safe fallback.
          if (typeof payload.connected === 'boolean') return latest
        }
        return payload
      } catch (cause) {
        if (mutation && actionEpoch !== accountActionEpoch) throw staleAccountAction()
        throw cause
      } finally {
        if (mutation) finishAccountAction(actionEpoch, latest)
      }
    }

    function usageText(usage, language, t) {
      if (!usage || usage.source === 'unavailable' || usage.quota_state === 'unavailable') {
        return t('usageUnavailable')
      }
      const formatter = new Intl.NumberFormat(language || 'en', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
      if (usage.limit === 0) return formatter.format(0)
      if (usage.limit === -1 || (usage.limit === null && usage.used !== null)) return t('unlimitedUsage')
      if (usage.used === null || usage.limit === null) return t('usageUnavailable')
      return formatter.format(Math.max(0, usage.limit - usage.used) / 1_000_000)
    }

    function readLastBase() {
      try {
        return localStorage.getItem(LAST_BASE_KEY) || ''
      } catch {
        return ''
      }
    }

    function rememberBase(value) {
      if (typeof value !== 'string' || !value.trim()) return
      try {
        localStorage.setItem(LAST_BASE_KEY, value.trim())
      } catch {}
    }

    const LEGACY_ACCOUNT_PHRASES = {
      'session revoked': 'session_revoked',
      'dsh session revoked': 'session_revoked',
      'session expired': 'session_expired',
      'dsh session expired': 'session_expired',
      'invalid access token': 'invalid_access_token',
      'invalid dsh access token': 'invalid_access_token',
      'invalid refresh token': 'invalid_refresh_token',
      'invalid refresh token; sign in again': 'invalid_refresh_token',
      'refresh token reused': 'refresh_token_reused',
      'refresh token reuse detected; sign in again': 'refresh_token_reused',
      'authorization unavailable': 'authorization_unavailable',
      'dsh authorization is temporarily unavailable': 'authorization_unavailable',
      'seat not assigned': 'seat_not_assigned',
      'seat revoked': 'seat_revoked',
      'dsh seat revoked': 'seat_revoked',
      'invalid grant': 'invalid_grant',
      'pkce verification failed': 'pkce_verification_failed',
      'authorization expired': 'authorization_expired',
      'authorization conflict': 'authorization_conflict',
      'user disabled': 'user_disabled',
      'tenant unavailable': 'tenant_unavailable',
      'dsh disabled': 'dsh_disabled',
      'model not allowed': 'model_not_allowed',
      'too many requests': 'too_many_requests',
      'internal error': 'internal_error',
      'could not reach the bisheng platform': 'network_error',
      'bisheng dsh contract version is incompatible with this desktop build': 'contract_incompatible',
      'enterprise credential vault could not be decrypted': 'vault_decrypt_failed'
    }

    function accountErrorCopy(code, t) {
      if (typeof code !== 'string' || !code) return ''
      const value = t(code)
      return typeof value === 'string' && value !== code ? value : ''
    }

    function formatEnterpriseSettingsError(failure, errorCode, t) {
      const text = typeof failure === 'string' ? failure.trim() : ''
      const code = typeof errorCode === 'string' ? errorCode.trim() : ''
      if (code && code !== 'request_failed') {
        const known = accountErrorCopy(code, t)
        if (known) return known
      }
      if (!code || code === 'request_failed') {
        const phrase = text.trim().replace(/\.$/u, '').trim().toLowerCase()
        const legacy = accountErrorCopy(LEGACY_ACCOUNT_PHRASES[phrase], t)
        if (legacy) return legacy
      }
      if (/<[a-z!/][^>]*>/iu.test(text)) return accountErrorCopy('invalid_response', t)
      return text
        .replace(/<[^>]*>/gu, ' ')
        .replace(/[\u0000-\u001f\u007f]/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim()
        .slice(0, 300)
    }

    function failureParts(cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      const code = typeof cause === 'object' && cause !== null && typeof cause.errorCode === 'string'
        ? cause.errorCode
        : ''
      return { message, code }
    }

    function readUiLanguage() {
      return typeof document === 'object' && document.documentElement?.lang
        ? document.documentElement.lang
        : 'en'
    }

    function createVisionIcon() {
      return h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true'
      },
        h('path', { d: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z' }),
        h('circle', { cx: 12, cy: 12, r: 3 }))
    }

    function renderLearnMoreButton(t) {
      return h('span', { className: 'dshEnterpriseLearnMoreShell' },
        h('button', {
          className: 'dshEnterpriseLearnMore',
          type: 'button',
          onClick: () => window.open(LEARN_MORE_URL, '_blank', 'noopener,noreferrer')
        }, t('learnMore'), h('span', { 'aria-hidden': 'true' }, '↗')))
    }

    function modelDisplayParts(displayName) {
      const separator = displayName.indexOf(' / ')
      if (separator > 0 && displayName.slice(separator + 3).trim()) {
        return { provider: displayName.slice(0, separator).trim(), name: displayName.slice(separator + 3).trim() }
      }
      return { provider: '', name: displayName }
    }

    function createAccountIcon() {
      return h('svg', {
        width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round',
        'aria-hidden': 'true'
      }, h('circle', { cx: 12, cy: 8, r: 3.5 }),
      h('path', { d: 'M5 21v-2a7 7 0 0 1 14 0v2' }))
    }

    function isModelAvailable(state, usage) {
      return state.modelsAvailable === true
        && usage?.quota_state === 'available'
        && typeof usage.used === 'number'
        && typeof usage.limit === 'number'
        && usage.used >= 0
        && usage.used < usage.limit
    }

    function renderModelRow(model, state, language, t) {
      const display = modelDisplayParts(model.display_name)
      const usage = state.usage
      const vision = model.capabilities?.vision === true
        ? h('span', { className: 'dshEnterpriseModelVision', title: t('visionHint') },
          createVisionIcon(),
          t('vision'))
        : null
      const badge = pricingHintBadge(model.pricing_hint, t)
      const ratio = badge
        ? h('span', { className: 'dshEnterpriseModelRatio', title: t('ratioHint') }, badge.text)
        : null

      return h('li', { key: model.id },
        h('span', { className: 'dshEnterpriseModelIdentity' },
          h('span', { className: 'dshEnterpriseModelTitle' },
            h('span', { className: 'dshEnterpriseModelName', title: model.display_name }, display.name),
            isModelAvailable(state, usage) ? h('span', {
              className: 'dshEnterpriseModelStatus', role: 'img',
              title: t('modelAvailable'), 'aria-label': t('modelAvailable')
            }) : null),
          display.provider || vision || ratio ? h('span', { className: 'dshEnterpriseModelDetails' },
            display.provider ? h('span', { className: 'dshEnterpriseModelProvider' }, display.provider) : null,
            vision,
            ratio) : null))
    }

    function EnterpriseSection({ t, renderSlot }) {
      const [state, setState] = useState(null)
      const [base, setBase] = useState(readLastBase)
      const [ticket, setTicket] = useState('')
      const [manualFallbackReady, setManualFallbackReady] = useState(false)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [errorCode, setErrorCode] = useState('')
      const [confirmation, setConfirmation] = useState(null)
      const stateRef = useRef(null)
      const lifetime = useRef({ alive: true, revision: 0, failure: null })
      const [imageAttempt, setImageAttempt] = useState(0)
      const clearFailure = () => {
        setError('')
        setErrorCode('')
      }
      const showFailure = (cause) => {
        const failure = failureParts(cause)
        setError(failure.message)
        setErrorCode(failure.code)
      }
      const applyAccountState = useCallback((next) => {
        if (!next || (Number.isFinite(next.revision) && Number.isFinite(stateRef.current?.revision) && next.revision < stateRef.current.revision)) return
        const key = `${next.connectionKey || next.base || ''}:${next.user?.id || ''}:${next.connected}`
        if (lifetime.current.identity !== key || lifetime.current.avatar !== next.user?.avatar) lifetime.current.failure = null
        lifetime.current.identity = key
        lifetime.current.avatar = next.user?.avatar
        stateRef.current = next
        setState(next)
        defaultModelStore.ingest(next)
        if (next?.connected === true) setConfirmation(null)
      }, [])

      const refreshState = useCallback(async (reason, retryImage = false) => {
        const current = lifetime.current
        // Background local reads must not cancel the higher-priority profile operation.
        if (current.profile) {
          current.readAfterProfile = true
          current.retryAfterProfile ||= retryImage || reason === 'account' || reason === 'foreground'
          return current.profile
        }
        current.request?.abort()
        const request = new AbortController(), revision = ++current.revision
        current.request = request
        const task = (async () => {
          try {
            const next = await api(reason ? '/api/enterprise.profile.refresh' : '/api/enterprise.state', reason ? { reason } : undefined, request.signal)
            if (!current.alive || request.signal.aborted || revision !== current.revision) return
            applyAccountState(next)
            const retry = retryImage || current.retryAfterProfile || reason === 'account' || reason === 'foreground'
            current.retryAfterProfile = false
            if (retry) { current.failure = null; setImageAttempt(value => value + 1) }
            if (reason) window.dispatchEvent(new CustomEvent(ACCOUNT_CHANGED_EVENT, { detail: { source: current, retryImage: retry, connectionKey: next.connectionKey } }))
            if (next.base) { setBase(next.base); rememberBase(next.base) }
            return next
          } catch (cause) {
            if (!current.alive || request.signal.aborted || revision !== current.revision) return
            throw cause
          }
        })()
        if (reason) current.profile = task
        try { return await task } finally {
          if (current.profile === task) {
            current.profile = null
            if (current.readAfterProfile && current.alive) { const retry = current.retryAfterProfile; current.readAfterProfile = false; current.retryAfterProfile = false; void refreshState(undefined, retry).catch(() => {}) }
          }
        }
      }, [applyAccountState])

      const imageFailed = src => {
        const current = lifetime.current
        if (current.failure?.src === src && Date.now() - current.failure.at < 60_000) return
        current.failure = { src, at: Date.now() }
        // Image-triggered success does not reset the failed image: only an explicit retry can remount it.
        void refreshState('image').catch(() => { /* Keep fallback until the next user/foreground event. */ })
      }

      const inspectDeepLink = useCallback(async (url) => {
        setBusy(true)
        clearFailure()
        try {
          const inspected = {
            ...(await api('/api/enterprise.deep-link.inspect', { url })),
            fromDeepLink: true
          }
          const current = stateRef.current
          if (
            current?.base === inspected.base
            && (current.phase === 'authorizing' || current.connected === true)
          ) return
          setConfirmation(inspected)
        } catch (cause) {
          if (lifetime.current.alive && !cause?.staleAccountAction) showFailure(cause)
        } finally {
          if (lifetime.current.alive) setBusy(false)
        }
      }, [])

      useEffect(() => {
        const current = lifetime.current
        current.alive = true
        window.addEventListener(ACCOUNT_CHANGED_EVENT, observeAction)
        const changed = event => {
          if (event.detail?.source === current) return
          if (event.detail?.actionStarted || event.detail?.identityChanged) {
            current.request?.abort(); current.revision++; current.profile = null
            if (event.detail?.actionStarted) return
          }
          // Events invalidate; their response snapshots are never authoritative.
          void refreshState(undefined, event.detail?.retryImage === true).catch(() => {})
        }
        window.addEventListener(ACCOUNT_CHANGED_EVENT, changed)
        // A foreground catalog refresh can see another device's save before the next account
        // read. Update the whole snapshot only for the login already shown in this section.
        const catalogChanged = next => {
          const shown = stateRef.current
          if (!shown?.connected || !next?.connected || !shown.connectionKey || next.connectionKey !== shown.connectionKey) return
          if (Number.isSafeInteger(shown.defaultModelEpoch) && Number.isSafeInteger(next.defaultModelEpoch) &&
              shown.defaultModelEpoch !== next.defaultModelEpoch) return
          applyAccountState(next)
        }
        catalogListeners.add(catalogChanged)
        refreshState('account').catch(() => {
          // Profile freshness is best effort; a local read keeps sign-in usable offline.
          if (current.alive) void refreshState().catch(cause => { if (current.alive) showFailure(cause) })
        })
        let accountRevision
        const unsubscribeAccount = window.dshEnterpriseChat?.subscribe?.(next => {
          if (!next.connected || !Number.isFinite(next.accountRevision) || next.accountRevision === accountRevision) return
          accountRevision = next.accountRevision
          // The native event only invalidates the local broker snapshot.
          if (accountRevision !== stateRef.current?.revision) void refreshState().catch(() => {})
        })
        const bridge = window.dshDesktopEnterprise
        const unsubscribe = bridge?.onLoginLink?.((url) => {
          openEnterpriseSettingsSection()
          bridge.consumeLoginLink?.()
          void inspectDeepLink(url)
        })
        return () => {
          current.alive = false; current.revision++; current.request?.abort()
          catalogListeners.delete(catalogChanged)
          unsubscribeAccount?.()
          unsubscribe?.(); window.removeEventListener(ACCOUNT_CHANGED_EVENT, changed)
          window.removeEventListener(ACCOUNT_CHANGED_EVENT, observeAction)
          finishAccountAction(accountActionEpoch)
          accountActionEpoch++
        }
      }, [inspectDeepLink, refreshState, applyAccountState])

      useEffect(() => {
        setManualFallbackReady(false)
        setTicket('')
        if (state?.phase !== 'authorizing' || !state?.loginExpiresAt) return undefined
        const timer = window.setTimeout(() => setManualFallbackReady(true), MANUAL_FALLBACK_DELAY_MS)
        return () => window.clearTimeout(timer)
      }, [state?.phase, state?.loginExpiresAt])

      useEffect(() => {
        const phase = state?.phase
        const intervalMs = ['authorizing', 'refreshing'].includes(phase)
          ? 1_000
          : phase === 'connected' || state?.connected
            ? 30_000
            : 60_000
        const timer = window.setInterval(() => {
          refreshState().catch(() => {})
        }, intervalMs)
        return () => window.clearInterval(timer)
      }, [state?.phase, state?.connected, refreshState])

      async function run(operation) {
        setBusy(true)
        clearFailure()
        try {
          await operation()
        } catch (cause) {
          if (!cause?.staleAccountAction) showFailure(cause)
        } finally {
          setBusy(false)
        }
      }

      function openAuthorization(result) {
        window.open(result.authorizationUrl, '_blank', 'noopener,noreferrer')
      }

      const connected = state?.connected === true
      const models = Array.isArray(state?.models) ? state.models : []
      const userLabel = state?.user?.display_name || state?.user?.username || state?.user?.id || '—'
      const language = readUiLanguage()
      const usageIdentity = JSON.stringify([state?.base ?? null, state?.tenant?.id ?? null, state?.user?.id ?? state?.user?.username ?? null])

      const logoutButton = connected && h(Button, {
        variant: 'ghost', size: 'md',
        className: 'dshEnterpriseLogout', disabled: busy,
        onClick: () => run(async () => {
          const next = await api('/api/enterprise.logout', {})
          setConfirmation(null)
          applyAccountState(next)
        })
      }, t('logout'))
      const status = connected
        ? h('div', { className: 'dshEnterpriseIdentity' },
          h(EnterpriseAvatar, { nickname: state?.user?.username, src: state?.user?.avatar, attempt: imageAttempt, onImageError: imageFailed }),
          h('div', { className: 'dshEnterpriseAccount' },
            h('strong', null, userLabel),
            h('span', { className: 'dshEnterpriseAccountLabel' }, state?.user?.external_id || '—')))
        : null

      const accountContent = connected
        ? h(React.Fragment, null,
          h(DefaultModelSetting, { key: `${state?.connectionKey ?? ''}:${state?.defaultModelEpoch ?? ''}`, t, account: state, onState: applyAccountState }),
          h('div', { className: 'dshEnterpriseSectionHeader' },
            h('h3', null, t('managedModels')),
            h('button', {
              className: 'dshEnterpriseIconButton',
              type: 'button',
              title: t('refresh'),
              'aria-label': t('refresh'),
              disabled: busy,
              onClick: () => run(async () => applyAccountState(await api('/api/enterprise.refresh', {})))
            }, h('span', { 'aria-hidden': 'true' }, '↻'))),
          models.length
            ? h('ul', { className: `dshEnterpriseModels${state.modelsAvailable ? '' : ' paused'}` },
              ...models.map((model) => renderModelRow(model, state, language, t)))
            : h('p', { className: 'dshEnterpriseHint' }, t('noModels')))
        : h(React.Fragment, null,
          h('label', { className: 'dshEnterpriseLabel', style: { marginTop: 16 } },
            t('platform'),
            h('input', {
              className: 'dshEnterpriseInput',
              type: 'url',
              inputMode: 'url',
              autoComplete: 'url',
              'aria-describedby': 'dsh-enterprise-platform-help',
              placeholder: 'https://bisheng.example.com',
              value: base,
              onChange: (event) => {
                setBase(event.target.value)
                rememberBase(event.target.value)
              }
            })),
          h('p', { id: 'dsh-enterprise-platform-help', className: 'dshEnterpriseLoginHelp' }, t('platformHelp')),
          state?.secureStorageAvailable === false && state?.storageMode !== 'session'
            ? h('p', { className: 'dshEnterpriseError' }, t('secureUnavailable'))
            : h(React.Fragment, null,
              state?.phase === 'authorizing'
                ? h('div', { className: 'dshEnterprisePending', role: 'status', 'aria-live': 'polite' },
                  h('div', { className: 'dshEnterprisePendingCopy' },
                    h('span', null, t('loggingIn')),
                    h('p', { className: 'dshEnterpriseLoginHelp' }, t('authorizationHelp'))),
                  h('span', { className: 'dshEnterprisePendingSpinner', 'aria-hidden': 'true' }, '↻'))
                : h('p', { className: 'dshEnterpriseLoginHelp' }, t('browserHelp')),
              h('div', { className: 'dshEnterpriseActions' },
                h('button', {
                  className: 'dshEnterpriseButton login',
                  disabled: busy || !base.trim(),
                  onClick: () => run(async () => {
                    rememberBase(base)
                    const inspected = await api('/api/enterprise.base.inspect', { base })
                    if (inspected.insecurePrivateHttp) {
                      setConfirmation({ base: inspected.base, insecurePrivateHttp: true })
                      return
                    }
                    const result = await api('/api/enterprise.login.start', { base: inspected.base })
                    openAuthorization(result)
                    await refreshState()
                  })
                }, state?.phase === 'authorizing' ? t('loginAgain') : t('login')))))

      const manualFallback = !connected && manualFallbackReady
        ? h('div', { className: 'dshEnterpriseManual' },
          h('p', { className: 'dshEnterpriseLoginHelp' }, t('manualHelp')),
          h('label', { className: 'dshEnterpriseLabel' },
            t('ticket'),
            h('input', {
              className: 'dshEnterpriseInput',
              type: 'text',
              autoComplete: 'one-time-code',
              value: ticket,
              onChange: (event) => setTicket(event.target.value)
            })),
          h('div', { className: 'dshEnterpriseActions' },
            h('button', {
              className: 'dshEnterpriseButton',
              type: 'button',
              disabled: busy || !ticket.trim(),
              onClick: () => run(async () => {
                applyAccountState(await api('/api/enterprise.login.manual', { identityTicket: ticket.trim() }))
                setTicket('')
              })
            }, t('submitTicket'))))
        : null

      const failure = error
        ? formatEnterpriseSettingsError(error, errorCode, t)
        : formatEnterpriseSettingsError(state?.error, state?.errorCode, t)
      const errorPanel = failure
        ? h('p', { className: 'dshEnterpriseError', role: 'alert' }, failure)
        : null

      const confirmationPanel = confirmation && !connected
        ? h('div', { className: 'dshEnterpriseConfirm', role: 'dialog', 'aria-modal': 'true' },
          h('h3', null, confirmation.insecurePrivateHttp ? t('insecureTitle') : t('confirmTitle')),
          h('p', { className: 'dshEnterpriseHint' }, confirmation.insecurePrivateHttp ? t('insecureLead') : t('confirmLead')),
          h('strong', null, confirmation.base),
          h('div', { className: 'dshEnterpriseActions' },
            h('button', {
              className: 'dshEnterpriseButton primary',
              disabled: busy,
              onClick: () => run(async () => {
                const path = confirmation.fromDeepLink
                  ? '/api/enterprise.deep-link.confirm'
                  : '/api/enterprise.login.start'
                const result = await api(path, {
                  base: confirmation.base,
                  ...(confirmation.insecurePrivateHttp ? { confirmInsecurePrivateHttp: true } : {})
                })
                setConfirmation(null)
                setBase(result.base)
                rememberBase(result.base)
                openAuthorization(result)
                await refreshState()
              })
            }, confirmation.insecurePrivateHttp ? t('insecureConfirm') : t('confirm')),
            h('button', {
              className: 'dshEnterpriseButton',
              disabled: busy,
              onClick: () => setConfirmation(null)
            }, t('cancel'))))
        : null

      const openWorkspaceLink = connected && state?.base
        ? h('a', {
            className: 'dshEnterpriseWorkspaceBtn',
            href: `${state.base.replace(/\/+$/u, '')}/workspace/`,
            target: '_blank',
            rel: 'noopener noreferrer'
          },
            t('openWorkspace'),
            h('span', { className: 'dshEnterpriseWorkspaceIcon', 'aria-hidden': 'true' }, '↗')
          )
        : null

      return h('section', { className: 'dshEnterprise' },
        h('div', { className: 'dshEnterpriseTitleRow' },
          h('h2', null, t(connected ? 'title' : 'signInTitle')),
          h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
            openWorkspaceLink,
            renderLearnMoreButton(t))),
        connected ? null : h('p', { className: 'dshEnterpriseLoginIntro' }, t('signInIntro')),
        status,
        connected && (
          typeof renderSlot === 'function'
            ? renderSlot('desktop.account.usage', {
                usageIdentity,
                credits: usageText(state.usage, document.documentElement.lang, t),
                creditsLabel: t('usageLabel'),
                creditsHelp: t('creditsHelp'),
                usage: state.usage,
                models: h('section', { className: 'dshEnterpriseManagedModels' }, accountContent)
              }, {
                fallback: h(Usage, {
                  t: settingsTranslate,
                  usageIdentity,
                  credits: usageText(state.usage, document.documentElement.lang, t),
                  creditsLabel: t('usageLabel'),
                  creditsHelp: t('creditsHelp'),
                  usage: state.usage,
                  models: h('section', { className: 'dshEnterpriseManagedModels' }, accountContent)
                })
              })
            : h(Usage, {
                t: settingsTranslate,
                usageIdentity,
                credits: usageText(state.usage, document.documentElement.lang, t),
                creditsLabel: t('usageLabel'),
                creditsHelp: t('creditsHelp'),
                usage: state.usage,
                models: h('section', { className: 'dshEnterpriseManagedModels' }, accountContent)
              })
        ),
        connected ? logoutButton : accountContent,
        manualFallback,
        errorPanel,
        confirmationPanel)
    }

    const inject = ['slots', 'locale']

    const DESKTOP_SETTINGS_NS = 'desktop.settings'
    const DESKTOP_SETTINGS_COPY = {
      zh: {
        accountMenu: '账号菜单', enterpriseAccount: '企业账号', signedOut: '未登录', deviceOnly: '本机模式', signInHint: '登录后可使用企业功能', identityLoading: '正在读取账号…', identityError: '暂时无法读取账号', settings: '设置', approvals: '消息', approvalsPending: '待处理审批', login: '登录企业账号', logout: '退出登录', logoutBody: '退出后需要重新登录企业账号。本机设置、已安装插件和本地数据保留。', logoutFailed: '退出登录未完成，请重试。', cancel: '取消', again: '重试', close: '关闭', loggingOut: '正在退出登录…',
        mobileTitle: /^BISHENG( Dev)?$/.test(productName) ? '毕昇 AI 手机版' : productName + ' 手机版',
        mobile: '手机版', mobileAccess: '手机访问', mobileBenefit: '随时提问，查阅企业知识', mobileScan: '扫码下载', mobileDismiss: '关闭手机版下载引导',
        mobileHint: '点头像，在「手机版」找回下载码', mobileTemporary: '本地存储不可用，仅本次有效',
        mobileGet: '下载手机版', mobileCamera: '用手机相机扫码下载', mobileLogin: '下载后，登录与电脑端相同的企业账号。',
        mobileOnline: '保持电脑在线，即可在手机上访问电脑工作区。', mobileIntro: '登录同一企业账号，保持电脑在线，即可在手机上访问电脑工作区。',
        mobileOther: '其他连接方式', mobileConnected: '手机已连接 · 查看或断开浏览器连接', mobileBrowser: '通过互联网或 WiFi，在手机浏览器访问电脑工作区',
        creditsRemaining: '剩余积分', creditsUnavailable: '积分暂不可用',
        activity: '用量活动', period: '统计范围：{start} — {end}', less: '少', more: '多', totalTokens: '累计 Token', totalMessages: '累计消息',
        tokenWan: '{value}万', tokenYi: '{value}亿', numberLocale: 'zh-CN', modelUsage: '模型用量', tokens: 'Token 用量', messages: '消息数', storage: '个人存储空间', unlimited: '不限', storageValue: '已使用 {used} / {limit}', breakdown: '输入 {input} Token · 输出 {output} Token', missingUsage: '{count} 条记录缺少 Token 用量', usageError: '用量统计加载失败，请重试。', storageError: '存储空间加载失败，请重试。', noUsage: '暂无用量记录', unavailable: '—',
        openContent: '进入设置内容', usage: '用量与存储', about: '关于与帮助', tasks: '我的审批', requests: '我的申请', notifications: '通知', ai: 'AI 助手接入', loading: '正在加载企业设置…', error: '暂时无法加载企业设置，请检查连接后重试。', restart: '请完全退出并重新启动客户端，以启用统一设置。', unsupported: '平台暂不支持统一设置，请联系管理员更新平台。', retry: '重新连接', signIn: '登录企业账号后可查看', openAccount: '前往账号设置', desktopVersion: `${productName} 版本`, harnessVersion: 'Harness 版本', infoError: '无法读取版本信息', update: '检查更新', logs: '查看日志', recovery: '安全模式与插件恢复', localHint: '本机设置仍可正常使用。', actionError: '操作未完成，请重试。',
      },
      en: {
        accountMenu: 'Account menu', enterpriseAccount: 'Enterprise account', signedOut: 'Not signed in', deviceOnly: 'Device only', signInHint: 'Sign in to use enterprise features', identityLoading: 'Loading account…', identityError: 'Account unavailable', settings: 'Settings', approvals: 'Messages', approvalsPending: 'Pending approvals', login: 'Sign in', logout: 'Log out', logoutBody: 'You will need to sign in again. Device settings, installed plugins and local data are kept.', logoutFailed: 'Logout did not complete. Try again.', cancel: 'Cancel', again: 'Retry', close: 'Close', loggingOut: 'Logging out…',
        mobileTitle: productName + ' mobile app',
        mobile: 'Mobile app', mobileAccess: 'Mobile access', mobileBenefit: 'Ask questions and find company knowledge', mobileScan: 'Scan to download', mobileDismiss: 'Dismiss mobile app guide',
        mobileHint: 'Open your account menu and select Mobile app to find the QR code.', mobileTemporary: 'Storage unavailable. Dismissed for this session only.',
        mobileGet: 'Download mobile app', mobileCamera: 'Scan with your phone camera to download', mobileLogin: 'Sign in with the same enterprise account as on your computer.',
        mobileOnline: 'Keep your computer online to access its workspace from your phone.', mobileIntro: 'Sign in with the same enterprise account and keep your computer online to access its workspace from your phone.',
        mobileOther: 'Other connection methods', mobileConnected: 'Phone connected · View or disconnect browser', mobileBrowser: 'Use a mobile browser over the internet or WiFi',
        creditsRemaining: 'Credits remaining', creditsUnavailable: 'Credits unavailable',
        activity: 'Usage activity', period: 'Reporting period: {start} — {end}', less: 'Less', more: 'More', totalTokens: 'Total tokens', totalMessages: 'Total messages',
        tokenWan: '{value} ten thousand', tokenYi: '{value} hundred million', numberLocale: 'en-US', modelUsage: 'Model usage', tokens: 'Token usage', messages: 'Messages', storage: 'Personal storage', unlimited: 'Unlimited', storageValue: 'Used {used} / {limit}', breakdown: 'Input {input} tokens · Output {output} tokens', missingUsage: '{count} records are missing token usage', usageError: 'Usage statistics failed to load. Please retry.', storageError: 'Storage failed to load. Please retry.', noUsage: 'No usage recorded', unavailable: '—',
        openContent: 'Enter settings content', usage: 'Usage and storage', about: 'About and help', tasks: 'My approvals', requests: 'My requests', notifications: 'Notifications', ai: 'AI assistant access', loading: 'Loading enterprise settings…', error: 'Enterprise settings could not load. Check the connection and try again.', restart: 'Quit and restart the desktop app to enable unified settings.', unsupported: 'This platform does not support unified settings yet. Ask your administrator to update it.', retry: 'Reconnect', signIn: 'Sign in to view enterprise settings', openAccount: 'Open account settings', desktopVersion: `${productName} version`, harnessVersion: 'Harness version', infoError: 'Could not read version information', update: 'Check for updates', logs: 'Show logs', recovery: 'Safe Mode and plugin recovery', localHint: 'Device settings remain available.', actionError: 'The action did not complete. Try again.',
      }
    }

    const openAccount = () => window.dispatchEvent(new CustomEvent('dsh-desktop:open-settings-section', { detail: { id: ENTERPRISE_SECTION_ID } }))

    function navigateSections(event, ids, active, select, refs) {
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || !ids.length) return
      event.preventDefault()
      const index = Math.max(0, ids.indexOf(active))
      const next = ids[event.key === 'Home' ? 0 : event.key === 'End' ? ids.length - 1 : (index + (event.key === 'ArrowUp' ? -1 : 1) + ids.length) % ids.length]
      select(next); refs.current[next]?.focus()
    }

    // BiSheng BrandTickSpinner, expressed as twelve rotations of its rounded tick.
    function remoteLoading(label) {
      return h('div', { className: 'dshRemoteLoading', role: 'status', 'aria-label': label },
        h('svg', { viewBox: '0 0 400 400', width: 80, height: 80, fill: 'currentColor', 'aria-hidden': 'true' },
          ...Array.from({ length: 12 }, (_, i) => h('rect', {
            key: i, x: 189.868, y: 90, width: 20.264, height: 46.315, rx: 10.132, transform: `rotate(${i * 30} 200 200)`
          }))))
    }

    function RemoteSettings({ section, t, close, focusShell }) {
      const target = useRef(null)
      const [state, setState] = useState({ phase: 'idle', connected: window.dshEnterpriseChat ? undefined : false })
      const [failed, setFailed] = useState(false)
      const alive = useRef(true)
      useEffect(() => {
        const bridge = window.dshEnterpriseChat
        if (!bridge) return
        alive.current = true
        let disposed = false, revision = 0
        const receive = next => { revision++; if (!disposed) setState(next) }
        const unsubscribe = bridge.subscribe(receive)
        const request = revision
        void bridge.state().then(next => { if (!disposed && request === revision) receive(next) }).catch(() => { if (!disposed && request === revision) setFailed(true) })
        return () => { disposed = true; alive.current = false; unsubscribe() }
      }, [])
      useEffect(() => {
        if (!state.connected || state.settingsProtocolVersion !== 1 || !target.current) return
        const token = `${section}:${Math.random()}`
        const node = target.current
        const publish = () => {
          const rect = node.getBoundingClientRect()
          const clip = node.closest('[data-dsh-settings-content], [data-dsh-approvals-content]')?.getBoundingClientRect() || rect
          const x = Math.max(rect.x, clip.x), y = Math.max(rect.y, clip.y)
          window.dispatchEvent(new CustomEvent('dsh-desktop:settings-surface', { detail: { token, section, bounds: { x: Math.max(0, x), y: Math.max(0, y), width: Math.max(0, Math.min(rect.right, clip.right) - x), height: Math.max(0, Math.min(rect.bottom, clip.bottom) - y) } } }))
        }
        const resize = new ResizeObserver(publish)
        resize.observe(node)
        const clip = node.closest('[data-dsh-settings-content], [data-dsh-approvals-content]')
        if (clip) resize.observe(clip)
        window.addEventListener('resize', publish)
        window.addEventListener('scroll', publish, true)
        publish()
        return () => {
          resize.disconnect(); window.removeEventListener('resize', publish); window.removeEventListener('scroll', publish, true)
          window.dispatchEvent(new CustomEvent('dsh-desktop:settings-surface', { detail: { token, close: true } }))
        }
      }, [section, state.connected, state.settingsProtocolVersion])
      useEffect(() => {
        const requestClose = () => { if (typeof close === 'function') close() }
        const focus = event => {
          if (event.detail?.section !== section || !['previous', 'next'].includes(event.detail.direction)) return
          if (typeof focusShell === 'function') focusShell(event.detail.direction)
        }
        window.addEventListener('dsh-desktop:close-settings', requestClose)
        window.addEventListener('dsh-desktop:settings-focus', focus)
        return () => {
          window.removeEventListener('dsh-desktop:close-settings', requestClose)
          window.removeEventListener('dsh-desktop:settings-focus', focus)
        }
      }, [section, close, focusShell])
      const failure = failed || state.settingsFailure || state.phase === 'error'
      const supported = state.settingsProtocolVersion === 1
      const ready = supported && state.settingsSection === section && state.settingsReady
      const loading = !failure && !ready && (state.connected === undefined || (state.connected && supported))
      return h('div', { ref: target, className: 'dshSettingsRemote', 'data-dsh-native-surface': section, tabIndex: ready ? 0 : -1, role: 'group', 'aria-label': t('openContent'), onFocus: () => { if (ready) void window.dshEnterpriseChat.focusSettings().catch(() => { if (alive.current) setFailed(true) }) }, 'aria-busy': loading },
        loading ? remoteLoading(t('loading')) : !state.connected ? h('div', { className: 'dshSettingsStatus' },
          h('p', null, t('signIn')), h('p', { className: 'dshSettingsHint' }, t('localHint')),
          h('button', { type: 'button', onClick: openAccount }, t('openAccount')))
          : !supported ? h('div', { className: 'dshSettingsStatus', role: 'status' }, h('p', null, t('restart')))
          : !ready && h('div', { className: 'dshSettingsStatus', role: 'alert' },
            h('p', null, t(state.settingsFailure === 'unsupported' ? 'unsupported' : 'error')),
            failure && h('button', { type: 'button', onClick: () => { setFailed(false); setState(previous => ({ ...previous, phase: 'loading', settingsFailure: undefined, settingsReady: false })); void window.dshEnterpriseChat.retry().catch(() => { if (alive.current) setFailed(true) }) } }, t('retry'))))
    }

    // Mirrors src/shared/enterprise-usage.ts at the browser boundary; keep both contracts aligned.
    function parseWebUsage(value, storage = false) {
      const object = row => { if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid usage response'); return row }
      if (storage) {
        if (!Array.isArray(value) || value.length > 1000) throw new Error('Invalid storage quota')
        const item = value.map(object).find(row => row.resource_type === 'knowledge_space_file')
        if (!item) return null
        const used = item.user_used, limit = item.effective
        if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || typeof limit !== 'number' || !Number.isFinite(limit) || (limit < 0 && limit !== -1)) throw new Error('Invalid storage quota')
        return { used, limit }
      }
      const count = number => { if (!Number.isSafeInteger(number) || number < 0) throw new Error('Invalid usage count'); return number }
      const metrics = value => { const row = object(value), token = key => row[key] === null ? null : count(row[key]); return { message_count: count(row.message_count), missing_usage_count: count(row.missing_usage_count), input_tokens: token('input_tokens'), output_tokens: token('output_tokens'), total_tokens: token('total_tokens') } }
      const timestamp = value => { if (typeof value !== 'string' || value.length > 64 || !Number.isFinite(Date.parse(value))) throw new Error('Invalid usage timestamp'); return value }
      const row = object(value)
      if (row.timezone !== 'Asia/Shanghai' || row.granularity !== 'day' || !Array.isArray(row.points) || row.points.length > 366) throw new Error('Invalid daily usage summary')
      const start_at = timestamp(row.start_at), end_at = timestamp(row.end_at)
      if (Date.parse(end_at) < Date.parse(start_at)) throw new Error('Invalid usage range')
      let previous = -Infinity
      const points = row.points.map(value => {
        const point = object(value), start = timestamp(point.start_at), end = timestamp(point.end_at), time = Date.parse(start)
        if (time <= previous || Date.parse(end) <= time || time < Date.parse(start_at) || time > Date.parse(end_at)) throw new Error('Invalid usage bucket')
        previous = time
        return { ...metrics(point), start_at: start, end_at: end }
      })
      return { start_at, end_at, totals: metrics(row.totals), points }
    }

    async function fetchWebUsage(signal) {
      const section = async (path, storage) => {
        try {
          const response = await fetch(path, { credentials: 'same-origin', signal })
          if (!response.ok || response.redirected || !response.body) throw new Error('Usage request failed')
          const reader = response.body.getReader(), chunks = []
          let length = 0
          try {
            while (true) {
              const next = await reader.read()
              if (next.done) break
              length += next.value.byteLength
              if (length > 512 * 1024) throw new Error('Usage response too large')
              chunks.push(next.value)
            }
          } finally { await reader.cancel(); reader.releaseLock() }
          const bytes = new Uint8Array(length)
          let offset = 0
          for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
          const envelope = JSON.parse(new TextDecoder().decode(bytes))
          if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) || envelope.status_code !== 200 || !('data' in envelope)) throw new Error('Invalid usage envelope')
          return { status: 'ready', data: parseWebUsage(envelope.data, storage) }
        } catch (error) {
          if (signal.aborted) throw error
          return { status: 'error' }
        }
      }
      const [summary, storage] = await Promise.all([section('/api/v1/dsh/me/usage-summary', false), section('/api/v1/quota/effective', true)])
      return { summary, storage }
    }

    function Usage({ t, credits, creditsLabel, creditsHelp, models, usage, usageIdentity }) {
      const [state, setState] = useState({ phase: 'loading' })
      const [metric, setMetric] = useState('tokens')
      const [attempt, setAttempt] = useState(0)
      const id = React.useId()
      useEffect(() => {
        let disposed = false, revision = 0, identity, phase, pending = false
        const bridge = window.dshEnterpriseChat
        const receive = (next, requested = false) => {
          if (!bridge?.usage) { setState({ phase: 'unsupported' }); return }
          const key = `${next.epoch}:${next.connected}`
          const changed = key !== identity
          const ready = next.phase === 'ready' && phase !== 'ready'
          identity = key
          phase = next.phase
          if (changed) { revision++; pending = false }
          if (!next.connected) { setState({ phase: 'signedOut' }); return }
          if (next.phase === 'error' && !requested) { setState({ phase: 'error' }); return }
          if (pending || (!changed && !ready && !requested)) return
          const request = ++revision
          pending = true
          setState({ phase: 'loading' })
          void bridge.usage().then(data => {
            if (!disposed && request === revision) { pending = false; setState({ phase: 'ready', data }) }
          }).catch(() => {
            if (!disposed && request === revision) { pending = false; setState({ phase: 'error' }) }
          })
        }
        const unsubscribe = bridge?.subscribe(next => { if (!disposed) receive(next) })
        const initial = revision
        const controller = !bridge ? new AbortController() : null
        let timer
        if (!bridge) {
          let timedOut = false
          setState({ phase: 'loading', identity: usageIdentity })
          timer = window.setTimeout(() => { timedOut = true; controller.abort(); if (!disposed) setState({ phase: 'error', identity: usageIdentity }) }, 15_000)
          void fetchWebUsage(controller.signal).then(data => { if (!disposed && !timedOut) setState({ phase: 'ready', data, identity: usageIdentity }) }).catch(() => { if (!disposed && !timedOut) setState({ phase: 'error', identity: usageIdentity }) }).finally(() => window.clearTimeout(timer))
        } else if (bridge.usage) void bridge.state().then(next => { if (!disposed && initial === revision) receive(next, true) }).catch(() => { if (!disposed && initial === revision) setState({ phase: 'error' }) })
        else setState({ phase: 'unsupported' })
        return () => { disposed = true; revision++; window.clearTimeout(timer); controller?.abort(); unsubscribe?.() }
      }, [attempt, usageIdentity])
      const locale = t('numberLocale')
      const amount = value => value == null ? t('unavailable') : new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 2 }).format(value)
      const tokenAmount = value => {
        if (value == null) return t('unavailable')
        if (locale.startsWith('zh')) {
          const hundredMillion = value >= 100_000_000
          return t(hundredMillion ? 'tokenYi' : 'tokenWan', { value: (value / (hundredMillion ? 100_000_000 : 10_000)).toFixed(1) })
        }
        return new Intl.NumberFormat(locale, { notation: 'compact', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value)
      }
      const size = (value, unit) => `${Number((unit === 'MB' ? value * 1024 : value).toFixed(2))} ${unit}`
      // Hide the prior account immediately, before the replacement effect runs.
      const current = !window.dshEnterpriseChat && state.identity !== usageIdentity ? { phase: 'loading' } : state
      const data = current.data?.summary.status === 'ready' ? current.data.summary.data : null
      const storage = current.data?.storage
      const quota = storage?.status === 'ready' ? storage.data : null
      const unit = (quota?.limit === -1 ? quota.used : quota?.limit) < 1 ? 'MB' : 'GB'
      const failure = key => h('div', { className: 'dshSettingsStatus', role: 'alert' }, h('p', null, t(key)), h('button', { type: 'button', onClick: () => setAttempt(value => value + 1) }, t('again')))
      let content
      if (current.phase === 'signedOut') content = h('div', { className: 'dshSettingsStatus' }, h('p', null, t('signIn')), h('button', { type: 'button', onClick: openAccount }, t('openAccount')))
      else if (current.phase !== 'ready') content = h('div', { className: 'dshSettingsStatus', role: current.phase === 'error' ? 'alert' : 'status' }, h('p', null, t(current.phase === 'unsupported' ? 'restart' : current.phase === 'error' ? 'usageError' : 'loading')), current.phase === 'error' && h('button', { type: 'button', onClick: () => setAttempt(value => value + 1) }, t('again')))
      else if (!data) content = failure('usageError')
      else {
        const value = point => metric === 'tokens' ? point.total_tokens : point.message_count
        const max = Math.max(1, ...data.points.map(point => value(point) || 0))
        const first = data.points[0]
        const offset = first ? new Date(`${first.start_at.slice(0, 10)}T00:00:00Z`).getUTCDay() : 0
        const months = []
        let previousMonth
        data.points.forEach((point, index) => {
          const date = point.start_at.slice(0, 10), month = date.slice(0, 7)
          if (month !== previousMonth) {
            months.push({ date: new Date(`${date}T00:00:00Z`), column: Math.floor((index + offset) / 7) + 1 })
            previousMonth = month
          }
        })
        const visibleMonths = months.filter((month, index) => !months[index + 1] || months[index + 1].column - month.column >= 3)
        const columns = Math.max(1, Math.ceil((data.points.length + offset) / 7))
        content = h(React.Fragment, null,
          h('dl', { className: 'dshUsageOverview' },
            ...[[creditsLabel, credits, creditsHelp], [t('totalTokens'), tokenAmount(data.totals.total_tokens)], [t('totalMessages'), amount(data.totals.message_count)]].map(([label, count, help], index) => h('div', { key: index, title: help }, h('dt', null, label), h('dd', null, count ?? t('unavailable'))))),
          first && h('p', { className: 'dshSettingsHint dshUsagePeriod' }, t('period', { start: first.start_at.slice(0, 10), end: data.points[data.points.length - 1].start_at.slice(0, 10) })),
          h('section', { className: 'dshUsageModel' },
            h('header', { className: 'dshUsageHeader' }, h('h3', null, t('activity')), h(SegmentedControl, { id, value: metric, label: t('modelUsage'), options: [{ value: 'tokens', label: t('tokens') }, { value: 'messages', label: t('messages') }], onChange: setMetric })),
            h('div', { id: `${id}-${metric}-panel`, role: 'tabpanel', 'aria-labelledby': `${id}-${metric}`, tabIndex: 0 },
              h('div', { className: 'dshUsageCalendarScroll' },
                h('div', { className: 'dshUsageMonths', style: { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }, 'aria-hidden': true }, ...visibleMonths.map(({ date, column }) => h('span', { key: date.toISOString(), style: { gridColumn: `${column} / span ${Math.min(3, columns - column + 1)}`, gridRow: 1 } }, new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }).format(date)))),
                h('div', { className: 'dshUsageGrid', role: 'list', 'aria-label': t(metric), style: { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } }, ...data.points.map((point, index) => {
                  const count = value(point)
                  const label = `${point.start_at.slice(0, 10)} · ${t(metric)}: ${metric === 'tokens' ? tokenAmount(count) : count == null ? t('unavailable') : count.toLocaleString(locale)}`
                  return h(Tooltip, { key: point.start_at, label, side: 'top', portal: true },
                    h('div', { role: 'listitem', tabIndex: 0, 'aria-label': label, className: 'dshUsageDay', 'data-level': count == null ? 'unknown' : count === 0 ? 0 : Math.max(1, Math.ceil(count / max * 4)), style: { gridColumn: Math.floor((index + offset) / 7) + 1, gridRow: (index + offset) % 7 + 1 } }))
                }))),
              !data.points.some(point => (value(point) || 0) > 0) && h('p', { className: 'dshSettingsHint' }, t('noUsage')),
              h('div', { className: 'dshUsageFooter' },
                h('p', { className: 'dshSettingsHint', style: { visibility: metric === 'tokens' ? 'visible' : 'hidden' }, 'aria-hidden': metric !== 'tokens' }, t('breakdown', { input: tokenAmount(data.totals.input_tokens), output: tokenAmount(data.totals.output_tokens) })),
                h('div', { className: 'dshUsageLegend', 'aria-hidden': true }, t('less'), ...[0, 1, 2, 3, 4].map(level => h('span', { key: level, className: 'dshUsageDay', 'data-level': level })), t('more'))),
              data.totals.missing_usage_count > 0 && h('p', { role: 'status', className: 'dshSettingsHint' }, t('missingUsage', { count: data.totals.missing_usage_count })))),
        )
      }
      return h('section', { className: 'dshSettingsSection dshUsage', 'aria-busy': current.phase === 'loading' },
        content,
        models,
        storage?.status === 'error' ? failure('storageError') : storage?.status === 'ready' && h(React.Fragment, null,
          h('div', { className: 'dshUsageStorage' }, h('span', null, t('storage')), h('span', null, quota ? t('storageValue', { used: size(quota.used, unit), limit: quota.limit === -1 ? t('unlimited') : size(quota.limit, unit) }) : t('unavailable'))),
          quota && quota.limit !== -1 && h('progress', { className: 'dshUsageProgress', value: quota.limit > 0 ? Math.min(1, quota.used / quota.limit) : 1, max: 1, 'aria-label': t('storage') })))
    }

    function AiAccess({ t, close, focusShell }) { return h('section', { className: 'dshSettingsSection' }, h('h2', null, t('ai')), h(RemoteSettings, { section: 'ai-access', t, close, focusShell })) }
    const APPROVAL_SECTIONS = [['my-tasks', 'tasks'], ['my-requests', 'requests'], ['notifications', 'notifications']]

    function approvalsIcon(id) {
      if (id === 'my-requests') return h(IconPaperPlaneOutlineMedium, { className: 'dshApprovalsNavIcon', size: 16 })
      if (id === 'notifications') return h(IconAlarmClockOutlineMedium, { className: 'dshApprovalsNavIcon', size: 16 })
      return h(IconChecklistOutlineMedium, { className: 'dshApprovalsNavIcon', size: 16 })
    }

    function ApprovalsPanel({ onClose, t }) {
      const titleId = React.useId()
      const refs = useRef({})
      const closeButton = useRef(null)
      const [section, setSection] = useState('my-tasks')
      const focusShell = useCallback(direction => {
        if (direction === 'previous') refs.current[section]?.focus()
        else if (direction === 'next') closeButton.current?.focus()
      }, [section])
      return h('div', { 'data-dsh-approvals': '', className: 'dshApprovalsPanel' },
        h('nav', { 'data-dsh-approvals-nav': '', className: 'dshApprovalsNav', 'aria-labelledby': titleId },
          h('div', { className: 'dshApprovalsNavTitle', id: titleId }, t('approvals')),
          h('div', { className: 'dshApprovalsNavList', onKeyDown: event => navigateSections(event, APPROVAL_SECTIONS.map(([id]) => id), section, setSection, refs) },
            ...APPROVAL_SECTIONS.map(([id, key]) => h('button', { key: id, ref: node => { refs.current[id] = node }, type: 'button', className: 'dshApprovalsNavCell', 'aria-current': section === id ? 'true' : undefined, 'data-modal-autofocus': section === id ? '' : undefined, onClick: () => setSection(id) },
              approvalsIcon(id), h('span', { className: 'dshApprovalsNavLabel' }, t(key)))))),
        h('div', { className: 'dshApprovalsContent' },
          h('div', { className: 'dshApprovalsHeader' },
            h('button', { ref: closeButton, type: 'button', className: 'dshApprovalsClose', 'data-dsh-approvals-close': '', 'aria-label': t('close'), onClick: onClose }, h(IconCloseOutlineRegular, { size: 14 }))),
          h('div', { 'data-dsh-approvals-content': '', className: 'dshApprovalsOptions' }, h(RemoteSettings, { key: section, section, t, close: onClose, focusShell }))))
    }

    function desktopSettingsCapability(name) {
      const owner = [window.dshDesktopEnterprise, window.dshDesktop].find(bridge => typeof bridge?.[name] === 'function')
      return owner ? (...args) => owner[name](...args) : undefined
    }

    function bindDesktopSettingsEvents() {
      const bridge = window.dshDesktopEnterprise
      const close = bridge?.onSettingsClose?.(() => {
        window.dispatchEvent(new CustomEvent('dsh-desktop:close-settings'))
      })
      const sections = ['desktop-usage', 'ai-access', 'my-tasks', 'my-requests', 'notifications']
      const focus = bridge?.onSettingsFocus?.(value => {
        if (!value || !sections.includes(value.section) || !['previous', 'next'].includes(value.direction)) return
        window.dispatchEvent(new CustomEvent('dsh-desktop:settings-focus', { detail: { section: value.section, direction: value.direction } }))
      })
      return () => { close?.(); focus?.() }
    }

    /**
     * F009: the main process asks the Harness to install a local trial package (E1) or to
     * replace a development package with the enterprise version once it is online (F1).
     * Bound for the life of the page, not of the account section: the trial ticket arrives
     * whether or not the settings page is open.
     */
    function bindWorkbenchDesktopEvents() {
      const bridge = window.dshDesktopEnterprise
      const post = (path, body, failure) => fetch(path, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
        .then(response => { if (!response.ok) return response.text().then(text => { console.warn(failure, response.status, text) }) })
        .catch(error => console.warn(failure, error))
      const trial = bridge?.onWorkbenchDevInstall?.(value => {
        if (!value || typeof value.ticket !== 'string' || !value.ticket) return
        void post('/api/enterprise.workbenches/dev-install', { ticket: value.ticket }, '[enterprise] local trial install request failed')
      })
      const online = bridge?.onWorkbenchPublishOnline?.(value => {
        if (!value || typeof value.path !== 'string' || !value.path) return
        void post('/api/enterprise.workbenches/dev-replace', { path: value.path, packageName: value.packageName }, '[enterprise] enterprise version replacement request failed')
      })
      return () => { trial?.(); online?.() }
    }

    function About({ t }) {
      const settingsInfo = desktopSettingsCapability('settingsInfo')
      const settingsAction = desktopSettingsCapability('settingsAction')
      const [info, setInfo] = useState()
      const alive = useRef(true)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)
      useEffect(() => {
        let disposed = false
        alive.current = true
        if (settingsInfo) void Promise.resolve().then(() => settingsInfo()).then(value => { if (!disposed) setInfo(value) }).catch(() => { if (!disposed) setError('infoError') })
        return () => { disposed = true; alive.current = false }
      }, [])
      const run = async action => {
        setBusy(true); setError('')
        try { await settingsAction(action) }
        catch { if (alive.current) setError('actionError') }
        finally { if (alive.current) setBusy(false) }
      }
      return h('section', { className: 'dshSettingsSection' },
        h('h2', null, t('about')),
        settingsInfo && h('dl', { className: 'dshSettingsVersions' }, ...[['desktopVersion', info?.desktopVersion], ['harnessVersion', info?.harnessVersion]].flatMap(([key, value]) => [h('dt', { key: `${key}:label` }, t(key)), h('dd', { key }, value || '—')])),
        settingsAction && h('div', { className: 'dshSettingsButtons' },
          ...[['check-for-updates', 'update'], ['show-harness-log', 'logs'], ['safe-mode', 'recovery']].map(([action, label]) => h('button', { key: action, type: 'button', disabled: busy, onClick: () => run(action) }, t(label)))),
        error && h('p', { role: 'alert' }, t(error)))
    }

    // The host only accepts these reasons; 'window-focus' and 'profile-update' stay native.
    const PROFILE_REFRESH_REASONS = ['account', 'foreground', 'image']
    // Web has no EnterpriseProfileState throttle. Keep the same 60s account floor here.
    const ACCOUNT_REFRESH_MS = 60_000

    async function accountRequest(operation, signal) {
      const reason = PROFILE_REFRESH_REASONS.includes(operation) ? operation : undefined
      const path = operation === 'logout'
        ? '/api/enterprise.logout'
        : reason ? '/api/enterprise.profile.refresh' : '/api/enterprise.state'
      const body = operation === 'logout' ? '{}' : reason ? JSON.stringify({ reason }) : undefined
      const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', signal, ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body }) })
      const result = await response.json()
      if (!response.ok || !result || typeof result !== 'object' || typeof result.connected !== 'boolean' || result.ok === false || (operation === 'logout' && result.connected)) throw new Error('Enterprise account request failed')
      return result
    }

    function useAccountIdentity() {
      const [account, setAccount] = useState()
      const [error, setError] = useState(false)
      const [busy, setBusy] = useState(false)
      const [imageAttempt, setImageAttempt] = useState(0)
      const lifetime = useRef({ alive: true, revision: 0, request: undefined, failure: null })
      const refresh = useCallback(async (reason) => {
        const current = lifetime.current
        // Signed avatar URLs change on every profile read. An image failure must not
        // remount immediately, or a new signature retries the broken image in a loop.
        if (reason === 'account' && current.accountRefreshAt !== undefined && Date.now() - current.accountRefreshAt < ACCOUNT_REFRESH_MS) return
        current.request?.abort()
        const request = new AbortController(), revision = ++current.revision
        current.request = request
        try {
          const next = await accountRequest(reason ?? 'state', request.signal)
          if (!current.alive || revision !== current.revision) return
          const identity = `${next.connectionKey || next.base || ''}:${next.user?.id || ''}:${next.connected}`
          const fresh = current.identity !== identity || current.avatar !== next.user?.avatar
          const retryImage = reason === 'account' || reason === 'foreground'
          if (next.connected === true) {
            current.identity = identity
            current.avatar = next.user?.avatar
            if (reason === 'account') current.accountRefreshAt = Date.now()
            if (retryImage && (fresh || current.failure)) { current.failure = null; setImageAttempt(value => value + 1) }
          } else {
            current.identity = undefined
            current.avatar = undefined
            current.failure = null
            current.accountRefreshAt = undefined
            if (fresh) setImageAttempt(value => value + 1)
          }
          setAccount(next); setError(false)
          if (retryImage && fresh) window.dispatchEvent(new CustomEvent(ACCOUNT_CHANGED_EVENT, { detail: { source: current, retryImage: true, connectionKey: next.connectionKey } }))
        } catch (cause) {
          if (!current.alive || revision !== current.revision || request.signal.aborted) return
          // Profile freshness is best effort; the caller decides whether to fall back to a local read.
          if (reason) throw cause
          setError(true)
        }
      }, [])
      useEffect(() => {
        const current = lifetime.current
        current.alive = true
        const changed = event => { if (event.detail?.source !== current) void refresh() }
        let epochConnected
        let accountRevision
        let wasConnected
        const unsubscribe = window.dshEnterpriseChat?.subscribe(next => {
          // Logout and the next login can repeat the same epoch, connected flag and
          // revision, so a repeated snapshot still has to repair a launcher left signed out.
          const key = `${next.epoch}:${next.connected}`
          const revision = Number.isFinite(next.accountRevision) ? next.accountRevision : undefined
          const same = key === epochConnected && (revision === undefined || revision === accountRevision)
          // Signing in again keeps the page mounted: the login gate only detaches its overlay.
          // Account-scoped surfaces reload on the account event alone, so this login must send
          // it even when the identity repeats. The first connected snapshot is a startup read,
          // not a change, and focus or phase notifications are neither.
          const reconnected = next.connected === true && wasConnected === false
          wasConnected = next.connected === true
          epochConnected = key
          if (revision !== undefined) accountRevision = revision
          // Show signed out before the read. A failed read must not keep the previous name.
          // A connected login still waiting for that read must not keep the signed-out label.
          if (!next.connected) {
            lifetime.current.identity = undefined
            setAccount({ connected: false })
          } else if (!lifetime.current.identity) {
            setError(false)
            setAccount(undefined)
          }
          if (reconnected) window.dispatchEvent(new CustomEvent(ACCOUNT_CHANGED_EVENT, { detail: { source: current, connectionKey: next.projectScope } }))
          if (same && (!next.connected || lifetime.current.identity)) return
          void refresh()
        })
        window.addEventListener(ACCOUNT_CHANGED_EVENT, changed)
        refresh('account').catch(() => {
          // Display metadata is optional; a local read keeps the account usable offline.
          if (current.alive) void refresh()
        })
        return () => {
          current.alive = false; current.revision++; current.request?.abort(); current.action?.abort()
          unsubscribe?.(); window.removeEventListener(ACCOUNT_CHANGED_EVENT, changed)
        }
      }, [refresh])
      const logout = async () => {
        const current = lifetime.current
        current.request?.abort(); current.revision++
        const request = new AbortController()
        current.action = request
        setBusy(true)
        try {
          const next = await accountRequest('logout', request.signal)
          if (current.alive) {
            current.identity = undefined
            current.avatar = undefined
            current.failure = null
            current.accountRefreshAt = undefined
            setAccount(next); setError(false)
            window.dispatchEvent(new CustomEvent(ACCOUNT_CHANGED_EVENT, { detail: { source: current } }))
          }
        } finally { if (current.alive) setBusy(false) }
      }
      const imageFailed = src => {
        const current = lifetime.current
        if (current.failure?.src === src && Date.now() - current.failure.at < 60_000) return
        current.failure = { src, at: Date.now() }
        // Keep the letter. account/foreground applies whatever URL this read stored.
        void refresh('image').catch(() => {})
      }
      return { account, error, busy, refresh, logout, imageFailed, imageAttempt }
    }

    function ApprovalsDialog({ open, onClose, t }) {
      useEffect(() => {
        window.dispatchEvent(new CustomEvent('dsh-desktop:approvals-visibility', { detail: { open } }))
        return () => window.dispatchEvent(new CustomEvent('dsh-desktop:approvals-visibility', { detail: { open: false } }))
      }, [open])
      return h(Modal, { open, onClose, title: t('approvals'), headless: true, className: 'dshApprovalsDialog' },
        open && h(ApprovalsPanel, { onClose, t }))
    }

    function AccountAvatar({ signedIn, nickname, src, attempt, onImageError }) {
      const [failed, setFailed] = useState(false)
      useEffect(() => setFailed(false), [attempt])
      const showImage = Boolean(src) && !failed
      const initial = (Array.from(nickname?.trim() ?? '')[0] ?? '?').toUpperCase()
      return h('span', { className: 'dshAccountAvatar', 'data-avatar-variant': showImage ? 'image' : signedIn ? 'initial' : 'signed-out', 'aria-hidden': 'true' }, showImage
        ? h('img', { key: `${src}:${attempt}`, src, alt: '', referrerPolicy: 'no-referrer', style: { width: '100%', height: '100%', objectFit: 'cover', borderRadius: 'inherit' }, onError: () => { setFailed(true); onImageError(src) } })
        : signedIn ? initial : h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5 }, h('circle', { cx: 12, cy: 8, r: 4 }), h('path', { d: 'M4 22v-2a8 8 0 0 1 16 0v2' })))
    }

    function AccountMenuIcon({ kind }) {
      const frame = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, 'aria-hidden': 'true' }
      return h('svg', frame, h('path', { d: kind === 'login' ? 'M15 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 8l4 4-4 4M3 12h11' : 'M9 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M13 7l5 5-5 5M8 12h13' }))
    }

    function AccountBadge({ count }) {
      return h('span', { className: 'dshAccountBadge' }, count > 99 ? '99+' : String(count))
    }

    function useApprovalsPending() {
      const [pending, setPending] = useState(0)
      useEffect(() => {
        const bridge = window.dshEnterpriseChat
        if (!bridge) return undefined
        let disposed = false
        const read = next => {
          if (disposed) return
          const value = next?.connected ? next.navigation?.approvals?.pending : 0
          setPending(Number.isInteger(value) && value > 0 ? value : 0)
        }
        const unsubscribe = bridge.subscribe(read)
        void bridge.state().then(read).catch(() => {})
        return () => { disposed = true; unsubscribe() }
      }, [])
      return pending
    }

    // Navigation and account data are owned by separate slots. Share only the
    // active scope and download presentation, never credentials or pairing data.
    const mobileListeners = new Set()
    let mobileView = {}
    function updateMobileView(patch) {
      if (Object.keys(patch).every(key => mobileView[key] === patch[key])) return
      mobileView = { ...mobileView, ...patch }
      for (const notify of mobileListeners) notify()
    }
    function subscribeMobileView(notify) {
      mobileListeners.add(notify)
      return () => mobileListeners.delete(notify)
    }
    const mobileSnapshot = () => mobileView
    function observeMobileHome(navigation) {
      if (!navigation?.subscribe || !navigation.snapshot) return
      const refresh = () => {
        const state = navigation.snapshot()
        const home = state.connected && state.mode === 'work' && state.workLanding && state.nativeWork
          && !state.panelOpen && !state.restoring && !state.awaitingRoute
        updateMobileView({ home: home ? state.projectScope : undefined })
      }
      const unsubscribe = navigation.subscribe(refresh)
      refresh()
      return () => { unsubscribe(); updateMobileView({ home: undefined }) }
    }

    function MobileIcon({ size = 18 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, 'aria-hidden': true },
        h('rect', { x: 5, y: 2, width: 14, height: 20, rx: 3 }), h('path', { d: 'M10 18.5h4', strokeLinecap: 'round' }))
    }

    const dismissedMobileCards = new Set()
    function MobileGuide({ wide, t }) {
      const view = useSyncExternalStore(subscribeMobileView, mobileSnapshot)
      if (!wide || !view.scope) return null
      // The settings slot can arrive after the launcher. Keep the native entry
      // until its replacement actually mounts, also on older plugin hosts.
      return h(React.Fragment, null,
        view.settingsReady && h('span', { hidden: true, 'data-dsh-mobile-settings-ready': '' }),
        view.home === view.scope && view.app?.used === false && h(MobileCard, { key: view.scope, view, t }))
    }

    function MobileCard({ view, t }) {
      const key = 'dshDesktopEnterprise.mobile.dismissed.v1.' + view.scope
      const [hidden, setHidden] = useState(() => {
        if (dismissedMobileCards.has(key)) return true
        try { return window.localStorage.getItem(key) === '1' } catch { return false }
      })
      const [hint, setHint] = useState(null)
      useEffect(() => {
        if (!hint) return
        if (view.menuOpen || view.settingsOpen) { setHint(null); return }
        const timer = window.setTimeout(() => setHint(null), 3000)
        return () => window.clearTimeout(timer)
      }, [hint, view.menuOpen, view.settingsOpen])
      function dismiss() {
        dismissedMobileCards.add(key)
        setHidden(true)
        try {
          window.localStorage.setItem(key, '1')
          setHint('saved')
        } catch { setHint('temporary') }
        view.trigger.current?.focus({ preventScroll: true })
      }
      if (hidden) return hint && !view.menuOpen && !view.settingsOpen && h('div', { className: 'dshMobileAnchor' },
        h('div', { role: 'status', className: 'dshMobileHint', 'data-dsh-mobile-hint': '' },
          t('mobileHint'), hint === 'temporary' && h('div', null, t('mobileTemporary'))))
      return h('div', { className: 'dshMobileCard', 'data-dsh-mobile-guide': '' },
        h('button', { type: 'button', className: 'dshMobileLaunch', 'data-dsh-mobile-download': '', onClick: () => view.openDownload(view.scope) },
          h('span', null, h('strong', null, t('mobileTitle')), h('small', null, t('mobileBenefit')), h('b', null, t('mobileScan'), ' ›')),
          h('img', { src: view.app.qr, alt: '', draggable: false })),
        h('button', { type: 'button', className: 'dshMobileDismiss', 'data-dsh-mobile-dismiss': '', 'aria-label': t('mobileDismiss'), onClick: dismiss },
          h(IconCloseOutlineRegular, { size: 14 })))
    }

    function MobileDownload({ app, t }) {
      return h('div', { className: 'dshMobileDownload' },
        h('img', { src: app.qr, alt: t('mobileScan'), 'data-dsh-mobile-qr': '', draggable: false }),
        h('strong', null, t('mobileCamera')),
        h('p', null, t('mobileLogin')), h('p', null, t('mobileOnline')))
    }

    function MobileDownloadDialog({ app, onClose, t }) {
      useEffect(() => {
        const publish = open => window.dispatchEvent(new CustomEvent('dsh-desktop:account-dialog-visibility', { detail: { open } }))
        publish(true)
        return () => publish(false)
      }, [])
      return h(Modal, { open: true, onClose, title: t('mobileTitle'), closeLabel: t('close'), className: 'dshAccountDialog' },
        h(MobileDownload, { app, t }))
    }

    function MobileAccess({ t }) {
      const { scope, app } = useSyncExternalStore(subscribeMobileView, mobileSnapshot)
      return h(MobileAccessPanel, { key: scope, app, t })
    }

    function MobileAccessPanel({ app, t }) {
      const [download, setDownload] = useState(false)
      const [connected, setConnected] = useState(false)
      const [pairing, setPairing] = useState('idle')
      const back = useRef(null), entry = useRef(null), alive = useRef(false)
      useEffect(() => {
        alive.current = true
        let active = true, received = false
        const bridge = window.dshDesktop
        const unsubscribe = bridge.onMobileStatus?.(status => {
          received = true
          if (active) setConnected(status.connected === true)
        })
        void bridge.getMobileStatus?.().then(status => {
          if (active && !received) setConnected(status.connected === true)
        }).catch(() => {})
        return () => { active = false; alive.current = false; unsubscribe?.() }
      }, [])
      useEffect(() => {
        if (download) back.current?.focus()
      }, [download])
      async function pair() {
        setPairing('opening')
        try {
          await window.dshDesktop.openMobilePairing()
          if (alive.current) setPairing('idle')
        } catch { if (alive.current) setPairing('error') }
      }
      if (download && app) return h('section', { className: 'dshSettingsSection dshMobileAccess' },
        h('button', { ref: back, type: 'button', className: 'dshMobileBack', onClick: () => {
          setDownload(false)
          window.requestAnimationFrame(() => entry.current?.focus())
        } }, '‹ ', t('mobileAccess')),
        h('h2', null, t('mobileTitle')), h(MobileDownload, { app, t }))
      return h('section', { className: 'dshSettingsSection dshMobileAccess', 'data-dsh-mobile-access': '' },
        h('h2', null, t('mobileAccess')),
        app && h('div', { className: 'dshMobileIntro' }, h(MobileIcon, { size: 28 }),
          h('div', null, h('strong', null, t('mobileTitle')), h('p', null, t('mobileIntro')))),
        app && h('button', { ref: entry, type: 'button', className: 'dshMobileRow', 'data-dsh-mobile-redownload': '', onClick: () => setDownload(true) },
          h('span', null, t('mobileGet'), h('small', null, t('mobileCamera'))), h('span', { 'aria-hidden': true }, '›')),
        h('button', { type: 'button', className: 'dshMobileRow', 'data-dsh-mobile-pair': '', disabled: pairing === 'opening', onClick: pair },
          h('span', null, t('mobileOther'), h('small', null, t(connected ? 'mobileConnected' : 'mobileBrowser'))), h('span', { 'aria-hidden': true }, '›')),
        pairing === 'error' && h('p', { role: 'alert' }, t('actionError')))
    }

    function LogoutDialog({ open, busy, failed, onCancel, onConfirm, t }) {
      useEffect(() => {
        if (!open) return undefined
        const publish = value => window.dispatchEvent(new CustomEvent('dsh-desktop:account-dialog-visibility', { detail: { open: value } }))
        publish(true)
        return () => publish(false)
      }, [open])
      return h(Modal, {
        open, title: t('logout'), closeLabel: t('close'), description: t('logoutBody'), className: 'dshAccountDialog',
        onClose: () => { if (!busy) onCancel() },
        footer: h('div', { className: 'dshAccountDialogActions' },
          h('button', { type: 'button', 'data-modal-autofocus': '', disabled: busy, onClick: onCancel }, t('cancel')),
          h('button', { type: 'button', className: 'dshAccountDialogDanger', 'data-dsh-logout-confirm': '', disabled: busy, onClick: onConfirm }, t(busy ? 'loggingOut' : 'logout')))
      }, failed && h('p', { className: 'dshAccountDialogError', role: 'alert' }, t('logoutFailed')))
    }

    function AccountLauncher({ wide, settingsOpen, openSettings, openSettingsSection, settingsShortcut, t }) {
      const identity = useAccountIdentity()
      const pending = useApprovalsPending()
      const [menuOpen, setMenuOpen] = useState(false)
      const [approvalsOpen, setApprovalsOpen] = useState(false)
      const [logoutOpen, setLogoutOpen] = useState(false)
      const [logoutFailed, setLogoutFailed] = useState(false)
      const alive = useRef(true)
      const trigger = useRef(null)
      const [downloadKey, setDownloadKey] = useState(null)
      const mobileScope = mobileEnabled() && !identity.error && identity.account?.connected && identity.account.mobileApp?.qr
        ? identity.account.connectionKey : undefined
      const mobileApp = mobileScope ? identity.account.mobileApp : undefined
      useEffect(() => {
        updateMobileView({ scope: mobileScope, app: mobileApp, menuOpen, settingsOpen, trigger, openDownload: setDownloadKey })
        if (downloadKey && (downloadKey !== mobileScope || settingsOpen || mobileApp?.used !== false)) setDownloadKey(null)
      }, [mobileScope, mobileApp, menuOpen, settingsOpen, downloadKey])
      useEffect(() => () => {
        if (mobileView.trigger === trigger) updateMobileView({ scope: undefined, app: undefined, trigger: undefined, openDownload: undefined })
      }, [])
      const closeApprovals = useCallback(() => { setApprovalsOpen(false); trigger.current?.focus() }, [])
      const closeLogout = useCallback(() => { setLogoutOpen(false); setLogoutFailed(false); trigger.current?.focus() }, [])
      useEffect(() => {
        alive.current = true
        return () => { alive.current = false }
      }, [])
      const openSection = useCallback(id => {
        if (!['enterprise-account', 'desktop-ai-access', 'desktop-about', 'plugins'].includes(id)) return
        setMenuOpen(false); setApprovalsOpen(false)
        if (typeof openSettingsSection === 'function') openSettingsSection(id)
        else openSettings()
      }, [openSettingsSection, openSettings])
      useEffect(() => {
        const open = event => { openSection(event.detail?.id) }
        window.addEventListener(OPEN_SETTINGS_SECTION_EVENT, open)
        const unsubscribe = window.dshDesktopEnterprise?.onLoginLink?.(() => openSection(ENTERPRISE_SECTION_ID))
        return () => { window.removeEventListener(OPEN_SETTINGS_SECTION_EVENT, open); unsubscribe?.() }
      }, [openSection])
      useEffect(() => {
        const publish = open => window.dispatchEvent(new CustomEvent('dsh-desktop:settings-visibility', { detail: { open } }))
        publish(settingsOpen === true)
        return () => publish(false)
      }, [settingsOpen])
      useEffect(() => { if (settingsOpen) { setMenuOpen(false); setApprovalsOpen(false); setLogoutOpen(false); setLogoutFailed(false) } }, [settingsOpen])
      useEffect(() => {
        if (identity.account?.connected === false) { setApprovalsOpen(false); setLogoutOpen(false) }
      }, [identity.account?.connected])
      const name = [identity.account?.user?.display_name, identity.account?.user?.username, identity.account?.user?.id].find(value => typeof value === 'string' && value.trim())
      const label = name || t(identity.account?.connected === false ? 'signedOut' : identity.error ? 'identityError' : 'identityLoading')
      const connected = identity.account?.connected === true
      const quota = identity.account?.usage
      const credits = !identity.error && quota && quota.source !== 'unavailable' && quota.quota_state !== 'unavailable'
        && Number.isFinite(quota.limit) && Number.isFinite(quota.used)
        ? new Intl.NumberFormat(t('numberLocale'), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Math.max(0, quota.limit - quota.used) / 1_000_000)
        : null
      const busy = identity.busy
      useEffect(() => {
        if (!menuOpen || busy) return undefined
        const close = () => setMenuOpen(false)
        window.addEventListener('blur', close)
        return () => window.removeEventListener('blur', close)
      }, [menuOpen, busy])
      const openAccountSettings = () => openSection(ENTERPRISE_SECTION_ID)
      const confirmLogout = async () => {
        if (busy) return
        setLogoutFailed(false)
        try {
          await identity.logout()
          if (alive.current) { setLogoutOpen(false); setApprovalsOpen(false); trigger.current?.focus() }
        } catch { if (alive.current) setLogoutFailed(true) }
      }
      const badge = pending > 0 ? h(AccountBadge, { count: pending }) : null
      const triggerLabel = `${t('accountMenu')}: ${label}${pending > 0 ? ` · ${t('approvalsPending')} ${pending}` : ''}`
      const avatarProps = {
        signedIn: connected,
        nickname: identity.account?.user?.username,
        src: connected ? identity.account?.user?.avatar : null,
        attempt: identity.imageAttempt,
        onImageError: identity.imageFailed
      }
      return h('div', { className: 'dshAccountLauncher', 'data-dsh-account-launcher': '' },
        h(Menu, { open: menuOpen, onClose: () => { if (!busy) setMenuOpen(false) }, side: 'top', align: 'start', portal: true, autoFocus: true, className: 'dshAccountMenuAnchor', listClassName: `dshAccountMenu${wide ? ' dshAccountMenuWide' : ''}`,
          anchor: h('button', { ref: trigger, type: 'button', className: `dshAccountTrigger${wide ? '' : ' dshAccountTriggerRail'}`, 'aria-label': triggerLabel, title: wide ? undefined : label, 'aria-haspopup': 'menu', 'aria-expanded': menuOpen, disabled: settingsOpen || busy, onClick: () => {
            setMenuOpen(previous => !previous)
            if (!menuOpen) void identity.refresh('account').catch(() => { /* Preserve the displayed account if refreshing fails. */ })
          } },
            h('span', { className: 'dshAccountAvatarWrap' }, h(AccountAvatar, avatarProps), badge),
            wide && h('span', { className: 'dshAccountTriggerCopy' }, h('span', null, label)), wide && h(IconChevronDownOutlineRegular)) },
          h('div', { className: 'dshAccountMenuIdentity' }, h(AccountAvatar, avatarProps), h('div', null, h('strong', null, label), h('small', null, t(connected ? 'enterpriseAccount' : 'signInHint'))),
            connected && h('div', { className: 'dshAccountMenuCredits', role: 'status' }, h('strong', null, credits ?? '—'), h('small', null, t(credits === null ? 'creditsUnavailable' : 'creditsRemaining')))),
          h(MenuItemButton, { icon: h(IconSettingsOutlineRegular), shortcut: settingsShortcut, disabled: busy, onSelect: () => { setMenuOpen(false); openSettings() } }, t('settings')),
          mobileApp?.used === false && h(MenuItemButton, { icon: h(MobileIcon), disabled: busy, onSelect: () => {
            setMenuOpen(false)
            setDownloadKey(mobileScope)
          } }, h('span', { className: 'dshAccountMenuRow' }, t('mobile'), h('small', { 'data-dsh-mobile-menu': '' }, t('mobileScan')))),
          Boolean(window.dshEnterpriseChat) && h(MenuItemButton, { icon: h(IconChecklistOutlineRegular), disabled: busy || !connected, onSelect: () => { setMenuOpen(false); setApprovalsOpen(true) } },
            h('span', { className: 'dshAccountMenuRow' }, t('approvals'), badge)),
          connected
            ? h(MenuItemButton, { icon: h(AccountMenuIcon, { kind: 'logout' }), separatorBefore: true, danger: true, disabled: busy, onSelect: () => { setMenuOpen(false); setLogoutFailed(false); setLogoutOpen(true) } }, t('logout'))
            : h(MenuItemButton, { icon: h(AccountMenuIcon, { kind: 'login' }), separatorBefore: true, disabled: busy, onSelect: openAccountSettings }, t('login')),
          identity.error && h('p', { className: 'dshAccountMenuError', role: 'alert' }, t('identityError')),
          identity.error && h(MenuItemButton, { disabled: busy, onSelect: () => { void identity.refresh() } }, t('again'))),
        Boolean(window.dshEnterpriseChat) && h(ApprovalsDialog, { open: approvalsOpen, onClose: closeApprovals, t }),
        downloadKey && downloadKey === mobileScope && mobileApp?.used === false && !settingsOpen &&
          h(MobileDownloadDialog, { app: mobileApp, t, onClose: () => setDownloadKey(null) }),
        h(LogoutDialog, { open: logoutOpen, busy, failed: logoutFailed, onCancel: closeLogout, onConfirm: () => { void confirmLogout() }, t }))
    }

    const mobileEnabled = () => Boolean(window.dshDesktopEnterprise) && typeof window.dshDesktop?.openMobilePairing === 'function'
    const DESKTOP_SETTINGS_CSS = `
      .dshMobileCard,.dshMobileIntro{border:1px solid var(--dsw-alias-border-l2);background:linear-gradient(115deg,color-mix(in srgb,var(--dsw-alias-state-business-primary) 7%,var(--dsw-alias-bg-layer-2)),var(--dsw-alias-bg-layer-2));border-radius:14px}
      .dshMobileCard{position:relative;width:100%;margin:0 0 6px;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
      .dshMobileCard button,.dshMobileAccess button{border:0;background:transparent;cursor:pointer;font:inherit;color:inherit;border-radius:inherit}
      .dshMobileCard button:hover,.dshMobileAccess button:hover{background:var(--dsw-alias-interactive-bg-hover)}
      .dshMobileCard button:focus-visible,.dshMobileAccess button:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
      .dshMobileCard .dshMobileLaunch{display:flex;justify-content:space-between;align-items:center;gap:4px;width:100%;padding:13px 20px 12px 10px;text-align:start;font-size:13px;line-height:1.5}
      .dshMobileLaunch img{width:36%;max-width:82px;aspect-ratio:1;border-radius:6px}
      .dshMobileLaunch small,.dshMobileRow small,.dshMobileIntro p,.dshMobileDownload p{display:block;margin:4px 0 0;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.55;font-weight:400}
      .dshMobileLaunch small{font-size:11px}.dshMobileLaunch b{display:block;margin-top:7px;font-weight:500;color:var(--dsw-alias-state-business-primary)}
      .dshMobileCard .dshMobileDismiss{position:absolute;top:0;right:0;width:24px;height:24px;display:grid;place-items:center;padding:0;color:var(--dsw-alias-label-secondary)}
      .dshMobileAnchor{position:relative;width:100%;height:0;pointer-events:none;z-index:2}
      .dshMobileHint{position:absolute;bottom:4px;left:0;padding:9px 10px;border-radius:10px;color:var(--dsw-alias-bg-layer-2);background:var(--dsw-alias-label-primary);font-size:12px;line-height:1.5}
      .dshMobileHint:after{content:'';position:absolute;bottom:-5px;left:18px;transform:rotate(45deg);width:10px;height:10px;background:inherit}
      .dshMobileDownload{text-align:center;padding:4px 0 16px}.dshMobileDownload img{display:block;width:min(224px,100%);aspect-ratio:1;margin:0 auto 16px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2)}
      .dshMobileDownload strong{display:block;margin-bottom:10px;font-size:16px}
      .dshMobileIntro{display:flex;align-items:center;gap:14px;padding:18px;margin-bottom:16px}.dshMobileIntro svg{flex:none;color:var(--dsw-alias-state-business-primary)}
      .dshMobileAccess .dshMobileRow{display:flex;justify-content:space-between;gap:14px;align-items:center;text-align:start;width:100%;padding:14px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;margin-bottom:10px;font-size:14px}
      .dshMobileAccess .dshMobileRow:disabled{opacity:.6;cursor:wait}.dshMobileAccess .dshMobileBack{margin:0 0 14px;padding:5px 8px;border-radius:6px;font-size:14px}
      .dshAccountMenuRow [data-dsh-mobile-menu]{color:var(--dsw-alias-label-secondary);font-size:12px}
      body:has([data-dsh-mobile-settings-ready]) [data-dsh-desktop-utilities] [data-dsh-mobile-entry]:not(:has([data-connected])){display:none}
      .dshUsage{min-width:0}.dshUsageStorage{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;font-size:14px}.dshUsageStorage>span:last-child,.dshUsage .dshSettingsHint{color:var(--dsw-alias-label-secondary)}.dshUsageProgress{width:100%;height:6px;margin-top:10px;accent-color:var(--dsw-alias-state-business-primary)}
      .dshUsageModel{margin-top:28px}.dshUsageHeader{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:20px}.dshUsageHeader h3{margin:0;font-size:16px;font-weight:600}.dshUsageCalendarScroll{overflow-x:auto;padding-bottom:4px}.dshUsageMonths{display:grid;min-width:440px;gap:3px;margin-bottom:8px;color:var(--dsw-alias-label-secondary);font-size:12px}.dshUsageMonths span{white-space:nowrap;min-width:0;overflow:hidden;text-overflow:clip}.dshUsageMonths span:last-child{text-align:right}.dshUsageGrid{display:grid;grid-template-rows:repeat(7,1fr);min-width:440px;gap:3px}.dshUsageDay{aspect-ratio:1;border-radius:2px;background:var(--dsw-alias-interactive-bg-hover)}.dshUsageDay[data-level='1']{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 25%,var(--dsw-alias-interactive-bg-hover))}.dshUsageDay[data-level='2']{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 45%,var(--dsw-alias-interactive-bg-hover))}.dshUsageDay[data-level='3']{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 70%,var(--dsw-alias-interactive-bg-hover))}.dshUsageDay[data-level='4']{background:var(--dsw-alias-state-business-primary)}.dshUsageDay[data-level='unknown']{outline:1px dashed var(--dsw-alias-border-l2);outline-offset:-1px;background:transparent}.dshUsageTotals{margin:26px 0 12px}.dshUsageTotals dt{font-size:14px;color:var(--dsw-alias-label-secondary)}.dshUsageTotals dd{margin:8px 0 0;font-size:24px;font-weight:600;font-variant-numeric:tabular-nums}.dshUsage .dshSettingsHint{font-size:12px;line-height:1.6}
      .dshUsageOverview{display:flex;margin:0;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:14px 0;gap:0}.dshUsageOverview>div{flex:1;min-width:0;text-align:center;padding:0 10px;display:flex;flex-direction:column-reverse;gap:6px}.dshUsageOverview>div+div{border-left:1px solid var(--dsw-alias-border-l2)}.dshUsageOverview dt{font-size:12px;color:var(--dsw-alias-label-secondary)}.dshUsageOverview dd{margin:0;font-size:18px;font-weight:500;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.dshUsagePeriod{margin:10px 0 0}.dshUsageCalendarScroll{display:flex;flex-direction:column}.dshUsageMonths{order:1;margin:8px 0 0}.dshUsageFooter{display:flex;align-items:center;justify-content:space-between;gap:8px 16px;flex-wrap:wrap;margin-top:10px}.dshUsageFooter>.dshSettingsHint{margin:0}.dshUsageLegend{display:flex;align-items:center;justify-content:flex-end;flex:none;margin-left:auto;gap:4px;font-size:11px;color:var(--dsw-alias-label-secondary)}.dshUsageLegend .dshUsageDay{width:9px;height:9px}.dshUsageStorage{margin-top:24px;padding-top:20px;border-top:1px solid var(--dsw-alias-border-l2)}
      .dshSettingsSection{color:var(--dsw-alias-label-primary)}.dshSettingsSection h2{font-size:18px;font-weight:600;margin:0 0 20px}.dshSettingsRemote{height:max(360px,calc(min(800px,100vh - 80px) - 220px));position:relative;min-width:0}
      .dshRemoteLoading{position:absolute;inset:0;display:grid;place-items:center;color:var(--dsh-enterprise-loading-color,var(--dsw-alias-state-business-primary));pointer-events:none}
      .dshRemoteLoading svg{transform-origin:center;mask-image:conic-gradient(from 90deg,transparent,currentColor);animation:dshRemoteSpin 1.1s linear infinite,dshRemoteBreathe .72s ease-in-out infinite}
      @keyframes dshRemoteSpin{to{transform:rotate(360deg)}}
      @keyframes dshRemoteBreathe{0%,100%{opacity:.74}50%{opacity:1}}
      @media(prefers-reduced-motion:reduce){.dshRemoteLoading svg{animation:none}}
      .dshSettingsStatus{padding:24px 0;font-size:14px}.dshSettingsTabs{display:flex;gap:8px;border-bottom:1px solid var(--dsw-alias-border-l2);padding-bottom:12px;margin-bottom:8px}
      .dshSettingsSection button:not([role=tab], .dshEnterpriseDefaultModelSelector),.dshSettingsStatus button{font:inherit;color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);border-radius:var(--dsw-radius-md);padding:7px 12px;cursor:pointer}
      .dshSettingsSection button:not([role=tab], .dshEnterpriseDefaultModelSelector):hover,.dshSettingsStatus button:hover{background:var(--dsw-alias-interactive-bg-hover)}.dshSettingsSection button:not([role=tab], .dshEnterpriseDefaultModelSelector)[aria-selected=true]{background:var(--dsw-alias-interactive-bg-hover);font-weight:600}.dshSettingsSection button:not([role=tab], .dshEnterpriseDefaultModelSelector):disabled{opacity:.5;cursor:default}
      .dshSettingsVersions{display:grid;grid-template-columns:1fr auto;gap:20px;padding:20px 0;border-bottom:1px solid var(--dsw-alias-border-l2);font-size:14px}.dshSettingsVersions dd{margin:0;color:var(--dsw-alias-label-secondary)}.dshSettingsButtons{display:flex;gap:12px;padding:20px 0;flex-wrap:wrap}
      /* flex:1 matches the official settings trigger. width:100% became the row flex base and wrapped the utility buttons. Wide utilities stay one row; the rail still stacks them. */
      .dshAccountLauncher{display:block;flex:1;width:auto;min-width:0}.dshAccountMenuAnchor{display:block;width:100%;min-width:0}[data-dsh-desktop-utilities][data-wide="true"]{flex:none;flex-wrap:nowrap}.dshAccountTrigger{anchor-name:--dsh-desktop-account-trigger;display:flex;align-items:center;gap:10px;width:100%;min-width:0;height:48px;box-sizing:border-box;padding:6px 10px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer}.dshAccountTrigger:hover,.dshAccountTrigger[aria-expanded=true]{background:var(--dsw-alias-interactive-bg-hover)}.dshAccountTrigger:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}.dshAccountTrigger:disabled{cursor:default}.dshAccountTriggerRail{width:36px;height:36px;padding:4px;margin:auto;justify-content:center}.dshAccountTrigger>svg{flex:none;color:var(--dsw-alias-label-tertiary)}
      .dshAccountAvatar{display:flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;border-radius:50%;overflow:hidden;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font-size:11px;font-weight:600}.dshAccountAvatar[data-avatar-variant='image']{background:none}.dshAccountAvatar[data-avatar-variant='initial']{--dsw-alias-user-avatar-fill:light-dark(rgb(202 205 212),rgb(95 95 96));--dsw-alias-user-avatar-ink:#fff;background:var(--dsw-alias-user-avatar-fill);color:var(--dsw-alias-user-avatar-ink);font-weight:500}.dshAccountAvatarWrap{position:relative;display:flex;flex:none}.dshAccountBadge{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;min-width:16px;height:16px;padding:0 4px;border-radius:8px;background:var(--dsw-alias-state-error-primary);color:#fff;font-size:10px;font-weight:600;line-height:1}.dshAccountAvatarWrap>.dshAccountBadge{position:absolute;top:-4px;right:-6px}.dshAccountMenuRow{display:flex;align-items:center;gap:8px;min-width:0}.dshAccountTriggerCopy{display:flex;flex-direction:column;gap:2px;flex:1;min-width:0;font-size:13px}.dshAccountTriggerCopy>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dshAccountTriggerCopy small,.dshAccountMenuIdentity small{color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:400}
      .dshAccountMenu{min-width:248px;max-width:min(320px,calc(100vw - 24px))}.dshAccountMenuWide{position-anchor:--dsh-desktop-account-trigger;box-sizing:border-box;width:anchor-size(width);min-width:0;max-width:none;left:anchor(left)!important}.dshAccountMenuIdentity{display:flex;align-items:center;gap:12px;padding:10px 10px 14px;margin-bottom:4px;border-bottom:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}.dshAccountMenuIdentity>div{display:flex;flex-direction:column;gap:4px;min-width:0}.dshAccountMenuIdentity strong{font-size:14px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dshAccountMenuError{font-size:12px;line-height:1.5;padding:4px 10px;color:var(--dsw-alias-label-secondary)}
      .dshAccountMenuIdentity>.dshAccountMenuCredits{flex:none;margin-left:auto;text-align:right;max-width:48%}.dshAccountMenuCredits strong{font-variant-numeric:tabular-nums}.dshAccountMenuIdentity>div:not(.dshAccountMenuCredits){flex:1;min-width:0}
      .dshAccountDialog{width:min(420px,100%)}.dshAccountDialogActions{display:flex;justify-content:flex-end;gap:8px}.dshAccountDialogActions button{font:inherit;color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);border-radius:var(--dsw-radius-md);padding:7px 14px;cursor:pointer}.dshAccountDialogActions button:hover{background:var(--dsw-alias-interactive-bg-hover)}.dshAccountDialogActions button:disabled{opacity:.5;cursor:default}.dshAccountDialogActions .dshAccountDialogDanger{border-color:transparent;background:var(--dsw-alias-state-error-primary);color:#fff}.dshAccountDialogActions .dshAccountDialogDanger:hover{background:var(--dsw-alias-state-error-primary);opacity:.9}.dshAccountDialogError{margin:0;font-size:13px;line-height:1.5;color:var(--dsw-alias-state-error-primary)}
      .dshApprovalsDialog[role="dialog"]{width:min(1080px,100%);height:min(800px,100%);max-height:100%;padding:0;gap:0}.dshApprovalsPanel{display:flex;flex:1;min-height:0;min-width:0}
      .dshApprovalsNav{box-sizing:border-box;display:flex;flex-direction:column;flex:none;gap:18px;width:188px;min-height:0;padding:22px 12px;overflow-y:auto}.dshApprovalsNavTitle{padding:0 12px;color:var(--dsw-alias-label-primary);font-size:16px;font-weight:500;line-height:24px}.dshApprovalsNavList{display:flex;flex-direction:column;gap:4px;overflow-y:auto}
      .dshApprovalsNavCell{box-sizing:border-box;display:flex;align-items:center;gap:8px;height:40px;padding:9px 16px 9px 12px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;font-weight:400;line-height:22px;text-align:left;cursor:pointer}.dshApprovalsNavCell:hover{background:var(--dsw-specific-sidebar-nav-item-hover)}.dshApprovalsNavCell[aria-current=true]{background:var(--dsw-specific-sidebar-nav-item-active)}.dshApprovalsNavIcon{flex:none}.dshApprovalsNavLabel{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .dshApprovalsContent{display:flex;flex-direction:column;flex:1;min-width:0}.dshApprovalsHeader{box-sizing:border-box;display:flex;flex:none;align-items:flex-start;justify-content:flex-end;gap:8px;height:54px;padding:20px 14px 8px 10px}.dshApprovalsClose{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer}.dshApprovalsClose:hover{background:var(--dsw-alias-interactive-bg-hover)}
      .dshApprovalsOptions{display:flex;flex-direction:column;flex:1;min-height:0;padding:0 24px 24px}.dshApprovalsOptions .dshSettingsRemote{flex:1;min-height:0;height:auto}
      @media(max-width:640px){.dshSettingsRemote{height:max(300px,calc(100vh - 280px))}.dshApprovalsNav{width:152px;gap:14px;padding:18px 8px}.dshApprovalsOptions{padding:0 16px 16px}}
    `

    const CLAIMED_ECHO_EMPTY = []
    // The chat user stack already caps itself at 70.2% of the content column
    // and sits on the right of a full-width row. A second 70.2% box around
    // that stack left the phone echo short of the same right edge.
    const CLAIMED_ECHO_CSS = `
      .dshClaimedEcho{display:flex;flex-direction:column;align-items:flex-end;gap:6px;width:100%}
      .dshClaimedEchoStack{box-sizing:border-box;width:100%;display:flex;flex-direction:column;align-items:flex-end}
      .dshClaimedEchoBubble{box-sizing:border-box;max-width:min(calc(var(--dsh-chat-content-width, 748px) * .702), 82%);background:var(--dsw-specific-bubble);border-radius:var(--dsw-radius-xl);padding:10px 16px;font-size:var(--dsh-content-font-size, 14px);line-height:calc(22px + var(--dsh-content-font-delta, 0px));color:var(--dsw-alias-label-primary);white-space:pre-wrap;word-break:break-word}
    `

    function claimedEchoApi() {
      try {
        const loaded = require('dsh-desktop-enterprise/claimed-echo')
        if (typeof loaded?.claimedUserMessages === 'function' && typeof loaded?.visibleClaimedMessages === 'function') return loaded
      } catch {}
      return { claimedUserMessages: claimedUserMessagesFallback, visibleClaimedMessages: visibleClaimedMessagesFallback }
    }

    function claimedUserMessagesFallback(priorPending, splice) {
      if (splice == null || typeof splice !== 'object') return []
      const removed = splice.removedCount ?? 0
      if (!(removed > 0) || splice.outcome === 'canceled') return []
      const pending = materializeClaimedPending(priorPending)
      const start = Number.isInteger(splice.start) ? splice.start : 0
      const messages = []
      for (const message of pending.slice(start, start + removed)) {
        if (message == null || message.source?.kind !== 'user') continue
        const text = claimedMessageText(message.content)
        if (text === '') continue
        messages.push(claimedEchoRow(message.id, message.source?.rpcId, text))
      }
      return messages
    }

    function materializeClaimedPending(pending) {
      if (pending == null || typeof pending !== 'object') return []
      const splices = []
      let current = pending
      while (current && current.kind === 'splice') {
        splices.push(current)
        current = current.previous
      }
      const messages = Array.isArray(current?.ids) ? [...current.ids] : []
      for (const splice of splices.reverse()) {
        const start = Number.isInteger(splice.start) ? splice.start : 0
        const removed = Number.isInteger(splice.removedCount) ? splice.removedCount : 0
        const inserted = Array.isArray(splice.inserted) ? splice.inserted : []
        messages.splice(start, removed, ...inserted)
      }
      return messages
    }

    function claimedMessageText(content) {
      if (typeof content === 'string') return content.trim()
      if (!Array.isArray(content)) return ''
      let text = ''
      for (const block of content) {
        if (typeof block === 'string') text += block
        else if (block != null && block.type === 'text' && typeof block.text === 'string') text += block.text
      }
      return text.trim()
    }

    function claimedEchoRow(id, rpcId, text) {
      const row = { text }
      const present = presentClaimedId(id)
      const requestId = presentClaimedId(rpcId)
      if (present !== undefined) row.id = present
      if (requestId !== undefined) row.rpcId = requestId
      return row
    }

    function presentClaimedId(value) {
      if (value == null || value === '') return undefined
      const id = String(value)
      return id === '' ? undefined : id
    }

    function visibleClaimedMessagesFallback(messages, entries, options) {
      if (!Array.isArray(messages)) return []
      const loggedIds = new Set()
      const loggedRpcIds = new Set()
      if (Array.isArray(entries)) {
        for (const entry of entries) {
          const event = entry?.event ?? entry
          if (event == null || event.type !== 'user/message' || event.data == null) continue
          const data = event.data
          const message = data.message != null && typeof data.message === 'object' ? data.message : data
          const source = message.source ?? data.source
          if (source?.kind !== 'user') continue
          const id = presentClaimedId(message.id ?? data.id)
          const rpcId = presentClaimedId(source.rpcId)
          if (id !== undefined) loggedIds.add(id)
          if (rpcId !== undefined) loggedRpcIds.add(rpcId)
        }
      }
      if (Array.isArray(options?.matches)) {
        for (const match of options.matches) {
          if (match == null || typeof match !== 'object') continue
          const id = presentClaimedId(match.id)
          const rpcId = presentClaimedId(match.rpcId)
          if (id !== undefined) loggedIds.add(id)
          if (rpcId !== undefined) loggedRpcIds.add(rpcId)
        }
      }
      const localRequestIds = new Set()
      const values = options?.localRequestIds
      if (values != null && typeof values !== 'string' && typeof values[Symbol.iterator] === 'function') {
        for (const id of values) {
          const requestId = presentClaimedId(id)
          if (requestId !== undefined) localRequestIds.add(requestId)
        }
      }
      return messages.filter((message) => {
        if (message == null || typeof message.text !== 'string' || message.text === '') return false
        const id = presentClaimedId(message.id)
        const rpcId = presentClaimedId(message.rpcId)
        if (id === undefined && rpcId === undefined) return false
        if (rpcId !== undefined && localRequestIds.has(rpcId)) return false
        if (id !== undefined && loggedIds.has(id)) return false
        if (rpcId !== undefined && loggedRpcIds.has(rpcId)) return false
        return true
      })
    }

    function installClaimedEcho(ctx) {
      if (typeof ctx.uiConversation?.events?.register !== 'function' || typeof ctx.slots?.inject !== 'function') return
      const echo = claimedEchoApi()
      const rememberedLocalRequests = new Set()
      const localRequestSnapshots = new WeakMap()
      const chatSources = new Map()
      const snapshotLocalRequestIds = (session) => {
        if (session == null) return CLAIMED_ECHO_EMPTY
        const submissions = session.getSnapshot?.()?.pendingSubmissions
        const ids = []
        if (Array.isArray(submissions)) {
          for (const item of submissions) {
            const id = item?.requestId
            // Queued sends are not drawn by the composer, so their echo is the only early bubble.
            if (item?.placement === 'queued' || typeof id !== 'string' || id === '') continue
            rememberedLocalRequests.add(id)
            ids.push(id)
          }
        }
        const key = ids.join('\n')
        const cached = localRequestSnapshots.get(session)
        if (cached?.key === key) return cached.ids
        const next = { key, ids }
        localRequestSnapshots.set(session, next)
        return ids
      }
      const chatSourceFor = (sessionId) => {
        if (typeof sessionId !== 'string') return undefined
        const cached = chatSources.get(sessionId)
        if (cached !== undefined) return cached
        if (typeof ctx.uiConversation?.binding !== 'function') return undefined
        try {
          const source = ctx.uiConversation.binding(sessionId).target('chat')
          chatSources.set(sessionId, source)
          return source
        } catch {
          return undefined
        }
      }
      const claimedEchoNodeMatches = (snapshot) => {
        const order = snapshot?.order
        const nodes = snapshot?.nodes
        if (!Array.isArray(order) || nodes == null || typeof nodes.get !== 'function') return CLAIMED_ECHO_EMPTY
        const matches = []
        for (const key of order) {
          const node = nodes.get(key)
          if (node == null || (node.kind !== 'user' && node.kind !== 'steering')) continue
          const data = node.data
          if (data == null || typeof data !== 'object') continue
          const id = data.messageId ?? data.id
          const rpcId = data.source?.rpcId
          if ((id == null || id === '') && (typeof rpcId !== 'string' || rpcId === '')) continue
          matches.push({ id, rpcId })
        }
        return matches
      }
      const ClaimedEchoView = function ClaimedEchoView({ node, claimedSessionId, renderFactorySlot }) {
        const binding = typeof claimedSessionId === 'string' && typeof ctx.sessions?.binding === 'function'
          ? ctx.sessions.binding(claimedSessionId)
          : undefined
        const source = binding?.eventSource
        const session = binding?.session
        const entries = useSyncExternalStore(
          (onStoreChange) => (typeof source?.subscribe === 'function' ? source.subscribe(onStoreChange) : () => {}),
          () => source?.getSnapshot?.().entries ?? CLAIMED_ECHO_EMPTY,
          () => source?.getSnapshot?.().entries ?? CLAIMED_ECHO_EMPTY
        )
        useSyncExternalStore(
          (onStoreChange) => (typeof session?.subscribe === 'function' ? session.subscribe(onStoreChange) : () => {}),
          () => snapshotLocalRequestIds(session),
          () => CLAIMED_ECHO_EMPTY
        )
        const chatSource = chatSourceFor(claimedSessionId)
        const chatSnapshot = useSyncExternalStore(
          (onStoreChange) => (typeof chatSource?.subscribe === 'function' ? chatSource.subscribe(onStoreChange) : () => {}),
          () => chatSource?.getSnapshot?.() ?? null,
          () => null
        )
        const visible = echo.visibleClaimedMessages(node?.data?.messages, entries, {
          localRequestIds: rememberedLocalRequests,
          matches: claimedEchoNodeMatches(chatSnapshot)
        })
        if (!Array.isArray(visible) || visible.length === 0) return null
        return h('div', { className: 'dshClaimedEcho' }, visible.map((message, index) => {
          const prepared = { text: message.text, attachments: [], extraBlocks: [] }
          const slotted = typeof renderFactorySlot === 'function'
            ? renderFactorySlot('conversation.chat.user.content', { content: prepared, interactive: false })
            : null
          return h('div', { className: 'dshClaimedEchoStack', key: message.id || String(index) },
            slotted || h('div', { className: 'dshClaimedEchoBubble' }, message.text))
        }))
      }
      const registerTarget = (target) => ctx.uiConversation.events.register({
        kind: `claimed-echo-${target}`,
        target: 'chat',
        match: (event) => {
          if (event?.type !== 'agent/inbox/spliced') return null
          const data = event.data
          if (data == null || data.target !== target) return null
          const removed = data.removedCount ?? 0
          if (!(removed > 0) || data.outcome === 'canceled') return null
          return { id: String(event.seq), role: 'start' }
        },
        start: (_context, match, reader) => {
          try {
            const prior = reader.previous(`inbox-${target}`)
            return { messages: echo.claimedUserMessages(prior?.state?.pending, match.event?.data) }
          } catch {
            return { messages: [] }
          }
        },
        update: (context) => context.state,
        buildViewNode: (context) => {
          const messages = context.state?.messages
          if (!Array.isArray(messages) || messages.length === 0) return null
          return {
            key: context.key,
            kind: 'claimed-echo',
            id: context.id,
            target: 'chat',
            anchorSeq: context.matches?.[0]?.event?.seq ?? 0,
            location: context.start?.location,
            visibility: 'visible',
            groupTree: 'input',
            data: { messages }
          }
        }
      })
      ctx.effect(() => {
        const stops = [
          registerTarget('next-step'),
          registerTarget('next-turn'),
          ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
            name: 'conversation.chat.node',
            key: 'claimed-echo',
            inject: (sessionId) => ({ claimedSessionId: sessionId })
          }, ClaimedEchoView))
        ]
        let style
        if (typeof document !== 'undefined') {
          style = document.createElement('style')
          style.dataset.plugin = 'dsh-desktop-enterprise'
          style.dataset.pluginCss = 'dsh-claimed-echo'
          style.textContent = CLAIMED_ECHO_CSS
          document.head.appendChild(style)
        }
        return () => {
          for (const stop of stops) if (typeof stop === 'function') stop()
          style?.remove()
        }
      }, 'enterprise: claimed inbox echo')
    }

    function apply(ctx) {
      if (typeof ctx.provide === 'function') {
        ctx.provide('enterpriseLauncher', { accountSectionId: ENTERPRISE_SECTION_ID })
        ctx.provide('enterpriseWorkResources', { enabled: true })
      }
      ctx.effect(() => {
        if (typeof ctx.inject !== 'function') return undefined
        return ctx.inject(['uiConversation', 'sessions', 'slots'], installClaimedEcho)
      }, 'enterprise: claimed inbox echo')
      ctx.effect(bindDesktopSettingsEvents, 'enterprise: desktop settings events')
      ctx.effect(bindWorkbenchDesktopEvents, 'enterprise: local trial install and enterprise replacement')
      installStyles()
      installMarketStyles()
      ctx.effect(
        () => ctx.locale.register(NS, { zh, en }),
        'dsh-desktop-enterprise: copy dictionaries'
      )
      ctx.effect(() => ctx.locale.register(SAFETY_NS, safetyCopy), 'enterprise: content safety translations')
      ctx.effect(() => bindContentSafetyLocale(ctx.locale), 'enterprise: current content safety locale')
      const t = ctx.locale.bind(NS)
      accountTranslate = t
      ctx.effect(() => ctx.locale.register('settings.enterpriseMarket', { zh: marketZh, en: marketEn }), 'enterprise-market: translations')
      marketTranslate = ctx.locale.bind('settings.enterpriseMarket')
      ctx.effect(() => bindAuditIndicator(ctx), 'enterprise: effective model audit indicator')
      const pricingHints = createPricingHintStore()
      ctx.effect(() => bindEnterpriseModelSync(state => {
        pricingHints.ingest(state)
        defaultModelStore.ingest(state)
        for (const listener of catalogListeners) listener(state)
      }), 'enterprise: foreground model catalog sync')
      ctx.effect(() => bindModelPricingLabel(ctx.locale, pricingHints), 'enterprise: credit ratio in the Work model picker')
      ctx.effect(() => bindDefaultModelNotice(ctx, defaultModelStore), 'enterprise: one-time default model notice')
      ctx.effect(() => ctx.inject?.(['sessions', 'modelDirectories'], scoped =>
        scoped.effect(() => bindModelReselection(scoped, defaultModelStore), 'enterprise: repeated Work model choices')), 'enterprise: Work model directory')
      ctx.effect(() => bindEnterpriseMarketTab(ctx), 'enterprise-market: account-bound plugins tab')
      ctx.effect(() => bindEnterpriseWorkbenchCollection(ctx), 'enterprise-workbench: market collection')
      ctx.effect(() => bindEnterpriseWorkUi(ctx), 'enterprise: Chat and Work composition')
      ctx.effect(() => ctx.inject?.(['connection', 'remote', 'remote.agentPresets', 'desktopOffice', 'desktopPresentation'], scoped => bindEnterpriseWelcomeCases(scoped)), 'enterprise-welcome: example tasks')
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: ENTERPRISE_SECTION_ID,
        order: -10,
        label: () => t('nav'),
        children: { 'desktop.account.usage': { kind: 'single', scope: 'root' } },
        inject: () => ({ t })
      }, EnterpriseSection))

      ctx.effect(
        () => ctx.locale.register(DESKTOP_SETTINGS_NS, DESKTOP_SETTINGS_COPY),
        'enterprise: settings copy'
      )
      const settingsT = ctx.locale.bind(DESKTOP_SETTINGS_NS)
      settingsTranslate = settingsT

      ctx.effect(() => {
        const style = document.createElement('style')
        style.dataset.plugin = 'dsh-desktop-enterprise'
        style.dataset.pluginCss = 'dsh-desktop-enterprise-settings'
        style.textContent = DESKTOP_SETTINGS_CSS
        document.head.appendChild(style)
        return () => style.remove()
      }, 'enterprise: settings styles')

      const registerSlot = (scope, name, id, Component, extra = {}) => {
        return scope.slots.inject(name, () => {
          try {
            if (scope.slots.entries?.(name)?.some(entry => entry.options?.id === id)) {
              return undefined
            }
            return scope.slots.register({
              name,
              id,
              locale: DESKTOP_SETTINGS_NS,
              ...extra,
              inject: () => ({ t: settingsT })
            }, Component)
          } catch {
            return undefined
          }
        })
      }

      registerSlot(ctx, 'desktop.account.usage', 'desktop-usage', Usage, { priority: 10 })
      registerSlot(ctx, 'settings.launcher', 'desktop-account-menu', AccountLauncher)
      const hasDesktopSettings = Boolean(desktopSettingsCapability('settingsInfo') || desktopSettingsCapability('settingsAction'))
      if (mobileEnabled()) {
        registerSlot(ctx, 'sidebar.footer.action', 'desktop-mobile-guide', MobileGuide)
        ctx.slots.inject('settings.section', () => {
          const unregister = ctx.slots.register({
            name: 'settings.section', id: 'desktop-mobile-access', locale: DESKTOP_SETTINGS_NS,
            order: 85, label: () => settingsT('mobileAccess'), inject: () => ({ t: settingsT })
          }, MobileAccess)
          updateMobileView({ settingsReady: true })
          return () => { updateMobileView({ settingsReady: false }); unregister() }
        })
      }
      if (hasDesktopSettings) registerSlot(ctx, 'settings.section', 'desktop-about', About, {
        order: 90,
        label: () => settingsT('about')
      })

      if (typeof ctx.slots?.entries === 'function') {
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: ENTERPRISE_SECTION_ID,
          inject: () => ({})
        }, ({ size }) => h(IconUserOutlineMedium, { size: size || 18 })))

        if (mobileEnabled()) ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon', id: 'desktop-mobile-access', inject: () => ({})
        }, MobileIcon))

        if (hasDesktopSettings) ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'desktop-about',
          inject: () => ({})
        }, ({ size }) => h(IconInfoOutlineMedium, { size: size || 18 })))

        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'desktop-ai-access',
          inject: () => ({})
        }, ({ size }) => h(IconApiOutlineMedium, { size: size || 18 })))
      }

      ctx.effect(() => {
        let disposed = false, disposeEntry, revision = 0
        const sync = (state) => {
          revision++
          const style = document.documentElement?.style
          if (state?.connected && state.brandPrimary) style?.setProperty('--dsh-enterprise-loading-color', state.brandPrimary)
          else style?.removeProperty('--dsh-enterprise-loading-color')
          const allowed = state?.connected && state?.navigation?.settings?.aiAccess === true
          if (allowed && !disposeEntry) {
            disposeEntry = registerSlot(ctx, 'settings.section', 'desktop-ai-access', AiAccess, {
              order: 80,
              label: () => settingsT('ai')
            })
          }
          if (!allowed) {
            disposeEntry?.()
            disposeEntry = undefined
          }
        }
        const unsubscribe = window.dshEnterpriseChat?.subscribe(sync)
        const request = revision
        void window.dshEnterpriseChat?.state().then((state) => {
          if (!disposed && request === revision) sync(state)
        }).catch(() => {})
        return () => {
          disposed = true
          unsubscribe?.()
          disposeEntry?.()
          document.documentElement?.style?.removeProperty('--dsh-enterprise-loading-color')
        }
      }, 'enterprise: account capabilities')

    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  }
})
