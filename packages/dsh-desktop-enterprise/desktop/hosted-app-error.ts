import type { EnterpriseChatPresentation } from './shared/enterprise-chat-view'

// @bisheng/ui AppInaccessibleIllustration, offline SVG as used by app-proxy.
const illustration = `<svg width="120" height="120" viewBox="0 0 400 400" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" style="color:rgb(var(--bg-page))">
<path d="M199 321C276.872 321 340 315.627 340 309C340 302.373 276.872 297 199 297C121.128 297 58 302.373 58 309C58 315.627 121.128 321 199 321Z" style="fill:rgb(var(--illus-100))" />
<path d="M188.087 284.299L258.953 243.49C262.102 241.921 263.677 238.781 263.677 235.642V154.024L192.811 194.833C190.09 196.31 190.056 196.31 188.053 197.325L188.087 284.299ZM268.402 128.91C276.276 133.619 281 141.467 281 149.315V235.642C281 245.06 276.276 252.908 268.402 256.047L192.811 298.426C184.937 303.135 175.488 303.135 169.189 298.426L93.5984 256.047C85.7244 251.338 81 243.49 81 235.642V149.315C81 139.898 85.7244 132.05 93.5984 128.91L169.189 86.5316C177.063 81.8228 186.512 81.8228 192.811 86.5316L268.402 128.91Z" style="fill:rgb(var(--illus-500))" />
<path d="M292 285L320 313" stroke-width="24" stroke-linecap="round" stroke="currentColor" />
<path d="M292 285L320 313" stroke-width="14" stroke-linecap="round" style="stroke:rgb(var(--illus-500))" />
<path d="M265.5 308C294.495 308 318 284.495 318 255.5C318 226.505 294.495 203 265.5 203C236.505 203 213 226.505 213 255.5C213 284.495 236.505 308 265.5 308Z" fill="currentColor" />
<path d="M265.5 300C290.077 300 310 280.077 310 255.5C310 230.923 290.077 211 265.5 211C240.923 211 221 230.923 221 255.5C221 280.077 240.923 300 265.5 300Z" stroke-width="7" style="fill:rgb(var(--illus-100));stroke:rgb(var(--illus-500))" />
<path d="M246 256H284" stroke-width="9" stroke-linecap="round" style="stroke:rgb(var(--illus-500))" />
</svg>`

// Keep the original URL and its query out of this document.
export const RETRY_LINK = 'https://retry.invalid/'

export function hostedAppErrorPage(appearance?: Pick<EnterpriseChatPresentation, 'theme' | 'locale'>, kind: 'load' | 'timeout' | 'unexpected' = 'load'): string {
  const en = appearance?.locale === 'en'
  const title = kind === 'timeout'
    ? (en ? 'The app took too long to open' : '应用打开超时')
    : kind === 'unexpected'
      ? (en ? 'The app did not return a valid page' : '应用启动返回异常')
      : (en ? 'Unable to load the app' : '应用暂时无法访问')
  const hint = kind === 'timeout'
    ? (en ? 'Check your network connection and try again.' : '请检查网络连接后重试。')
    : kind === 'unexpected'
      ? (en ? 'The app service did not return a usable destination. Try again later.' : '应用服务没有返回可用页面，请稍后重试。')
      : (en ? 'Check your network connection or try again later.' : '请检查网络连接，或稍后重试。')
  const html = `<!doctype html><html lang="${en ? 'en' : 'zh-CN'}"><head>
<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${title}</title><style>
body { --bg-page:255 255 255; --illus-100:190 218 255; --illus-500:22 93 255;
  margin:0; display:grid; place-items:center; min-height:100vh; background:rgb(var(--bg-page));
  color:#1d2129; font:14px/1.6 system-ui,sans-serif; text-align:center }
body.dark { --bg-page:20 20 22; --illus-100:37 63 112; --illus-500:102 157 255; color:#f2f3f5 }
main { padding:24px } h1 { margin:8px 0; font-size:20px; font-weight:600 }
p { margin:0 0 24px; opacity:.7 }
a { display:inline-block; padding:7px 20px; border-radius:8px; background:#165dff;
  color:white; text-decoration:none; font-weight:500 }
a:hover { background:#124bd1 } a:focus-visible { outline:2px solid rgb(var(--illus-500)); outline-offset:3px }
</style></head><body class="${appearance?.theme === 'dark' ? 'dark' : 'light'}">
<main>${illustration}<h1>${title}</h1><p>${hint}</p><a href="${RETRY_LINK}">${en ? 'Reload' : '重新加载'}</a></main>
</body></html>`
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(html)
}
