import { contextBridge, ipcRenderer } from 'electron'
import { enterpriseChatPathname } from '../shared/enterprise-chat-path'
import { observeEnterpriseModals } from './enterprise-modal'

const basePath = decodeURIComponent(process.argv.find(value => value.startsWith('--dsh-enterprise-base-path='))?.slice('--dsh-enterprise-base-path='.length) ?? '/')
const pathname = (): string => enterpriseChatPathname(window.location.pathname, basePath)

let modals: ReturnType<typeof observeEnterpriseModals> | undefined
let themeObserver: MutationObserver | undefined
const refreshModals = (): void => modals?.refresh()
window.addEventListener('DOMContentLoaded', () => {
  const root = document.documentElement
  let previous: string | undefined
  const syncPrimary = () => {
    const primary = getComputedStyle(root).getPropertyValue('--primary').trim()
    if (primary === previous) return
    previous = primary
    ipcRenderer.send('enterprise-chat:primary', { primary, path: pathname() })
  }
  themeObserver = new MutationObserver(syncPrimary)
  themeObserver.observe(root, { attributes: true, attributeFilter: ['style', 'class'] })
  syncPrimary()
  modals = observeEnterpriseModals(open => ipcRenderer.send('enterprise-chat:modal', { open, path: pathname() }))
  ipcRenderer.on('enterprise-chat:sync-modal', refreshModals)
}, { once: true })
window.addEventListener('pagehide', () => {
  themeObserver?.disconnect()
  modals?.dispose()
  ipcRenderer.removeListener('enterprise-chat:sync-modal', refreshModals)
}, { once: true })

/** Presentation-only channel. Remote Chat receives no local execution or account APIs. */
contextBridge.exposeInMainWorld('dshChatPresentation', Object.freeze({
  onProfileChanged(listener: unknown): () => void {
    if (typeof listener !== 'function') throw new TypeError('Profile listener must be a function.')
    const receive = (): void => { (listener as () => void)() }
    ipcRenderer.on('enterprise-chat:profile-changed', receive)
    return () => { ipcRenderer.removeListener('enterprise-chat:profile-changed', receive) }
  },
  onProjectsChanged(listener: unknown): () => void {
    if (typeof listener !== 'function') throw new TypeError('Project listener must be a function.')
    const receive = (): void => { listener() }
    ipcRenderer.on('enterprise-chat:projects-changed', receive)
    return () => ipcRenderer.removeListener('enterprise-chat:projects-changed', receive)
  },
  onConversationRenamed(listener: unknown): () => void {
    if (typeof listener !== 'function') throw new TypeError('Rename listener must be a function.')
    const receive = (_event: Electron.IpcRendererEvent, detail: unknown): void => {
      const id = detail && typeof detail === 'object' ? (detail as { conversationId?: unknown }).conversationId : undefined
      if (typeof id === 'string') listener(id)
    }
    ipcRenderer.on('enterprise-chat:conversation-renamed', receive)
    return () => ipcRenderer.removeListener('enterprise-chat:conversation-renamed', receive)
  },
  /** Conversations whose replies or tasks are still running in this document. */
  reportRunning(ids: unknown): void {
    ipcRenderer.send('enterprise-chat:running', { ids, path: pathname() })
  },
  reportProjectConversationCreated(creation: unknown): void {
    ipcRenderer.send('enterprise-chat:project-conversation-created', { creation, path: window.location.pathname })
  },
  reportNavigation(navigation: unknown): void {
    ipcRenderer.send('enterprise-chat:navigation', { navigation, path: pathname() })
  },
  reportKnowledgeDialog(open: unknown): void {
    if (typeof open === 'boolean') refreshModals()
  },
  reportLanding(landing: unknown): void {
    if (typeof landing === 'boolean') ipcRenderer.send('enterprise-chat:landing', { landing, path: pathname() })
  },
  reportSettings(section: unknown): void {
    ipcRenderer.send('enterprise-chat:settings-ready', { section, path: pathname() })
  },
  requestSettingsClose(): void {
    ipcRenderer.send('enterprise-chat:settings-close', { path: pathname() })
  },
  requestSettingsFocus(direction: unknown): void {
    if (direction === 'previous' || direction === 'next') ipcRenderer.send('enterprise-chat:settings-focus', { direction, path: pathname() })
  }
}))

// Only marked first-party top-level documents speak the native protocol.
// The main process independently verifies the frame, deployment and login.
if (process.isMainFrame && window.location.protocol === 'https:' && /^\/workspace(?:\/|$)/.test(pathname()) &&
    new URLSearchParams(window.location.search).get('bsNativeCookie') === '1') {
  const channel = 'enterprise-chat:native-auth'
  contextBridge.exposeInMainWorld('BishengNativeAuth', Object.freeze({
    workspacePath: basePath.replace(/\/+$/, '') + '/workspace',
    postMessage(message: unknown) {
      if (typeof message === 'string' && message.length <= 1024) ipcRenderer.send(channel, message)
    }
  }))
  const receive = (_event: Electron.IpcRendererEvent, message: { type: string, seq: number }) => {
    if (!['sessionUpdated', 'sessionAccepted', 'sessionInvalidated'].includes(message.type) || !Number.isSafeInteger(message.seq)) return
    contextBridge.executeInMainWorld({
      func: (detail: unknown) => { window.dispatchEvent(new CustomEvent('bisheng:native-auth', { detail })) },
      args: [{ type: message.type, seq: message.seq }]
    })
  }
  ipcRenderer.on(channel, receive)
  window.addEventListener('pagehide', () => ipcRenderer.removeListener(channel, receive), { once: true })
}
