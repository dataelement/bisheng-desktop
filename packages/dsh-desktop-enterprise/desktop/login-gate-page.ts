import controls from '../../../.build/login-controls/markup.json'

const gateStyle = `
  :root { color-scheme: light dark; font: 14px/1.5 system-ui, sans-serif; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 32px 24px;
    background: var(--dsw-alias-bg-base);
    color: var(--dsw-alias-label-primary);
  }
  main { width: min(100%, 400px); min-width: 0; }
  h1 { margin: 0; font-size: 28px; line-height: 1.25; font-weight: 650; }
  #status { margin: 16px 0 24px; color: var(--dsw-alias-label-secondary); }
  #error { margin: 0 0 24px; color: var(--dsw-alias-state-error-primary); }
  #error:empty, [hidden] { display: none !important; }
  label { display: block; font-weight: 550; margin-bottom: 12px; }
  .field { width: 100%; height: 36px; }
  .actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 24px; }
  button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 3px; }
  #manualGroup { margin-top: 32px; }
`

export function loginGatePage(nonce: string, chinese: boolean): string {
  const copy = chinese ? { title: '登录 BISHENG', checking: '正在验证登录状态…', locked: '请登录企业账号后继续使用', waiting: '请在浏览器中完成授权，完成后将自动进入。', serverLabel: '企业服务地址', codeLabel: '一次性登录码', login: '在浏览器中登录', retry: '重新验证', cancel: '取消本次授权', manual: '提交登录码', reopen: '重新打开浏览器', required: '当前没有可验证的登录状态，请点击“在浏览器中登录”。', verificationFailed: '登录状态验证未通过，请检查网络后重试，或在浏览器中重新登录。', failed: '操作未完成，请检查网络或重新登录。' } : { title: 'Sign in to BISHENG', checking: 'Verifying your session…', locked: 'Sign in with your enterprise account to continue', waiting: 'Complete authorization in your browser. This window will continue automatically.', serverLabel: 'Enterprise server URL', codeLabel: 'One-time login code', login: 'Sign in in browser', retry: 'Verify again', cancel: 'Cancel authorization', manual: 'Submit code', reopen: 'Reopen browser', required: 'No saved session is available to verify. Sign in in your browser.', verificationFailed: 'Session verification failed. Check your connection and retry, or sign in again in your browser.', failed: 'The action could not complete. Check your connection or sign in again.' }
  const script = 'window.__copy=' + JSON.stringify(copy) + ';' + [
    "(function gateClient() {",
    "  const theme = window.matchMedia?.('(prefers-color-scheme: dark)');",
    "  const syncTheme = () => document.body.toggleAttribute('data-ds-dark-theme', !!theme?.matches);",
    "  syncTheme(); theme?.addEventListener('change', syncTheme);",
    "  const C = window.__copy;",
    "  const $ = (id) => document.getElementById(id);",
    "  let dirty = false;",
    "  $(\"server\").oninput = () => {",
    "    dirty = true;",
    "  };",
    "  const send = (action, payload = {}) => {",
    "    location.href = \"login-gate://action?\" + new URLSearchParams({ action, ...payload });",
    "  };",
    "  window.__setGateState = (s) => {",
    "    const checking = s.gateState === \"checking\", waiting = s.phase === \"authorizing\";",
    "    $(\"title\").textContent = C.title;",
    "    $(\"status\").textContent = checking ? C.checking : waiting ? C.waiting : C.locked;",
    "    $(\"error\").textContent = s.error === \"login_required\" ? C.required : s.error === \"login_verification_failed\" ? C.verificationFailed : s.error ? C.failed : \"\";",
    "    if (s.base && (!dirty || !$(\"server\").value)) $(\"server\").value = s.base;",
    "    for (const id of [\"serverLabel\", \"codeLabel\", \"login\", \"retry\", \"cancel\", \"manual\", \"reopen\"]) $(id).textContent = C[id];",
    "    $(\"server\").disabled = checking || waiting;",
    "    $(\"login\").disabled = checking || waiting;",
    "    $(\"retry\").hidden = s.canRetry !== true || waiting;",
    "    $(\"retry\").disabled = s.canRetry !== true || checking || waiting;",
    "    for (const id of [\"cancel\", \"reopen\", \"manualGroup\"]) $(id).hidden = !waiting;",
    "    $(\"cancel\").hidden = !waiting && s.phase !== \"starting\";",
    "    $(\"manual\").disabled = checking;",
    "    $(\"reopen\").disabled = checking;",
    "    if (!waiting) $(\"code\").value = \"\";",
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
    "    if (e.key !== \"Tab\") return;",
    "    const list = Array.from(document.querySelectorAll(\"input,button\")).filter((el) => !el.disabled && !el.hidden && !el.closest(\"[hidden]\"));",
    "    e.preventDefault();",
    "    if (!list.length) {",
    "      $(\"panel\").focus();",
    "      return;",
    "    }",
    "    const i = list.indexOf(document.activeElement);",
    "    list[(i + (e.shiftKey ? -1 : 1) + list.length) % list.length].focus();",
    "  });",
    "  window.__setGateState({ gateState: \"locked\" });",
    "  $(\"server\").focus();",
    "})();",
  ].join('\n')
  return [
    '<!doctype html><html lang="' + (chinese ? 'zh-CN' : 'en') + '"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; script-src &#39;nonce-' + nonce + '&#39;">',
    '<style>' + controls.css + gateStyle + '</style></head>',
    '<body><main id="panel" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="title"><h1 id="title"></h1><p id="status" role="status" aria-live="polite"></p><p id="error" role="alert"></p>',
    controls.server,
    controls.manual,
    '<script nonce="' + nonce + '">' + script + '</script></main></body></html>'
  ].join('\n')
}
