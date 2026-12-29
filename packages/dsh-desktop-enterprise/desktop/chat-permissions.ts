import { systemPreferences, type Session, type WebContents } from 'electron'
import { resolveEnterpriseUrl } from 'dsh-desktop-enterprise/deep-link'

type PermissionSession = Pick<Session, 'setPermissionCheckHandler' | 'setPermissionRequestHandler'>

/**
 * Permissions of the isolated Chat session. Hosted application windows share
 * this session, so the microphone belongs to one page only: the main frame of
 * the Chat view, on the workspace pages of the enterprise server, audio alone.
 */
export function installChatPermissions(
  session: PermissionSession,
  base: string,
  chatContents: () => WebContents | undefined
): void {
  const origin = new URL(base).origin
  const workspace = resolveEnterpriseUrl('/workspace', base).pathname

  function onWorkspace(rawUrl: string): boolean {
    try {
      const url = new URL(rawUrl)
      return url.origin === origin && url.username === '' && url.password === ''
        && (url.pathname === workspace || url.pathname.startsWith(workspace + '/'))
    } catch {
      return false
    }
  }

  function mayUseMicrophone(contents: WebContents | null, requestingUrl: string, isMainFrame: boolean, mediaTypes: readonly string[]): boolean {
    if (!contents || contents !== chatContents() || contents.isDestroyed()) return false
    // Chromium reports the bare origin in some requests; the page itself says where it is.
    try { if (new URL(requestingUrl).origin !== origin) return false } catch { return false }
    return isMainFrame && mediaTypes.length === 1 && mediaTypes[0] === 'audio' && onWorkspace(contents.getURL())
  }

  session.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
    if (permission === 'clipboard-sanitized-write') return requestingOrigin === origin
    if (permission !== 'media') return false
    // navigator.permissions.query() names the microphone as an audio check.
    if (!mayUseMicrophone(contents, details.requestingUrl ?? requestingOrigin, details.isMainFrame,
      details.mediaType ? [details.mediaType] : [])) return false
    // Not asked yet is not a refusal: the page keeps its button and the click asks.
    return process.platform !== 'darwin' || !['denied', 'restricted'].includes(systemPreferences.getMediaAccessStatus('microphone'))
  })

  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (permission === 'clipboard-sanitized-write') { callback(details.requestingUrl.startsWith(origin + '/')); return }
    const allowed = (): boolean => permission === 'media' && mayUseMicrophone(contents, details.requestingUrl,
      details.isMainFrame, 'mediaTypes' in details ? details.mediaTypes ?? [] : [])
    if (!allowed()) { callback(false); return }
    if (process.platform !== 'darwin') { callback(true); return }
    void systemPreferences.askForMediaAccess('microphone').then(
      // The view may have closed or moved on while the system asked.
      granted => callback(granted && allowed()),
      error => {
        console.warn('Enterprise Chat microphone request failed', error)
        callback(false)
      }
    )
  })
}
