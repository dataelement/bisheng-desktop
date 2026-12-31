import { checkingGif } from '../../../.build/login-controls/markup.json'
import { startupStyle, startupStatusStyle } from './startup-style'

// The standalone shell page loads before the login theme is available.
const splashTheme = (selector: string) => `
  ${selector} { background: #fff; --startup-label: #61666b; }
  @media (prefers-color-scheme: dark) {
    ${selector} { background: #151517; --startup-label: #cfd3d6; }
  }
`

const splashStyle = `
  :root { color-scheme: light dark; font: 14px/1.5 system-ui, sans-serif; }
  ${splashTheme('main')}
  .markFrame { transform: none; }
  ${startupStyle}
`

export function installEnterpriseSplash(page: Location, doc: Document, language: string): void {
  if (page.protocol !== 'file:' || !page.pathname.endsWith('/splash.html')) return
  doc.addEventListener('DOMContentLoaded', () => {
    const frame = doc.querySelector('.markFrame')
    const mark = frame?.querySelector<HTMLImageElement>('img[src="startup-whale.gif"]')
    if (!frame || !mark) return

    // Only development bypasses electron-builder's resource rename.
    if (page.pathname.endsWith('/build/splash.html')) mark.src = 'bisheng-startup.gif'
    const style = doc.createElement('style')
    style.textContent = splashStyle
    doc.head.append(style)
    frame.id = 'verification'
    frame.removeAttribute('aria-hidden')
    frame.setAttribute('role', 'status')
    const chinese = language.startsWith('zh')
    doc.documentElement.lang = chinese ? 'zh-CN' : 'en'
    frame.append(startupCaption(doc, language))
  }, { once: true })
}

function startupCaption(doc: Document, language: string): HTMLSpanElement {
  const caption = doc.createElement('span')
  caption.textContent = language.startsWith('zh') ? '正在启动…' : 'Starting…'
  return caption
}

const boot = '[data-dsh-boot]'
// Hidden spinner means Harness is showing a boot retry, not the loading card.
const loading = boot + ':has([data-dsh-boot-spinner]:not([hidden]))'
const status = '[data-bisheng-startup]'

// Harness owns the spinner and removes it on failure. Keep its diagnostics
// and disposal intact by making the branded status a sibling of its card.
export function installHarnessSplash(doc: Document, language: string): void {
  if (!doc.defaultView) return
  const observer = new doc.defaultView.MutationObserver(mount)
  function mount(): void {
    const root = doc.querySelector(boot)
    if (!root) return
    observer.disconnect()
    if (!root.querySelector('[data-dsh-boot-spinner]')) return

    const frame = doc.createElement('div')
    frame.setAttribute('data-bisheng-startup', '')
    frame.setAttribute('role', 'status')
    const mark = doc.createElement('img')
    mark.alt = ''
    mark.src = 'data:image/gif;base64,' + checkingGif
    const style = doc.createElement('style')
    style.textContent = `
      ${splashTheme(loading)}
      ${startupStatusStyle(status)}
      ${status} { font: 14px/1.5 system-ui, sans-serif; }
      ${loading} > :not(${status}), ${boot}:not(:has([data-dsh-boot-spinner]:not([hidden]))) > ${status} { display: none; }
    `
    const caption = doc.createElement('span')
    caption.textContent = language.startsWith('zh') ? '正在启动 Harness' : 'Starting Harness'
    frame.append(style, mark, caption)
    root.append(frame)
  }
  if (doc.readyState === 'loading') {
    observer.observe(doc, { childList: true, subtree: true })
    doc.addEventListener('DOMContentLoaded', () => observer.disconnect(), { once: true })
  }
  mount()
}
