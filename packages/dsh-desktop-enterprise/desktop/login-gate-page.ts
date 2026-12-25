import { startupStyle } from './startup-style'
import controls from '../../../.build/login-controls/markup.json'

const waveRows = Array.from({ length: 30 }, (_, row) =>
  `<i style="--row: ${row}"></i>`
).join('')

const gateStyle = `
  :root { color-scheme: light dark; font: 14px/1.5 system-ui, sans-serif; }
  .login-caption {
    position: fixed; top: 0; left: 0; right: calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, calc(100vw - 140px))); height: 40px;
    display: flex; align-items: center; gap: 8px; padding: 0 12px;
    -webkit-app-region: drag; z-index: 2;
  }
  .login-caption[hidden] { display: none !important; }
  .login-caption .caption-title { font-size: 12px; color: var(--dsw-alias-label-secondary); }
  .login-caption .caption-drag { flex: 1; min-width: 24px; height: 100%; }
  .login-caption button {
    -webkit-app-region: no-drag; border: 0; background: transparent; color: inherit;
    min-height: 28px; padding: 0 8px; border-radius: 6px; cursor: pointer;
  }
  body.overlay-caption { padding-top: 56px; }
  body.dialog-open .login-caption button { pointer-events: none; opacity: .45; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center;
    padding: 48px clamp(24px, 6vw, 120px);
    background: var(--dsw-alias-bg-base);
    color: var(--dsw-alias-label-primary);
  }
  /* Center the resting form; let multiline feedback grow down without moving the address. */
  main {
    position: relative; width: min(100%, 320px); min-width: 0; padding-top: 70px;
    align-self: start; margin-top: max(0px, 50vh - 48px - (70px + 42px + 24px + 306px) / 2);
  }
  #verification { --startup-label: var(--dsw-alias-label-secondary); }
  ${startupStyle}
  .brand { position: absolute; inset: 0; pointer-events: none; }
  .brand svg { display: block; margin: auto; width: 176px; height: 34px; scale: .85; }
  .side-wave { display: none; }
  @media (min-width: 760px) and (min-height: 480px) {
    .side-wave {
      position: fixed; left: 0; top: 7vh; width: min(19vw, 320px); height: 86vh;
      display: flex; flex-direction: column; justify-content: space-between;
      pointer-events: none; opacity: .14;
      mask-image: linear-gradient(transparent, currentColor 18%, currentColor 82%, transparent);
    }
    .side-wave i {
      width: 76%; height: min(1.45vh, 1vw, 14px); background: currentColor;
      clip-path: inset(0 0 0 0 round 999px);
    }
    .side-wave i:nth-child(4n+2) { width: 57%; }
    .side-wave i:nth-child(4n+3) { width: 67%; }
  }
  @media (prefers-reduced-motion: no-preference) {
    .side-wave i {
      --pulse: linePulse 4800ms ease-in-out calc(-240ms * var(--row)) infinite;
      animation: var(--pulse);
    }
    .intro .side-wave i {
      transform-origin: left center;
      animation: var(--pulse), rollIn 380ms cubic-bezier(.22,.75,.25,1)
        calc(var(--form-at) + var(--row) * 36ms) backwards;
    }
    .intro .brand::before {
      content: ''; position: absolute; left: calc(50% - 7px); top: 10px;
      width: 14px; height: 14px; border-radius: 50%; background: currentColor;
      animation: bounce 460ms ease-in-out both;
    }
    .intro .mark path {
      --row-delay: 0ms;
      transform-box: fill-box; transform-origin: center;
      animation: strokeIn 300ms ease-out calc(360ms + var(--row-delay)) backwards,
        strokeWave 400ms ease-in-out calc(960ms + var(--row-delay)) 1;
    }
    /* The first and last rows each contain a dot and a bar. */
    .intro .mark path:nth-child(3) { --row-delay: 60ms; }
    .intro .mark path:nth-child(4) { --row-delay: 120ms; }
    .intro .mark path:nth-child(5) { --row-delay: 180ms; }
    .intro .mark path:nth-child(6) { --row-delay: 240ms; }
    .intro .mark path:nth-child(n+7) { --row-delay: 300ms; }
    .intro {
      --expand-at: 1680ms; --lift-at: calc(var(--expand-at) + 480ms);
      --form-at: calc(var(--lift-at) + 560ms);
    }
    .intro .brand svg { animation: spread 480ms cubic-bezier(.65,0,.2,1) var(--expand-at) backwards; }
    .intro .letters { animation: unveil 480ms cubic-bezier(.65,0,.2,1) var(--expand-at) backwards; }
    .intro .brand { animation: lift 500ms cubic-bezier(.65,0,.2,1) var(--lift-at) backwards; }
    .intro .content { animation: arrive 450ms cubic-bezier(.2,.8,.2,1) var(--form-at) backwards; }
  }
  @keyframes rollIn {
    from { transform: translateY(-10px) scaleX(0); }
    to { transform: translateY(0) scaleX(1); }
  }
  /* Clip only the right edge so the left ends stay aligned and the caps stay round. */
  @keyframes linePulse {
    0%, 100% { clip-path: inset(0 0 0 0 round 999px); }
    50% { clip-path: inset(0 36% 0 0 round 999px); }
  }
  @keyframes bounce {
    0% { transform: translateY(0); animation-timing-function: ease-out; }
    43% { transform: translateY(-24px); animation-timing-function: ease-in; }
    78% { transform: scale(1.15,.85); opacity: 1; }
    100% { transform: scale(.35); opacity: 0; }
  }
  @keyframes strokeIn {
    from { opacity: 0; transform: translateY(6px) scaleX(.1); }
    65% { opacity: 1; transform: scaleX(1.06); }
  }
  @keyframes strokeWave {
    0%, 100% { transform: scaleX(1); }
    50% { transform: scaleX(.52); }
  }
  @keyframes spread { from { transform: translateX(73.3px); } }
  @keyframes unveil { from { clip-path: inset(0 100% 0 0) fill-box; } to { clip-path: inset(0) fill-box; } }
  @keyframes lift { from { transform: translateY(calc(50% - 17px)); } }
  @keyframes arrive {
    from { opacity: 0; transform: translateY(38px); }
    75% { opacity: 1; transform: translateY(-2px); }
  }
  .quiet {
    position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%);
  }
  h1 { margin: 0; font-size: 16px; line-height: 1.3; font-weight: 600; }
  #status { margin: 16px 0 24px; color: var(--dsw-alias-label-secondary); white-space: pre-line; }
  #error { margin: 8px 0 0; font-size: 13px; line-height: 20px; color: var(--dsw-alias-state-error-primary); }
  #error:empty, [hidden] { display: none !important; }
  label { display: block; font: var(--dsw-font-xxs-12); text-align: left; margin-bottom: 12px; }
  .field { width: 100%; height: 36px; }
  .field input { font: var(--dsw-font-xs-13); text-align: left; }
  /* Reserve the same header and field slots when confirming an HTTP address. */
  .content { display: grid; grid-template-columns: minmax(0, 1fr); }
  #modeSwitch, h1:not(.quiet) { grid-area: 3 / 1; margin-bottom: 24px; }
  #modeSwitch[inert] { visibility: hidden; }
  h1:not(.quiet) { align-self: center; }
  .content > #status:not(.quiet) { grid-row: 1; }
  #loginForm > #status { margin: 8px 0 0; font-size: 13px; line-height: 20px; }
  #loginForm > #status ~ .actions, #error:not(:empty) + .actions { margin-top: 12px; }
  /* Reserve space below the actions, not between the last input and its button. */
  #loginForm, #httpConfirmation {
    grid-area: 4 / 1;
    --fields-height: calc(3 * (18px + 12px + 36px) + 2 * 24px);
    min-height: calc(var(--fields-height) + 24px + 36px);
  }
  #loginFields {
    max-height: var(--fields-height);
    display: flex; flex-direction: column;
  }
  #loginFields > :not(#passwordFields) { flex: none; }
  #passwordFields:has(#captchaRow:not([inert])) { --label-gap: 2px; --row-gap: 4px; }
  #passwordFields label { margin-bottom: var(--label-gap, 12px); }
  #passwordFields label { margin-top: var(--row-gap, 24px); }
  .reveal {
    display: flow-root; min-height: 0; overflow: clip; overflow-clip-margin: 3px;
    interpolate-size: allow-keywords; height: auto;
  }
  .reveal[inert] { height: 0; opacity: 0; }
  @media (prefers-reduced-motion: no-preference) {
    .reveal { transition: height 240ms cubic-bezier(.25, 1, .5, 1), opacity 180ms ease; }
  }
  .challenge { display: grid; grid-template-columns: minmax(0, 1fr) 32% auto; align-items: center; gap: 6px; }
  .challenge .field, .challenge input { min-width: 0; }
  #captchaImage { width: 100%; height: 36px; object-fit: contain; }
  #login, #passwordLogin { min-width: 126px; }
  :lang(en):is(#login, #passwordLogin) { min-width: 160px; }
  .actions { display: flex; justify-content: center; flex-wrap: wrap; gap: 12px; margin-top: 24px; }
  .actions > button { flex: 1 0 auto; }
  button:not([role=tab]):focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 3px; }
  #manualGroup { margin-top: 32px; }
`

