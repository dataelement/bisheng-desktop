export interface EnterpriseChatPresentation {
  visible: boolean
  bounds: { x: number; y: number; width: number; height: number }
  theme: 'light' | 'dark'
  locale?: 'zh' | 'en'
  settings?: EnterpriseSettingsSection
  /** Keep the outgoing Work frame while the native landing gets a chance to paint. */
  landingHandoff?: true
  /** Measured Work landing input card width in host CSS pixels. */
  landingComposerWidth?: number
  /** Measured Work landing input card center relative to the host window in CSS pixels. */
  landingComposerCenter?: number
  /** Host surfaces and ink resolved from the active Harness theme; absent when they cannot be sampled. */
  palette?: EnterprisePalette
}

/** Ephemeral compositor backing for host overlays; never persisted or sent to the remote page. */
export interface EnterpriseChatFrame {
  dataURL: string
  bounds: EnterpriseChatPresentation['bounds']
}

/** Blank Chat geometry in host CSS pixels and optional visual details of its bottom controls. */
export interface EnterpriseChatLandingGeometry {
  title: EnterpriseChatPresentation['bounds']
  composer: EnterpriseChatPresentation['bounds']
  seat: EnterpriseChatPresentation['bounds']
  /** Closed selector's selected label, never an input or search value. */
  model?: { label: string; width: number }
  sendOpacity?: number
}

/** Roles the host samples from its own tokens; the embedded document never reads host CSS. */
export const ENTERPRISE_PALETTE_ROLES = ['surface', 'raised', 'strong', 'labelPrimary', 'labelSecondary', 'labelTertiary', 'borderBase', 'borderDeep'] as const
export type EnterprisePaletteRole = (typeof ENTERPRISE_PALETTE_ROLES)[number]
/** Opaque sRGB channels; translucent host tokens are flattened over the surface before they are sent. */
export type EnterprisePalette = Record<EnterprisePaletteRole, readonly [number, number, number]> & {
  /** Composer fill, sampled independently from page and card surfaces. */
  composer?: readonly [number, number, number]
  /** Opaque tint shared by the macOS window strip and the embedded Square banner. */
  squareBanner?: readonly [number, number, number]
  /** Mask retains alpha so the host and embedded dialog dim the same underlying content. */
  mask?: readonly [number, number, number, number]
}

function parseEnterprisePalette(value: unknown): EnterprisePalette | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object') throw new Error('Invalid Chat palette.')
  const input = value as Record<string, unknown>
  const entries = ENTERPRISE_PALETTE_ROLES.map((role): [EnterprisePaletteRole, readonly [number, number, number]] => {
    const channels = input[role]
    if (!Array.isArray(channels) || channels.length !== 3 || channels.some((channel) =>
      typeof channel !== 'number' || !Number.isInteger(channel) || channel < 0 || channel > 255
    )) throw new Error('Invalid Chat palette.')
    return [role, [channels[0] as number, channels[1] as number, channels[2] as number]]
  })
  const palette: EnterprisePalette = Object.fromEntries(entries) as Record<EnterprisePaletteRole, readonly [number, number, number]>
  for (const role of ['composer', 'squareBanner'] as const) {
    const channels = input[role]
    if (channels === undefined) continue
    if (!Array.isArray(channels) || channels.length !== 3 || channels.some(channel =>
      typeof channel !== 'number' || !Number.isInteger(channel) || channel < 0 || channel > 255
    )) throw new Error('Invalid Chat palette.')
    palette[role] = [channels[0], channels[1], channels[2]]
  }
  if (input.mask !== undefined) {
    const channels = input.mask
    if (!Array.isArray(channels) || channels.length !== 4 || channels.some((channel, index) =>
      typeof channel !== 'number' || !Number.isFinite(channel) || channel < 0 || channel > (index === 3 ? 1 : 255)
    )) throw new Error('Invalid Chat mask.')
    palette.mask = [channels[0], channels[1], channels[2], channels[3]]
  }
  return palette
}

export const ENTERPRISE_SETTINGS_SECTIONS = ['desktop-usage', 'ai-access', 'my-tasks', 'my-requests', 'notifications'] as const
export type EnterpriseSettingsSection = (typeof ENTERPRISE_SETTINGS_SECTIONS)[number]

