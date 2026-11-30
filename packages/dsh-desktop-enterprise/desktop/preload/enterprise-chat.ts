import { contextBridge, ipcRenderer } from 'electron'
import { observeEnterpriseModals } from './enterprise-modal'

let modals: ReturnType<typeof observeEnterpriseModals> | undefined
const refreshModals = (): void => modals?.refresh()
window.addEventListener('DOMContentLoaded', () => {
  modals = observeEnterpriseModals(open => ipcRenderer.send('enterprise-chat:modal', { open, path: window.location.pathname }))
  ipcRenderer.on('enterprise-chat:sync-modal', refreshModals)
}, { once: true })
window.addEventListener('pagehide', () => {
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
    ipcRenderer.send('enterprise-chat:running', { ids, path: window.location.pathname })
  },
  reportProjectConversationCreated(creation: unknown): void {
    ipcRenderer.send('enterprise-chat:project-conversation-created', { creation, path: window.location.pathname })
  },
  reportNavigation(navigation: unknown): void {
    ipcRenderer.send('enterprise-chat:navigation', { navigation, path: window.location.pathname })
  },
  reportKnowledgeDialog(open: unknown): void {
    if (typeof open === 'boolean') refreshModals()
  },
  reportLanding(landing: unknown): void {
    if (typeof landing === 'boolean') ipcRenderer.send('enterprise-chat:landing', { landing, path: window.location.pathname })
  },
  reportSettings(section: unknown): void {
    ipcRenderer.send('enterprise-chat:settings-ready', { section, path: window.location.pathname })
  },
  requestSettingsClose(): void {
    ipcRenderer.send('enterprise-chat:settings-close', { path: window.location.pathname })
  },
  requestSettingsFocus(direction: unknown): void {
    if (direction === 'previous' || direction === 'next') ipcRenderer.send('enterprise-chat:settings-focus', { direction, path: window.location.pathname })
  }
}))
