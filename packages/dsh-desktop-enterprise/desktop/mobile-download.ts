import QRCode from 'qrcode'

const OFFICIAL_DOWNLOAD = 'https://dshdesktop.com/zh/enterprise/#mobile-access'

export interface MobileAppState {
  qr: string
  /** Only an explicit false from a fresh, identity-checked profile permits promotion. */
  used?: boolean
}

// Only numeric coordinates enter the image. Include the four-module quiet zone.
function qrImage(url: string): string {
  const matrix = QRCode.create(url, { errorCorrectionLevel: 'M' }).modules
  const side = matrix.size + 8
  let path = ''
  for (let y = 0; y < matrix.size; y++) {
    let x = 0
    while (x < matrix.size) {
      if (!matrix.get(y, x)) { x++; continue }
      const start = x
      while (x < matrix.size && matrix.get(y, x)) x++
      path += `M${start + 4} ${y + 4.5}h${x - start}`
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" shape-rendering="crispEdges">
    <rect width="100%" height="100%" fill="white"/><path stroke="black" d="${path}"/></svg>`
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')
}

export interface MobileDownload extends MobileAppState { url: string }

export function readMobileDownload(body: unknown, productName?: string, previous?: MobileDownload): MobileDownload | undefined {
  const field = (body as { mobile_app?: unknown })?.mobile_app
  if (field !== undefined && (!field || typeof field !== 'object' || Array.isArray(field))) return
  const config = field as { download_url?: unknown; used?: unknown } | undefined
  const officialBrand = productName === 'BISHENG' || productName === 'BISHENG Dev'
  const url = config && Object.hasOwn(config, 'download_url') ? config.download_url : officialBrand ? OFFICIAL_DOWNLOAD : undefined
  if (typeof url !== 'string' || Buffer.byteLength(url) > 2048 || !/^https:\/\/[^/\\?#]/iu.test(url) || /[\s\\\u0000-\u001f\u007f]/u.test(url)) return
  try {
    const parsed = new URL(url)
    if (parsed.username || parsed.password) return
    const qr = previous?.url === url ? previous.qr : qrImage(url)
    return { url, qr, ...(typeof config?.used === 'boolean' ? { used: config.used } : {}) }
  } catch {
    // Invalid or unencodable enterprise URLs disable only this optional feature.
    return
  }
}
