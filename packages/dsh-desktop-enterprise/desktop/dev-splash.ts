// Development reads build/ directly, bypassing electron-builder's extraResources rename.
// The shell waits for load before showing this standalone page.
export function installDevSplash(page: Location, doc: Document): void {
  if (page.protocol !== 'file:' || !page.pathname.endsWith('/build/splash.html')) return
  doc.addEventListener('DOMContentLoaded', () => {
    const mark = doc.querySelector<HTMLImageElement>('img[src="startup-whale.gif"]')
    if (mark) mark.src = 'bisheng-startup.gif'
  }, { once: true })
}