export function parseEnterpriseSettingsSection(value: unknown): EnterpriseSettingsSection {
  const section = ENTERPRISE_SETTINGS_SECTIONS.find(item => item === value)
  if (!section) throw new Error('Invalid enterprise settings section.')
  return section
}

export interface EnterpriseChatViewState {
  brandPrimary?: string
  settingsProtocolVersion?: 1
  navigation?: EnterpriseNavigation
  path?: string
  epoch?: number
  /** Account metadata can change without changing the native view epoch or connection. */
  accountRevision?: number
  landing?: boolean
  conversationId?: string
  /** Stable, opaque enterprise identity for account-scoped desktop project storage. */
  projectScope?: string
  /** Project intent belongs to this particular blank cloud draft. */
  draftProjectId?: string
  connected?: boolean
  phase: 'idle' | 'loading' | 'ready' | 'error'
  error?: string
  documentFailed?: boolean
  settingsSection?: EnterpriseSettingsSection
  settingsReady?: boolean
  settingsFailure?: 'load' | 'unsupported'
  /** Cloud conversations the enterprise document reports as generating; absent until it reports any. */
  running?: string[]
}

export function parseChatPresentation(value: unknown): EnterpriseChatPresentation {
  if (!value || typeof value !== 'object') throw new Error('Chat presentation is required.')
  const input = value as Record<string, unknown>
  if (typeof input.visible !== 'boolean' || !['light', 'dark'].includes(String(input.theme))) {
    throw new Error('Invalid Chat presentation.')
  }
  if (input.locale !== undefined && input.locale !== 'zh' && input.locale !== 'en') {
    throw new Error('Invalid Chat locale.')
  }
  if (input.landingHandoff !== undefined && input.landingHandoff !== true) {
    throw new Error('Invalid Chat landing handoff.')
  }
  const landingComposerWidth = input.landingComposerWidth
  if (landingComposerWidth !== undefined && (typeof landingComposerWidth !== 'number' ||
      !Number.isFinite(landingComposerWidth) || landingComposerWidth <= 0 || landingComposerWidth > 20000)) {
    throw new Error('Invalid Chat landing composer width.')
  }
  const landingComposerCenter = input.landingComposerCenter
  if (landingComposerCenter !== undefined && (landingComposerWidth === undefined || typeof landingComposerCenter !== 'number' ||
      !Number.isFinite(landingComposerCenter) || landingComposerCenter < 0 || landingComposerCenter > 20000)) {
    throw new Error('Invalid Chat landing composer center.')
  }
  const settings = input.settings === undefined ? undefined : parseEnterpriseSettingsSection(input.settings)
  const palette = parseEnterprisePalette(input.palette)
  const bounds = input.bounds as Record<string, unknown> | undefined
  if (!bounds || ['x', 'y', 'width', 'height'].some((key) =>
    typeof bounds[key] !== 'number' || !Number.isFinite(bounds[key]) || Number(bounds[key]) < 0 || Number(bounds[key]) > 20000
  )) throw new Error('Invalid Chat bounds.')
  return {
    visible: input.visible,
    theme: input.theme as 'light' | 'dark',
    locale: input.locale,
    settings,
    ...(input.landingHandoff ? { landingHandoff: true } : {}),
    ...(landingComposerWidth === undefined ? {} : { landingComposerWidth }),
    ...(landingComposerCenter === undefined ? {} : { landingComposerCenter }),
    ...(palette ? { palette } : {}),
    bounds: { x: Number(bounds.x), y: Number(bounds.y), width: Number(bounds.width), height: Number(bounds.height) }
  }
}

export interface EnterpriseChatConversation {
  id: string
  title: string
  updatedAt: string
}
export interface EnterpriseChatHistory {
  epoch: number
  items: EnterpriseChatConversation[]
  hasMore: boolean
}
export function parseChatPage(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 10000) throw new Error('Invalid Chat page.')
  return value
}
export function parseChatId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/u.test(value)) throw new Error('Invalid Chat identity.')
  return value
}
/** BiSheng stores conversation names in message_session.name, a VARCHAR(255) column. */
export const CHAT_NAME_MAX_LENGTH = 255
export function parseChatName(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid Chat name.')
  const name = value.trim()
  if (!name || [...name].length > CHAT_NAME_MAX_LENGTH || /\p{Cc}/u.test(name)) throw new Error('Invalid Chat name.')
  return name
}
const MAX_RUNNING_CONVERSATIONS = 100
/** Activity is presentation data from the enterprise document, never an authorization signal. */
export function parseRunningConversations(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_RUNNING_CONVERSATIONS) throw new Error('Invalid Chat activity.')
  return [...new Set(value.map(parseChatId))].sort()
}