const PASSWORD_COPY = {
  zh: { accountLabel: '账号', passwordLabel: '密码', captchaLabel: '验证码', captchaRefresh: '换一张', passwordLogin: '登录' },
  en: { accountLabel: 'Account', passwordLabel: 'Password', captchaLabel: 'Verification code', captchaRefresh: 'Refresh', passwordLogin: 'Sign in' }
}

const ERROR_COPY = {
  zh: {
    authorization_expired: '登录授权已过期，请重新登录。',
    access_denied: '本次登录授权被拒绝。',
    authorization_failed: '本次登录授权失败，请重新发起登录。',
    login_action_failed: '登录操作执行失败。',
    password_invalid: '账号或密码错误', password_expired: '密码已过期，请先在网页端修改', password_unset: '账号未设置密码，请联系管理员', captcha_invalid: '验证码错误', tenant_invalid: '当前账号的租户配置不符合登录要求，请联系管理员', auth_unavailable: '服务暂时不可用，请稍后重试', network: '暂时无法连接服务器，请检查网络后重试', network_error: '暂时无法连接服务器，请检查网络后重试', verify_network: '暂时无法验证登录状态，请检查网络后重新验证', unsupported_session: '当前服务器不支持桌面长期登录，请联系管理员', storage_failed: '无法安全保存登录状态，请重新登录', session_revoked: '当前登录已失效，请重新登录', session_expired: '登录已过期，请重新登录', password_too_long: '密码过长，请缩短后重试'
  },
  en: {
    authorization_expired: 'This sign-in authorization has expired. Sign in again.',
    access_denied: 'Sign-in authorization was denied.',
    authorization_failed: 'This sign-in authorization failed. Start sign-in again.',
    login_action_failed: 'The sign-in action failed.',
    password_invalid: 'The account or password is incorrect', password_expired: 'Your password has expired. Change it in the browser first.', password_unset: 'This account has no password. Contact an administrator.', captcha_invalid: 'The verification code is incorrect', tenant_invalid: 'This account cannot sign in with its current tenant setup. Contact an administrator.', auth_unavailable: 'The service is temporarily unavailable. Try again later.', network: 'Cannot reach the server. Check your network and try again.', network_error: 'Cannot reach the server. Check your network and try again.', verify_network: 'Cannot verify the session. Check your network and try again.', unsupported_session: 'This server does not support staying signed in on desktop. Contact an administrator.', storage_failed: 'The sign-in could not be saved securely. Sign in again.', session_revoked: 'This sign-in is no longer valid. Sign in again.', session_expired: 'The sign-in has expired. Sign in again.', password_too_long: 'The password is too long.'
  }
}

