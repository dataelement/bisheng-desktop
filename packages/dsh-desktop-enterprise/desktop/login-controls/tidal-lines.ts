import { drawTide } from './tidal-geometry'

function mountTide(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d')
  if (!context) return
  const ctx = context
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const theme = matchMedia('(prefers-color-scheme: dark)')
  let phase = 1.952698801740811
  let last = 0, frame = 0, width = 0, height = 0

  function paint(now: number) {
    if (last) phase = (phase + Math.min(60, now - last) * Math.PI / 6000 * 1.3) % (2 * Math.PI)
    last = now
    ctx.clearRect(0, 0, width, height)
    drawTide(ctx, width, height, phase)
    if (!reduced.matches) frame = requestAnimationFrame(paint)
  }

  function sync() {
    cancelAnimationFrame(frame)
    last = 0
    width = canvas.clientWidth
    height = canvas.clientHeight
    if (!width || !height || document.hidden) return
    canvas.width = Math.round(width * devicePixelRatio)
    canvas.height = Math.round(height * devicePixelRatio)
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0)
    ctx.fillStyle = getComputedStyle(canvas).color
    paint(performance.now())
  }

  const observer = new ResizeObserver(sync)
  try { observer.observe(canvas, { box: 'device-pixel-content-box' }) }
  catch { observer.observe(canvas) }
  const events = new AbortController()
  const { signal } = events
  reduced.addEventListener('change', sync, { signal })
  theme.addEventListener('change', sync, { signal })
  document.addEventListener('visibilitychange', sync, { signal })
  const themeObserver = new MutationObserver(sync)
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'class'] })
  const cleanup = () => {
    events.abort()
    observer.disconnect()
    themeObserver.disconnect()
    cancelAnimationFrame(frame)
  }
  window.addEventListener('pagehide', cleanup, { once: true })
  ;(document.documentElement as HTMLElement & { __bishengTideCleanup?: () => void }).__bishengTideCleanup = cleanup
}

const canvas = document.querySelector<HTMLCanvasElement>('canvas.side-wave')
if (canvas) mountTide(canvas)