export interface EnterpriseNavigationEntry {
  kind?: 'builtin' | 'hosted' | 'external'
  layoutKey?: string
  applicationId?: string
  icon?: string
  apply?: boolean
  pending?: boolean
  id: string
  label: string
  path: string
  active: boolean
  primary: boolean
}
export interface WorkbenchBranding {
  welcomeMessage: string
  assistantIcon: { enabled: boolean; image: string }
}
export interface EnterpriseNavigation {
  v2?: { tenantId: string; userId: string; revision: string; inlineEditor?: boolean; homeAccess: 'granted' | 'apply' | 'hidden'; homePending?: boolean; state: 'ready' | 'loading' | 'error' }
  entries: EnterpriseNavigationEntry[]
  homeLabel: string
  settings?: { aiAccess: boolean }
  /** Outstanding approvals reported by the enterprise document; absent when it does not report them. */
  approvals?: { pending: number }
  branding?: WorkbenchBranding
}
const MAX_PENDING_APPROVALS = 9999
const modulePaths: Record<string, RegExp> = {
  capabilities: /^\/capabilities$/u,
  knowledge: /^\/knowledge$/u,
  channel: /^\/channel$/u,
  apps: /^\/apps(?:\/[a-zA-Z0-9_-]+)*$/u,
  skills: /^\/skills$/u,
  square: /^\/square$/u
}
const moduleGrants: Record<string, string> = { capabilities: 'home', knowledge: 'knowledge_space', channel: 'subscription', apps: 'apps', skills: 'home' }
/** A reported approval backlog is advisory presentation data, never an authorization signal. */
function parseEnterpriseApprovals(value: unknown): { pending: number } | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object') throw new Error('Invalid enterprise approvals summary.')
  const pending = (value as Record<string, unknown>).pending
  if (typeof pending !== 'number' || !Number.isInteger(pending) || pending < 0 || pending > MAX_PENDING_APPROVALS) {
    throw new Error('Invalid enterprise approvals summary.')
  }
  return { pending }
}

/** Only public welcome text and an HTTP image cross the presentation boundary. */
export function parseWorkbenchBranding(value: unknown): WorkbenchBranding {
  if (!value || typeof value !== 'object') throw new Error('Invalid workbench branding.')
  const input = value as Record<string, unknown>
  const icon = input.assistantIcon as Record<string, unknown> | undefined
  if (typeof input.welcomeMessage !== 'string' || !input.welcomeMessage.trim() || input.welcomeMessage.length > 1000 ||
      !icon || typeof icon.enabled !== 'boolean' || typeof icon.image !== 'string' || icon.image.length > 8192) {
    throw new Error('Invalid workbench branding.')
  }
  const image = new URL(icon.image)
  if (!['http:', 'https:'].includes(image.protocol) || image.username || image.password) throw new Error('Invalid workbench image.')
  return { welcomeMessage: input.welcomeMessage.trim(), assistantIcon: { enabled: icon.enabled, image: image.href } }
}
/** Validate presentation metadata from the isolated enterprise document. */
export function parseEnterpriseNavigation(value: unknown): EnterpriseNavigation {
  if (!value || typeof value !== 'object') throw new Error('Invalid enterprise navigation.')
  const input = value as Record<string, unknown>
  if (!Array.isArray(input.entries) || input.entries.length > Object.keys(modulePaths).length) throw new Error('Invalid enterprise entries.')
  const seen = new Set<string>()
  const entries = input.entries.map((entry: unknown): EnterpriseNavigationEntry => {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid enterprise entry.')
    const row = entry as Record<string, unknown>
    if (typeof row.id !== 'string' || !Object.hasOwn(modulePaths, row.id) || seen.has(row.id) ||
        typeof row.path !== 'string' || row.path.length > 256 ||
        !(modulePaths[row.id]?.test(row.path) || (moduleGrants[row.id] && row.path === `/menu-unavailable?plugin=${moduleGrants[row.id]}`)) ||
        typeof row.label !== 'string' || !row.label.trim() || row.label.length > 80 ||
        typeof row.active !== 'boolean' || typeof row.primary !== 'boolean') throw new Error('Invalid enterprise entry.')
    seen.add(row.id)
    return { id: row.id, path: row.path, label: row.label, active: row.active, primary: row.primary }
  })
  const settings = input.settings
  if (settings !== undefined && (!settings || typeof settings !== 'object' || !('aiAccess' in settings) || typeof settings.aiAccess !== 'boolean')) {
    throw new Error('Invalid enterprise settings capabilities.')
  }
  const approvals = parseEnterpriseApprovals(input.approvals)
  const modules = input.navigationV2 === undefined ? { entries } : parseNavigationV2(input.navigationV2)
  return { ...(approvals ? { approvals } : {}), ...modules, homeLabel: typeof input.homeLabel === 'string' ? input.homeLabel.slice(0, 80) : '', ...(input.branding === undefined ? {} : { branding: parseWorkbenchBranding(input.branding) }), ...(settings && typeof settings === 'object' && 'aiAccess' in settings ? { settings: { aiAccess: settings.aiAccess === true } } : {}) }
}