const HTTP_COPY = {
  zh: {
    trustTitle: '当前服务使用不安全的 HTTP 连接',
    trustLead: 'RSA 加密不能替代 HTTPS，无法保证服务器身份和通信安全。登录后获取的会话凭据也可能以明文传输。\n请仅在确认服务地址和网络环境可信时继续。',
    confirmHttp: '确认风险并继续', dismissHttp: '取消'
  },
  en: {
    trustTitle: 'This HTTP connection is not secure',
    trustLead: 'HTTP sends your sign-in details in cleartext. Make sure this service URL comes from a trusted source.',
    confirmHttp: 'Confirm as a trusted source', dismissHttp: 'Cancel'
  }
}

export function loginGatePage(nonce: string, chinese: boolean, overlayCaption = false): string {
  const copy = chinese ? { title: '登录 BISHENG', checking: '正在验证登录状态…', locked: '请登录企业账号后继续使用', waiting: '请在浏览器中完成授权，完成后将自动进入。', serverLabel: '企业服务地址', codeLabel: '一次性授权码', codeHint: '可在授权成功页面中复制', captchaHint: '请输入右侧验证码', login: '在浏览器中登录', retry: '重新验证', cancel: '取消本次授权', manual: '提交授权码', reopen: '重新打开浏览器', required: '当前没有可验证的登录状态，请点击“在浏览器中登录”。', verificationFailed: '登录状态验证未通过，请检查网络后重试，或在浏览器中重新登录。', failed: '操作未完成，请检查网络或重新登录。' } : { title: 'Sign in to BISHENG', checking: 'Verifying your session…', locked: 'Sign in with your enterprise account to continue', waiting: 'Complete authorization in your browser. This window will continue automatically.', serverLabel: 'Enterprise server URL', codeLabel: 'One-time authorization code', codeHint: 'Copy from the authorization success page', captchaHint: 'Enter code at right', login: 'Sign in in browser', retry: 'Verify again', cancel: 'Cancel authorization', manual: 'Submit authorization code', reopen: 'Reopen browser', required: 'No saved session is available to verify. Sign in in your browser.', verificationFailed: 'Session verification failed. Check your connection and retry, or sign in again in your browser.', failed: 'The action could not complete. Check your connection or sign in again.' }
  const lang = chinese ? 'zh' : 'en'
  const script = 'window.__copy=' + JSON.stringify({ ...copy, ...PASSWORD_COPY[lang], ...HTTP_COPY[lang], errors: ERROR_COPY[lang] }) + ';' + [
    "(function gateClient() {",
    "  const theme = window.matchMedia?.('(prefers-color-scheme: dark)');",
    "  const syncTheme = () => document.body.toggleAttribute('data-ds-dark-theme', !!theme?.matches);",
    "  syncTheme(); theme?.addEventListener('change', syncTheme);",
    "  const C = window.__copy;",
    "  const $ = (id) => document.getElementById(id);",
    "  const skipIntro = () => $('panel').classList.remove('intro');",
    "  for (const event of ['pointerdown', 'keydown']) document.addEventListener(event, skipIntro, { once: true });",
    "  const tabs = [$('modePassword'), $('modeBrowser')];",
    "  $('account').placeholder = document.documentElement.lang === 'zh-CN' ? '请输入账号' : 'Enter your account';",
    "  $('password').placeholder = document.documentElement.lang === 'zh-CN' ? '请输入密码' : 'Enter your password';",
    "  $('captcha').placeholder = C.captchaHint;",
    "  $('code').placeholder = C.codeHint;",
    "  const indicator = $('modeSwitch').querySelector('[aria-hidden=true]');",
    "  let dirty = false;",
    "  let confirmationId;",
    "  $(\"server\").oninput = () => {",
    "    dirty = true;",
    "  };",
    "  const send = (action, payload = {}) => {",
    "    location.href = \"login-gate://action?\" + new URLSearchParams({ action, ...payload });",
    "  };",
    "  const submissions = new Map();",
    "  const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');",
    "  window.__clearPasswordSubmissions = () => submissions.clear();",
    "  window.__takePasswordSubmission = (id) => { const value = submissions.get(id); submissions.delete(id); return value || null; };",
    "  const ERRORS = C.errors;",
    "  window.__setGateState = (s) => {",
    "    const waiting = s.phase === 'authorizing', starting = s.phase === 'starting';",
    // The browser callback exchanges the ticket before the gate starts its own check.
    "    const checking = s.gateState === 'checking' || (s.gateState === 'locked' && s.phase === 'refreshing' && !s.error && !s.confirmationId);",
    "    const verifying = checking && !starting;",
    "    $('panel').hidden = verifying || s.gateState === 'open';",
    "    $('verification').hidden = !verifying;",
    "    const previous = confirmationId;",
    "    confirmationId = s.gateState === 'locked' && s.base && !waiting ? s.confirmationId : undefined;",
    "    $(\"title\").textContent = confirmationId ? C.trustTitle : C.title;",
    "    $('title').classList.toggle('quiet', !confirmationId);",
    "    if (waiting && !checking) {",
    "      if ($('status').parentElement !== $('loginForm')) $('loginFields').after($('status'));",
    "    } else if ($('status').parentElement === $('loginForm')) $('modeSwitch').before($('status'));",
    "    $('status').classList.toggle('quiet', !waiting || checking);",
    "    if (checking || confirmationId || waiting || s.error) skipIntro();",
    "    $(\"status\").textContent = confirmationId ? C.trustLead : checking ? C.checking : waiting ? C.waiting : C.locked;",
    "    $('loginForm').hidden = !!confirmationId;",
    "    $('modeSwitch').toggleAttribute('inert', !!confirmationId);",
    "    $('httpConfirmation').hidden = !confirmationId;",
    "    $('httpBase').value = confirmationId ? s.base : '';",
    "    $('httpBaseLabel').textContent = C.serverLabel;",
    "    const passwordMode = s.mode !== 'browser' && !waiting && s.phase !== 'starting';",
    "    $('passwordFields').toggleAttribute('inert', !passwordMode || !!confirmationId);",
    "    $('passwordLogin').hidden = !passwordMode || waiting;",
    "    const selected = passwordMode ? 0 : 1;",
    "    tabs.forEach((tab, i) => {",
    "      tab.setAttribute('aria-selected', String(i === selected));",
    "      tab.tabIndex = i === selected ? 0 : -1;",
    "    });",
    "    indicator.style.transform = 'translateX(' + selected * 100 + '%)';",
    "    $('loginForm').setAttribute('aria-labelledby', tabs[selected].id);",
    "    const captcha = passwordMode && s.captchaImage;",
    "    $('captchaRow').toggleAttribute('inert', !captcha);",
    "    if (captcha) $('captchaImage').src = s.captchaImage;",
    "    $(\"error\").textContent = ERRORS[s.error] || (s.error === \"login_required\" ? C.required : s.error === \"login_verification_failed\" ? C.verificationFailed : s.error ? C.failed : \"\");",
    "    if (s.base && (!dirty || !$(\"server\").value)) $(\"server\").value = s.base;",
    "    for (const id of [\"serverLabel\", \"codeLabel\", \"login\", \"retry\", \"cancel\", \"manual\", \"reopen\", \"confirmHttp\", \"dismissHttp\"]) $(id).textContent = C[id];",
    "    for (const id of ['accountLabel', 'passwordLabel', 'captchaLabel', 'captchaRefresh', 'passwordLogin']) $(id).textContent = C[id];",
    "    const busy = checking || waiting || !!confirmationId || s.phase === 'signingIn';",
    "    $('passwordLogin').disabled = busy;",
    "    $('modeBrowser').disabled = busy;",
    "    $('modePassword').disabled = busy;",
    "    $('account').disabled = busy;",
    "    $('password').disabled = busy;",
    "    $('captcha').disabled = busy;",
    "    $('captchaRefresh').disabled = busy;",
    "    $(\"server\").disabled = checking || waiting || !!confirmationId;",
    "    $(\"login\").hidden = passwordMode || waiting;",
    "    $(\"login\").disabled = checking || waiting || !!confirmationId;",
    "    $(\"retry\").hidden = s.canRetry !== true || waiting || starting;",
    "    $(\"retry\").disabled = s.canRetry !== true || checking || waiting;",
    "    for (const id of [\"cancel\", \"reopen\", \"manualGroup\"]) $(id).hidden = !waiting;",
    "    $(\"cancel\").hidden = !waiting && s.phase !== \"starting\";",
    "    $(\"manual\").disabled = checking;",
    "    $(\"reopen\").disabled = checking;",
    "    if (!waiting) $(\"code\").value = \"\";",
    "    if (confirmationId && previous !== confirmationId) $('dismissHttp').focus();",
    "    if ((previous || document.activeElement === $('verification')) && !confirmationId && !checking && !waiting) $('server').focus();",
    "    if (starting) $('cancel').focus();",
    "    if (verifying) $('verification').focus();",
    "  };",
    "  for (const action of ['confirmHttp', 'dismissHttp']) {",
    "    $(action).onclick = () => { if (confirmationId) send(action, { confirmationId }); };",
    "  }",
    "  tabs.forEach((tab, i) => {",
    "    tab.onclick = () => { if (!tab.disabled && tab.tabIndex !== 0) send('mode', { mode: i ? 'browser' : 'password' }); };",
    "    tab.onkeydown = (e) => {",
    "      if (tab.disabled || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;",
    "      e.preventDefault();",
    "      const next = tabs[e.key === 'Home' ? 0 : e.key === 'End' ? 1 : 1 - i];",
    "      next.focus(); next.click();",
    "    };",
    "  });",
    "  $('captchaRefresh').onclick = () => { if ($('server').value.trim()) send('captcha', { base: $('server').value.trim() }); };",
    "  $('passwordLogin').onclick = () => {",
    "    if ($('passwordLogin').disabled) return;",
    "    const base = $('server').value.trim();",
    "    const password = $('password').value;",
    "    if (!base || !$('account').value.trim() || !password) return;",
    "    const submissionId = hex();",
    "    submissions.set(submissionId, { submissionId, base, username: $('account').value.trim(), password, captcha: $('captcha').value });",
    "    $('password').value = '';",
    "    $('captcha').value = '';",
    "    $('passwordLogin').disabled = true;",
    "    send('passwordLogin', { submissionId, base });",
    "  };",
    "  $(\"login\").onclick = () => {",
    "    if (!$(\"login\").disabled && $(\"server\").value.trim()) send(\"login\", { base: $(\"server\").value.trim() });",
    "  };",
    "  $(\"retry\").onclick = () => {",
    "    if (!$(\"retry\").disabled && !$(\"retry\").hidden) send(\"retry\");",
    "  };",
    "  $(\"cancel\").onclick = () => send(\"cancel\");",
    "  $(\"reopen\").onclick = () => {",
    "    if (!$(\"reopen\").disabled) send(\"reopen\");",
    "  };",
    "  $(\"manual\").onclick = () => {",
    "    const value = $(\"code\").value.trim();",
    "    if (value && !$(\"manual\").disabled) {",
    "      $(\"code\").value = \"\";",
    "      send(\"manual\", { identityTicket: value });",
    "    }",
    "  };",
    "  document.addEventListener(\"keydown\", (e) => {",
    "    if (confirmationId && e.key === 'Escape') {",
    "      e.preventDefault(); $('dismissHttp').click(); return;",
    "    }",
    "    if (e.key !== \"Tab\") return;",
    "    if ($('panel').hidden) { e.preventDefault(); $('verification').focus(); return; }",
    "    const list = Array.from(document.querySelectorAll(\"input,button\")).filter((el) => el.tabIndex >= 0 && !el.disabled && !el.closest(\"[hidden],[inert]\"));",
    "    e.preventDefault();",
    "    if (!list.length) {",
    "      $(\"panel\").focus();",
    "      return;",
    "    }",
    "    const i = list.indexOf(document.activeElement);",
    "    list[(i + (e.shiftKey ? -1 : 1) + list.length) % list.length].focus();",
    "  });",
    "  window.__setDialogOpen = (open) => document.body.classList.toggle('dialog-open', open === true);",
    "  if ($('about')) $('about').onclick = () => send('about');",
    "  if ($('checkForUpdates')) $('checkForUpdates').onclick = () => send('checkForUpdates');",
    "  window.__setGateState({ gateState: \"locked\" });",
    "  $(\"server\").focus();",
    "})();",
  ].join('\n')
  return [
    '<!doctype html><html lang="' + (chinese ? 'zh-CN' : 'en') + '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; img-src data:; style-src &#39;unsafe-inline&#39;; script-src &#39;nonce-' + nonce + '&#39;">',
    '<style>' + controls.css + gateStyle + '</style></head>',
    '<body' + (overlayCaption ? ' class="overlay-caption"' : '') + '>',
    overlayCaption ? '<div class="login-caption" id="loginCaption"><span class="caption-title">BISHENG</span><div class="caption-drag"></div><button type="button" id="about">' + (chinese ? '关于' : 'About') + '</button><button type="button" id="checkForUpdates">' + (chinese ? '检查更新' : 'Check for Updates') + '</button></div>' : '',
    '<main id="panel" class="intro" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="title">',
    '<div class="side-wave" aria-hidden="true" inert>', waveRows, '</div>',
    '<div class="brand">', controls.brand, '</div>',
    '<div class="content"><h1 id="title"></h1><p id="status" role="status" aria-live="polite"></p>',
    '<div id="modeSwitch">', controls.tabs[lang], '</div>',
    '<div id="loginForm" role="tabpanel" aria-labelledby="modePassword">', controls.server,
    controls.manual, '</div>',
    controls.confirmation,
    '</div></main>',
    '<div id="verification" role="status" tabindex="-1" hidden><img alt="" src="data:image/gif;base64,' + controls.checkingGif + '"><span>' + copy.checking + '</span></div>',
    '<script nonce="' + nonce + '">' + script + '</script></body></html>'
  ].join('\n')
}