const builtinRoutes = new Map<string, readonly [string, string]>([
  ['knowledge_space', ['knowledge', '/knowledge']],
  ['subscription', ['channel', '/channel']],
  ['apps', ['apps', '/apps']],
  ['capabilities', ['capabilities', '/capabilities']],
  ['square', ['square', '/square']]
] as const)

function parseNavigationV2(raw: unknown): Pick<EnterpriseNavigation, 'entries' | 'v2'> {
  const invalid = new Error('Invalid navigation v2.')
  if (!raw || typeof raw !== 'object') throw invalid
  const { version, userId, tenantId, revision, entries, state, homeAccess, homePending, inlineEditor } = raw as Record<string, unknown>
  if (version !== 2 || typeof userId !== 'string' || typeof tenantId !== 'string' ||
      typeof revision !== 'string' || !Array.isArray(entries) ||
      (state !== 'loading' && state !== 'ready' && state !== 'error') ||
      (homeAccess !== 'apply' && homeAccess !== 'granted' && homeAccess !== 'hidden')) throw invalid
  if (state !== 'ready') return { entries: [], v2: { userId, tenantId, revision, state, homeAccess: 'hidden' } }
  if (!userId || !tenantId) throw invalid
  const seen = new Set<string>()
  return { v2: { userId, tenantId, revision, state, homeAccess, ...(inlineEditor === 'groups' && { inlineEditor: true }), ...(homeAccess === 'apply' && homePending === true ? { homePending: true } : {}) }, entries: entries.map((item: unknown): EnterpriseNavigationEntry => {
    if (!item || typeof item !== 'object') throw invalid
    const { kind, id, icon, label, active, group, access, pending } = item as Record<string, unknown>
    if (typeof id !== 'string' || typeof label !== 'string' || !label.trim() || typeof active !== 'boolean' ||
        (group !== 'sidebar' && group !== 'more') || (access !== 'granted' && access !== 'apply') ||
        (kind !== 'builtin' && kind !== 'hosted' && kind !== 'external')) throw invalid
    const presentation = { ...(inlineEditor === 'groups' && { layoutKey: kind + ':' + id }), label, active, primary: group === 'sidebar', icon: typeof icon === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(icon) ? icon : '' }
    const identity = kind + '_' + id
    if (seen.has(identity)) throw invalid
    seen.add(identity)
    if (kind === 'builtin') {
      const route = builtinRoutes.get(id)
      if (!route) throw invalid
      const apply = access === 'apply'
      return { ...presentation, kind, id: route[0], apply, ...(apply && pending === true ? { pending: true } : {}), path: apply ? '/menu-unavailable?plugin=' + id : route[1] }
    }
    if (access !== 'granted') throw invalid
    return { ...presentation, kind, id: parseChatId(identity), applicationId: parseChatId(id), path: '' }
  }) }
}
