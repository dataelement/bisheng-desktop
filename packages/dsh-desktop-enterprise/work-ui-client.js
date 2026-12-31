/** Enterprise Chat/Work composition migrated from V1.3.1; public desktop UI remains upstream-owned. */
export function createWorkUi(React, primitives = {}) {
  const { Menu, MenuItemButton, MenuSurface, useAnchoredMaxHeight, Modal, Button, Tooltip, HoverCard, StateDot, relativeTime,
    IconCheckOutlineRegular, IconChevronRightOutlineRegular, IconClockOutlineRegular, IconEditOutlineRegular, IconEllipsisOutlineRegular, IconFolderCloseRegular,
    IconFolderOpenRegular, IconNewChatOutlineRegular, IconPinFillRegular, IconPinOutlineRegular, IconPluginPinwheelOutlineRegular, IconPlusOutlineRegular, IconSparkleRegular,
    IconTrashOutlineRegular, IconTriangleRightFillRegular, focusWithoutRing } = primitives
    // Paths are copied from build/bisheng-logo-mark.svg. Keeping the browser
    // occupant self-contained makes it replayable when Harness loads plugins
    // from an installed Profile rather than the repository.
    const BISHENG_MARK_PATHS = [
      'M697.188 502.5H764.315C801.418 502.5 831.503 532.585 831.503 569.688V578.317C831.503 615.42 794.4 645.505 764.315 645.505H697.188C660.085 645.505 630 608.402 630 578.317V569.688C630 532.585 667.102 502.5 697.188 502.5Z',
      'M965.863 502.5H1503.17C1540.27 502.5 1570.36 532.585 1570.36 569.688V578.317C1570.36 615.42 1533.25 645.505 1503.17 645.505H965.863C928.761 645.505 898.676 608.402 898.676 578.317V569.688C898.676 532.585 935.778 502.5 965.863 502.5Z',
      'M764.363 752.749H1704.69C1741.79 752.749 1771.88 782.834 1771.88 819.936V828.566C1771.88 865.668 1734.78 895.754 1704.69 895.754H764.363C727.261 895.754 697.176 858.651 697.176 828.566V819.936C697.176 782.834 734.278 752.749 764.363 752.749Z',
      'M764.363 1003H1436.01C1473.12 1003 1503.2 1033.09 1503.2 1070.19V1078.82C1503.2 1115.92 1466.1 1146.01 1436.01 1146.01H764.363C727.261 1146.01 697.176 1108.91 697.176 1078.82V1070.19C697.176 1033.09 734.278 1003 764.363 1003Z',
      'M764.363 1253.26H1570.35C1607.45 1253.26 1637.53 1283.34 1637.53 1320.44V1329.07C1637.53 1366.18 1600.43 1396.26 1570.35 1396.26H764.363C727.261 1396.26 697.176 1359.16 697.176 1329.07V1320.44C697.176 1283.34 734.278 1253.26 764.363 1253.26Z',
      'M764.363 1503.5H1704.69C1741.79 1503.5 1771.88 1533.59 1771.88 1570.69V1579.32C1771.88 1616.42 1734.78 1646.51 1704.69 1646.51H764.363C727.261 1646.51 697.176 1609.41 697.176 1579.32V1570.69C697.176 1533.59 734.278 1503.5 764.363 1503.5Z',
      'M697.188 1753.76H1234.49C1271.6 1753.76 1301.68 1783.84 1301.68 1820.94V1829.57C1301.68 1866.68 1264.58 1896.76 1234.49 1896.76H697.188C660.085 1896.76 630 1859.66 630 1829.57V1820.94C630 1783.84 667.102 1753.76 697.188 1753.76Z',
      'M1436.04 1753.76H1503.17C1540.27 1753.76 1570.36 1783.84 1570.36 1820.94V1829.57C1570.36 1866.68 1533.26 1896.76 1503.17 1896.76H1436.04C1398.94 1896.76 1368.86 1859.66 1368.86 1829.57V1820.94C1368.86 1783.84 1405.96 1753.76 1436.04 1753.76Z'
    ]

    function BishengMark(props = {}) {
      const { size = 17, ...svgProps } = props
      return React.createElement(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 2400 2400',
          fill: 'none',
          'aria-hidden': 'true',
          ...svgProps
        },
        React.createElement('rect', { width: 2400, height: 2400, rx: 360, fill: '#000000' }),
        ...BISHENG_MARK_PATHS.map((d, index) =>
          React.createElement('path', { key: index, d, fill: 'white' })
        )
      )
    }

    function ConversationBrandMark({ navigation, ...props }) {
      const state = React.useSyncExternalStore(navigation.subscribe, navigation.snapshot)
      const icon = state.navigation?.branding?.assistantIcon
      const [failedImage, setFailedImage] = React.useState(null)
      if (icon?.enabled === false) return null
      if (icon?.image && failedImage !== icon.image) {
        return React.createElement('img', { width: props.size, height: props.size, className: props.className,
          src: icon.image, alt: '', style: { objectFit: 'contain', flex: 'none' }, referrerPolicy: 'no-referrer',
          onError: () => setFailedImage(icon.image) })
      }
      return BishengMark(props)
    }

    function ConversationBrandTitle({ navigation, t }) {
      const state = React.useSyncExternalStore(navigation.subscribe, navigation.snapshot)
      return React.createElement('span', { 'data-dsh-welcome-title': true }, state.navigation?.branding?.welcomeMessage || t('welcomeMessage'))
    }

function createSessionRequest(run) {
      let state = null
      let active = true
      const listeners = new Set()
      const publish = (next) => {
        state = next
        listeners.forEach(listener => listener())
      }
      return {
        subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
        getSnapshot: () => state,
        request: (sessionId, displayTitle, context) => {
          if (active && state === null) publish({ sessionId, displayTitle, context, busy: false, error: null })
        },
        close: () => { if (state && state.busy === false) publish(null) },
        confirm: async (input) => {
          if (state === null || state.busy || active === false) return
          const pending = { ...state, busy: true, error: null }
          publish(pending)
          try {
            await run(pending.sessionId, pending.context, input)
            if (active && state === pending) publish(null)
          } catch (reason) {
            if (active && state === pending) {
              publish({ ...pending, busy: false, error: reason instanceof Error ? reason.message : String(reason) })
            }
          }
        },
        reset: () => publish(null),
        dispose: () => { active = false; publish(null); listeners.clear() }
      }
    }

function DeleteSessionDialog({ deletion, t }) {
      const request = React.useSyncExternalStore(deletion.subscribe, deletion.getSnapshot)
      return React.createElement(Modal, {
        open: request !== null,
        onClose: deletion.close,
        title: t('title'),
        closeLabel: t('close'),
        description: request ? t('description', { name: request.displayTitle || request.sessionId }) : '',
        footer: request && React.createElement(React.Fragment, null,
          React.createElement(Button, {
            variant: 'outline', disabled: request.busy, onClick: deletion.close,
            'data-modal-autofocus': true
          }, t('cancel')),
          React.createElement(Button, {
            variant: 'primary', disabled: request.busy, onClick: () => { void deletion.confirm() }
          }, t(request.busy ? 'pending' : 'confirm')))
      }, request?.busy && React.createElement('p', { role: 'status' }, t('pending')),
      request && request.error !== null && React.createElement('div', { role: 'alert' },
        React.createElement('p', null, t('failed')),
        React.createElement('p', null, request.error)))
    }

function RenameChatDialog({ renaming, t }) {
      const request = React.useSyncExternalStore(renaming.subscribe, renaming.getSnapshot)
      if (request === null) return null
      return React.createElement(RenameChatForm, { key: `${request.context}:${request.sessionId}`, request, renaming, t })
    }

function RenameChatForm({ request, renaming, t }) {
      const [draft, setDraft] = React.useState(request.displayTitle)
      const composing = React.useRef(false)
      const trimmed = draft.trim()
      const blocked = request.busy || trimmed === ''
      const confirm = () => { if (!blocked) void renaming.confirm(trimmed) }
      return React.createElement(Modal, {
        open: true,
        onClose: renaming.close,
        title: t('title'),
        closeLabel: t('close'),
        footer: React.createElement(React.Fragment, null,
          React.createElement(Button, { variant: 'outline', disabled: request.busy, onClick: renaming.close }, t('cancel')),
          React.createElement(Button, { variant: 'primary', disabled: blocked, onClick: confirm }, t(request.busy ? 'pending' : 'confirm')))
      },
      React.createElement('input', {
        className: 'dshChatRenameInput', value: draft, maxLength: CHAT_NAME_MAX_LENGTH, 'aria-label': t('name'),
        'data-modal-autofocus': true, disabled: request.busy,
        onFocus: event => event.target.select(),
        onChange: event => setDraft(event.target.value),
        onCompositionStart: () => { composing.current = true },
        onCompositionEnd: () => { composing.current = false },
        onKeyDown: event => {
          if (event.key === 'Enter' && !composing.current) { event.preventDefault(); confirm() }
        }
      }),
      request.busy && React.createElement('p', { role: 'status', className: 'dshChatRenameStatus' }, t('pending')),
      request.error !== null && React.createElement('div', { role: 'alert', className: 'dshChatRenameError' },
        React.createElement('p', null, t('failed')),
        React.createElement('p', null, request.error)))
    }

const CLOUD_DELETE_NS = 'desktop.cloudChatDelete';

const CLOUD_DELETE_COPY = {
      zh: { menu: '删除', actions: '会话操作', title: '删除会话', close: '关闭', cancel: '取消', confirm: '删除会话', description: '确定删除“{name}”？会话及其聊天记录将被永久删除。', pending: '正在删除会话…', failed: '删除失败，请重试。' },
      en: { menu: 'Delete', actions: 'Conversation actions', title: 'Delete conversation', close: 'Close', cancel: 'Cancel', confirm: 'Delete conversation', description: 'Permanently delete “{name}” and its chat history?', pending: 'Deleting conversation…', failed: 'Deletion failed. Please try again.' }
    };

const CLOUD_RENAME_NS = 'desktop.cloudChatRename';

const CLOUD_RENAME_COPY = {
      zh: { title: '重命名会话', name: '会话名称', close: '关闭', cancel: '取消', confirm: '重命名', pending: '正在重命名…', failed: '重命名失败，请重试。' },
      en: { title: 'Rename conversation', name: 'Conversation name', close: 'Close', cancel: 'Cancel', confirm: 'Rename', pending: 'Renaming…', failed: 'Rename failed. Please try again.' }
    };

const CHAT_NAME_MAX_LENGTH = 255;

const PROJECTS_NS = 'desktop.chatProjects';

const PROJECTS_COPY = {
      zh: { title: '对话项目', create: '新建项目', rename: '重命名项目', remove: '删除项目', actions: '项目操作', startChat: '在此项目新建对话', empty: '暂无对话', name: '项目名称', nameHelp: '请输入 1–30 个字符', cancel: '取消', save: '保存', close: '关闭', move: '移入项目', moveOut: '移出项目', deleteHelp: '删除“{name}”后，其中的对话将移回对话列表，聊天记录会保留。', failed: '项目保存失败，请重试。', unavailable: '项目数据无法读取，点击重试。', retry: '重试' },
      en: { title: 'Chat Project', create: 'New project', rename: 'Rename project', remove: 'Delete project', actions: 'Project actions', startChat: 'New chat in this project', empty: 'No conversations yet', name: 'Project name', nameHelp: 'Enter 1–30 characters', cancel: 'Cancel', save: 'Save', close: 'Close', move: 'Move to project', moveOut: 'Move out of project', deleteHelp: 'Delete “{name}”? Its conversations will return to the conversation list. Chat history will be kept.', failed: 'Could not save projects. Please try again.', unavailable: 'Could not read projects. Retry.', retry: 'Retry' }
    };

function createChatProjects() {
      const empty = () => ({ projects: [], assignments: {} })
      let state = { scope: undefined, epoch: undefined, ...empty(), expanded: {}, rows: {}, assigning: new Set(), editor: null, phase: 'idle', error: null, busy: false, revision: '0', connection: 'live', migrationAvailable: false, migrationPhase: 'idle', migrationResult: null, migrationDetails: [], search: { query: '', items: [], phase: 'idle', nextCursor: null } }
      const listeners = new Set()
      let readPending, reading = false, disposed = false
      let generation = 0, searchRequest = 0
      let migrationRun, migrationTimer, migrationAttempt = 0
      const rowRequests = new Map()
      // Conversation renames this session; a page requested before one finished still carries the old title.
      const renames = new Map()
      let renameMark = 0
      const renamedSince = (mark, items) => items.map(item => {
        const rename = renames.get(item.id)
        return rename && rename.mark > mark ? { ...item, title: rename.title, updatedAt: rename.updatedAt } : item
      })
      const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,255}$/u.test(value)
      const publish = patch => { state = { ...state, ...patch }; listeners.forEach(fn => fn()) }
      const legacyKey = () => 'desktop.chatProjects.v1:' + state.scope
      const same = (scope, epoch) => !disposed && state.scope === scope && state.epoch === epoch
      const apply = snapshot => {
        if (!snapshot || snapshot.epoch !== state.epoch || !state.scope || disposed) return
        if (!Array.isArray(snapshot.projects) || !snapshot.assignments || !/^(0|[1-9]\d*)$/u.test(snapshot.revision || '')) { publish({ phase: 'error', error: 'unsupported' }); return }
        if (BigInt(snapshot.revision) < BigInt(state.revision)) return
        const changed = snapshot.revision !== state.revision
        const recovered = (snapshot.connection === 'live' && state.connection !== 'live') || (snapshot.phase === 'ready' && state.phase === 'error')
        publish({ projects: snapshot.projects, assignments: snapshot.assignments, phase: snapshot.phase, connection: snapshot.connection, revision: snapshot.revision, identity: snapshot.identity, identityLabel: snapshot.identityLabel, error: snapshot.error || null })
        if (snapshot.phase === 'ready') void migrate()
        if (changed || recovered) {
          for (const id of Object.keys(state.expanded)) if (state.expanded[id]) void load(id)
          if (state.search.query) void search(state.search.query)
        }
      }
      const read = async () => {
        if (!state.scope || !Number.isSafeInteger(state.epoch) || disposed) return
        if (reading) return readPending
        if (typeof window.dshEnterpriseChat?.projectsState !== 'function') { publish({ phase: 'error', error: 'unsupported' }); return }
        const scope = state.scope, epoch = state.epoch, request = generation
        reading = true
        readPending = (async () => {
          try {
            const snapshot = await window.dshEnterpriseChat.projectsState()
            if (same(scope, epoch) && request === generation) apply(snapshot)
          } catch { if (same(scope, epoch) && request === generation) publish({ phase: 'error', error: 'unavailable' }) }
          finally { if (request === generation) { reading = false; readPending = undefined } }
        })()
        return readPending
      }
      const load = async (id, more = false) => {
        if (!state.scope || !state.projects.some(project => project.id === id)) return
        const scope = state.scope, epoch = state.epoch
        const previous = state.rows[id] || { items: [], nextCursor: null, phase: 'idle' }
        if (more && !previous.nextCursor) return
        const request = (rowRequests.get(id) || 0) + 1, mark = renameMark
        rowRequests.set(id, request)
        publish({ rows: { ...state.rows, [id]: { ...previous, phase: 'loading' } } })
        try {
          const page = await window.dshEnterpriseChat.projectConversations({ project_id: id, ...(more ? { cursor: previous.nextCursor } : {}) }, epoch)
          if (!same(scope, epoch) || rowRequests.get(id) !== request) return
          if (page.epoch !== epoch || BigInt(page.revision) < BigInt(state.revision)) { void load(id); return }
          const items = renamedSince(mark, [...new Map([...(more ? previous.items : []), ...page.items].map(item => [item.id, item])).values()])
          publish({ rows: { ...state.rows, [id]: { items, nextCursor: page.nextCursor, phase: 'ready', revision: page.revision } } })
        } catch {
          if (same(scope, epoch) && rowRequests.get(id) === request) publish({ rows: { ...state.rows, [id]: { ...previous, phase: 'error' } } })
        }
      }
      const search = async (query, more = false) => {
        query = String(query || '').trim()
        const request = ++searchRequest, scope = state.scope, epoch = state.epoch, mark = renameMark
        const previous = state.search
        if (!query || !scope) { publish({ search: { query, items: [], phase: 'idle', nextCursor: null } }); return }
        if (more && !previous.nextCursor) return
        publish({ search: { ...previous, query, phase: 'loading' } })
        try {
          const page = await window.dshEnterpriseChat.projectConversations({ query, ...(more ? { cursor: previous.nextCursor } : {}) }, epoch)
          if (!same(scope, epoch) || request !== searchRequest || page.epoch !== epoch) return
          const items = renamedSince(mark, [...new Map([...(more ? previous.items : []), ...page.items].map(item => [item.id, item])).values()])
          publish({ search: { query, items, phase: 'ready', nextCursor: page.nextCursor } })
        } catch { if (same(scope, epoch) && request === searchRequest) publish({ search: { ...previous, query, phase: 'error' } }) }
      }
      const action = async operation => {
        const scope = state.scope, epoch = state.epoch
        if (!scope || !Number.isSafeInteger(epoch)) throw new Error('Project identity unavailable.')
        const result = await window.dshEnterpriseChat.projectAction(operation, epoch)
        if (!same(scope, epoch) || result.epoch !== epoch) throw new Error('Project identity changed.')
        await read()
        return result
      }
      const importLegacy = async () => {
        const scope = state.scope, epoch = state.epoch
        const raw = window.localStorage.getItem(legacyKey())
        if (!raw || raw.length > 4 * 1024 * 1024) throw new Error('Invalid legacy project data.')
        const data = JSON.parse(raw)
        if (!data || !Array.isArray(data.projects) || !data.assignments || typeof data.assignments !== 'object' || Array.isArray(data.assignments)) throw new Error('Invalid legacy project data.')
        let skipped = 0
        const details = []
        const projects = data.projects.flatMap((project, index) => {
          if (!project || !validId(project.id) || typeof project.name !== 'string' || !project.name.trim() || project.name.trim().length > 30) { skipped++; details.push({ id: '#' + (index + 1), status: 'invalid_local_data' }); return [] }
          return [{ legacy_id: project.id, name: project.name.trim() }]
        })
        const memberships = Object.entries(data.assignments).flatMap(([chat_id, legacy_project_id]) => {
          if (!validId(chat_id) || chat_id === 'new' || typeof legacy_project_id !== 'string') { skipped++; details.push({ id: chat_id, status: 'invalid_local_data' }); return [] }
          return [{ chat_id, legacy_project_id }]
        })
        // One request carries the whole record (server cap 100 projects / 2000 memberships).
        // The server imports a project only when this account owns one of its conversations,
        // under a deterministic id, so a retry after a lost response creates no duplicate.
        for (const extra of projects.slice(100)) { skipped++; details.push({ id: extra.legacy_id, status: 'invalid_local_data' }) }
        const kept = new Set(projects.slice(0, 100).map(project => project.legacy_id))
        const keptMembers = memberships.filter(member => kept.has(member.legacy_project_id))
        for (const extra of keptMembers.slice(2000)) { skipped++; details.push({ id: extra.chat_id, status: 'invalid_local_data' }) }
        if (!same(scope, epoch)) throw new Error('Project identity changed.')
        const result = await action({ operation: 'import', projects: projects.slice(0, 100), memberships: keptMembers.slice(0, 2000) })
        const reported = (result.outcome.items || []).filter(item => !['imported', 'already_imported'].includes(item.status))
        skipped += reported.length
        details.push(...reported.map(item => ({ id: item.chat_id || item.legacy_id || '', status: item.status })))
        if (!same(scope, epoch)) return
        window.localStorage.setItem('desktop.chatProjects.importDone.v1:' + scope, '1')
        publish({ migrationAvailable: false, migrationPhase: 'done', migrationResult: skipped, migrationDetails: details })
      }
      const migrate = async () => {
        if (!state.migrationAvailable || state.phase !== 'ready' || migrationRun || migrationTimer || disposed) return
        const scope = state.scope, epoch = state.epoch, token = {}
        migrationRun = token
        publish({ migrationPhase: 'busy' })
        try { await importLegacy(); if (same(scope, epoch)) migrationAttempt = 0 }
        catch {
          if (same(scope, epoch)) {
            publish({ migrationPhase: 'error' })
            migrationTimer = setTimeout(() => { migrationTimer = undefined; void migrate() }, [2000, 5000, 10000, 30000][Math.min(migrationAttempt++, 3)])
          }
        } finally { if (migrationRun === token) migrationRun = undefined }
      }
      return {
        snapshot: () => state,
        subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) },
        apply, reload: read, load, search,
        setScope(scope, epoch) {
          scope = validId(scope) ? scope : undefined
          if (scope === state.scope && epoch === state.epoch) { if (scope && state.phase === 'idle') void read(); return }
          generation++; searchRequest++; rowRequests.clear(); renames.clear(); reading = false; readPending = undefined
          clearTimeout(migrationTimer); migrationTimer = undefined; migrationRun = undefined; migrationAttempt = 0
          let migrationAvailable = false
          try { migrationAvailable = !!scope && window.localStorage.getItem('desktop.chatProjects.v1:' + scope) !== null && !window.localStorage.getItem('desktop.chatProjects.importDone.v1:' + scope) }
          catch { /* Import availability cannot block server projects. Original keys remain intact. */ }
          publish({ scope, epoch, ...empty(), expanded: {}, rows: {}, assigning: new Set(), editor: null, busy: false, phase: scope ? 'loading' : 'idle', error: null, revision: '0', connection: 'live', migrationAvailable, migrationPhase: 'idle', migrationResult: null, migrationDetails: [], search: { query: '', items: [], phase: 'idle', nextCursor: null } })
          if (scope) void read()
        },
        async assign(id, projectId) {
          if (!validId(id) || id === 'new' || state.phase !== 'ready' || state.assigning.has(id) ||
            (projectId && (!state.projects.some(project => project.id === projectId) || state.assignments[id] === projectId))) return false
          const scope = state.scope, epoch = state.epoch
          publish({ assigning: new Set([...state.assigning, id]), error: null })
          try {
            await action({ operation: 'assign', chat_id: id, project_id: projectId || null })
            return same(scope, epoch)
          } catch {
            if (same(scope, epoch)) publish({ error: 'failed' })
            return false
          } finally {
            if (same(scope, epoch)) {
              const assigning = new Set(state.assigning)
              assigning.delete(id)
              publish({ assigning })
            }
          }
        },
        /** Conversations a project page or the current search shows; the host still checks its own routes. */
        lists(id) {
          return Object.hasOwn(state.assignments, id) || state.search.items.some(item => item.id === id) ||
            Object.values(state.rows).some(page => page.items.some(item => item.id === id))
        },
        /** Project pages keep creation order and are not reread on rename, so patch them and the search in place. */
        renamed(id, title, updatedAt) {
          renames.set(id, { title, updatedAt, mark: ++renameMark })
          const patch = items => items.map(item => item.id === id ? { ...item, title, updatedAt } : item)
          publish({
            rows: Object.fromEntries(Object.entries(state.rows).map(([project, page]) => [project, { ...page, items: patch(page.items) }])),
            search: { ...state.search, items: patch(state.search.items) }
          })
        },
        toggle(id) {
          const expanded = { ...state.expanded, [id]: !state.expanded[id] }
          publish({ expanded })
          if (expanded[id]) void load(id)
        },
        reveal(id) {
          if (!state.projects.some(project => project.id === id)) return
          publish({ expanded: { ...state.expanded, [id]: true } })
          void load(id)
        },
        edit(mode, id, title) {
          if (mode !== 'import' && state.phase === 'ready') publish({ editor: { mode, id, title, draftProjectId: crypto.randomUUID() }, error: null })
        },
        close() { if (!state.busy) publish({ editor: null, error: null }) },
        showImportResults() { publish({ editor: { mode: 'import', done: true, limit: 50 }, error: null }) },
        moreImportResults() { if (state.editor) publish({ editor: { ...state.editor, limit: (state.editor.limit || 50) + 50 } }) },
        async confirm(name = '') {
          const editor = state.editor, scope = state.scope, epoch = state.epoch
          if (!editor || editor.done || state.busy) return
          const trimmed = name.trim()
          if (['create', 'rename'].includes(editor.mode) && (!trimmed || trimmed.length > 30)) return
          publish({ busy: true, error: null })
          try {
            let operation
            {
              // draftProjectId is minted once per dialog, so retrying a create after a lost response returns the same project.
              if (editor.mode === 'create') operation = { operation: 'create', project_id: editor.draftProjectId, name: trimmed, ...(editor.id ? { chat_id: editor.id } : {}) }
              else if (editor.mode === 'rename') operation = { operation: 'rename', project_id: editor.id, name: trimmed }
              else if (editor.mode === 'remove') operation = { operation: 'delete', project_id: editor.id }
              if (!operation) return
              const result = await action(operation)
              if (result.outcome.project_id && operation.operation === 'create') { publish({ expanded: { ...state.expanded, [result.outcome.project_id]: true } }); void load(result.outcome.project_id) }
            }
            if (same(scope, epoch)) publish({ editor: null, error: null })
          } catch { if (same(scope, epoch)) publish({ error: 'failed' }) }
          finally { if (same(scope, epoch)) publish({ busy: false }) }
        },
        dispose() { disposed = true; clearTimeout(migrationTimer); generation++; searchRequest++; rowRequests.clear(); listeners.clear() }
      }
    }

function ChatProjectDialog({ store, state, t }) {
      const request = state.editor
      const [name, setName] = React.useState(request.mode === 'rename' ? request.title : '')
      const naming = request.mode === 'create' || request.mode === 'rename'
      const valid = !naming || (name.trim().length > 0 && name.trim().length <= 30)
      const formId = React.useId()
      return React.createElement(Modal, {
        open: true, onClose: store.close, title: t(request.mode), closeLabel: t('close'),
        description: request.mode === 'remove' ? t('deleteHelp', { name: request.title }) : undefined,
        footer: React.createElement(React.Fragment, null,
          React.createElement(Button, { variant: 'outline', disabled: state.busy, onClick: store.close, 'data-modal-autofocus': request.mode === 'remove' || undefined }, t('cancel')),
          !request.done && React.createElement(Button, { variant: 'primary', type: 'submit', form: formId, disabled: !valid || state.busy }, t(state.busy ? 'pending' : request.mode === 'remove' ? 'remove' : request.mode === 'import' ? 'import' : 'save')))
      }, React.createElement('form', { id: formId, className: 'dshChatProjectForm', onSubmit: event => { event.preventDefault(); if (valid) store.confirm(name) } },
        naming && React.createElement('label', null, t('name'), React.createElement('input', { value: name, disabled: state.busy, maxLength: 30, required: true,
          placeholder: t('nameHelp'), 'aria-label': t('name'), 'data-modal-autofocus': true, onChange: event => setName(event.target.value) })),
        state.busy && React.createElement('p', { role: 'status' }, t('pending')),
        request.mode === 'import' && request.done && React.createElement('p', { role: 'status' }, t('importDone', { count: state.migrationResult })),
        request.mode === 'import' && state.migrationDetails.length > 0 && React.createElement('ul', null, ...state.migrationDetails.slice(0, request.limit || 50).map((item, index) => React.createElement('li', { key: index }, item.id + ': ' + t('importReason_' + (['not_owned', 'cloud_membership_kept', 'conversation_unavailable', 'invalid_local_data'].includes(item.status) ? item.status : 'unknown'))))),
        request.mode === 'import' && state.migrationDetails.length > (request.limit || 50) && React.createElement(Button, { type: 'button', variant: 'outline', onClick: store.moreImportResults }, t('moreResults')),
        state.error && React.createElement('p', { role: 'alert' }, t(state.error))))
    }

function useSidebarRowMenu() {
      const [source, setSource] = React.useState(null)
      const open = (event, input) => {
        if (event.defaultPrevented || event.target.closest('[role="menu"]')) return
        event.preventDefault()
        event.stopPropagation()
        setSource(input)
      }
      return {
        open: source !== null,
        fromKeyboard: source === 'keyboard',
        close: () => setSource(null),
        closeOnPointerLeave: source === 'pointer',
        toggle: event => setSource(current => current ? null : event.detail ? 'pointer' : 'keyboard'),
        onContextMenu: event => open(event, 'pointer'),
        onKeyDown: event => {
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) open(event, 'keyboard')
        }
      }
    }

function ChatProjectRow({ project, chats, state, currentChat, navigation, t, projectText, deleteText, now }) {
      const menu = useSidebarRowMenu()
      const store = navigation.projects
      const open = !!state.expanded[project.id]
      const page = state.rows[project.id]
      // Keep the last confirmed empty state visible while the page refreshes.
      const empty = chats.length === 0 && page?.revision !== undefined && page.phase !== 'error'
      const panelId = React.useId()
      const current = state.assignments[currentChat] === project.id
      return React.createElement('div', { className: 'dshChatProject', 'data-chat-project': project.id },
        React.createElement('div', { className: 'dshSidebarItem dshChatProjectHeading', 'data-menu-open': menu.open || undefined, onContextMenu: menu.onContextMenu, onKeyDown: menu.onKeyDown },
          React.createElement('button', { type: 'button', className: 'dshChatProjectToggle', 'aria-expanded': open, 'aria-controls': open ? panelId : undefined, onClick: () => store.toggle(project.id), title: project.name },
            React.createElement('span', { className: 'dshChatProjectFolder', 'data-current': current || undefined, 'aria-hidden': true },
              React.createElement(open ? IconFolderOpenRegular : IconFolderCloseRegular)),
            React.createElement('span', { className: 'dshChatProjectChevron', 'aria-hidden': true }, React.createElement(IconTriangleRightFillRegular)),
            React.createElement('span', { className: 'dshChatProjectName' }, project.name)),
          React.createElement('div', { className: 'dshSidebarItemTools' },
            React.createElement(Menu, { open: menu.open, onClose: menu.close, closeOnPointerLeave: menu.closeOnPointerLeave, portal: true, align: 'end', autoFocus: true, dense: true,
              anchor: React.createElement('button', { type: 'button', className: 'dshChatProjectAction', 'aria-label': `${projectText('actions')} · ${project.name}`, 'aria-haspopup': 'menu', 'aria-expanded': menu.open, onClick: menu.toggle },
                React.createElement(IconEllipsisOutlineRegular, { 'aria-hidden': true }))
            }, ...['rename', 'remove'].map(mode => React.createElement(MenuItemButton, { key: mode, icon: React.createElement(mode === 'rename' ? IconEditOutlineRegular : IconTrashOutlineRegular), danger: mode === 'remove', onSelect: () => {
              menu.close()
              setTimeout(() => {
                const latest = store.snapshot()
                if (latest.epoch === state.epoch && latest.scope === state.scope) store.edit(mode, project.id, project.name)
              }, 0)
            } }, projectText(mode)))),
            React.createElement('button', { type: 'button', className: 'dshChatProjectAction dshChatProjectStart', 'aria-label': `${projectText('startChat')} · ${project.name}`, title: projectText('startChat'), onClick: () => navigation.startProjectChat(project.id) },
              React.createElement(IconNewChatOutlineRegular, { 'aria-hidden': true })))),
        open && React.createElement('div', { id: panelId },
          ...chats.map(item => React.createElement(CloudHistoryRow, { key: item.id, item, now, selected: currentChat === item.id, navigation, t, projectText, deleteText })),
          page?.phase === 'error' && React.createElement('button', { type: 'button', className: 'dshHistoryNotice', onClick: () => { void store.load(project.id) } }, projectText('unavailable')),
          page?.nextCursor && React.createElement('button', { type: 'button', className: 'dshHistoryNotice', disabled: page.phase === 'loading', onClick: () => { void store.load(project.id, true) } }, t('more')),
          empty && React.createElement('div', { className: 'dshChatProjectEmpty' }, projectText('empty'))))
    }

function ChatProjects({ navigation, t, projectText, deleteText, now }) {
      const sections = React.useSyncExternalStore(navigation.sections.subscribe, navigation.sections.snapshot)
      const state = React.useSyncExternalStore(navigation.projects.subscribe, navigation.projects.snapshot)
      const host = React.useSyncExternalStore(navigation.subscribe, navigation.snapshot)
      const grouped = React.useMemo(() => {
        const groups = new Map()
        const items = new Map()
        // Project pages outlive ordinary-history refreshes. A cached or late
        // page must not restore an older title; equal timestamps prefer the page.
        for (const item of [...host.items, ...Object.values(state.rows).flatMap(page => page.items)]) {
          const previous = items.get(item.id)
          if (!previous || (Date.parse(item.updatedAt) || 0) >= (Date.parse(previous.updatedAt) || 0)) items.set(item.id, item)
        }
        for (const item of items.values()) {
          const id = state.assignments[item.id]
          if (typeof id !== 'string') continue
          if (!groups.has(id)) groups.set(id, [])
          groups.get(id).push(item)
        }
        return groups
      }, [host.items, state.assignments, state.rows])
      if (!host.connected || !state.scope) return null
      return React.createElement('section', { className: 'dshChatProjects', 'aria-label': projectText('title') },
        React.createElement('div', { className: 'dshHistoryHeading' },
          React.createElement(SidebarSectionToggle, { collapsed: sections.projects, onClick: () => navigation.sections.toggle('projects') }, projectText('title')),
          React.createElement('button', { type: 'button', className: 'dshChatProjectAction', disabled: state.phase !== 'ready', 'aria-label': projectText('create'), onClick: () => navigation.projects.edit('create') },
            React.createElement(IconPlusOutlineRegular, { 'aria-hidden': true }))),
        React.createElement('div', { hidden: sections.projects },
        state.phase !== 'error' && state.connection !== 'live' && React.createElement('div', { role: 'status', className: 'dshHistoryNotice' }, projectText(state.connection)),
        ['busy', 'error'].includes(state.migrationPhase) && React.createElement('p', { role: 'status', className: 'dshHistoryNotice' }, projectText(state.migrationPhase === 'busy' ? 'migrationRunning' : 'migrationRetry')),
        state.migrationResult > 0 && React.createElement('button', { type: 'button', className: 'dshHistoryNotice', onClick: navigation.projects.showImportResults }, projectText('importDone', { count: state.migrationResult })),
        state.projects.length === 0 && state.phase === 'ready' && React.createElement('button', { type: 'button', className: 'dshChatProjectCreate', onClick: () => navigation.projects.edit('create') }, `+ ${projectText('create')}`),
        ...state.projects.map(project => React.createElement(ChatProjectRow, { key: `${state.scope}:${state.epoch}:${project.id}`, project, chats: grouped.get(project.id) || [], state, currentChat: host.mode === 'chat' && !host.pageId ? host.conversationId : undefined, navigation, t, projectText, deleteText, now })),
        state.error && !state.editor && React.createElement('div', { role: 'alert', className: 'dshHistoryNotice' }, projectText(state.error),
          React.createElement('button', { type: 'button', className: 'dshHistoryNotice', onClick: navigation.projects.reload }, projectText('retry')))))
    }

const MODES_NS = 'desktop.chatWork';

const UNGROUPED_COPY = { zh: { ungrouped: '未分组' }, en: { ungrouped: 'Ungrouped' } }

const MODES_COPY = {
      zh: { welcomeMessage: '来一起创造', welcome: '欢迎来到', newConversation: '新会话', navigation: '导航', moreNavigation: '更多', closeSidebar: '返回工作区', customizeSidebar: '自定义侧边栏', sidebarDone: '完成', sidebarReset: '恢复企业默认', sidebarConfirmReset: '确认恢复默认', sidebarResetTitle: '恢复企业默认布局？', sidebarResetDetail: '将清除你在当前端的个人排序和分组，按照管理员最新发布的导航布局和你的权限重新展示。', sidebarCancel: '取消', sidebarGroup: '侧边栏', sidebarDrop: '拖到这里显示在侧边栏', moreDrop: '拖到这里收入更多', sidebarSortHint: '拖动或按上下方向键排序', sidebarRetry: '重试', sidebarSaveFailed: '保存失败', moreEntries: '更多入口', noMoreEntries: '暂无其他入口', applyNavigation: '可申请', pendingNavigation: '审批中', navigationFailed: '导航加载失败，重试', library: '资料库', unpinFromSidebar: '从左侧栏取消固定', unpinFromSidebarName: '从侧边栏取消固定{name}', pinToSidebar: '固定到左侧栏', pinToSidebarName: '将{name}固定到侧边栏', plugins: '插件', recent: '对话', projects: '工作区', all: '所有会话', results: '搜索结果', cloud: '云端聊天', local: '本地工作', recentEmpty: '暂无最近会话', recentSearchEmpty: '当前列表没有匹配的会话', chat: '对话', work: '工作', label: '对话与工作', loading: '正在连接企业聊天…', error: '企业聊天连接失败，请重试', documentError: '页面暂时无法加载，请稍后重试', reloadPage: '重新加载', retry: '重新连接', refresh: '刷新聊天记录', historyLoading: '正在加载聊天记录…', historyError: '加载失败，点击重试', empty: '暂无聊天记录', more: '加载更多', newChat: '新聊天', signIn: '登录企业账号', signInTitle: '登录后使用聊天', signInDescription: '聊天由企业平台提供。登录后，即可使用平台中的模型和对话记录。', continueWork: '继续使用工作', close: '关闭', 'time.now': '刚刚', 'time.minutes': '{n}分钟', 'time.hours': '{n}小时', 'time.days': '{n}天', 'time.months': '{n}个月', 'time.years': '{n}年', 'time.ago': '{t}前' },
      en: { welcomeMessage: "Let's Create Together", welcome: 'Welcome', newConversation: 'New conversation', navigation: 'Navigation', moreNavigation: 'More', closeSidebar: 'Back to workspace', customizeSidebar: 'Customize sidebar', sidebarDone: 'Done', sidebarReset: 'Restore company defaults', sidebarConfirmReset: 'Confirm reset', sidebarResetTitle: 'Restore company defaults?', sidebarResetDetail: 'Your custom order and groups on this client will be cleared. The sidebar will use the latest company layout and your current permissions.', sidebarCancel: 'Cancel', sidebarGroup: 'Sidebar', sidebarDrop: 'Drag here to show in sidebar', moreDrop: 'Drag here to move to More', sidebarSortHint: 'Drag or use arrow keys to reorder', sidebarRetry: 'Retry', sidebarSaveFailed: 'Save failed', moreEntries: 'More entries', noMoreEntries: 'No other entries', applyNavigation: 'Request access', pendingNavigation: 'Pending', navigationFailed: 'Navigation unavailable, retry', library: 'Library', unpinFromSidebar: 'Unpin from left sidebar', unpinFromSidebarName: 'Unpin {name} from sidebar', pinToSidebar: 'Pin to left sidebar', pinToSidebarName: 'Pin {name} to sidebar', plugins: 'Plugins', recent: 'Conversations', projects: 'Workspaces', all: 'All conversations', results: 'Search results', cloud: 'Cloud chat', local: 'Local work', recentEmpty: 'No recent conversations', recentSearchEmpty: 'No matches in the current list', chat: 'Chat', work: 'Work', label: 'Chat and Work', loading: 'Connecting to enterprise Chat…', error: 'Could not connect to enterprise Chat. Try again.', documentError: 'This page is temporarily unavailable. Try again later.', reloadPage: 'Reload page', retry: 'Reconnect', refresh: 'Refresh Chat history', historyLoading: 'Loading history…', historyError: 'Loading failed. Retry', empty: 'No chats yet', more: 'Load more', newChat: 'New chat', signIn: 'Sign in to your enterprise account', signInTitle: 'Sign in to use Chat', signInDescription: 'Chat is provided by your enterprise platform. Sign in to use its models and conversations.', continueWork: 'Continue in Work', close: 'Close', 'time.now': 'now', 'time.minutes': '{n}min', 'time.hours': '{n}h', 'time.days': '{n}d', 'time.months': '{n}mo', 'time.years': '{n}y', 'time.ago': '{t} ago' }
    };

const PALETTE_TOKENS = {
      surface: '--dsw-alias-bg-layer-2', raised: '--dsw-alias-bg-layer-3', strong: '--dsw-alias-bg-overlay',
      labelPrimary: '--dsw-alias-label-primary', labelSecondary: '--dsw-alias-label-secondary', labelTertiary: '--dsw-alias-label-tertiary',
      borderBase: '--dsw-alias-border-l2', borderDeep: '--dsw-alias-border-l3', composer: '--dsw-specific-input-major'
    };

const PALETTE_FALLBACK = [1, 2, 3];

function samplePalette() {
      if (!document.body) return undefined
      const probe = document.createElement('span')
      probe.setAttribute('aria-hidden', 'true')
      probe.style.cssText = 'position:fixed;left:-9999px;top:0;width:0;height:0;pointer-events:none'
      document.body.appendChild(probe)
      try {
        const read = (token) => {
          probe.style.color = `var(${token}, rgb(1, 2, 3))`
          const channels = (getComputedStyle(probe).color.match(/[\d.]+/g) || []).map(Number)
          if (channels.length < 3 || PALETTE_FALLBACK.every((channel, index) => channel === channels[index])) return undefined
          return channels
        }
        const surface = read(PALETTE_TOKENS.surface)
        if (!surface) return undefined
        const palette = {}
        for (const [role, token] of Object.entries(PALETTE_TOKENS)) {
          const channels = read(token)
          if (!channels) return undefined
          // Translucent host tokens (borders, hover fills) are flattened over the surface they sit on.
          const alpha = channels.length > 3 ? channels[3] : 1
          palette[role] = channels.slice(0, 3).map((channel, index) => Math.max(0, Math.min(255, Math.round(surface[index] + (channel - surface[index]) * alpha))))
        }
        const mask = read('--dsw-alias-bg-mask-1')
        if (mask) palette.mask = [...mask.slice(0, 3), mask[3] ?? 1]
        if (document.documentElement.dataset.platform === 'darwin') {
          const base = read('--dsw-alias-bg-base')
          const accent = read('--dsw-alias-link')
          // Share one opaque 5% tint across the native chrome and the embedded banner.
          if (base && accent) palette.squareBanner = base.slice(0, 3).map((channel, index) => Math.round(channel * 0.95 + accent[index] * 0.05))
        }
        return palette
      } catch { return undefined } finally { probe.remove() }
    }

let sampledPalette;

function hostPalette() {
      const theme = document.body?.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light'
      if (sampledPalette?.theme !== theme) {
        const value = samplePalette()
        sampledPalette = value ? { theme, value } : undefined
        return value
      }
      return sampledPalette.value
    }

function createChatNavigation(ctx) {
      let value = { mode: 'work', connected: false, phase: 'idle', epoch: undefined, items: [], running: [], page: 0, hasMore: false, historyPhase: 'idle', settingsOpen: false, signInPromptOpen: false, approvalsOpen: false, accountDialogOpen: false, settingsSurface: undefined, pageId: undefined, navigation: undefined, workLanding: false, nativeWork: true, panelOpen: false, activePanelId: null }
      const listeners = new Set()
      const projects = createChatProjects()
      let openRequest = 0
      let repairSessionId
      // The native Chat view outlives its renderer. Store only the owner of the
      // visible area, never a URL, conversation, or credentials. pagehide runs on
      // actual navigation, unlike beforeunload which may be cancelled.
      const resumeKey = 'dsh.enterprise.navigation.v1'
      const readResume = () => {
        try {
          const saved = JSON.parse(window.sessionStorage?.getItem(resumeKey) || 'null')
          if (saved?.scope && typeof saved.scope === 'string' && ['work', 'chat'].includes(saved.mode)) return saved
        } catch { /* Storage can be unavailable in a restricted renderer. */ }
      }
      const enteringRepair = () => {
        try {
          const marker = JSON.parse(window.localStorage?.getItem('dsh.desktop.repair-navigation.v1') || 'null')
          if (!marker?.sessionId || !Number.isFinite(marker.createdAt)) return false
          const age = Date.now() - marker.createdAt
          return age >= 0 && age <= 300000 &&
            JSON.parse(window.localStorage.getItem('dsh.sessions.current') || 'null')?.sessionId === marker.sessionId
        } catch { return false }
      }
      let resume = readResume()
      let chosen = false
      let restoringChat = false
      const marketPanel = 'desktop-workbenches'
      let workbench, loadingWorkbench, beforeSignOut
      let restoringMarket = false
      // A visible panel owns the main area even when a workbench is active underneath.
      const onWorkbench = () => value.mode === 'work' &&
        (value.panelOpen ? value.activePanelId === marketPanel : !value.nativeWork)
      const repairRequested = enteringRepair()
      if (resume) value.restoring = true
      const saveTarget = () => {
        if (!value.connected || !value.projectScope || value.restoring) return
        try {
          window.sessionStorage?.setItem(resumeKey, JSON.stringify({
            scope: value.projectScope, mode: value.mode, panel: value.activePanelId, workbench: !value.nativeWork
          }))
        } catch { /* Fall back to ordinary launch behavior. */ }
      }
      const clearTarget = () => {
        resume = undefined
        try { window.sessionStorage?.removeItem(resumeKey) } catch {}
      }
      // Whether the main area is on Chat only because signing in put it there: not chosen, and not
      // used yet (no conversation started in it).
      let landedOnChat = false, workbenchDeadline
      const awaitWorkbench = (bound) => {
        window.clearTimeout(workbenchDeadline)
        workbenchDeadline = window.setTimeout(() => {
          if (active && value.restoring) publish({ restoring: false })
        }, bound ? 10000 : 2000)
      }
      // Chat and an open panel (the workbench market) must not coexist: the panel would stay selected
      // under Chat, and the sidebar's 「工作台」 would select the same panel again and change nothing.
      const leavePanelForChat = () => {
        const snapshot = workbench?.getSnapshot()
        if (value.panelOpen || loadingWorkbench || snapshot?.ready === false || snapshot?.pending) ctx.layout.selectPanel(null)
      }
      let active = false, revision = 0, historyRequest = 0, historyDirty = false
      let startupStateRetryTimer, startupStateRetryCount = 0
      // The page can report navigation after the first snapshot. Retry only while the
      // account is connected and navigation is still absent. An object, including an
      // empty entry list, means the report has already landed.
      const startupStateRetryDelays = [250, 1000, 3000]
      const cancelStartupStateRetry = () => {
        if (startupStateRetryTimer === undefined) return
        window.clearTimeout(startupStateRetryTimer)
        startupStateRetryTimer = undefined
      }
      const scheduleStartupStateRetry = () => {
        if (!active || startupStateRetryTimer !== undefined) return
        if (startupStateRetryCount >= startupStateRetryDelays.length) {
          if (value.restoring && !value.connected) publish({ restoring: false })
          return
        }
        const delay = startupStateRetryDelays[startupStateRetryCount]
        startupStateRetryCount += 1
        startupStateRetryTimer = window.setTimeout(() => {
          startupStateRetryTimer = undefined
          void readEnterpriseState(true)
        }, delay)
      }
      const publish = (patch) => { value = { ...value, ...patch }; listeners.forEach(fn => fn()) }
      // The retained native view paints above our DOM and may still contain the
      // previous page. openPage() acknowledges dispatch, not a committed route.
      let reveal
      const cancelReveal = () => {
        if (!reveal) return
        window.clearTimeout(reveal.timeout)
        if (reveal.frame !== undefined) window.cancelAnimationFrame(reveal.frame)
        reveal = undefined
      }
      const waitForRoute = (matches, target) => {
        cancelReveal()
        const ticket = reveal = { matches, target }
        const finish = (failed = false) => {
          if (ticket !== reveal) return
          cancelReveal()
          if (active) publish({ awaitingRoute: false, ...(failed ? { mode: 'work', pageId: undefined } : {}) })
        }
        // A rejected or stalled navigation must not expose the retained old page.
        // The host allows 45s for document load. Leave room for IPC and paint.
        ticket.timeout = window.setTimeout(() => finish(true), 46_000)
        ticket.finish = finish
      }
      const observeRoute = next => {
        const ticket = reveal
        if (!ticket) return
        if (!next.connected || next.epoch !== value.epoch || next.phase === 'error') {
          cancelReveal()
          return
        }
        if (!ticket.matches(next)) {
          if (ticket.frame !== undefined) window.cancelAnimationFrame(ticket.frame)
          ticket.frame = undefined
        } else if (ticket.frame === undefined) {
          // Allow the new route to paint before attaching its native surface.
          ticket.frame = window.requestAnimationFrame(() => {
            if (reveal === ticket) ticket.frame = window.requestAnimationFrame(() => ticket.finish())
          })
        }
      }
      // All project drafts use /c/new. Keep the host's committed project
      // separate from the selected draft while an older route is still visible.
      let committedDraftProjectId
      const matchesConversation = (route, target) => target.applyHome
        ? route.path === '/menu-unavailable'
        : route.conversationId === target.id && (target.id !== 'new' || (route.draftProjectId || undefined) === target.projectId)
      const select = (mode, landingMorph, target) => {
        if (mode === 'chat' && !value.connected) {
          publish({ signInPromptOpen: true })
          return false
        }
        chosen = true
        restoringChat = false
        landedOnChat = false
        openRequest++
        if (target) waitForRoute(next => matchesConversation(next, target), target)
        else cancelReveal()
        if (mode === 'chat') leavePanelForChat()
        publish({ mode, awaitingRoute: Boolean(reveal), restoring: false, pageId: undefined, signInPromptOpen: false, landingMorph })
        return true
      }
      const refreshHistory = async (more = false) => {
        if (value.navigation?.v2 && value.navigation.v2.homeAccess !== 'granted') return
        if (!value.connected || !window.dshEnterpriseChat) return
        if (value.historyPhase === 'loading') { if (!more) historyDirty = true; return }
        const request = ++historyRequest, epoch = value.epoch
        const page = more ? value.page + 1 : 1
        const lastPage = more ? page : Math.max(1, value.page)
        publish({ historyPhase: 'loading' })
        try {
          let items = more ? [...value.items] : [], response, fetchedPage = page
          for (let next = page; next <= lastPage; next++) {
            response = await window.dshEnterpriseChat.history(next)
            if (!active || request !== historyRequest || epoch !== value.epoch) return
            if (response.epoch !== epoch) { publish({ historyPhase: 'idle' }); return }
            fetchedPage = next
            items.push(...response.items)
            if (!response.hasMore) break
          }
publish({ items: [...new Map(items.map(item => [item.id, item])).values()], page: fetchedPage, hasMore: response.hasMore, historyPhase: 'ready' })
        } catch {
          if (active && request === historyRequest && epoch === value.epoch) publish({ historyPhase: 'error' })
        } finally {
          if (active && request === historyRequest && historyDirty) { historyDirty = false; void refreshHistory() }
        }
      }
      const deletion = createSessionRequest(async (id, epoch) => {
        if (epoch !== value.epoch || !value.connected) throw new Error('Chat identity changed.')
        const response = await window.dshEnterpriseChat.remove(id, epoch)
        if (!active || epoch !== value.epoch || response.epoch !== epoch) return
        historyRequest++
        publish({ items: value.items.filter(item => item.id !== id), historyPhase: 'idle' })
        void refreshHistory()
      })
      const renaming = createSessionRequest(async (id, epoch, name) => {
        if (epoch !== value.epoch || !value.connected) throw new Error('Chat identity changed.')
        const response = await window.dshEnterpriseChat.rename(id, name, epoch)
        if (!active || epoch !== value.epoch || response.epoch !== epoch) return
        // The server also moves the conversation's update time. History is reread;
        // project pages and the current search are not, so they take the same change.
        historyRequest++
        const updatedAt = new Date().toISOString()
        publish({ items: value.items.map(item => item.id === id ? { ...item, title: name, updatedAt } : item), historyPhase: 'idle' })
        projects.renamed(id, name, updatedAt)
        void refreshHistory()
      })
      const open = async (id, projectId) => {
        // Dispatch acknowledgement is not a committed route. A double click
        // must keep the original wait (including its paint frames and deadline).
        const target = { id, projectId: projectId || undefined, applyHome: id === 'new' && value.navigation?.v2?.homeAccess === 'apply' }
        if (reveal?.target && reveal.target.id === id && reveal.target.projectId === target.projectId) return
        const committed = { path: value.path, conversationId: value.conversationId, draftProjectId: committedDraftProjectId }
        const changing = value.path && !matchesConversation(committed, target) && (id === 'new' || value.mode !== 'chat' || reveal)
        if (!select('chat', undefined, changing ? target : undefined)) return
        const epoch = value.epoch
        const request = openRequest
        try {
          if (projectId) await window.dshEnterpriseChat.open(id, projectId)
          else await window.dshEnterpriseChat.open(id)
          if (active && request === openRequest && epoch === value.epoch) { publish({ draftProjectId: projectId }); void refreshHistory() }
        }
        catch {
          if (active && request === openRequest && epoch === value.epoch) {
            reveal?.finish(true)
            void readHostState()
          }
        }
      }
      // Account notifications also follow ordinary enterprise reads. The host epoch,
      // shared by history responses and state updates, owns the in-memory history.
      const applyState = (next, refresh = false) => {
        const identityChanged = next.epoch !== value.epoch
        const signedIn = next.connected && !value.connected
        const conversationChanged = next.conversationId !== value.conversationId
        const becameReady = next.phase === 'ready' && value.phase !== 'ready'
        // Logout destroys the enterprise view but leaves this renderer mounted.
        // Remember only the visible mode, never an old route or a session ID.
        if (!next.connected && value.connected) beforeSignOut = { workbench: onWorkbench(), scope: value.projectScope }
        const returning = signedIn && beforeSignOut
        const returnToWork = returning && returning.workbench && returning.scope === next.projectScope && onWorkbench()
        if (signedIn) beforeSignOut = undefined
        const target = signedIn && !returning && !chosen && !repairRequested && resume?.scope === next.projectScope ? resume : undefined
        // A second reload during the first load must still have a destination.
        if (target) resume = undefined
        else if (signedIn || !next.connected || identityChanged) clearTarget()
        // Creating the native view bumps its epoch even for the same account.
        // Invalidate old requests below, but keep the pending workbench landing
        // and any explicit selection while that account is still connected.
        const sameScope = next.projectScope && next.projectScope === value.projectScope
        if (!next.connected || (value.connected && identityChanged && !sameScope)) {
          chosen = false
          restoringChat = false
          landedOnChat = false
        }
        const resumeChat = target?.mode === 'chat' || (returning && !returnToWork)
        if (resumeChat) {
          restoringChat = true
          ctx.layout.selectPanel(null)
        } else if (typeof target?.panel === 'string' &&
          ctx.slots?.entries('main').some(entry => entry.options.key === target.panel)) {
          ctx.layout.selectPanel(target.panel)
        }
        const wb = workbench?.getSnapshot()
        const landing = signedIn && !returning && !target && !chosen && !repairRequested && !repairSessionId && value.nativeWork !== false && !value.panelOpen
        // Only an unused Chat (no conversation yet, nothing running) is the landing's to give back: a
        // reload can keep the Chat view and report a real conversation in the very first state.
        const unused = (!next.conversationId || next.conversationId === 'new') && !(Array.isArray(next.running) && next.running.length) &&
          !next.navigation?.entries?.some(entry => entry.active)
        // On a process restart there is no window record. Keep a provisional
        // empty Chat hidden until local workbench state has been read.
        // Plugin registration itself can follow the account notification. Give
        // an absent optional service a short registration window, not a full load timeout.
        const waiting = Boolean(!value.panelOpen && (!wb || ((wb.ready === false || loadingWorkbench) && wb.enabled !== false && !wb.error)) &&
          ((target?.workbench && target.mode === 'work') || (landing && unused)))
        if (waiting) awaitWorkbench(Boolean(wb))
        else if (signedIn || !next.connected) window.clearTimeout(workbenchDeadline)
        const noHome = next.navigation?.v2 && next.navigation.v2.homeAccess !== 'granted'
        const restoredHome = value.navigation?.v2 && value.navigation.v2.homeAccess !== 'granted' && !noHome
        const clearHistory = identityChanged || !next.connected || noHome
        if (clearHistory) { historyRequest++; openRequest++; historyDirty = false; deletion.reset(); renaming.reset() }
        committedDraftProjectId = next.draftProjectId || undefined
        observeRoute(next)
        projects.setScope(next.connected && !noHome ? next.projectScope : undefined, next.epoch)
        publish({
          ...next,
          draftProjectId: reveal?.target?.id === 'new' ? reveal.target.projectId : committedDraftProjectId,
          awaitingRoute: Boolean(reveal),
          ...(clearHistory ? { items: [], page: 0, hasMore: false, historyPhase: 'idle' } : {}),
          // The host omits an empty activity list, so absence must clear the previous one.
          running: next.connected && Array.isArray(next.running) ? next.running : [],
          signInPromptOpen: next.connected ? false : value.signInPromptOpen,
          pageId: next.navigation?.entries.find(entry => entry.active)?.id,
          restoring: signedIn || !next.connected ? waiting : value.restoring,
          mode: !next.connected ? 'work' : resumeChat || landing ? 'chat' : target?.mode ?? value.mode
        })
        if (landing && unused) landedOnChat = true
        // A conversation started (or running) in the Chat signing in landed on is the employee's.
        else if (landedOnChat && ((conversationChanged && next.conversationId && next.conversationId !== 'new') || (Array.isArray(next.running) && next.running.length))) landedOnChat = false
        if (signedIn && !target && !chosen) window.dispatchEvent(new CustomEvent('dsh-desktop:close-settings'))
        if (next.connected && next.phase === 'ready' && (refresh || restoredHome || identityChanged || signedIn || conversationChanged || becameReady)) void refreshHistory()
      }
      const readEnterpriseState = async (recover) => {
        const request = ++revision
        cancelStartupStateRetry()
        if (!recover) startupStateRetryCount = startupStateRetryDelays.length
        try {
          const next = await window.dshEnterpriseChat?.state()
          if (!active || request !== revision) return
          if (!next) {
            if (recover) scheduleStartupStateRetry()
            else if (value.restoring && !value.connected) publish({ restoring: false })
            return
          }
          const pendingNavigation = recover && next.connected === true && (next.navigation == null || typeof next.navigation !== 'object')
          const refreshHistory = !recover || startupStateRetryCount === 0
          if (!pendingNavigation) startupStateRetryCount = startupStateRetryDelays.length
          applyState(next, refreshHistory)
          if (pendingNavigation) scheduleStartupStateRetry()
        } catch {
          if (active && request === revision && !recover && value.restoring && !value.connected) publish({ restoring: false })
          // A missed focus or account read must not paint the reconnect page.
          if (active && request === revision && recover) scheduleStartupStateRetry()
        }
      }
      const sync = () => { void readEnterpriseState(false) }
      // One guarded read. It does not refresh history; sync() owns that on focus and visibility.
      const readHostState = async () => {
        const request = ++revision
        try {
          const next = await window.dshEnterpriseChat?.state()
          if (!active || request !== revision || !next) return
          applyState(next)
        } catch { /* Keep the last host snapshot. A missed read is not a dead session. */ }
      }
      return {
        enableWorkFiles: () => publish({ workFiles: true }),
        snapshot: () => value,
        subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
        select, open, refreshHistory, deletion, renaming, projects,
        startProjectChat(id) {
          if (!value.connected || !projects.snapshot().projects.some(project => project.id === id)) return
          projects.reveal(id)
          ctx.layout.selectPanel(null)
          void open('new', id)
        },
        async moveProjectChat(id, epoch, projectId) {
          const state = projects.snapshot()
          if (epoch !== value.epoch || !value.connected || state.phase !== 'ready' || state.assigning.has(id) ||
            !(value.items.some(item => item.id === id) || Object.hasOwn(state.assignments, id))) return
          if (projectId === undefined) projects.edit('create', id)
          else if (await projects.assign(id, projectId) && projectId && value.epoch === epoch) projects.reveal(projectId)
        },
        // Every row the sidebar shows can be renamed: history, project pages and search results.
        requestRename(id, title, epoch) {
          if (value.connected && epoch === value.epoch && (value.items.some(item => item.id === id) || projects.lists(id))) renaming.request(id, title, epoch)
        },
        requestDelete(id, title, epoch) {
          if (value.connected && epoch === value.epoch && (value.items.some(item => item.id === id) || Object.hasOwn(projects.snapshot().assignments, id))) deletion.request(id, title, epoch)
        },
        bindWorkbench(service) {
          workbench = service
          if (value.connected && value.restoring) awaitWorkbench(true)
          // V1.6.0 publishes ready *before* opening its saved session or market.
          // Join the existing load promise rather than treating that event as completion.
          const initial = service.getSnapshot()
          const load = initial.ready === false && !initial.error ? service.load?.() : undefined
          loadingWorkbench = load
          let ready = false
          const sync = () => {
            const snapshot = service.getSnapshot()
            if (load && !ready && snapshot.ready) {
              restoringMarket = Boolean(snapshot.marketOpen)
              // open() starts layout navigation synchronously and awaits its first
              // write. Supersede just that startup navigation before it opens a
              // session. Later explicit workbench clicks must still work.
              Promise.resolve().then(() => {
                if (loadingWorkbench !== load || !active || !service.getSnapshot().pending) return
                if (value.panelOpen || (value.mode === 'chat' && !landedOnChat)) ctx.layout.beginNavigation()
              })
            }
            ready = snapshot.ready
            const nativeWork = snapshot.enabled === false || snapshot.state.active == null
            // After a reload the service restores its active workbench, possibly after signing in
            // already landed on Chat: the restored workbench takes the main area back. A Chat the
            // employee chose stays.
            const unused = (!value.conversationId || value.conversationId === 'new') && !value.running?.length && !value.pageId
            const reclaim = !nativeWork && value.nativeWork !== false && value.mode === 'chat' && landedOnChat && unused
            if (reclaim) landedOnChat = false
            publish({ nativeWork, ...(value.connected && ((snapshot.ready && !loadingWorkbench) || snapshot.error || snapshot.enabled === false) ? { restoring: false } : {}), ...(reclaim ? { mode: 'work', pageId: undefined } : {}) })
          }
          const unsubscribe = service.subscribe(sync)
          sync()
          if (load) {
            const finish = () => {
              if (loadingWorkbench !== load) return
              loadingWorkbench = undefined
              restoringMarket = false
              sync()
            }
            load.then(finish, finish)
          }
          return () => {
            unsubscribe()
            workbench = loadingWorkbench = undefined
            restoringMarket = false
            publish({ nativeWork: true, restoring: false })
          }
        },
        dismissSignIn() { publish({ signInPromptOpen: false }) },
        signIn() {
          publish({ signInPromptOpen: false })
          window.dispatchEvent(new CustomEvent('dsh-desktop:open-settings-section', { detail: { id: 'enterprise-account' } }))
        },
        async openPage(id) {
          const entry = value.navigation?.v2 && (id === 'customizeSidebar' || id === 'retrySidebar' || id === 'closeSidebar')
            ? { id } : value.navigation?.entries.find(item => item.id === id)
          if (!value.connected || !entry) return
          const request = ++openRequest
          chosen = true
          restoringChat = false
          landedOnChat = false
          ctx.layout.selectPanel(null)
          const path = entry.path?.split('?')[0]
          if (path && value.path !== path && (value.mode !== 'chat' || reveal)) {
            const previous = value.path
            waitForRoute(next => next.path !== previous && (next.path === path ||
              next.navigation?.entries.some(item => item.id === id && item.active)))
          } else cancelReveal()
          publish({ mode: 'chat', restoring: false, awaitingRoute: Boolean(reveal), pageId: id })
          const epoch = value.epoch
          try { await window.dshEnterpriseChat.openPage(id) }
          catch {
            if (active && request === openRequest && epoch === value.epoch) {
              reveal?.finish(true)
              void readHostState()
            }
          }
        },
        choose(mode, landingMorph) {
          if (mode === 'chat' && value.connected && value.conversationId !== 'new') {
            // open() selects Chat and arms the route guard in the same update.
            void open('new')
            return true
          }
          if (!select(mode, landingMorph)) return false
          if (mode === 'work' && (!value.workLanding || value.panelOpen)) ctx.uiWorkspace.startSession()
          return true
        },
        finishLandingMorph(morph) {
          if (value.landingMorph === morph) publish({ landingMorph: undefined })
        },
        start() {
          active = true
          startupStateRetryCount = 0
          cancelStartupStateRetry()
          const account = () => { void sync() }
          const visibility = () => { if (!document.hidden) void sync() }
// Older workspace hosts omit this registration. Failing here used to skip
// the enterprise menu sync, so More never received knowledge and the other pages.
const hasNavigationHandler = typeof ctx.uiWorkspace.registerNavigationHandler === 'function'
const disposeNavigation = hasNavigationHandler
  ? ctx.uiWorkspace.registerNavigationHandler((intent, workspaceId) => {
    if (intent === 'new' && workspaceId === undefined && value.mode === 'chat' && value.navigation?.v2?.homeAccess !== 'hidden') { void open('new'); return true }
    select('work')
  })
  : () => {}
// This host never notifies session opens. A history click still replaces
// the work session, so reveal that column when chat is covering it.
const originalOpenSession = ctx.uiWorkspace.openSession
const revealWorkSession = hasNavigationHandler || typeof originalOpenSession !== 'function'
  ? null
  : function (target, source) {
    const result = originalOpenSession.call(this, target, source)
    if (typeof target === 'string' && value.mode === 'chat') select('work')
    return result
  }
if (revealWorkSession) ctx.uiWorkspace.openSession = revealWorkSession
// Older hosts also start sessions without emitting navigation events. The sidebar
// calls this same service, so reveal the host before it replaces the main session.
const originalStartSession = ctx.uiWorkspace.startSession
const revealNewWorkSession = hasNavigationHandler || typeof originalStartSession !== 'function'
  ? null
  : function (...args) {
    if (value.mode === 'chat') select('work')
    return originalStartSession.apply(this, args)
  }
if (revealNewWorkSession) ctx.uiWorkspace.startSession = revealNewWorkSession
          const settings = (event) => publish({ settingsOpen: event.detail?.open === true, ...(event.detail?.open ? {} : { settingsSurface: undefined }) })
          const approvals = (event) => publish({ approvalsOpen: event.detail?.open === true })
          // A sidebar account dialog is drawn by the renderer, so the native view yields the region.
          const accountDialog = (event) => publish({ accountDialogOpen: event.detail?.open === true })
          const settingsSurface = (event) => {
            const detail = event.detail
            if (detail?.close) { if (value.settingsSurface?.token === detail.token) publish({ settingsSurface: undefined }); return }
            if (detail?.bounds && typeof detail.section === 'string') publish({ settingsSurface: detail })
          }
          let workSession, unsubscribeWork = () => {}, unsubscribePreset = () => {}
          const workState = () => {
            const list = ctx.sessions.list.getSnapshot()
            const current = Object.values(list.byId).find(row => (row.retainedBy.mainView ?? 0) > 0)
            const session = current && ctx.sessions.binding(current.id)?.session
            if (session !== workSession) {
              unsubscribeWork()
              unsubscribePreset()
              repairSessionId = undefined
              workSession = session
              unsubscribeWork = session ? session.subscribe(workState) : () => {}
              unsubscribePreset = session?.projections?.faceOf('agentPreset').subscribe(workState) ?? (() => {})
            }
            // Repair opens through the shell and reloads the page, bypassing navigation intents.
            // The preset can arrive after enterprise sign-in, so observe it separately.
            if (current && repairSessionId !== current.id && session?.projections?.faceOf('agentPreset').getSnapshot() === 'desktop-repair') {
              repairSessionId = current.id
              if (!chosen && !restoringChat && (repairRequested || resume?.mode !== 'chat')) select('work')
            }
            const live = session?.getSnapshot()
            const blank = live ? live.blank && live.pendingSubmissions.length === 0 && !live.running && !live.awaitingFirstTurn : current?.blank
            publish({ workLanding: current ? blank === true : list.phase === 'ready' })
          }
          const panel = () => {
            const { activePanelId } = ctx.layout.panelInfo.getSnapshot()
            const panelOpen = activePanelId !== null
            // Unlike open(), loadLocal's market restore does not use a navigation
            // signal. Do not publish that stale panel over a newer destination.
            if (restoringMarket && activePanelId === marketPanel &&
              ((value.mode === 'chat' && !landedOnChat) || (value.panelOpen && value.activePanelId !== marketPanel))) {
              restoringMarket = false
              ctx.layout.selectPanel(value.activePanelId)
              return
            }
            if (panelOpen) { openRequest++; restoringMarket = restoringChat = false; cancelReveal() }
            publish({ panelOpen, activePanelId, ...(panelOpen ? { mode: 'work', awaitingRoute: false, restoring: false } : {}) })
          }
          const unsubscribe = ctx.layout.panelInfo.subscribe(panel)
          const unsubscribeSessions = ctx.sessions.list.subscribe(workState)
          const unsubscribeChat = window.dshEnterpriseChat?.subscribe?.((next) => {
            revision++
            startupStateRetryCount = startupStateRetryDelays.length
            cancelStartupStateRetry()
            applyState(next)
          })
          const unsubscribeProjects = window.dshEnterpriseChat?.onProjectsChanged?.(next => {
            const previous = projects.snapshot().revision
            projects.apply(next)
            if (next.epoch === value.epoch && next.revision !== previous) void refreshHistory()
          })
          workState(); panel()
          window.addEventListener('pagehide', saveTarget)
          window.addEventListener('dsh-desktop:enterprise-account-changed', account)
          window.addEventListener('dsh-desktop:settings-visibility', settings)
          window.addEventListener('dsh-desktop:approvals-visibility', approvals)
          window.addEventListener('dsh-desktop:account-dialog-visibility', accountDialog)
          window.addEventListener('dsh-desktop:settings-surface', settingsSurface)
          window.addEventListener('focus', sync)
          document.addEventListener('visibilitychange', visibility)
          void readEnterpriseState(true)
          return () => {
active = false
window.clearTimeout(workbenchDeadline)
cancelReveal()
startupStateRetryCount = startupStateRetryDelays.length
cancelStartupStateRetry()
deletion.reset(); renaming.reset(); projects.setScope(undefined); revision++; historyRequest++; unsubscribe(); unsubscribeSessions(); unsubscribeWork(); unsubscribePreset(); unsubscribeChat?.(); unsubscribeProjects?.()
            window.removeEventListener('dsh-desktop:enterprise-account-changed', account)
            window.removeEventListener('pagehide', saveTarget)
            disposeNavigation()
            if (revealWorkSession && ctx.uiWorkspace.openSession === revealWorkSession) ctx.uiWorkspace.openSession = originalOpenSession
            if (revealNewWorkSession && ctx.uiWorkspace.startSession === revealNewWorkSession) ctx.uiWorkspace.startSession = originalStartSession
            window.removeEventListener('dsh-desktop:settings-visibility', settings)
            window.removeEventListener('dsh-desktop:approvals-visibility', approvals)
            window.removeEventListener('dsh-desktop:account-dialog-visibility', accountDialog)
            window.removeEventListener('dsh-desktop:settings-surface', settingsSurface)
            window.removeEventListener('focus', sync)
            document.removeEventListener('visibilitychange', visibility)
          }
        }
      }
    }

function useHistoryTitleMarquee(title) {
      const ref = React.useRef(null)
      const frame = React.useRef(0)
      const reset = React.useCallback(() => {
        cancelAnimationFrame(frame.current)
        const element = ref.current
        if (!element) return
        element.scrollLeft = 0
        element.removeAttribute('data-scrolled')
        element.removeAttribute('data-clipped')
      }, [])
      React.useLayoutEffect(() => reset, [title, reset])
      const reveal = event => {
        if (event.pointerType === 'touch') return
        reset()
        const element = ref.current
        if (!element) return
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        let start, distance
        const tick = (now) => {
          // Measure after the timestamp has yielded its space to the menu trigger.
          distance ??= element.scrollWidth - element.clientWidth
          if (distance <= 8) return
          start ??= now
          const position = reducedMotion ? distance : Math.min(distance, (now - start) * .03)
          element.scrollLeft = position
          element.toggleAttribute('data-scrolled', position > 0)
          element.toggleAttribute('data-clipped', position < distance)
          if (position < distance) frame.current = requestAnimationFrame(tick)
        }
        frame.current = requestAnimationFrame(tick)
      }
      return { ref, reveal, reset }
    }

function projectMenuKeys(event) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft')) return
      const list = event.target.closest('.dshCloudHistoryMenu')
      if (!list) return
      const trigger = list.querySelector('button[aria-haspopup="menu"][aria-expanded="true"]')
      const submenu = list.querySelector('[role="menu"]')
      const next = event.key === 'ArrowRight' && event.target === trigger ? submenu?.querySelector('button:not(:disabled)')
        : event.key === 'ArrowLeft' && submenu?.contains(event.target) ? trigger : null
      if (next) { event.preventDefault(); next.focus() }
    }

function CloudHistoryRow({ item, selected, navigation, t, projectText, deleteText, now }) {
      const menu = useSidebarRowMenu()
      const title = item.title || t('newChat')
      const marquee = useHistoryTitleMarquee(title)
      const timeId = React.useId()
      const statusId = React.useId()
      // Parents subscribe to navigation; the row reads the same snapshot as its project state.
      const running = navigation.snapshot().running.includes(item.id)
      const date = Date.parse(item.updatedAt)
      const time = Number.isFinite(date) ? relativeTime(date, now) : null
      const dateTime = time && new Date(date).toISOString()
      const age = time && t(`time.${time.unit}`, { n: time.n })
      const projects = navigation.projects.snapshot()
      const canMove = projects.phase === 'ready' && !projects.assigning.has(item.id)
      const currentProject = Object.hasOwn(projects.assignments, item.id) ? projects.assignments[item.id] : undefined
      const actions = []
      if (menu.open) {
        actions.push({ id: 'rename', label: t('rename'), icon: React.createElement(IconEditOutlineRegular) })
        if (projectText) {
          actions.push({
            id: 'move', disabled: !canMove,
            label: projectText('move'),
            icon: React.createElement(IconFolderOpenRegular),
            submenu: canMove ? [
              { id: 'new-project', label: React.createElement('span', { className: 'dshChatProjectMenuCreate' }, projectText('create')), icon: React.createElement(IconPlusOutlineRegular) },
              ...projects.projects.filter(project => project.id !== currentProject).map(project => ({
                id: `project:${project.id}`, label: project.name, icon: React.createElement(IconFolderCloseRegular)
              })),
              ...(currentProject ? [{
                id: 'move-out',
                label: React.createElement('span', { className: 'dshChatProjectMenuRemove' }, projectText('moveOut')),
                icon: React.createElement('svg', {
                  'aria-hidden': true, width: '1em', height: '1em', viewBox: '0 0 16 16',
                  fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round'
                }, React.createElement('path', { d: 'M5 2.5 2 5.5l3 3m-3-3h7.5a4.5 4.5 0 0 1 0 9H4' }))
              }] : [])
            ] : undefined
          })
        }
        actions.push({ id: 'delete', label: deleteText('menu'), icon: React.createElement(IconTrashOutlineRegular), danger: true })
      }
      const requestRename = () => {
        const epoch = navigation.snapshot().epoch
        setTimeout(() => navigation.requestRename(item.id, item.title || '', epoch), 0)
      }
      const select = action => {
        const epoch = navigation.snapshot().epoch
        menu.close()
        // Only rename, deletion and creation need a dialog. Let Menu restore focus before it opens.
        if (action === 'rename') requestRename()
        else if (action === 'delete') setTimeout(() => navigation.requestDelete(item.id, title, epoch), 0)
        else if (action === 'new-project') setTimeout(() => { void navigation.moveProjectChat(item.id, epoch) }, 0)
        else if (action === 'move-out') void navigation.moveProjectChat(item.id, epoch, null)
        else if (action.startsWith('project:')) void navigation.moveProjectChat(item.id, epoch, action.slice('project:'.length))
      }
      return React.createElement(HoverCard, {
        anchor: React.createElement('div', {
          className: 'dshSidebarItem dshCloudHistoryRow', 'data-menu-open': menu.open || undefined, 'data-selected': selected || undefined,
          onContextMenu: menu.onContextMenu, onKeyDown: event => { menu.onKeyDown(event); projectMenuKeys(event) },
          onPointerEnter: marquee.reveal, onPointerLeave: marquee.reset
        },
          React.createElement('button', {
            type: 'button', 'data-history-kind': 'chat', className: 'dshHistoryRow', 'aria-current': selected ? 'page' : undefined,
            'aria-label': title, 'aria-describedby': [running && statusId, time && timeId].filter(Boolean).join(' ') || undefined, onClick: () => navigation.open(item.id)
          },
            running && React.createElement('span', { className: 'dshHistoryStatus' },
              React.createElement(StateDot, { state: 'ongoing' }),
              React.createElement('span', { id: statusId, className: 'dshVisuallyHidden' }, t('running'))),
            // Work rows rename on a title double-click too.
            React.createElement('span', { className: 'dshHistoryTitle', ref: marquee.ref, onDoubleClick: event => { event.stopPropagation(); requestRename() } }, title),
            time && React.createElement('time', { id: timeId, dateTime }, age)),
          React.createElement('div', { className: 'dshSidebarItemTools' },
            React.createElement(Menu, {
              open: menu.open, onClose: menu.close, closeOnPointerLeave: menu.closeOnPointerLeave, portal: true, align: 'end', autoFocus: menu.fromKeyboard, dense: true,
              items: actions, onSelect: select, listClassName: 'dshCloudHistoryMenu',
              anchor: React.createElement('button', { type: 'button', className: 'dshCloudHistoryActions', 'aria-label': `${deleteText('actions')} · ${title}`, 'aria-haspopup': 'menu', 'aria-expanded': menu.open, onClick: menu.toggle },
                React.createElement(IconEllipsisOutlineRegular, { 'aria-hidden': true }))
            }))),
        content: React.createElement('div', { className: 'dshCloudHistoryPreview', 'data-dsh-chat-history-preview': '' },
          React.createElement('div', null, title),
          time && React.createElement('time', { dateTime }, time.unit === 'now' ? age : t('time.ago', { t: age })),
          running && React.createElement('span', { className: 'dshCloudHistoryStatus' }, React.createElement(StateDot, { state: 'ongoing', size: 12 }), t('running'))),
        openDelayMs: 800, grouped: true, disabled: menu.open
      })
    }

function createSidebarSections() {
      const listeners = new Set()
      const read = key => {
        try { return window.localStorage.getItem(`dsh.sidebar.${key}Collapsed`) === 'true' }
        catch { return false } // Storage restrictions must not prevent navigation.
      }
      let value = { workspace: read('workspace'), projects: read('projects'), conversations: read('conversations') }
      return {
        snapshot: () => value,
        subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
        toggle(key) {
          value = { ...value, [key]: !value[key] }
          try { window.localStorage.setItem(`dsh.sidebar.${key}Collapsed`, String(value[key])) }
          catch { /* Keep the in-memory preference when storage is unavailable. */ }
          listeners.forEach(listener => listener())
        }
      }
    }

function SidebarSectionToggle({ collapsed, onClick, children }) {
      return React.createElement('button', { type: 'button', className: 'dshEnterpriseSectionToggle', 'aria-expanded': !collapsed, onClick }, children,
        React.createElement('span', { className: 'dshEnterpriseSectionChevron', 'aria-hidden': true, style: { transform: collapsed ? 'rotate(0deg)' : 'rotate(90deg)' } },
          React.createElement(IconChevronRightOutlineRegular)))
    }

function WorkspaceSectionTitle({ flat, navigation, t }) {
      const sections = React.useSyncExternalStore(navigation.sections.subscribe, navigation.sections.snapshot)
      if (flat) return t('all')
      return React.createElement(SidebarSectionToggle, { collapsed: sections.workspace, onClick: () => navigation.sections.toggle('workspace') }, t('projects'))
    }

function renderWorkRow(item, active) {
      return React.createElement('div', { key: item.key, 'data-history-kind': 'work' }, item.render(active))
    }

function UngroupedWorkSessions({ items, active, label }) {
      const [open, setOpen] = React.useState(false)
      const rowsId = React.useId()
      if (items.length === 0) return null
      return React.createElement('section', { className: 'dshUngroupedWorkSessions', 'aria-label': label },
        React.createElement('div', { className: 'dshSidebarItem dshChatProjectHeading' },
          React.createElement('button', { type: 'button', className: 'dshChatProjectToggle', 'aria-expanded': open, 'aria-controls': rowsId, onClick: () => setOpen(value => !value) },
            React.createElement('span', { className: 'dshChatProjectFolder', 'aria-hidden': true }, React.createElement(open ? IconFolderOpenRegular : IconFolderCloseRegular)),
            React.createElement('span', { className: 'dshChatProjectChevron', 'aria-hidden': true }, React.createElement(IconTriangleRightFillRegular)),
            React.createElement('span', { className: 'dshChatProjectName' }, label))),
        React.createElement('div', { id: rowsId, hidden: !open },
          React.createElement('div', { className: 'dshRecentHistoryRows' }, items.map(item => renderWorkRow(item, active)))))
    }

function SharedCollection({ projects, items, mode, query, archivedOnly, searchPending = false, navigation, t, projectText, deleteText }) {
      const sections = React.useSyncExternalStore(navigation.sections.subscribe, navigation.sections.snapshot)
      const groupedMode = mode === 'projects' && !query.trim()
      const state = React.useSyncExternalStore(navigation.subscribe, navigation.snapshot)
      const projectState = React.useSyncExternalStore(navigation.projects.subscribe, navigation.projects.snapshot)
      // Cloud Chat has no workbench ownership; keep its rows and controls in the native scope.
      const showCloud = state.nativeWork !== false && !archivedOnly && (!state.navigation?.v2 || state.navigation.v2.homeAccess === 'granted')
      const initialHistoryLoading = showCloud && state.historyPhase === 'loading' && state.page === 0
      const resultsPending = initialHistoryLoading || (mode === 'search' && searchPending) || (showCloud && projectState.search.phase === 'loading')
      const search = query.trim().toLocaleLowerCase()
      const now = Date.now()
      React.useEffect(() => {
        const timer = setTimeout(() => { void navigation.projects.search(!showCloud || !state.connected ? '' : search) }, search ? 200 : 0)
        return () => clearTimeout(timer)
      }, [navigation, search, showCloud, state.connected, state.epoch])
      const showProjects = showCloud && mode === 'projects' && !search
      const local = items.map(item => ({ ...item, key: `work:${item.id}`, kind: 'work' }))
      const cloudItems = [...new Map([...state.items, ...(search && projectState.search.query === search ? projectState.search.items : [])].map(item => [item.id, item])).values()]
      const cloud = !showCloud ? [] : cloudItems.filter(item => (!showProjects || !Object.hasOwn(projectState.assignments, item.id)) && (item.title || t('newChat')).toLocaleLowerCase().includes(search))
        .map(conversation => ({ key: `chat:${state.epoch}:${conversation.id}`, kind: 'chat', updatedAt: Date.parse(conversation.updatedAt) || 0, conversation }))
      // In projects mode the host supplies only ungrouped local sessions as items.
      // Keep that bucket in Workspaces and reuse the host's row renderers and archive filtering.
      const rows = [...(groupedMode ? [] : local), ...cloud].sort((a, b) => Number(!!b.blank) - Number(!!a.blank) || Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt - a.updatedAt || a.key.localeCompare(b.key))
      return React.createElement('div', { className: 'dshSharedCollection', 'data-mode': state.mode },
        (!groupedMode || !sections.workspace) && projects(state.mode === 'work'),
        groupedMode && !sections.workspace && React.createElement(UngroupedWorkSessions, { items: local, active: state.mode === 'work', label: t('ungrouped') }),
        showProjects && React.createElement(ChatProjects, { navigation, t, projectText, deleteText, now }),
        showCloud && projectState.editor && React.createElement(ChatProjectDialog, { key: `${projectState.scope}:${projectState.editor.mode}:${projectState.editor.id || ''}`, store: navigation.projects, state: projectState, t: projectText }),
        React.createElement('section', { className: 'dshRecentHistory', 'aria-label': t(mode === 'projects' ? 'recent' : mode === 'search' ? 'results' : 'all') },
          React.createElement('div', { className: 'dshHistoryHeading' },
            groupedMode
              ? React.createElement(SidebarSectionToggle, { collapsed: sections.conversations, onClick: () => navigation.sections.toggle('conversations') }, t('recent'))
              : React.createElement('span', null, t(mode === 'search' ? 'results' : 'all'))),
          React.createElement('div', { hidden: groupedMode && sections.conversations },
          rows.length > 0 && React.createElement('div', { className: 'dshRecentHistoryRows' },
            rows.map(row => row.kind === 'work'
              ? renderWorkRow(row, state.mode === 'work')
              : React.createElement(CloudHistoryRow, { key: row.key, item: row.conversation, now, selected: state.mode === 'chat' && !state.pageId && state.conversationId === row.conversation.id, navigation, t, projectText, deleteText }))),
          showCloud && state.historyPhase === 'error' && React.createElement('button', { type: 'button', className: 'dshHistoryNotice', onClick: () => navigation.refreshHistory() }, t('historyError')),
          showCloud && !showProjects && projectState.error === 'failed' && !projectState.editor && React.createElement('div', { role: 'alert', className: 'dshHistoryNotice' }, projectText('failed')),
          initialHistoryLoading && React.createElement('div', { className: 'dshHistoryNotice', role: 'status' }, t('historyLoading')),
          rows.length === 0 && !resultsPending && React.createElement('div', { className: 'dshHistoryNotice' }, t(search ? 'recentSearchEmpty' : 'recentEmpty')),
          showCloud && search && projectState.search.phase === 'error' && React.createElement('button', { type: 'button', className: 'dshHistoryNotice', onClick: () => { void navigation.projects.search(search) } }, projectText('unavailable')),
          (state.hasMore || (search && projectState.search.nextCursor)) && showCloud && React.createElement('button', { type: 'button', className: 'dshHistoryNotice', disabled: state.historyPhase === 'loading' || projectState.search.phase === 'loading', onClick: () => {
            if (state.hasMore) void navigation.refreshHistory(true)
            if (search && projectState.search.nextCursor) void navigation.projects.search(search, true)
          } }, t('more')))))
    }

function observeHostOverlays(report, { passive = false, gateName = '', gateModals = false } = {}) {
      const selector = [
        '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="tooltip"], dialog, [popover]',
        '[data-dsh-host-overlay], [data-dsh-workbench-notice], #dsh-desktop-about-root, #dsh-desktop-update-root',
        // Compact HoverCard puts its CSS anchor reference on the body-portaled card.
        // This identifies the whole workspace preview even while it shows copy feedback.
        '[style*="position-anchor: --dsh-hover-card-"]',
        ':has(> [data-dsh-chat-history-preview])'
      ].join(', ')
      const elements = new Set()
      const identities = new WeakMap()
      const pending = new Set()
      const suffix = gateName ? `-${gateName}` : ''
      const pendingAttribute = `data-dsh-native-overlay-pending${suffix}`
      const handoffAttribute = `data-dsh-native-overlay-handoff${suffix}`
      const styleId = `dsh-native-overlay-handoff${suffix}`
      let style = document.querySelector(`style[data-plugin-css="${styleId}"]`)
      if (!passive && !style) {
        style = document.createElement('style')
        style.dataset.pluginCss = styleId
        style.textContent = `[data-dsh-expired-hint]{display:none!important}[${pendingAttribute}]{opacity:0!important;pointer-events:none!important}html[${handoffAttribute}] [data-menu-backing]{opacity:0!important}`
        document.head.append(style)
      }
      if (!passive) style.dataset.observers = String(Number(style.dataset.observers || 0) + 1)
      const release = () => {
        if (!pending.size) return
        for (const element of pending) element.removeAttribute(pendingAttribute)
        pending.clear()
        document.documentElement.removeAttribute(handoffAttribute)
      }
      const intersects = (rect, bounds, surface) => (!surface || !rect.element.contains(surface)) && rect.x < bounds.x + bounds.width && rect.x + rect.width > bounds.x && rect.y < bounds.y + bounds.height && rect.y + rect.height > bounds.y
      let nextId = 0, modals = [], rectangles = [], previous = '', initialized = false, disposed = false
      const collect = node => {
        if (!(node instanceof Element)) return false
        let added = false
        for (const element of [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector)]) {
          if (elements.has(element)) continue
          elements.add(element); identities.set(element, ++nextId); resize.observe(element); added = true
        }
        return added
      }
      const refresh = () => {
        if (disposed || document.hidden) return
        modals = []; rectangles = []
        for (const element of elements) {
          if (!element.isConnected || !element.matches(selector)) {
            resize.unobserve(element); elements.delete(element); continue
          }
          if (element.hasAttribute('data-dsh-expired-hint')) continue
          // Our paint gate must not look like a dismissed menu to this observer.
          // Another native sibling may own a separate gate, including the Modal's mask wrapper.
          let gated = false
          for (let ancestor = element; ancestor && !gated; ancestor = ancestor.parentElement) {
            gated = ancestor.getAttributeNames().some(name => name === 'data-dsh-native-overlay-pending' || name.startsWith('data-dsh-native-overlay-pending-'))
          }
          if (!element.checkVisibility({ checkVisibilityCSS: true, opacityProperty: !gated })) {
            // Modal's CSS entry animation starts at opacity 0 before the first paint.
            // Animation progress is not a DOM mutation or a resize; claim its boundary
            // now, while retaining the visibility checks for hidden and static opacity-0 content.
            const entering = element.checkVisibility({ checkVisibilityCSS: true }) && element.getAnimations?.().some(animation => {
              const frames = animation.effect?.getKeyframes()
              return animation.playState === 'running' && Number(frames?.at(-1)?.opacity) > 0
            })
            if (!entering) continue
          }
          const nativeModal = element instanceof HTMLDialogElement && element.matches(':modal')
          if (element.getAttribute('aria-modal') === 'true' || nativeModal) { modals.push(element); continue }
          if (element.matches('dialog:not([open])') || element.hasAttribute('popover') && !element.matches(':popover-open')) continue
          // A persistent inline dialog region is content, not a floating surface.
          if (element.matches('[role="dialog"], [role="alertdialog"]') && document.getElementById('root')?.contains(element) &&
            !['absolute', 'fixed'].includes(getComputedStyle(element).position)) continue
          const rect = element.getBoundingClientRect()
          if (rect.width > 0 && rect.height > 0) rectangles.push({ element, x: rect.x, y: rect.y, width: rect.width, height: rect.height })
        }
        const signature = JSON.stringify([modals.map(element => identities.get(element)), rectangles.map(({ element, ...rect }) => [identities.get(element), rect])])
        if (previous === signature) return
        previous = signature
        if (initialized) report()
      }
      const resize = new ResizeObserver(refresh)
      const body = new MutationObserver(records => {
        if (disposed || document.hidden) return
        let changed = false
        for (const record of records) {
          if (record.type === 'childList') {
            for (const node of record.addedNodes) changed = collect(node) || changed
            if (elements.size && (record.removedNodes.length || record.target instanceof Element && record.target.closest(selector))) changed = true
          } else if (record.target instanceof Element) {
            if (record.target.matches(selector) && !elements.has(record.target)) changed = collect(record.target) || changed
            if ([...elements].some(element => element === record.target || record.target.contains(element) || element.contains(record.target))) changed = true
          }
        }
        if (changed) refresh()
      })
      // Only added subtrees are searched. Attribute changes outside an active overlay's
      // ancestry are ignored; there is no per-token full-document query or polling loop.
      // Preload About/Update surfaces are closed shadow hosts attached directly to html.
      // Their stable host IDs and visibility form the compatibility boundary; do not
      // inspect private shadow contents or depend on the removed about-open marker.
      body.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['role', 'aria-modal', 'open', 'popover', 'hidden', 'style', 'class', 'data-dsh-host-overlay'] })
      const resume = () => { if (!document.hidden) { collect(document.documentElement); refresh() } }
      document.addEventListener('visibilitychange', resume)
      window.addEventListener('scroll', refresh, true)
      window.addEventListener('resize', refresh)
      collect(document.documentElement); refresh(); initialized = true
      return {
        // Settings/approvals may own this very native surface. Only a different
        // foreground layer should cover their content, including nested confirmations.
        isModal: surface => modals.some(element => !surface || !element.contains(surface)),
        // A failed document has no safe backing to keep. On recovery the native
        // view must paint before another capture. Retire only the current transient
        // hover nodes; their next hover mounts new nodes. Never dismiss a menu.
        expireHints: (bounds, surface) => {
          rectangles = rectangles.filter(rect => {
            const node = rect.element
            if (!intersects(rect, bounds, surface) || node.contains(document.activeElement) ||
                !node.matches('[role="tooltip"]:not([data-pinned]), [style*="position-anchor: --dsh-hover-card-"]')) return true
            node.setAttribute('data-dsh-expired-hint', '')
            return false
          })
        },
        intersects: (bounds, surface) => rectangles.some(rect => intersects(rect, bounds, surface)),
        defer: (bounds, surface) => {
          if (passive) return () => {}
          // MutationObserver runs before paint. Keep both the surface and its native
          // menu material out of that first paint until Main confirms the view yielded.
          const gate = element => { pending.add(element); element.setAttribute(pendingAttribute, '') }
          for (const rect of rectangles) if (intersects(rect, bounds, surface)) gate(rect.element)
          if (gateModals) for (const modal of modals) if (!surface || !modal.contains(surface)) {
            // SettingsPanel and Modal keep the mask beside the dialog in a presentation layer.
            // Hold the whole portal so its mask cannot dim the host before the native view yields.
            const layer = modal.parentElement
            gate(layer?.matches('[role="presentation"]') && (!surface || !layer.contains(surface)) ? layer : modal)
          }
          if (pending.size) document.documentElement.setAttribute(handoffAttribute, '')
          return release
        },
        dispose() {
          if (disposed) return
          disposed = true; body.disconnect(); resize.disconnect(); elements.clear(); release()
          if (!passive) {
            const users = Number(style.dataset.observers) - 1
            if (users) style.dataset.observers = String(users)
            else style.remove()
          }
          document.removeEventListener('visibilitychange', resume)
          window.removeEventListener('scroll', refresh, true); window.removeEventListener('resize', refresh)
        }
      }
    }

function observeCloudHostOcclusion() {
      const bridge = window.dshDesktopEnterprise
      // Older Desktop hosts do not expose this optional presentation bridge.
      if (typeof bridge?.setCloudHostOccluded !== 'function') return () => {}
      let stop, resync, disposed = false, desired, confirmed, inFlight = false, pendingSend, revision = 0, retryTimer, retries = 0
      const send = value => {
        if (desired !== value) {
          desired = value; confirmed = undefined; inFlight = false; retries = 0; revision++
          clearTimeout(retryTimer); retryTimer = undefined
        }
        if (confirmed === value) return Promise.resolve(true)
        if (inFlight) return pendingSend
        if (retryTimer !== undefined) return Promise.resolve(false)
        const request = ++revision
        inFlight = true
        const failed = error => {
          console.warn('[desktop] cloud host occlusion sync failed', { occluded: value, error })
          if (revision !== request) return
          inFlight = false
          // A transient IPC failure must not leave an unchanged open overlay uncovered.
          // Bound retries; subsequent observations may also retry after this budget is spent.
          if (!disposed && retries < 2) {
            retryTimer = setTimeout(() => {
              retryTimer = undefined
              // A successful restore retry must release the presenter's retained backing too.
              void send(desired).then(applied => { if (applied && !disposed) resync?.() })
            }, [100, 500][retries++])
          }
        }
        // Invoke immediately to preserve IPC ordering, including the final fail-closed state.
        try {
          pendingSend = Promise.resolve(bridge.setCloudHostOccluded(value)).then(() => {
            if (revision !== request) return false
            confirmed = value; inFlight = false
            return true
          }, error => { failed(error); return false })
          return pendingSend
        } catch (error) { failed(error); return Promise.resolve(false) }
      }
      const start = () => {
        if (disposed || stop) return
        let surface, surfaceId, presenter
        const sync = () => {
          if (disposed) return
          const next = document.querySelector('[data-dsh-cloud-surface]')
          const nextId = next?.getAttribute('data-dsh-cloud-surface')
          if (next !== surface || nextId !== surfaceId) {
            seatResize.disconnect()
            presenter?.dispose(); presenter = undefined; surface = next; surfaceId = nextId
            if (surface) seatResize.observe(surface)
            if (surface && typeof bridge.captureCloudWorkbench === 'function') {
              const target = surface
              presenter = createNativeSurfacePresenter({
                capture: () => bridge.captureCloudWorkbench(),
                present: async value => { if (!await send(!value.visible)) throw new Error('Cloud handoff failed.') }
              }, () => target)
            }
          }
          const html = document.documentElement
          const rect = surface?.getBoundingClientRect()
          const bounds = rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
            : { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }
          const occluded = Boolean(document.getElementById('root')?.inert ||
            html.hasAttribute('data-dsh-desktop-dialog-open') || html.hasAttribute('data-dsh-about-open') || html.hasAttribute('data-dsh-safe-mode-page') ||
            overlays.isModal(surface) || overlays.intersects(bounds, surface))
          // Preserve the cloud page under host menus/settings before yielding the native sibling.
          if (presenter) presenter.present({ visible: true, bounds }, occluded, () => overlays.defer(bounds, surface))
          else send(occluded)
        }
        resync = sync
        // Sidebar/layout changes can resize the cloud seat without resizing the window.
        const seatResize = new ResizeObserver(sync)
        // Cloud and Chat have separate handoff gates; neither may release the other's paint.
        const overlays = observeHostOverlays(sync, { gateName: 'cloud', gateModals: true })
        const interaction = new MutationObserver(sync)
        interaction.observe(document.documentElement, { subtree: true, attributes: true,
          attributeFilter: ['inert', 'data-dsh-desktop-dialog-open', 'data-dsh-about-open', 'data-dsh-safe-mode-page'] })
        // Track seat ownership independently of overlay changes; a workbench can unmount
        // while settings stay open. Ignore ordinary streamed text/content mutations.
        const seats = new MutationObserver(records => {
          if (surface && (!surface.isConnected || !surface.hasAttribute('data-dsh-cloud-surface')) || records.some(record =>
            record.type === 'attributes' || [...record.addedNodes].some(node => node instanceof Element &&
              (node.matches('[data-dsh-cloud-surface]') || node.querySelector('[data-dsh-cloud-surface]'))))) sync()
        })
        seats.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-dsh-cloud-surface'] })
        window.addEventListener('resize', sync)
        window.addEventListener('dsh-cloud-surface-ready', sync)
        stop = () => { resync = undefined; seatResize.disconnect(); seats.disconnect(); presenter?.dispose(); interaction.disconnect(); overlays.dispose(); window.removeEventListener('resize', sync); window.removeEventListener('dsh-cloud-surface-ready', sync) }
        sync()
      }
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true })
      else start()
      return () => {
        if (disposed) return
        disposed = true
        document.removeEventListener('DOMContentLoaded', start)
        stop?.()
        clearTimeout(retryTimer); retryTimer = undefined
        // Without an observer, no one can prove that the host foreground is clear.
        send(true)
      }
    }

function createNativeSurfacePresenter(bridge, target) {
      let latest, revision = 0, cycle = 0, preparing = false, held = false, yielded = false, image, cancelPaint, disposed = false
      let warmReady, warmPending, warmImage, warmTimer, warmGeneration = 0
      // Capturing a busy/crashed embedded renderer must never hold host input forever.
      const captureFrame = async () => {
        let timeout
        try {
          return await Promise.race([bridge.capture?.(), new Promise((_resolve, reject) => {
            timeout = setTimeout(() => reject(new Error('Native capture timed out')), 1500)
          })])
        } finally { clearTimeout(timeout) }
      }
      const releases = new Set()
      const releaseOverlays = () => { for (const release of releases) release(); releases.clear() }
      const frameKey = value => JSON.stringify([value.bounds, value.settings, value.theme, value.locale, value.landingComposerWidth, value.landingComposerCenter])
      const clearWarm = retained => {
        warmGeneration++; warmReady = undefined; warmPending = undefined; clearTimeout(warmTimer)
        if (warmImage && warmImage !== retained) { cancelPaint?.(); warmImage.remove() }
        warmImage = undefined
      }
      const clear = () => { image?.remove(); image = undefined; held = false; yielded = false; clearWarm() }
      const backingFor = frame => {
        const backing = document.createElement('img')
        backing.dataset.dshNativeFrame = ''
        backing.alt = ''; backing.setAttribute('aria-hidden', 'true')
        Object.assign(backing.style, { position: 'absolute', zIndex: '0', pointerEvents: 'none', maxWidth: 'none', userSelect: 'none' })
        backing.src = frame.dataURL
        return backing
      }
      const decode = async backing => {
        let timeout
        try {
          await Promise.race([backing.decode(), new Promise((_resolve, reject) => { timeout = setTimeout(() => reject(new Error('Backing decode timed out')), 1500) })])
        } finally { clearTimeout(timeout) }
      }
      const warm = () => {
        if (disposed || document.hidden || !bridge.capture || !latest?.value.visible || latest.occluded || held) return
        const key = frameKey(latest.value)
        if (warmReady?.key === key && Date.now() - warmReady.at < 250) return
        if (warmPending?.key === key) return warmPending.promise
        clearWarm()
        const generation = warmGeneration
        const promise = (async () => {
          try {
            const frame = await captureFrame()
            if (!frame || disposed || generation !== warmGeneration || key !== frameKey(latest.value)) return
            const backing = backingFor(frame)
            await decode(backing)
            if (disposed || generation !== warmGeneration || key !== frameKey(latest.value)) return
            warmImage = backing; placeBacking(backing, frame.bounds)
            await paint()
            if (disposed || generation !== warmGeneration || key !== frameKey(latest.value)) return
            warmReady = { frame, backing, key, at: Date.now() }
            // Only an interaction prepares a frame; no polling or long-lived page cache.
            warmTimer = setTimeout(() => { if (generation === warmGeneration) clearWarm() }, 500)
          } catch {
            // Speculative preparation is optional; opening still has the normal capture path.
            if (generation === warmGeneration) clearWarm()
          } finally {
            if (generation === warmGeneration) warmPending = undefined
          }
        })()
        warmPending = { key, promise }
        return promise
      }
      const paint = () => new Promise(resolve => {
        let first, second, settled = false
        const finish = () => {
          if (settled) return
          settled = true
          cancelAnimationFrame(first); cancelAnimationFrame(second); clearTimeout(timeout)
          cancelPaint = undefined; resolve()
        }
        // decode() makes pixels available, but the host must also composite them before
        // the native sibling disappears. Bound the wait when the window becomes hidden.
        const timeout = setTimeout(finish, 1500)
        cancelPaint = finish
        first = requestAnimationFrame(() => { second = requestAnimationFrame(finish) })
      })
      const send = async value => {
        try { await bridge.present(value); return true }
        catch { console.warn('[desktop-native-surface] presentation_failed'); return false }
      }
      const placeBacking = (backing, bounds) => {
        const parent = target(latest.value)
        if (!backing || !parent) return
        if (backing.parentElement !== parent) parent.append(backing)
        const rect = parent.getBoundingClientRect()
        Object.assign(backing.style, { left: `${bounds.x - rect.x}px`, top: `${bounds.y - rect.y}px`, width: `${bounds.width}px`, height: `${bounds.height}px` })
      }
      const place = bounds => placeBacking(image, bounds)
      // A settings view can take the native seat while Chat's backing stays in its
      // original DOM panel. Changing sections must not recapture the foreground.
      let foregroundPresenter
      const clearForeground = () => {
        foregroundPresenter?.dispose()
        foregroundPresenter = undefined
      }
      const yieldSeat = () => {
        const { foreground, covered, value } = latest
        return send(foreground && !covered ? foreground : { ...(foreground ?? value), visible: false })
      }
      // Start only an opened dialog's remote section while its Chat backing is
      // in flight. The regular present call still owns visibility and recovery.
      let preparedSection
      const prepareForeground = async () => {
        const section = latest.foreground?.settings
        if (!section || section === preparedSection || !bridge.prepareSettings) return
        preparedSection = section
        try { await bridge.prepareSettings(section) }
        catch { console.warn('[desktop-native-surface] settings_prepare_failed') }
      }
      const present = (value, occluded = false, defer, foreground, covered = false) => {
        if (disposed) return
        const restoring = held || latest?.occluded
        if (latest && frameKey(latest.value) !== frameKey(value)) clearWarm()
        if (!latest || latest.value.visible !== value.visible || latest.occluded !== occluded || latest.value.settings !== value.settings) cycle++
        if (!foreground || foreground.settings !== latest?.foreground?.settings) clearForeground()
        latest = { value, occluded, foreground, covered }
        const request = ++revision
        if (!value.visible || !occluded) {
          preparedSection = undefined
          // Restore the real surface before releasing its backing. A late response must
          // not remove a newer overlay's frame or revive a view after mode/account changes.
          if (!value.visible) clear()
          yielded = false
          releaseOverlays()
          if (!value.visible || restoring) cancelPaint?.()
          if (restoring) clearWarm()
          return send(value).then(restored => { if (restored && restoring && !disposed && request === revision) clear() })
        }
        // Chat is already backed. A menu over the live settings document needs
        // its own capture, paint gate and restore without replacing Chat's frame.
        if (held && foreground) {
          place(value.bounds)
          foregroundPresenter ??= createNativeSurfacePresenter(bridge, target)
          return foregroundPresenter.present(foreground, covered, defer)
        }
        if (!yielded && defer) releases.add(defer())
        if (held) {
          place(value.bounds)
          const current = cycle
          void yieldSeat().then(applied => {
            if (!disposed && current === cycle) { yielded = applied; releaseOverlays() }
          })
          return
        }
        if (preparing) { void prepareForeground(); return }
        preparing = true
        const captureCycle = cycle
        void (async () => {
          let frame
          try {
            const key = frameKey(value)
            if (warmPending?.key === key) {
              void prepareForeground()
              await warmPending.promise
            }
            if (disposed || captureCycle !== cycle || !latest.value.visible || !latest.occluded) return
            const prepared = warmReady?.key === key && Date.now() - warmReady.at < 250 ? warmReady : undefined
            if (!prepared) void prepareForeground()
            frame = prepared?.frame ?? await captureFrame()
            clearWarm(prepared?.backing)
            if (disposed || captureCycle !== cycle || !latest.value.visible || !latest.occluded) return
            if (frame) {
              const backing = prepared?.backing ?? backingFor(frame)
              if (!prepared) await decode(backing)
              if (disposed || captureCycle !== cycle || !latest.value.visible || !latest.occluded) return
              // The seat may resize while decode() waits; scale the retained frame to its current bounds.
              image = backing; place(latest.value.bounds)
              if (!prepared) await paint()
            }
          } catch {
            // Menus remain usable if capture/decoding fails; never retain a stale frame.
            if (captureCycle === cycle) clear()
            console.warn('[desktop-native-surface] overlay_backing_failed')
          } finally {
            preparing = false
            if (!disposed && captureCycle !== cycle && latest.value.visible && latest.occluded && !held) present(latest.value, true, undefined, latest.foreground, latest.covered)
          }
          if (disposed || captureCycle !== cycle || !latest.value.visible || !latest.occluded) return
          held = true
          const applied = await yieldSeat()
          if (!disposed && captureCycle === cycle) { yielded = applied; releaseOverlays() }
        })()
      }
      return { present, warm, invalidate: clearWarm, dispose() { disposed = true; revision++; clearForeground(); cancelPaint?.(); clear(); releaseOverlays() } }
    }

function observeNativeSurfaceIntent(warm) {
      const types = ['pointerover', 'pointerout', 'pointerdown', 'focusin', 'keydown', 'contextmenu']
      let hoverTimer, hovered
      const prepare = event => {
        const element = event.target
        if (!(element instanceof Element) || element.closest('[data-dsh-native-surface]')) return
        const control = element.closest('button, a[href], input, [role="button"], [role="combobox"], [aria-haspopup]')
        if (event.type === 'pointerout') {
          if (control && event.relatedTarget instanceof Element && control.contains(event.relatedTarget)) return
          clearTimeout(hoverTimer); hovered = undefined
          return
        }
        if (event.type === 'pointerover') {
          if (!control || control === hovered) return
          clearTimeout(hoverTimer); hovered = control
          // Crossing a toolbar must not encode a full page for every icon passed.
          hoverTimer = setTimeout(warm, 60)
          return
        }
        if (event.type === 'keydown' && !['Enter', ' ', 'ArrowDown', 'ContextMenu', 'F10'].includes(event.key)) return
        clearTimeout(hoverTimer)
        if (event.type === 'contextmenu' || control) warm()
      }
      for (const type of types) document.addEventListener(type, prepare, true)
      return () => { clearTimeout(hoverTimer); for (const type of types) document.removeEventListener(type, prepare, true) }
    }

const LANDING_MORPH_DURATION = 300;

const LANDING_MORPH_EASING = 'cubic-bezier(.25,.65,.35,1)';

const CHAT_TEXT_PREPARE_LEAD = 40;

const landingMotionAllowed = () => !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const hasWorkLanding = state => state.nativeWork && state.workLanding && !state.panelOpen;

const hasSharedLanding = state => state.connected && state.phase === 'ready' && state.landing === true &&
      state.conversationId === 'new' && !state.pageId && hasWorkLanding(state) &&
      !state.settingsOpen && !state.approvalsOpen && !state.accountDialogOpen;

const workLandingComposer = panel => panel?.querySelector('[data-content-phase="hero"] [data-composer-card]');

function workLandingHorizontalGeometry(card) {
  // The placeholder stays at the Work endpoint while the card itself animates.
  const placeholder = card?.previousElementSibling
  const anchor = placeholder?.hasAttribute('data-dsh-landing-morph-placeholder') ? placeholder : card
  const rect = anchor?.getBoundingClientRect()
  if (!rect || !Number.isFinite(rect.width) || rect.width <= 0 || rect.width > 20000) return
  const center = rect.x + rect.width / 2
  return {
    landingComposerWidth: rect.width,
    ...(Number.isFinite(center) && center >= 0 && center <= 20000 ? { landingComposerCenter: center } : {})
  }
}

function sameLandingHorizontalGeometry(left, right) {
  return left?.landingComposerWidth === right?.landingComposerWidth &&
    left?.landingComposerCenter === right?.landingComposerCenter
}

function afterWorkFirstFrame(callback) {
      let first, second, timeout, pending = true
      const cancel = () => {
        pending = false
        if (first !== undefined) cancelAnimationFrame(first)
        if (second !== undefined) cancelAnimationFrame(second)
        clearTimeout(timeout)
      }
      const finish = () => { if (pending) { cancel(); callback() } }
      first = requestAnimationFrame(() => { if (pending) second = requestAnimationFrame(finish) })
      timeout = setTimeout(finish, 120)
      return cancel
    }

function animateLandingFooter(card, chat, animate, restore) {
      // The native composer owns the toolbar. Its model slot and add trigger are stable
      // anchors even though the InputBar's compiled class names are not.
      const modelSlot = '[data-slot="conversation.input.model"]'
      const footer = card.lastElementChild
      if (!footer?.querySelector(`${modelSlot}, button[aria-haspopup="listbox"]`)) return
      const { height } = footer.getBoundingClientRect()
      if (height <= 0) return
      const model = footer.querySelector(`${modelSlot} button[aria-haspopup="menu"]`)
      const modelWidth = model?.getBoundingClientRect().width
      const send = Array.from(footer.lastElementChild?.querySelectorAll('button') ?? []).at(-1)
      const sendOpacity = send ? getComputedStyle(send).opacity : undefined
      const gap = Number.parseFloat(getComputedStyle(card).rowGap) || 0
      card.style.setProperty('--dsh-morph-footer-clearance', `${height + gap}px`)
      footer.dataset.dshLandingMorphFooter = ''
      restore.push(() => {
        delete footer.dataset.dshLandingMorphFooter
        card.style.removeProperty('--dsh-morph-footer-clearance')
      })

      if (send && chat.sendOpacity !== undefined && sendOpacity && Number(sendOpacity) !== chat.sendOpacity) {
        animate(send, { opacity: chat.sendOpacity }, { opacity: sendOpacity })
      }
      // Work-only controls recede while the shared add, model and send positions stay put.
      for (const slot of footer.querySelectorAll('[data-slot="conversation.input.permission"], [data-slot="conversation.input.plan"], [data-slot="conversation.input.left"], [data-slot="conversation.input.right"]')) {
        for (const control of slot.children) animate(control, { opacity: 0 }, { opacity: 1 })
      }
      if (!model || !modelWidth || !chat.model) return
      const labels = Array.from(model.children).filter(child => child.localName === 'span' && getComputedStyle(child).display !== 'none')
      const workLabel = labels.map(label => label.textContent.trim()).filter(Boolean).join(' ')
      if (!workLabel || workLabel === chat.model.label) return
      const chatLabel = document.createElement('span')
      chatLabel.dataset.dshLandingMorphModelLabel = ''
      chatLabel.setAttribute('aria-hidden', 'true')
      chatLabel.textContent = chat.model.label
      model.dataset.dshLandingMorphModel = ''
      model.append(chatLabel)
      restore.push(() => { chatLabel.remove(); delete model.dataset.dshLandingMorphModel })
      animate(model, { width: `${chat.model.width}px` }, { width: `${modelWidth}px` })
      for (const label of labels) animate(label, { opacity: 0 }, { opacity: 1 })
      animate(chatLabel, { opacity: 1 }, { opacity: 0 })
    }

function animateWorkLanding(work, { to, chat }) {
      if (!landingMotionAllowed()) return
      const hero = work?.querySelector('[data-content-phase="hero"]')
      const card = hero?.querySelector('[data-composer-card]')
      const controls = hero?.querySelector('[data-slot="conversation.hero.workspace"]')?.parentElement
      // The two public brand slots share the headline row in the native HeroShell.
      let title = hero?.querySelector('[data-slot="conversation.hero.brand.title"]')?.parentElement
      while (title && title !== hero && !title.querySelector('[data-slot="conversation.hero.brand.mark"]')) title = title.parentElement
      if (!title || title === hero || !title.querySelector('[data-slot="conversation.hero.brand.mark"]') || !card || !controls || typeof card.animate !== 'function') return
      const panel = work.getBoundingClientRect()
      if (Math.abs(chat.seat.y - panel.y) > 1 || Math.abs(chat.seat.y + chat.seat.height - panel.bottom) > 1 ||
          Math.abs(chat.seat.x + chat.seat.width - panel.right) > 1) return
      const fits = rect => rect.width > 0 && rect.height > 0 && rect.x >= panel.x - 1 && rect.y >= panel.y - 1 &&
        rect.x + rect.width <= panel.right + 1 && rect.y + rect.height <= panel.bottom + 1
      const native = { composer: card.getBoundingClientRect(), title: title.getBoundingClientRect(), controls: controls.getBoundingClientRect() }
      if (![native.composer, native.title, native.controls, chat.composer, chat.title, chat.seat].every(fits)) return
      // Rounded native bounds can differ by a fraction of a pixel. Keep one width throughout.
      if (Math.abs(native.composer.width - chat.composer.width) > 1) return
      const box = rect => ({ left: `${rect.x}px`, top: `${rect.y}px`, width: `${native.composer.width}px`, height: `${rect.height}px` })
      const translate = (x, y) => `${x}px ${y}px`
      const fromChat = to === 'work'
      const placeholder = document.createElement('div')
      placeholder.dataset.dshLandingMorphPlaceholder = ''
      placeholder.setAttribute('aria-hidden', 'true')
      Object.assign(placeholder.style, { width: `${native.composer.width}px`, height: `${native.composer.height}px` })
      const animations = []
      const restore = []
      const animate = (element, chatFrame, workFrame) => {
        animations.push(element.animate(fromChat ? [chatFrame, workFrame] : [workFrame, chatFrame], {
          duration: LANDING_MORPH_DURATION, easing: LANDING_MORPH_EASING, fill: 'both'
        }))
      }
      const dispose = () => {
        for (const animation of animations) animation.cancel()
        for (const cleanup of restore) cleanup()
        delete card.dataset.dshLandingMorphCard
        placeholder.remove()
      }
      try {
        animateLandingFooter(card, chat, animate, restore)
        card.before(placeholder)
        card.dataset.dshLandingMorphCard = ''
        // Move the actual card at its own pixel size; the editor and icons never scale.
        animate(card, box(chat.composer), box(native.composer))
        animate(title, { translate: translate(
          chat.title.x + (chat.title.width - native.title.width) / 2 - native.title.x,
          chat.title.y + (chat.title.height - native.title.height) / 2 - native.title.y
        ) }, { translate: '0px 0px' })
        animate(controls, {
          translate: translate(chat.composer.x - native.composer.x, chat.composer.y - native.controls.y),
          clipPath: 'inset(0px -8px 100%)', opacity: 0
        }, { translate: '0px 0px', clipPath: 'inset(0px -8px 0px)', opacity: 1 })
        const writing = card.querySelector('[data-input-scroll]')
        if (writing) {
          // Keep the same editor and placeholder mounted. Only its ink follows the handoff.
          const frames = fromChat ? [
            { opacity: 0 }, { opacity: 0, offset: .12, easing: 'ease-out' },
            { opacity: 1, offset: .67 }, { opacity: 1 }
          ] : [
            { opacity: 1, easing: 'ease-out' }, { opacity: .2, offset: .38 },
            { opacity: 0, offset: .82 }, { opacity: 0 }
          ]
          animations.push(writing.animate(frames, { duration: LANDING_MORPH_DURATION, fill: 'both' }))
        }
        // The shared case heading stays visible while only the recommendations change.
        // Work cards play their own stagger on entry after the native Chat view yields.
        for (const content of hero.querySelectorAll(fromChat ? '.dso-reference-panel' : '.dso-quick-stage, .bsw-quick-grid, .dso-reference-panel')) {
          animate(content, { opacity: 0 }, { opacity: 1 })
        }
        if (fromChat) {
          // Lay out frame zero beneath the native Chat view before that view is hidden.
          for (const animation of animations) { animation.pause(); animation.currentTime = 0 }
        }
        return {
          finished: Promise.all(animations.map(animation => animation.finished)), dispose,
          play() { for (const animation of animations) animation.play() }
        }
      } catch {
        // A partial setup may be canceled before the combined completion has a consumer.
        for (const animation of animations) void animation.finished.catch(() => {})
        dispose()
        return undefined
      }
    }

// Native views sit above the renderer, so z-index cannot protect the resize hit area.
function reserveSidebarResizeBounds(bounds) {
  let left = bounds.x
  let right = bounds.x + bounds.width
  for (const side of ['sidebar', 'rightbar']) {
    const handle = document.querySelector('[data-side="' + side + '"]')?.getBoundingClientRect()
    if (!handle || handle.width <= 0 || handle.height <= 0 ||
        handle.bottom <= bounds.y || handle.top >= bounds.y + bounds.height) continue
    // A native surface can be on either side of a divider (Chat or preview).
    // Only trim a shared edge; a handle inside an unrelated surface must not split it.
    if (handle.left <= left && handle.right > left) left = Math.min(right, Math.ceil(handle.right))
    else if (handle.left < right && handle.right >= right) right = Math.max(left, Math.floor(handle.left))
  }
  return left === bounds.x && right === bounds.x + bounds.width
    ? bounds : { ...bounds, x: left, width: right - left }
}

function observeWorkTriggerMenu(panel) {
  const heightProperty = '--bsw-trigger-menu-space'
  const anchorSelector = '[data-composer-overlay]'
  const menuSelector = '[data-trigger-menu]'
  // The alpha.3 renderer wraps list contributions in a display:contents item.
  const pickerSelector = ':is([data-slot="conversation.input.overlay"], [data-slot="conversation.input.overlay"] > [data-slot-item]) > :is([data-menu-material="translucent"]:has(> input[type="text"]), [data-dsh-work-knowledge-picker])'
  let anchor, scrollport
  const fit = () => {
    // The command picker replaces the slash menu inside the same composer anchor.
    const trigger = anchor?.querySelector(menuSelector)
    const menu = trigger ?? anchor?.querySelector(pickerSelector)
    if (!menu || !scrollport) return
    const before = menu.getBoundingClientRect()
    const clipTop = scrollport.getBoundingClientRect().top + scrollport.clientTop
    const available = `${Math.max(0, before.bottom - clipTop - 8)}px`
    if (anchor.style.getPropertyValue(heightProperty) === available) return
    anchor.style.setProperty(heightProperty, available)
    // Refresh Harness's scroll hint when the host makes the list shorter or taller.
    if (trigger && trigger.getBoundingClientRect().height !== before.height) {
      trigger.querySelector('[role="listbox"]')?.dispatchEvent(new Event('scroll'))
    }
  }
  const resize = new ResizeObserver(fit)
  const detach = () => {
    resize.disconnect()
    scrollport?.removeEventListener('scroll', fit)
    anchor?.style.removeProperty(heightProperty)
  }
  const bind = () => {
    const next = panel.querySelector(`[data-content-phase="hero"] ${anchorSelector} :is(${menuSelector}, ${pickerSelector})`)?.closest(anchorSelector)
    if (next === anchor) return
    detach()
    anchor = next
    scrollport = anchor?.closest('[data-conversation-scroll]')
    const seat = anchor?.closest('[data-composer-seat]')
    if (!scrollport || !seat) return
    resize.observe(scrollport)
    resize.observe(seat)
    scrollport.addEventListener('scroll', fit)
    fit()
  }
  const mounts = new MutationObserver(bind)
  mounts.observe(panel, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-content-phase'] })
  bind()
  return () => {
    mounts.disconnect()
    detach()
  }
}

function DesktopModes({ work, columns, resizeHandle, navigation, t, locale }) {
      const state = React.useSyncExternalStore(navigation.subscribe, navigation.snapshot)
      const waitingForContent = state.restoring || state.awaitingRoute
      const projectState = React.useSyncExternalStore(navigation.projects.subscribe, navigation.projects.snapshot)
      const projectDialogOpen = projectState.editor !== null
      const deletionRequest = React.useSyncExternalStore(navigation.deletion.subscribe, navigation.deletion.getSnapshot)
      const cloudDeleteOpen = deletionRequest !== null
      const renameRequest = React.useSyncExternalStore(navigation.renaming.subscribe, navigation.renaming.getSnapshot)
      const cloudRenameOpen = renameRequest !== null
      const { mode, settingsOpen, settingsSurface } = state
      const workLanding = hasWorkLanding(state)
      const candidate = state.landingMorph
      const morph = candidate?.to === mode && candidate.epoch === state.epoch && hasSharedLanding(state) &&
        !projectDialogOpen && !cloudDeleteOpen ? candidate : undefined
      const squarePage = /^\/square\/?$/u.test(state.path ?? '')
      const usesModuleFrame = squarePage || /^\/(?:knowledge|channel)(?:\/|$)|^\/(?:apps|skills|capabilities)\/?$/u.test(state.path ?? '')
      React.useEffect(() => navigation.start(), [navigation])
      const panel = React.useRef(null)
      const workPanel = React.useRef(null)
      const surfacePresenter = React.useRef(null)
      const failedDocument = React.useRef(null)
      const presentSurface = React.useRef(null)
      const presentedComposer = React.useRef(undefined)
      const revealMorph = React.useRef(null)
      const yieldedWorkMorph = React.useRef(null)
      const enterChatCases = React.useRef(false)
      const modeIntent = React.useRef(0)
      const [animateWork, setAnimateWork] = React.useState(false)
      const tabs = React.useRef({})
      React.useLayoutEffect(() => {
        if (mode === 'work' && state.workLanding && !morph && workPanel.current) return observeWorkTriggerMenu(workPanel.current)
      }, [mode, state.workLanding, morph])
      React.useEffect(() => {
        if (mode !== 'work') setAnimateWork(false)
      }, [mode])
      React.useEffect(() => () => { modeIntent.current++ }, [])
      React.useLayoutEffect(() => {
        if (!morph) {
          if (state.landingMorph) navigation.finishLandingMorph(state.landingMorph)
          return
        }
        const workSeat = workPanel.current
        const animation = animateWorkLanding(workSeat, morph)
        if (morph.to === 'work') workSeat?.setAttribute('data-dsh-case-entry-held', '')
        const bridge = window.dshEnterpriseChat
        let stopped = false, finishing = false, handoffTimeout, prepareTimer, incomingText, animationTimeout, cancelPaint
        const release = () => { if (!stopped) navigation.finishLandingMorph(morph) }
        const prepareIncoming = () => {
          if (!incomingText && !stopped && landingMotionAllowed()) {
            incomingText = bridge?.landingTextMotion?.('in').catch(() => {
              // The native surface can still be revealed if its editor cannot animate.
            })
          }
          return incomingText
        }
        const reveal = () => {
          if (stopped) return
          // Retain the last Work frame until the separate native Chat view is shown.
          revealMorph.current = morph
          handoffTimeout = setTimeout(release, 150)
          void Promise.resolve(presentSurface.current?.(true)).then(release, release)
        }
        const finish = () => {
          if (stopped || finishing) return
          finishing = true
          if (morph.to === 'work') { release(); return }
          const prepared = prepareIncoming()
          if (prepared) void prepared.then(reveal)
          else reveal()
        }
        if (animation && morph.to === 'chat' && bridge?.landingTextMotion) {
          // Install the first transparent Chat frame during the tail of Work's motion.
          prepareTimer = setTimeout(() => { void prepareIncoming() }, LANDING_MORPH_DURATION - CHAT_TEXT_PREPARE_LEAD)
        }
        const startDeadline = () => { animationTimeout = setTimeout(finish, LANDING_MORPH_DURATION + 90) }
        if (morph.to === 'work') {
          cancelPaint = afterWorkFirstFrame(() => {
            if (stopped || finishing) return
            yieldedWorkMorph.current = morph
            let playing = false
            const play = () => {
              if (stopped || finishing || playing) return
              playing = true
              clearTimeout(handoffTimeout)
              workSeat?.removeAttribute('data-dsh-case-entry-held')
              // Out-of-view geometry skips the morph, but still needs a painted Work surface.
              if (!animation) return finish()
              animation.play()
              startDeadline()
            }
            handoffTimeout = setTimeout(play, 150)
            void Promise.resolve(presentSurface.current?.()).then(play, play)
          })
        } else if (animation) startDeadline()
        if (animation) void animation.finished.then(finish, finish)
        else if (morph.to === 'chat') queueMicrotask(finish)
        window.addEventListener('resize', finish)
        return () => {
          stopped = true
          cancelPaint?.()
          clearTimeout(animationTimeout); clearTimeout(handoffTimeout); clearTimeout(prepareTimer)
          window.removeEventListener('resize', finish)
          if (revealMorph.current === morph) revealMorph.current = null
          if (yieldedWorkMorph.current === morph) yieldedWorkMorph.current = null
          workSeat?.removeAttribute('data-dsh-case-entry-held')
          animation?.dispose()
        }
      }, [morph, state.landingMorph, navigation])
      // Geometry and mode subscriptions can remount without releasing an active backing.
      // Identity changes and final unmount always destroy it, including in-flight captures.
      React.useEffect(() => () => { surfacePresenter.current?.dispose(); surfacePresenter.current = null }, [state.epoch])
      React.useEffect(() => {
        const bridge = window.dshEnterpriseChat
        if (!bridge) return
        const appRoot = document.getElementById('root')
        const macModuleFrame = usesModuleFrame && document.documentElement.dataset.platform === 'darwin'
        let observedLeading, observedComposer, observedScrollport, observedSeat
        const presenter = surfacePresenter.current || (surfacePresenter.current = createNativeSurfacePresenter(bridge, value => value.settings
          ? document.querySelector(`[data-dsh-native-surface="${value.settings}"]`) : panel.current))
        const present = (landingHandoff) => {
          const rect = (panel.current?.hidden ? workPanel.current : panel.current)?.getBoundingClientRect()
          if (!rect) return
          const composer = workLanding ? workLandingComposer(workPanel.current) : undefined
          if (composer !== observedComposer) {
            if (observedComposer) resize.unobserve(observedComposer)
            if (observedScrollport) resize.unobserve(observedScrollport)
            if (composer) resize.observe(composer)
            observedComposer = composer
            // The scroll gutter can move a capped card without changing its width.
            observedScrollport = composer?.closest('[data-conversation-scroll]')
            if (observedScrollport) resize.observe(observedScrollport)
          }
          const composerGeometry = workLandingHorizontalGeometry(composer)
          presentedComposer.current = composerGeometry
          // Native WebContentsView paints above DOM chrome regardless of z-index.
          // macOS moves the sidebar opener into this seat when the rail disappears.
          const leading = document.querySelector('[data-shell-leading]')
          if (leading !== observedLeading) {
            if (observedLeading) resize.unobserve(observedLeading)
            observedLeading = leading
            if (leading) resize.observe(leading)
          }
          // The panel follows the grid edge while the clipped sidebar holds its old width during collapse.
          const chrome = leading?.getBoundingClientRect()
          const overlapsLeading = chrome && chrome.bottom > rect.y && chrome.left < rect.right && chrome.right > rect.x
          // Keep the macOS drag strip in the host, above the native view even with the
          // sidebar expanded. Chat has its own inline header and only needs horizontal clearance.
          const x = overlapsLeading && !macModuleFrame ? chrome.right : rect.x
          const titlebarHeight = macModuleFrame ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dsh-frame-top-clearance')) || 48 : 0
          const y = macModuleFrame ? Math.min(rect.bottom, Math.max(rect.y, titlebarHeight, overlapsLeading ? chrome.bottom : 0)) : rect.y
          const palette = hostPalette()
          // Paint behind the original native controls. The web view stays below them for input.
          const squareBanner = squarePage && macModuleFrame ? palette?.squareBanner : undefined
          const surfaceOpen = settingsOpen || state.approvalsOpen || state.accountDialogOpen
          const remote = surfaceOpen && state.settingsProtocolVersion === 1 && settingsSurface
const safeModePageOpen = document.documentElement.hasAttribute('data-dsh-safe-mode-page')
const surface = remote ? document.querySelector(`[data-dsh-native-surface="${remote.section}"]`) : panel.current
// Project dialogs have an explicit lifecycle; yield the native sibling as they open.
const hostModalOpen = projectDialogOpen || cloudDeleteOpen || cloudRenameOpen || overlays.isModal(surface) || appRoot?.inert || document.documentElement.hasAttribute('data-dsh-desktop-dialog-open') || document.documentElement.hasAttribute('data-dsh-about-open')
const chatBounds = reserveSidebarResizeBounds({ x, y, width: Math.max(0, rect.right - x), height: Math.max(0, rect.y + rect.height - y) })
const bounds = remote ? reserveSidebarResizeBounds(remote.bounds) : chatBounds
const chatHandoff = mode === 'chat' && morph && revealMorph.current === morph
const keepChatUntilWorkPaints = morph?.to === 'work' && yieldedWorkMorph.current !== morph
const chatVisible = !state.documentFailed && !waitingForContent && ((mode === 'chat' && (!morph || chatHandoff)) || keepChatUntilWorkPaints) && !surfaceOpen && !safeModePageOpen
// Native siblings do not inherit a hidden DOM page. Ignore opacity during landing
// animation, but require a connected, laid out host seat before revealing the view.
const seat = remote ? surface : panel.current?.hidden ? workPanel.current : panel.current
observeSeatVisibility(seat || panel.current)
const seatVisible = seat?.isConnected && seat.checkVisibility({ checkVisibilityCSS: true }) && bounds.width > 0 && bounds.height > 0
const visible = Boolean(seatVisible && !hostModalOpen && (remote ? state.connected : chatVisible))
if (state.documentFailed) failedDocument.current = state.epoch
else if (visible && !remote && failedDocument.current === state.epoch) {
  failedDocument.current = null
  overlays.expireHints(bounds, surface)
}
const occluded = overlays.intersects(bounds, surface)
          // Exclude the sidebar opener and resize handles from native hit testing.
          const draggable = macModuleFrame && visible && !remote && y > rect.y &&
            !overlays.intersects({ x: rect.x, y: rect.y, width: rect.width, height: y - rect.y }, surface)
          for (const [property, value] of [
            ['--dsh-module-chrome-height', macModuleFrame ? (y - rect.y) + 'px' : ''],
            ['--dsh-square-chrome-fill', squareBanner ? 'rgb(' + squareBanner.join(' ') + ')' : ''],
            ['--dsh-module-drag-left', draggable ? (Math.max(bounds.x, overlapsLeading ? chrome.right : rect.x) - rect.x) + 'px' : ''],
            ['--dsh-module-drag-right', draggable ? (rect.right - bounds.x - bounds.width) + 'px' : '']
          ]) {
            // Visibility observes this seat's style; do not feed it unchanged chrome.
            if (panel.current.style.getPropertyValue(property) !== value) panel.current.style.setProperty(property, value)
          }
const revealChat = visible && !remote && !occluded && mode === 'chat' &&
  (chatHandoff && landingHandoff === true || !morph && enterChatCases.current)
if (revealChat) enterChatCases.current = false
const presentation = { ...(palette ? { palette } : {}), ...composerGeometry, theme: document.body.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light', locale: locale.getSnapshot().active === 'zh' ? 'zh' : 'en' }
// The modal may mount before its visibility event, and a remote section may
// arrive before capture finishes. Treat both as one uninterrupted occlusion.
if (bridge.capture && !state.documentFailed && mode === 'chat' && state.connected && !safeModePageOpen &&
    (surfaceOpen || overlays.isModal(panel.current)) && !panel.current.hidden && chatBounds.width > 0 && chatBounds.height > 0) {
  const foreground = remote ? { ...presentation, settings: remote.section, bounds, visible } : undefined
  return presenter.present({ ...presentation, visible: true, bounds: chatBounds }, true, () => overlays.defer(chatBounds, panel.current), foreground, occluded)
}
return presenter.present({ ...presentation, visible, ...(revealChat ? { landingHandoff: true } : {}), ...(remote ? { settings: remote.section } : {}), bounds }, occluded, () => overlays.defer(bounds, surface))
        }
        // The native view follows the host's modal interaction boundary.
        // Onboarding makes #root inert while its dialog lives in a body portal.
        const interaction = new MutationObserver(present)
        if (appRoot) interaction.observe(appRoot, { attributes: true, attributeFilter: ['inert'] })
// About covers Chat and remote settings. The recovery page covers Chat only.
interaction.observe(document.documentElement, { attributes: true, attributeFilter: ['data-dsh-desktop-dialog-open', 'data-dsh-about-open', 'data-dsh-safe-mode-page'] })
        const resize = new ResizeObserver(entries => {
          if (entries.some(({ target }) => target !== observedComposer && target !== observedScrollport) ||
              !sameLandingHorizontalGeometry(workLandingHorizontalGeometry(observedComposer), presentedComposer.current)) present()
        })
        if (panel.current) resize.observe(panel.current)
        if (workPanel.current) resize.observe(workPanel.current)
        // The blank editor can mount after the panel or be replaced by a new draft.
        const composerMount = workLanding && workPanel.current ? new MutationObserver(() => {
          if (!observedComposer?.isConnected && workLandingComposer(workPanel.current) !== observedComposer) present()
        }) : null
        composerMount?.observe(workPanel.current, { childList: true, subtree: true })
        // The leading seat mounts/unmounts as a direct frame child on collapse.
        // Observe only that boundary, not streaming conversation descendants.
        const chromeLayout = new MutationObserver(present)
        const modeSlot = panel.current?.closest('[data-slot="desktop.mode.content"]')
        const frame = modeSlot?.parentElement ?? panel.current?.closest('.dshModes')?.parentElement
        if (frame) chromeLayout.observe(frame, { childList: true, attributes: true, attributeFilter: ['data-sidebar-collapsed'] })
        const theme = new MutationObserver(present)
        theme.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
        const overlays = observeHostOverlays(present, { gateModals: true })
        // Watch the actual seat, including settings portals, without observing streamed content.
        const seatVisibility = new MutationObserver(present)
        const observeSeatVisibility = seat => {
          if (seat === observedSeat) return
          observedSeat = seat
          seatVisibility.disconnect()
          for (let ancestor = seat; ancestor; ancestor = ancestor.parentElement) {
            seatVisibility.observe(ancestor, { attributes: true, attributeFilter: ['hidden', 'style', 'class'] })
          }
        }
        const stopWarmup = observeNativeSurfaceIntent(() => { void presenter.warm() })
        const unsubscribeLocale = locale.subscribe(present)
        window.addEventListener('resize', present)
        presentSurface.current = present
        present()
        return () => {
          if (presentSurface.current === present) presentSurface.current = null
          stopWarmup(); seatVisibility.disconnect(); overlays.dispose(); interaction.disconnect(); resize.disconnect(); composerMount?.disconnect(); chromeLayout.disconnect(); theme.disconnect(); unsubscribeLocale(); window.removeEventListener('resize', present)
        }
      }, [mode, waitingForContent, state.documentFailed, morph, workLanding, usesModuleFrame, squarePage, settingsOpen, state.approvalsOpen, state.accountDialogOpen, settingsSurface, state.connected, state.epoch, state.settingsProtocolVersion, projectDialogOpen, cloudDeleteOpen, cloudRenameOpen, locale])
      React.useEffect(() => { surfacePresenter.current?.invalidate() }, [state.path, state.pageId, state.phase])
      React.useEffect(() => () => {
        void window.dshEnterpriseChat?.present({ visible: false, bounds: { x: 0, y: 48, width: 0, height: 0 }, theme: 'light' }).catch(() => {})
      }, [])
      const showModePicker = mode === 'chat'
        ? !state.pageId && state.conversationId === 'new' && state.landing !== false
        : hasWorkLanding(state)
      const chooseMode = (next) => {
        const before = navigation.snapshot()
        const request = ++modeIntent.current
        const commit = chat => {
          enterChatCases.current = next === 'chat' && landingMotionAllowed()
          if (!navigation.choose(next, chat ? { to: next, chat, epoch: before.epoch } : undefined)) {
            enterChatCases.current = false
            return false
          }
          setAnimateWork(!chat && next !== before.mode && next === 'work' && landingMotionAllowed())
          return true
        }
        if (next === before.mode) return true
        const bridge = window.dshEnterpriseChat
        if (before.landingMorph || !bridge?.landingGeometry || !landingMotionAllowed() || !hasSharedLanding(before)) return commit()
        const stillCurrent = () => {
          const current = navigation.snapshot()
          return modeIntent.current === request && before.mode === current.mode && before.epoch === current.epoch && before.path === current.path
        }
        const measured = async chat => {
          if (!stillCurrent()) return
          const canMorph = () => hasSharedLanding(navigation.snapshot()) && landingMotionAllowed()
          if (chat && next === 'work' && canMorph() && bridge.landingTextMotion) {
            // Fade the visible Chat text before swapping the editor surface under the card.
            try { await bridge.landingTextMotion('out') }
            catch { /* A missed fade must not block switching modes. */ }
          }
          if (stillCurrent()) commit(canMorph() ? chat : undefined)
        }
        const measure = async () => {
          const geometry = workLandingHorizontalGeometry(workLandingComposer(workPanel.current))
          if (!sameLandingHorizontalGeometry(geometry, presentedComposer.current)) await presentSurface.current?.()
          if (stillCurrent()) return bridge.landingGeometry()
        }
        void measure().then(measured, () => measured())
        return true
      }
      const keyDown = (event) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        const next = event.key === 'Home' ? 'chat' : event.key === 'End' ? 'work' : mode === 'chat' ? 'work' : 'chat'
        if (chooseMode(next)) tabs.current[next]?.focus()
      }
      return React.createElement('div', { className: 'dshModes' },
        state.signInPromptOpen && React.createElement(Modal, {
          open: true, title: t('signInTitle'), closeLabel: t('close'), onClose: navigation.dismissSignIn,
          footer: React.createElement('div', { className: 'dshChatSignInActions' },
            React.createElement(Button, { type: 'button', variant: 'outline', onClick: navigation.dismissSignIn }, t('continueWork')),
            React.createElement(Button, { type: 'button', variant: 'primary', onClick: navigation.signIn }, t('signIn')))
        }, React.createElement('p', { className: 'dshChatSignInDescription' }, t('signInDescription'))),
        waitingForContent && React.createElement('div', { className: 'dshChatStatus', role: 'progressbar', 'aria-label': t('loading') }),
        !waitingForContent && showModePicker && React.createElement('header', { className: 'dshModesHeader' },
          React.createElement('div', { role: 'tablist', 'aria-label': t('label'), className: 'dshModesTabs', onKeyDown: keyDown },
            ...['chat', 'work'].map((key) => React.createElement('button', { key, id: `dsh-mode-${key}`, type: 'button', role: 'tab', 'aria-selected': mode === key, 'aria-controls': `dsh-panel-${key}`, tabIndex: mode === key ? 0 : -1, ref: (node) => { tabs.current[key] = node }, onClick: () => chooseMode(key) }, t(key))))),
        React.createElement('div', { className: 'dshModeStage', style: waitingForContent ? { visibility: 'hidden' } : undefined }, React.createElement('section', {
          ref: workPanel, id: 'dsh-panel-work', role: 'tabpanel', 'aria-label': t('work'), hidden: mode !== 'work' && !morph,
          inert: mode !== 'work' || morph ? '' : undefined, 'aria-hidden': mode !== 'work' || undefined,
          'data-keep-landing-layout': hasWorkLanding(state) ? '' : undefined,
          className: 'dshModeBody dshWorkContent', 'data-reveal-controls': mode === 'work' && animateWork,
          onAnimationEnd: event => {
            if (event.animationName === 'dshWorkControlsRise') setAnimateWork(false)
          },
          style: { gridTemplateColumns: columns }
        }, work, resizeHandle),
        React.createElement('section', { ref: panel, id: 'dsh-panel-chat', 'data-dsh-native-surface': '', role: 'tabpanel', 'aria-label': t('chat'), hidden: mode !== 'chat' || Boolean(morph), className: 'dshModeBody' },
          React.createElement('div', { className: 'dshChatStatus', role: 'status' },
            React.createElement('p', null, state.documentFailed ? t('documentError') : state.phase === 'error' ? t('error') : state.phase === 'ready' ? '' : t('loading')),
            state.connected && (state.documentFailed || state.phase === 'error') && React.createElement('button', { type: 'button', onClick: () => { void window.dshEnterpriseChat.retry().catch(() => {}) } }, t(state.documentFailed ? 'reloadPage' : 'retry'))))))
    }

const NAV_ICON_PATHS = {
      library: [{ d: 'M4 5h4v15H4zM10 5h4v15h-4zm6 1 3-1 4 14-3 1z' }],
      // Outlined artwork from bisheng-icons 0.2.38 (see LICENSE-bisheng-icons).
      channel: [ // Rss
        { d: 'M4 22V3C4 2.44771 4.44771 2 5 2H19C19.5523 2 20 2.44771 20 3V22L12 17.8636L4 22Z' },
        { d: 'M11.9749 6.97485V12.9749' },
        { d: 'M8.97485 9.97485H14.9749' }
      ],
      apps: [ // Application
        { d: 'M3.5 9H20.5C21.0523 9 21.5 9.44772 21.5 10V20C21.5 20.5523 21.0523 21 20.5 21H3.5C2.94772 21 2.5 20.5523 2.5 20V10C2.5 9.44772 2.94772 9 3.5 9Z' },
        { d: 'M4 6H20' },
        { d: 'M7.5 3H16.5' },
        { d: 'M12 11C12.1322 11 12.2608 11.0522 12.3651 11.1449C12.4695 11.2377 12.5399 11.3639 12.5841 11.4952C12.6231 11.6119 12.6598 11.7287 12.6948 11.8454C13.0449 13.0124 13.9876 13.9551 15.1546 14.3052C15.2713 14.3402 15.3881 14.3769 15.5048 14.4159C15.6361 14.4601 15.7623 14.5305 15.8551 14.6349C15.9478 14.7392 16 14.8678 16 15C16 15.1322 15.9478 15.2608 15.8551 15.3651C15.7623 15.4695 15.6361 15.5399 15.5048 15.5841C15.3881 15.6231 15.2713 15.6598 15.1546 15.6948C13.987 16.0451 13.0451 16.987 12.6948 18.1546C12.6598 18.2713 12.6231 18.3881 12.5841 18.5048C12.5399 18.6361 12.4695 18.7623 12.3651 18.8551C12.2608 18.9478 12.1322 19 12 19C11.8678 19 11.7392 18.9478 11.6349 18.8551C11.5305 18.7623 11.4601 18.6361 11.4159 18.5048C11.3769 18.3881 11.3402 18.2713 11.3052 18.1546C10.9551 16.9876 10.0124 16.0449 8.84541 15.6948C8.72868 15.6598 8.61188 15.6231 8.49515 15.5841C8.36391 15.5399 8.2377 15.4695 8.14489 15.3651C8.05222 15.2608 8 15.1322 8 15C8 14.8678 8.05222 14.7392 8.14489 14.6349C8.2377 14.5305 8.36391 14.4601 8.49515 14.4159C8.61188 14.3769 8.72868 14.3402 8.84541 14.3052C10.0125 13.9551 10.9551 13.0125 11.3052 11.8454C11.3402 11.7287 11.3769 11.6119 11.4159 11.4952C11.4601 11.3639 11.5305 11.2377 11.6349 11.1449C11.7392 11.0522 11.8678 11 12 11Z', fill: 'currentColor', stroke: 'none' },
        { d: 'M14 11.5C13.918 11.5835 13.8394 11.6652 13.7815 11.7482C13.7235 11.8317 13.691 11.9144 13.691 12C13.691 12.0856 13.7235 12.1683 13.7815 12.2518C13.8394 12.3348 13.918 12.4165 14 12.5C14 12.5 14 12.5 14 12.5C14.0333 12.5333 14.0667 12.565 14.1 12.595C14.4 12.865 14.7 13 15 13C15.3 13 15.6 12.865 15.9 12.595C15.9333 12.565 15.9667 12.5333 16 12.5C16.082 12.4165 16.1606 12.3348 16.2185 12.2518C16.2765 12.1683 16.309 12.0856 16.309 12C16.309 11.9144 16.2765 11.8317 16.2185 11.7482C16.1606 11.6652 16.082 11.5835 16 11.5C15.9667 11.4667 15.9333 11.435 15.9 11.405C15.6 11.135 15.3 11 15 11C14.7 11 14.4 11.135 14.1 11.405C14.0667 11.435 14.0333 11.4667 14 11.5Z', fill: 'currentColor', stroke: 'none' },
        { d: 'M15.5 11C15.4165 10.918 15.3348 10.8394 15.2518 10.7815C15.1683 10.7235 15.0856 10.691 15 10.691C14.9144 10.691 14.8317 10.7235 14.7482 10.7815C14.6652 10.8394 14.5835 10.918 14.5 11C14.5 11 14.5 11 14.5 11C14.4667 11.0333 14.435 11.0667 14.405 11.1C14.135 11.4 14 11.7 14 12C14 12.3 14.135 12.6 14.405 12.9C14.435 12.9333 14.4667 12.9667 14.5 13C14.5835 13.082 14.6652 13.1606 14.7482 13.2185C14.8317 13.2765 14.9144 13.309 15 13.309C15.0856 13.309 15.1683 13.2765 15.2518 13.2185C15.3348 13.1606 15.4165 13.082 15.5 13C15.5333 12.9667 15.565 12.9333 15.595 12.9C15.865 12.6 16 12.3 16 12C16 11.7 15.865 11.4 15.595 11.1C15.565 11.0667 15.5333 11.0333 15.5 11Z', fill: 'currentColor', stroke: 'none' }
      ],
      skills: [ // Newspaper
        { d: 'M10.5749 21.5001L9.09985 17.7001' },
        { d: 'M21.4999 21.4999V6.29993H12.4749L12.9499 10.0999L13.4249 13.8999L13.8999 17.6999L10.575 21.4999H21.4999Z' },
        { d: 'M13.425 13.9H17.225' },
        { d: 'M12.95 10.1H17.2249' },
        { d: 'M2.5 2.5H12L12.475 6.29999L12.95 10.1L13.425 13.9L13.9 17.7H10.1H2.5V2.5Z' },
        { d: 'M5.34985 6.29993H8.67485' },
        { d: 'M5.34985 10.1H9.14985' },
        { d: 'M5.34985 13.9H9.62485' }
      ],
      square: [ // Binoculars
        { d: 'M1.76636 16.7178C1.76636 17.2464 1.87047 17.7698 2.07276 18.2582C2.27504 18.7465 2.57153 19.1902 2.9453 19.564C3.31907 19.9378 3.7628 20.2343 4.25116 20.4366C4.73951 20.6388 5.26293 20.743 5.79152 20.743C6.32012 20.743 6.84353 20.6388 7.33189 20.4366C7.82024 20.2343 8.26397 19.9378 8.63775 19.564C9.01152 19.1902 9.30801 18.7465 9.51029 18.2582C9.71257 17.7698 9.81669 17.2464 9.81669 16.7178C9.81669 16.1892 9.71257 15.6658 9.51029 15.1774C9.30801 14.6891 9.01152 14.2453 8.63775 13.8716C8.26397 13.4978 7.82024 13.2013 7.33189 12.999C6.84353 12.7967 6.32012 12.6926 5.79152 12.6926C5.26293 12.6926 4.73951 12.7967 4.25116 12.999C3.7628 13.2013 3.31907 13.4978 2.9453 13.8716C2.57153 14.2453 2.27504 14.6891 2.07276 15.1774C1.87047 15.6658 1.76636 16.1892 1.76636 16.7178Z' },
        { d: 'M14.1833 16.7178C14.1833 17.7853 14.6074 18.8092 15.3623 19.564C16.1172 20.3189 17.141 20.743 18.2085 20.743C19.2761 20.743 20.2999 20.3189 21.0547 19.564C21.8096 18.8092 22.2337 17.7853 22.2337 16.7178C22.2337 15.6503 21.8096 14.6264 21.0547 13.8716C20.2999 13.1167 19.2761 12.6926 18.2085 12.6926C17.141 12.6926 16.1172 13.1167 15.3623 13.8716C14.6074 14.6264 14.1833 15.6503 14.1833 16.7178Z' },
        { d: 'M21.913 15.126L18.1025 4.16945C17.8489 3.75352 17.3082 3.25708 16.1959 3.25708C15.085 3.25708 14.1833 3.85817 14.1833 4.5988V16.7186' },
        { d: 'M2.08667 15.126L5.89716 4.16945C6.15075 3.75352 6.69146 3.25708 7.80375 3.25708C8.91469 3.25708 9.81633 3.85817 9.81633 4.5988V16.7186' },
        { d: 'M14.1833 11.4682V8.22583H9.81665V11.4682V14.7106H14.1833V11.4682ZM14.1833 11.4682H9.91222' }
      ],
      globe: [{ d: 'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20M2 12h20M12 2q-9 10 0 20 9-10 0-20' }],
      box: [{ d: 'M12 2 4 6l8 4 8-4-8-4zM4 6 1 10l8 4 3-4 3 4 8-4-3-4M4 12v6l8 4 8-4v-6M12 12v10' }],
      chart: [{ d: 'M3 3v18h18M8 16v-5m5 5V5m5 11V9' }],
      file: [{ d: 'M9 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-3M9 2h6v4H9zM8 11h.1M11 11h5M8 16h.1M11 16h5' }],
      customize: [{ d: 'M3 7h3m4 0h11M3 17h11m4 0h3M6 7a2 2 0 1 1 4 0 2 2 0 1 1-4 0M14 17a2 2 0 1 1 4 0 2 2 0 1 1-4 0' }],
      link: [{ d: 'M9 7H7a5 5 0 0 0 0 10h2m6 0h2a5 5 0 0 0 0-10h-2M8 12h8' }],
      folder: [{ d: 'M4 6h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2M9 6V3h6v3M2 11q10 5 20 0M12 12v3' }],
      more: [{ d: 'M5 12h.01M12 12h.01M19 12h.01' }],
      tools: [{ d: 'M14.7 6.3a5.5 5.5 0 0 0-7 7L3 18a2.1 2.1 0 0 0 3 3l4.7-4.7a5.5 5.5 0 0 0 7-7l-3.5 3.5-3-3 3.5-3.5Z' }],
      new: [{ d: 'M12 20H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v7M16 16v6m-3-3h6M7 8h10M7 12h5' }],
    }

// BISHENG outlined Skill, Hammer and Book artwork used by the Chat composer.
const RESOURCE_ICON_PATHS = {
      skills: [
        'M19 17V5C19 4.46957 18.7893 3.96086 18.4142 3.58579C18.0391 3.21071 17.5304 3 17 3H4',
        'M8 21H20C20.5304 21 21.0391 20.7893 21.4142 20.4142C21.7893 20.0391 22 19.5304 22 19V18C22 17.7348 21.8946 17.4804 21.7071 17.2929C21.5196 17.1054 21.2652 17 21 17H11C10.7348 17 10.4804 17.1054 10.2929 17.2929C10.1054 17.4804 10 17.7348 10 18V19C10 19.5304 9.78929 20.0391 9.41421 20.4142C9.03914 20.7893 8.53043 21 8 21ZM8 21C7.46957 21 6.96086 20.7893 6.58579 20.4142C6.21071 20.0391 6 19.5304 6 19V5C6 4.46957 5.78929 3.96086 5.41421 3.58579C5.03914 3.21071 4.53043 3 4 3C3.46957 3 2.96086 3.21071 2.58579 3.58579C2.21071 3.96086 2 4.46957 2 5V7C2 7.26522 2.10536 7.51957 2.29289 7.70711C2.48043 7.89464 2.73478 8 3 8H6',
        'M16.1141 10.376C14.3469 7.97923 12.2072 5.85483 11.1976 6.52214C10.1881 7.19017 12.3711 11.9769 11.9884 12.7778C11.6057 13.5788 10.0094 12.3116 9.42425 11.0248'
      ],
      tools: [
        'M15.0002 12L6.62718 20.373C6.22935 20.7708 5.68979 20.9943 5.12718 20.9943C4.56457 20.9943 4.025 20.7708 3.62718 20.373C3.22936 19.9752 3.00586 19.4356 3.00586 18.873C3.00586 18.3104 3.22936 17.7708 3.62718 17.373L12.0002 9M18 15L22 11M21.5 11.5L19.586 9.58596C19.2109 9.21098 19.0001 8.70235 19 8.17196V6.99996L16.74 4.73996C15.6245 3.62515 14.115 2.99432 12.538 2.98396L9 2.95996L9.92 3.77996C10.5735 4.35935 11.0967 5.07066 11.4552 5.867C11.8137 6.66335 11.9994 7.52663 12 8.39996V9.99996L14 12H15.172C15.7024 12.0001 16.211 12.2109 16.586 12.586L18.5 14.5'
      ],
      knowledge: [
        'M3.5 18.5C3.5 14.6484 3.5 5.5 3.5 5.5C3.5 3.84315 4.84315 2.5 6.5 2.5H17.5V15.5C17.5 15.5 9.1163 15.5 6.5 15.5C4.85 15.5 3.5 16.8421 3.5 18.5Z',
        'M17.5 15.5C17.5 15.5 7.07685 15.5 6.5 15.5C4.84315 15.5 3.5 16.8432 3.5 18.5C3.5 20.1568 4.84315 21.5 6.5 21.5C7.60455 21.5 12.9379 21.5 20.5 21.5V3.5',
        'M7 18.5H17'
      ]
    }

function ResourceIcon({ id, size = 16, className }) {
      return React.createElement('svg', {
        width: size, height: size, className, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true
      }, RESOURCE_ICON_PATHS[id].map(path => React.createElement('path', { key: path, d: path })))
    }

/* BiSheng Colored.VibeApp and Colored.ExternalApp from the reviewed design.
 * Alpha4's pinned icon package predates these two assets.
 * MIT License
 *
 * Copyright (c) 2026 Dataelement
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
const navigationAppIcons = {
  hosted: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 25">
<path d="M2.18164 11.2102C2.18164 8.24091 2.18164 6.75626 2.7595 5.62214C3.26781 4.62454 4.07888 3.81346 5.07648 3.30516C6.2106 2.72729 7.69525 2.72729 10.6645 2.72729H13.1387C16.108 2.72729 17.5927 2.72729 18.7268 3.30516C19.7244 3.81346 20.5355 4.62454 21.0438 5.62214C21.6216 6.75626 21.6216 8.24091 21.6216 11.2102V12.8007C21.6216 15.77 21.6216 17.2547 21.0438 18.3888C20.5355 19.3864 19.7244 20.1975 18.7268 20.7058C17.5927 21.2837 16.108 21.2837 13.1387 21.2837H10.6645C7.69525 21.2837 6.2106 21.2837 5.07648 20.7058C4.07888 20.1975 3.26781 19.3864 2.7595 18.3888C2.18164 17.2547 2.18164 15.77 2.18164 12.8007V11.2102Z" fill="url(#paint0_linear_330730_393)">
</path>
<g filter="url(#filter0_f_330730_393)">
<path d="M2.62354 13.7726C2.62354 11.7171 2.62354 10.6894 2.8836 9.85477C3.44516 8.05267 4.85632 6.64151 6.65842 6.07995C7.49301 5.81989 8.52076 5.81989 10.5763 5.81989H13.2272C15.2827 5.81989 16.3104 5.81989 17.145 6.07995C18.9471 6.64151 20.3583 8.05267 20.9198 9.85477C21.1799 10.6894 21.1799 11.7171 21.1799 13.7726V13.7726C21.1799 15.8281 21.1799 16.8559 20.9198 17.6905C20.3583 19.4926 18.9471 20.9037 17.145 21.4653C16.3104 21.7253 15.2827 21.7253 13.2272 21.7253H10.5763C8.52076 21.7253 7.49301 21.7253 6.65842 21.4653C4.85632 20.9037 3.44516 19.4926 2.8836 17.6905C2.62354 16.8559 2.62354 15.8281 2.62354 13.7726V13.7726Z" fill="url(#paint1_linear_330730_393)">
</path>
</g>
<g filter="url(#filter1_f_330730_393)">
<ellipse cx="11.902" cy="12.0053" rx="7.51091" ry="6.18545" fill="#0EC25B" fill-opacity="0.32">
</ellipse>
</g>
<path d="M10.4621 8.8479H9.27658C8.73874 8.8479 8.30273 9.2839 8.30273 9.82174V11.0073C8.30273 11.5451 8.73874 11.9811 9.27658 11.9811H10.4621C11 11.9811 11.436 11.5451 11.436 11.0073V9.82174C11.436 9.2839 11 8.8479 10.4621 8.8479Z" fill="white">
</path>
<path d="M10.4621 12.9128H9.27658C8.73874 12.9128 8.30273 13.3488 8.30273 13.8866V15.0722C8.30273 15.61 8.73874 16.046 9.27658 16.046H10.4621C11 16.046 11.436 15.61 11.436 15.0722V13.8866C11.436 13.3488 11 12.9128 10.4621 12.9128Z" fill="white">
</path>
<path d="M14.5271 12.9128H13.3415C12.8037 12.9128 12.3677 13.3488 12.3677 13.8866V15.0722C12.3677 15.61 12.8037 16.046 13.3415 16.046H14.5271C15.0649 16.046 15.5009 15.61 15.5009 15.0722V13.8866C15.5009 13.3488 15.0649 12.9128 14.5271 12.9128Z" fill="white">
</path>
<path d="M13.9343 11.9811C14.7995 11.9811 15.5009 11.2797 15.5009 10.4145C15.5009 9.5493 14.7995 8.8479 13.9343 8.8479C13.0691 8.8479 12.3677 9.5493 12.3677 10.4145C12.3677 11.2797 13.0691 11.9811 13.9343 11.9811Z" fill="white" fill-opacity="0.92">
</path>
<defs>
<filter id="filter0_f_330730_393" x="0.193535" y="3.38989" width="23.4162" height="20.7655" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
<feFlood flood-opacity="0" result="BackgroundImageFix">
</feFlood>
<feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape">
</feBlend>
<feGaussianBlur stdDeviation="1.215" result="effect1_foregroundBlur_330730_393">
</feGaussianBlur>
</filter>
<filter id="filter1_f_330730_393" x="1.7402" y="3.16898" width="20.3238" height="17.6727" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
<feFlood flood-opacity="0" result="BackgroundImageFix">
</feFlood>
<feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape">
</feBlend>
<feGaussianBlur stdDeviation="1.32545" result="effect1_foregroundBlur_330730_393">
</feGaussianBlur>
</filter>
<linearGradient id="paint0_linear_330730_393" x1="11.9016" y1="2.72729" x2="11.9016" y2="21.2837" gradientUnits="userSpaceOnUse">
<stop stop-color="#08BD56">
</stop>
<stop offset="0.38" stop-color="#1ED26B" stop-opacity="0.78">
</stop>
<stop offset="0.92" stop-color="#64EB9B" stop-opacity="0">
</stop>
</linearGradient>
<linearGradient id="paint1_linear_330730_393" x1="11.9017" y1="5.81989" x2="11.9017" y2="29.4572" gradientUnits="userSpaceOnUse">
<stop stop-color="#10C55D" stop-opacity="0.82">
</stop>
<stop offset="0.55" stop-color="#45DF84" stop-opacity="0.55">
</stop>
<stop offset="1" stop-color="#94F4BA" stop-opacity="0.14">
</stop>
</linearGradient>
</defs>
</svg>`),
  external: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 25 25">
<path d="M1.74561 11.9563C1.74561 8.84039 1.74561 7.28243 2.35201 6.0923C2.88541 5.04544 3.73654 4.19431 4.7834 3.6609C5.97353 3.0545 7.5315 3.0545 10.6474 3.0545H12.9165C16.0324 3.0545 17.5904 3.0545 18.7805 3.6609C19.8274 4.19431 20.6785 5.04544 21.2119 6.0923C21.8183 7.28243 21.8183 8.84039 21.8183 11.9563V14.2254C21.8183 17.3413 21.8183 18.8993 21.2119 20.0894C20.6785 21.1363 19.8274 21.9874 18.7805 22.5208C17.5904 23.1272 16.0324 23.1272 12.9165 23.1272H10.6474C7.53149 23.1272 5.97353 23.1272 4.7834 22.5208C3.73654 21.9874 2.88541 21.1363 2.35201 20.0894C1.74561 18.8993 1.74561 17.3413 1.74561 14.2254V11.9563Z" fill="url(#paint0_linear_330780_371)">
</path>
<g filter="url(#filter0_f_330780_371)">
<path d="M2.83643 12C2.83643 10.1241 2.83643 9.18619 3.00637 8.40894C3.62094 5.5981 5.81636 3.40268 8.6272 2.78811C9.40445 2.61816 10.3424 2.61816 12.2182 2.61816H12.6546C14.5305 2.61816 15.4684 2.61816 16.2457 2.78811C19.0565 3.40268 21.2519 5.5981 21.8665 8.40894C22.0364 9.18619 22.0364 10.1241 22.0364 12V12C22.0364 13.8758 22.0364 14.8138 21.8665 15.591C21.2519 18.4019 19.0565 20.5973 16.2457 21.2119C15.4684 21.3818 14.5305 21.3818 12.6546 21.3818H12.2182C10.3424 21.3818 9.40445 21.3818 8.6272 21.2119C5.81636 20.5973 3.62094 18.4019 3.00637 15.591C2.83643 14.8138 2.83643 13.8758 2.83643 12V12Z" fill="url(#paint1_linear_330780_371)">
</path>
</g>
<g filter="url(#filter1_f_330780_371)">
<ellipse cx="12.0271" cy="12.709" rx="7.77273" ry="7.36364" fill="#733DFF" fill-opacity="0.34">
</ellipse>
</g>
<path d="M12.5315 11.6855C12.7126 11.5048 13.0058 11.5047 13.1868 11.6855C13.3679 11.8665 13.3679 12.1607 13.1868 12.3417L11.469 14.0595C11.288 14.2406 10.9939 14.2406 10.8128 14.0595C10.632 13.8785 10.6321 13.5852 10.8128 13.4042L12.5315 11.6855Z" fill="white">
</path>
<path d="M13.0081 9.49017C13.9051 8.5932 15.3445 8.5932 16.2415 9.49017C17.1384 10.3871 17.1385 11.8266 16.2415 12.7236L15.4778 13.4872C15.2968 13.6682 15.0026 13.6683 14.8216 13.4872C14.6406 13.3062 14.6406 13.0121 14.8216 12.831L15.5853 12.0673C16.1201 11.5325 16.1201 10.6813 15.5853 10.1464C15.0504 9.61157 14.1992 9.61157 13.6644 10.1464L12.9007 10.9091C12.7196 11.0902 12.4255 11.0902 12.2444 10.9091C12.0638 10.7281 12.0636 10.4348 12.2444 10.2538L13.0081 9.49017Z" fill="white">
</path>
<path d="M8.52234 12.2582C8.70328 12.0773 8.99655 12.0775 9.17761 12.2582C9.35867 12.4392 9.35867 12.7334 9.17761 12.9144L8.41492 13.6781C7.88007 14.2129 7.88007 15.0641 8.41492 15.599C8.94977 16.1338 9.80098 16.1338 10.3358 15.599L11.0995 14.8353C11.2805 14.6544 11.5747 14.6543 11.7557 14.8353C11.9368 15.0163 11.9367 15.3105 11.7557 15.4916L10.9921 16.2552C10.0951 17.1522 8.65564 17.1522 7.75867 16.2552C6.86169 15.3583 6.86169 13.9188 7.75867 13.0218L8.52234 12.2582Z" fill="white">
</path>
<defs>
<filter id="filter0_f_330780_371" x="0.218244" y="-1.78814e-05" width="24.4366" height="24" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
<feFlood flood-opacity="0" result="BackgroundImageFix">
</feFlood>
<feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape">
</feBlend>
<feGaussianBlur stdDeviation="1.30909" result="effect1_foregroundBlur_330780_371">
</feGaussianBlur>
</filter>
<filter id="filter1_f_330780_371" x="1.41803" y="2.50903" width="21.2181" height="20.4" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
<feFlood flood-opacity="0" result="BackgroundImageFix">
</feFlood>
<feBlend mode="normal" in="SourceGraphic" in2="BackgroundImageFix" result="shape">
</feBlend>
<feGaussianBlur stdDeviation="1.41818" result="effect1_foregroundBlur_330780_371">
</feGaussianBlur>
</filter>
<linearGradient id="paint0_linear_330780_371" x1="4.81227" y1="20.0606" x2="18.7517" y2="6.12117" gradientUnits="userSpaceOnUse">
<stop stop-color="#733DFF">
</stop>
<stop offset="0.42" stop-color="#8E5FFF" stop-opacity="0.82">
</stop>
<stop offset="0.92" stop-color="#C9B3FF" stop-opacity="0">
</stop>
</linearGradient>
<linearGradient id="paint1_linear_330780_371" x1="5.76976" y1="18.5151" x2="18.7966" y2="5.18532" gradientUnits="userSpaceOnUse">
<stop stop-color="#7D4AFF" stop-opacity="0.86">
</stop>
<stop offset="0.55" stop-color="#A682FF" stop-opacity="0.58">
</stop>
<stop offset="1" stop-color="#DDD0FF" stop-opacity="0.16">
</stop>
</linearGradient>
</defs>
</svg>`),
}
const NAV_ALIASES = new Map([
  ['book', 'knowledge'], ['bell', 'channel'], ['apps', 'apps'], ['tool', 'skills'], ['compass', 'square'],
  ['star', 'knowledge'], ...['globe', 'box', 'chart', 'file', 'link', 'folder'].map(key => [key, key])
])

function NavigationIcon({ id, size = 16 }) {
      if (id === 'knowledge') return React.createElement(ResourceIcon, { id, size })
      const paths = NAV_ICON_PATHS[id === 'capabilities' ? 'skills' : id] ?? NAV_ICON_PATHS.apps
      return React.createElement('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: id === 'more' ? 3 : ['new', 'tools'].includes(id) ? 1.5 : 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        paths.map(path => React.createElement('path', { key: path.d, ...path })))
    }

const NATIVE_PANEL_ICONS = new Map([
      ['plugins', IconPluginPinwheelOutlineRegular],
      ['schedules', IconClockOutlineRegular]
    ])

function PanelNavigationIcon({ id }) {
      const Icon = NATIVE_PANEL_ICONS.get(id) ?? IconSparkleRegular
      return Icon ? React.createElement(Icon, { size: 16 }) : React.createElement(NavigationIcon, { id })
    }

// Same rules as the upstream sidebar's createPanelPins: plugins stays put, and a repeated target is ignored.
// The unpinned list is also stored locally so a reload keeps the same placement.
const NAVIGATION_UNPINNED_KEY = 'dsh.sidebar.navigationUnpinned'
function readNavigationUnpinned() {
      try {
        const raw = window.localStorage.getItem(NAVIGATION_UNPINNED_KEY)
        const parsed = raw ? JSON.parse(raw) : []
        if (!Array.isArray(parsed)) return []
        const ids = []
        for (const id of parsed) {
          if (typeof id === 'string' && id && id !== 'plugins' && !ids.includes(id)) ids.push(id)
        }
        return ids
      } catch {
        return [] // Storage restrictions or corrupt JSON must not block navigation.
      }
    }
function writeNavigationUnpinned(ids) {
      try { window.localStorage.setItem(NAVIGATION_UNPINNED_KEY, JSON.stringify(ids)) }
      catch { /* Keep the in-memory preference when storage is unavailable. */ }
    }
function createNavigationPins() {
      let unpinned = readNavigationUnpinned()
      const listeners = new Set()
      return {
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        snapshot: () => unpinned,
        setPinned(id, pinned) {
          if (id === 'plugins' || pinned !== unpinned.includes(id)) return
          unpinned = pinned ? unpinned.filter(entry => entry !== id) : [...unpinned, id]
          writeNavigationUnpinned(unpinned)
          for (const listener of listeners) listener()
        }
      }
    }

var navigationPins = createNavigationPins()

function NavigationMenuButton(props, icon, label) {
      if (typeof MenuItemButton === 'function') return React.createElement(MenuItemButton, { ...props, icon }, label)
      const { onSelect, ...rest } = props
      return React.createElement('button', { type: 'button', role: 'menuitem', ...rest, onClick: onSelect }, icon, label)
    }

function NavigationPinIcon(filled) {
      const Icon = filled
        ? typeof IconPinFillRegular === 'function' ? IconPinFillRegular : undefined
        : typeof IconPinOutlineRegular === 'function' ? IconPinOutlineRegular : undefined
      return typeof Icon === 'function' ? React.createElement(Icon, { size: 14 }) : null
    }

function SidebarEditor({ entries, v2, t, iconFor, statusFor, onClose }) {
      const h = React.createElement
      const box = React.useRef(null)
      const [confirm, setConfirm] = React.useState(false)
      const [pending, setPending] = React.useState(false)
      const [failed, setFailed] = React.useState(null)
      const [drag, setDrag] = React.useState(null)
      const [over, setOver] = React.useState(null)
      React.useLayoutEffect(() => {
        const panel = box.current
        const nav = panel.closest('nav')
        const place = () => {
          const rect = nav.getBoundingClientRect()
          panel.style.left = rect.left + 'px'
          panel.style.width = rect.width + 'px'
          const top = Math.max(8, Math.min(rect.top, window.innerHeight - 175))
          panel.style.top = top + 'px'
          panel.style.maxHeight = (window.innerHeight - top - 10) + 'px'
        }
        place()
        panel.showPopover?.()
        panel.querySelector('button')?.focus({ preventScroll: true })
        const resize = new window.ResizeObserver(place)
        resize.observe(nav)
        const outside = event => { if (!panel.contains(event.target)) onClose() }
        document.addEventListener('pointerdown', outside, true)
        window.addEventListener('resize', place)
        window.addEventListener('blur', onClose)
        return () => {
          resize.disconnect()
          document.removeEventListener('pointerdown', outside, true)
          window.removeEventListener('resize', place)
          window.removeEventListener('blur', onClose)
        }
      }, [onClose])
      const save = async edit => {
        if (pending) return
        setPending(true)
        setFailed(null)
        const { tenantId, userId, revision } = v2
        try {
          if (await window.dshEnterpriseChat.editSidebar({ tenantId, userId, revision, ...edit })) setConfirm(false)
          else setFailed(edit)
        } catch { setFailed(edit) }
        finally { setPending(false) }
      }
      const endDrag = () => { setDrag(null); setOver(null) }
      const finish = () => {
        const trigger = box.current.closest('nav').querySelector('[data-navigation-id="more"]')
        onClose()
        trigger?.focus({ preventScroll: true })
      }
      const disabled = pending || confirm
      React.useEffect(() => {
        const escape = event => {
          if (event.key !== 'Escape' || drag) return
          event.preventDefault()
          event.stopPropagation()
          if (confirm) { setConfirm(false); setFailed(null) }
          else finish()
        }
        document.addEventListener('keydown', escape, true)
        return () => document.removeEventListener('keydown', escape, true)
      })
      const groups = {
        sidebar: entries.filter(row => row.primary),
        more: entries.filter(row => !row.primary)
      }
      // The insertion point is a gap in the original list. Persist a group-local
      // index after removing the dragged row, just like the web layout helper.
      const place = (id, group, gap) => {
        if (!id || disabled) return
        const source = groups[group].findIndex(row => row.id === id)
        const index = source >= 0 && source < gap ? gap - 1 : gap
        if (source !== index) void save({ action: 'move', id, group, index })
      }
      const dropZone = (name, position) => ({
        'data-drop': over?.name === name ? over.edge : undefined,
        onDragOver: event => {
          if (!drag || disabled) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
          const { edge } = position(event)
          if (over?.name !== name || over.edge !== edge) setOver({ name, edge })
        },
        onDrop: event => {
          event.preventDefault()
          const { group, gap } = position(event)
          place(drag, group, gap)
          endDrag()
        }
      })
      const upperHalf = event => {
        const rect = event.currentTarget.getBoundingClientRect()
        return event.clientY < rect.top + rect.height / 2
      }
      const rows = group => {
        const items = groups[group]
        if (!items.length) return [h('div', {
          key: 'empty:' + group, className: 'dshEditorEmpty', 'data-empty': group,
          ...dropZone('empty:' + group, () => ({ group, gap: 0, edge: 'inside' }))
        }, t(group === 'sidebar' ? 'sidebarDrop' : 'moreDrop'))]
        return items.map((entry, index) => {
          const status = statusFor(entry)
          const id = entry.id
          return h('button', {
            key: id, type: 'button', className: 'dshEditorRow', 'data-entry': id, 'data-group': group,
            draggable: !disabled, disabled: confirm, 'aria-disabled': disabled,
            'aria-label': (group === 'sidebar' ? t('sidebarGroup') : t('moreNavigation')) + ' · ' + entry.label + (status ? ' · ' + status : ''),
            title: entry.label + ' · ' + t('sidebarSortHint'), 'aria-keyshortcuts': 'ArrowUp ArrowDown',
            ...dropZone(id, event => upperHalf(event)
              ? { group, gap: index, edge: 'before' }
              : { group, gap: index + 1, edge: 'after' }),
            onDragStart: event => {
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', id)
              setDrag(id)
            },
            onDragEnd: endDrag,
            onKeyDown: event => {
              if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
              event.preventDefault()
              event.stopPropagation()
              if (event.key === 'ArrowUp') {
                if (index > 0) place(id, group, index - 1)
                else if (group === 'more') place(id, 'sidebar', groups.sidebar.length)
              } else if (index < items.length - 1) place(id, group, index + 2)
              else if (group === 'sidebar') place(id, 'more', 0)
            }
          }, iconFor(entry), h('span', { className: 'dshEditorLabel' }, entry.label),
          status && h('span', { className: 'dshNavigationBadge' }, status),
          h('span', { className: 'dshEditorGrip', 'aria-hidden': true }))
        })
      }
      const divider = h('div', {
        key: 'divider', role: 'separator', className: 'dshEditorDivider', 'aria-label': t('moreNavigation'),
        ...dropZone('divider', event => upperHalf(event)
          ? { group: 'sidebar', gap: groups.sidebar.length, edge: 'before' }
          : { group: 'more', gap: 0, edge: 'after' })
      }, t('moreNavigation'))
      return h('section', {
        className: 'dshSidebarEditor', ref: box, popover: 'manual', role: 'dialog',
        'aria-label': t(confirm ? 'sidebarResetTitle' : 'customizeSidebar'), 'aria-busy': pending
      },
      h('header', null, t(confirm ? 'sidebarResetTitle' : 'customizeSidebar'), !confirm && h('button', { type: 'button', onClick: finish, disabled: pending }, t('sidebarDone'))),
      h('div', {
        className: 'dshEditorList',
        onDragLeave: event => { if (!event.currentTarget.contains(event.relatedTarget)) setOver(null) }
      }, confirm ? h('div', { role: 'status', className: 'dshEditorResetDetail' }, t('sidebarResetDetail'))
        : entries.length ? [...rows('sidebar'), divider, ...rows('more')]
        : h('div', { className: 'dshNavigationMenuEmpty' }, t('noMoreEntries'))),
      failed && h('div', { role: 'alert' }, t('sidebarSaveFailed'), h('button', { type: 'button', onClick: () => void save(failed) }, t('sidebarRetry'))),
      h('footer', null,
        confirm && h('button', { type: 'button', disabled: pending, onClick: () => { setConfirm(false); setFailed(null) } }, t('sidebarCancel')),
        h('button', { type: 'button', disabled: pending, onClick: () => {
          if (confirm) void save({ action: 'reset' })
          else { setFailed(null); setConfirm(true) }
        } },
          t(confirm ? 'sidebarConfirmReset' : 'sidebarReset'))))
    }

function PrimaryNavigation({ wide, expandSidebar, panels, selectPanel, navigation, t }) {
      const state = React.useSyncExternalStore(navigation.subscribe, navigation.snapshot)
      const unpinned = React.useSyncExternalStore(navigationPins.subscribe, navigationPins.snapshot)
      const [menuOpen, setMenuOpen] = React.useState(false)
      React.useEffect(() => { setMenuOpen(false) }, [state.epoch])
      React.useEffect(() => { if (!wide) setMenuOpen(false) }, [wide])
      React.useEffect(() => {
        if (!menuOpen) return
        // Electron's embedded Chat view takes focus without an iframe in this document.
        // Menu already handles outside pointer clicks in the Harness document.
        const close = () => setMenuOpen(false)
        window.addEventListener('blur', close)
        return () => window.removeEventListener('blur', close)
      }, [menuOpen])
      const entries = state.connected ? state.navigation?.entries || [] : []
      const activeId = state.mode === 'chat' ? entries.find(entry => entry.active)?.id : undefined
      const library = state.connected && state.workFiles
      const v2 = state.connected && state.navigation?.v2
      const [editing, setEditing] = React.useState(false)
      const closeEditor = React.useCallback(() => setEditing(false), [])
      const inlineEditor = v2?.inlineEditor && v2.state === 'ready' && typeof window.dshEnterpriseChat?.editSidebar === 'function'
      React.useEffect(() => { setEditing(false) }, [state.epoch, wide, v2?.tenantId, v2?.userId, inlineEditor])
      const knowledge = !v2 && library && entries.find(entry => entry.id === 'knowledge')
      const localPanels = panels.filter(panel => panel.id !== 'enterprise-work-files')
      const moreLabel = t('moreNavigation')
      // New hosts expose Plugins as a settings section; older hosts still supply a panel.
      const pluginPanel = panels.find(panel => panel.id === 'plugins')
      const pluginRow = pluginPanel || { id: 'plugins', label: t('plugins') }
      const pinnedPanels = localPanels.filter(panel => panel.id !== 'plugins' && !unpinned.includes(panel.id))
      const unpinnedPanels = localPanels.filter(panel => panel.id !== 'plugins' && unpinned.includes(panel.id))
      const activePanel = state.mode === 'work' && !state.settingsOpen ? state.activePanelId : undefined
      const statusFor = entry => entry.apply ? t(entry.pending ? 'pendingNavigation' : 'applyNavigation') : undefined
      const labelWithStatus = (label, status) => React.createElement('span', { className: 'dshNavigationLabelRow' },
        React.createElement('span', { className: 'dshNavigationTriggerLabel' }, label),
        status && React.createElement('span', { className: 'dshNavigationBadge' }, status))
      const iconFor = entry => {
        const icon = NAV_ALIASES.get(entry.icon)
        if (!icon && (entry.kind === 'hosted' || entry.kind === 'external')) {
          return React.createElement('img', { alt: '', width: 18, height: 18, src: navigationAppIcons[entry.kind] })
        }
        return React.createElement(NavigationIcon, { id: icon || entry.id })
      }
      const webItems = entries.filter(entry => v2 ? !entry.primary : entry !== knowledge).map(entry => ({
        id: 'web:' + entry.id, label: entry.label, status: statusFor(entry), icon: iconFor(entry)
      }))
      const localItems = unpinnedPanels.map(panel => ({ id: `local:${panel.id}`, panelId: panel.id, label: panel.label, icon: React.createElement(PanelNavigationIcon, { id: panel.id }), pinnable: true }))
      const menuItems = [...webItems, ...localItems]
      if (v2 && entries.some(row => row.active && row.applicationId)) menuItems.push({ id: 'web:closeSidebar', label: t('closeSidebar'), icon: React.createElement(NavigationIcon, { id: 'apps' }) })
      if (v2?.state === 'ready') menuItems.push({ id: 'web:customizeSidebar', label: t('customizeSidebar'), icon: React.createElement(NavigationIcon, { id: 'customize' }) })
      if (v2?.state === 'error') menuItems.push({ id: 'web:retrySidebar', label: t('navigationFailed'), icon: React.createElement(NavigationIcon, { id: 'tools' }) })
      const hasMore = menuItems.length > 0
      React.useEffect(() => { if (!hasMore) setMenuOpen(false) }, [hasMore])
      const selectedId = state.settingsOpen ? undefined : activeId ? `web:${activeId}` : activePanel ? `local:${activePanel}` : undefined
      const openPanel = id => { navigation.select('work'); selectPanel(id) }
      const sidebarPanels = [pluginRow, ...pinnedPanels]
      const trigger = (id, label, onClick, current = activePanel === id, icon = React.createElement(PanelNavigationIcon, { id }), status) => {
        const accessible = status ? label + ' · ' + status : label
        return React.createElement(Tooltip, { label: accessible, delayMs: 500, side: 'right', disabled: wide },
        React.createElement('button', {
          type: 'button', className: 'dshNavigationTrigger', 'data-navigation-id': id, 'aria-label': accessible,
          'aria-current': current || (id === 'plugins' && state.settingsOpen && state.settingsSurface?.section === 'plugins') ? 'page' : undefined,
          onClick
        }, icon, wide && labelWithStatus(label, status)))
      }
      return React.createElement('nav', { className: 'dshPrimaryNavigation', 'data-wide': wide, 'data-enterprise-layout': v2 ? 'true' : undefined, 'aria-label': t('navigation') },
        editing && wide && inlineEditor && React.createElement(SidebarEditor, {
          key: v2.revision, entries, v2, t, iconFor, statusFor, onClose: closeEditor
        }),
        v2?.homeAccess === 'apply' && trigger('homeRequest', t('newConversation'), () => { setMenuOpen(false); void navigation.open('new') },
          false, React.createElement(NavigationIcon, { id: 'new' }), statusFor({ apply: true, pending: v2.homePending })),
        library && trigger('library', t('library'), () => { setMenuOpen(false); openPanel('enterprise-work-files') },
          activePanel === 'enterprise-work-files', React.createElement(NavigationIcon, { id: 'library' })),
        v2 && entries.filter(entry => entry.primary).map(entry => React.createElement(React.Fragment, { key: entry.id },
          trigger(entry.id, entry.label, () => { setMenuOpen(false); void navigation.openPage(entry.id) },
            !state.settingsOpen && activeId === entry.id, iconFor(entry), statusFor(entry)))),
        knowledge && trigger('knowledge', knowledge.label, () => { setMenuOpen(false); void navigation.openPage(knowledge.id) },
          !state.settingsOpen && activeId === knowledge.id, React.createElement(NavigationIcon, { id: 'knowledge' })),
        sidebarPanels.map(({ id, label }) => {
          const onClick = () => {
            setMenuOpen(false)
            if (id === 'plugins' && !pluginPanel) window.dispatchEvent(new CustomEvent('dsh-desktop:open-settings-section', { detail: { id } }))
            else openPanel(id)
          }
          const row = trigger(id, label, onClick)
          // Upstream PanelRow only offers the filled pin while the sidebar is wide, and never for plugins.
          if (!wide || id === 'plugins') return React.createElement(React.Fragment, { key: id }, row)
          return React.createElement('div', { key: id, className: 'dshNavigationEntry' },
            row,
            React.createElement(Tooltip, { label: t('unpinFromSidebar'), side: 'bottom', align: 'end', delayMs: 500, portal: true },
              React.createElement('button', {
                type: 'button', className: 'dshNavigationUnpin', 'aria-label': t('unpinFromSidebarName', { name: label }), 'data-navigation-pin': id,
                onClick: event => {
                  const more = event.currentTarget.closest('nav')?.querySelector('button[aria-haspopup="menu"]')
                  if (more) {
                    if (typeof focusWithoutRing === 'function') focusWithoutRing(more)
                    else more.focus()
                  }
                  navigationPins.setPinned(id, false)
                }
              }, NavigationPinIcon(true))))
        }),
        React.createElement(Menu, {
          open: hasMore && menuOpen, onClose: () => setMenuOpen(false), autoFocus: true, dense: true,
          // Escape the macOS sidebar backdrop so the menu blur samples the full page.
          portal: Boolean(v2) || document.documentElement.dataset.platform === 'darwin', minWidthFromAnchor: true,
          className: 'dshNavigationMenu', listClassName: 'dshNavigationMenuList',
          // The sidebar's renderAction recreates its row component on every resize. Keep this anchor mounted.
          anchor: React.createElement(Tooltip, { label: moreLabel, delayMs: 500, side: 'right', disabled: wide },
            React.createElement('button', {
              type: 'button', className: 'dshNavigationTrigger', 'data-navigation-id': 'more',
              disabled: !hasMore, 'aria-label': moreLabel, 'aria-haspopup': 'menu', 'aria-expanded': hasMore && menuOpen, 'aria-current': menuItems.some(item => item.id === selectedId) ? 'page' : undefined,
              onClick: () => { if (!wide) expandSidebar(); setMenuOpen(open => !open) }
            }, React.createElement(NavigationIcon, { id: 'more' }),
            wide && React.createElement('span', { className: 'dshNavigationTriggerLabel' }, moreLabel))),
          children: React.createElement(React.Fragment, null,
            v2 && React.createElement('div', { className: 'dshNavigationMenuHeading', role: 'presentation' }, t('moreEntries')),
            v2?.state === 'ready' && !webItems.length && !localItems.length && React.createElement('div', { className: 'dshNavigationMenuEmpty', role: 'presentation' }, t('noMoreEntries')),
            menuItems.map(item => React.createElement('div', { key: item.id, className: 'dshNavigationMenuEntry' + (item.id === 'web:customizeSidebar' ? ' dshNavigationCustomize' : '') },
            NavigationMenuButton({
              'data-id': item.id, current: item.id === selectedId, 'aria-current': item.id === selectedId ? 'page' : undefined,
              onSelect: () => {
                setMenuOpen(false)
                if (inlineEditor && item.id === 'web:customizeSidebar') setEditing(true)
                else if (item.id.startsWith('web:')) void navigation.openPage(item.id.slice(4))
                else openPanel(item.panelId)
              }
            }, item.icon, item.status ? labelWithStatus(item.label, item.status) : item.label),
            item.pinnable && React.createElement('span', { className: 'dshNavigationPinAnchor' },
              React.createElement(Tooltip, { label: t('pinToSidebar'), side: 'bottom', align: 'end', delayMs: 500, portal: true },
                React.createElement(typeof Button === 'function' ? Button : 'button', {
                  type: 'button', size: 'sm', role: 'menuitem', className: 'dshNavigationPinButton',
                  'aria-label': t('pinToSidebarName', { name: item.label }), 'data-navigation-pin': item.panelId,
                  onClick: event => {
                    event.stopPropagation()
                    setMenuOpen(false)
                    navigationPins.setPinned(item.panelId, true)
                  }
                }, NavigationPinIcon(false)))))))
        }))
    }

// After the bootstrap timeout the host can already have a native PanelMoreMenu
// open. Replacing the single slot then unmounts the menu, including its portal.
// Let the host finish that interaction; no other slot has to wait for it.
function registerPrimaryNavigation(ctx, navigation) {
      const register = () => ctx.slots.register({ name: 'sidebar.primaryNavigation', id: 'desktop-primary-navigation', inject: () => ({ navigation, t: ctx.locale.bind(MODES_NS) }) }, PrimaryNavigation)
      const trigger = document.querySelector('[data-dsh-sidebar-root] [data-dsh-sidebar-quick-switcher] + nav button[aria-haspopup="menu"][aria-expanded="true"]:not([data-navigation-id])')
      if (!trigger) return register()
      let unregister
      const observer = new MutationObserver(() => {
        if (trigger.isConnected && trigger.getAttribute('aria-expanded') === 'true') return
        observer.disconnect()
        unregister = register()
      })
      observer.observe(trigger, { attributes: true, attributeFilter: ['aria-expanded'] })
      // Watch direct removal along this one path, not the document subtree.
      for (let node = trigger.parentElement; node; node = node.parentElement) {
        observer.observe(node, { childList: true })
      }
      return () => {
        observer.disconnect()
        unregister?.()
      }
    }

function installDesktopModes(ctx) {
      const navigation = createChatNavigation(ctx)
      navigation.sections = createSidebarSections()
      ctx.effect(() => () => { navigation.deletion.dispose(); navigation.renaming.dispose() })
      ctx.effect(() => ctx.locale.register(MODES_NS, {
        zh: { ...MODES_COPY.zh, ...UNGROUPED_COPY.zh, rename: CLOUD_RENAME_COPY.zh.confirm },
        en: { ...MODES_COPY.en, ...UNGROUPED_COPY.en, rename: CLOUD_RENAME_COPY.en.confirm }
      }), 'desktop: Chat and Work locale')
      ctx.effect(() => ctx.locale.register(CLOUD_DELETE_NS, CLOUD_DELETE_COPY))
      ctx.effect(() => ctx.locale.register(CLOUD_RENAME_NS, CLOUD_RENAME_COPY))
      ctx.effect(() => ctx.locale.register(PROJECTS_NS, PROJECTS_COPY))
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay', id: 'desktop-cloud-chat-delete-dialog', locale: CLOUD_DELETE_NS,
        inject: () => ({ deletion: navigation.deletion, t: ctx.locale.bind(CLOUD_DELETE_NS) })
      }, DeleteSessionDialog))
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay', id: 'desktop-cloud-chat-rename-dialog', locale: CLOUD_RENAME_NS,
        inject: () => ({ renaming: navigation.renaming, t: ctx.locale.bind(CLOUD_RENAME_NS) })
      }, RenameChatDialog))
      ctx.effect(() => {
        const style = document.createElement('style')
        style.dataset.plugin = 'bisheng-work-ui'
        style.textContent = `
          /* Match the native sidebar panel list's grid seat. */
          .dshPrimaryNavigation{grid-area:3/2;max-height:50vh;overflow-y:auto;min-width:0;display:flex;flex-direction:column;flex:none;gap:4px;padding:0 0 12px}
          /* The quick-switcher slot anchor is display:contents and sits between the seat and the row.
             Upstream switcher margin follows the native 2px panel gap. These rows are 4px apart. */
          [data-dsh-sidebar-quick-switcher] .dshWbSidebarSwitcher{margin-bottom:4px}
          .dshPrimaryNavigation[data-wide=false]{gap:12px}
          .dshNavigationMenu{display:flex;flex-direction:column;position:relative;width:100%}
          .dshNavigationMenu .dshNavigationMenuList{width:100%;min-width:0;max-width:100%}
          .dshNavigationMenuList[data-anchor-side]{left:anchor(left);width:anchor-size(width);min-width:0;max-width:none}
          .dshNavigationMenuList{box-sizing:border-box}
          .dshNavigationTrigger{
            display:flex;align-items:center;gap:var(--dsh-sidebar-label-gap,6px);box-sizing:border-box;min-height:32px;margin:0;
            padding:5px calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,3px));
            border:0;border-inline:var(--dsh-sidebar-paint-inset,3px) solid transparent;border-radius:var(--dsw-radius-md);
            background:transparent;background-clip:padding-box;color:var(--dsw-alias-label-primary);font:inherit;line-height:22px;text-align:start;cursor:pointer;
          }
          .dshNavigationTrigger>svg{flex:none}
          .dshNavigationTriggerLabel,.dshEditorLabel{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
          @media(prefers-reduced-motion:no-preference){
            .dshNavigationTriggerLabel{animation:dshNavigationLabelIn 200ms var(--ds-ease-in-out,ease-in-out)}
            @keyframes dshNavigationLabelIn{from{opacity:0}}
          }
          .dshPrimaryNavigation[data-wide=false] .dshNavigationTrigger{width:36px;height:36px;justify-content:center;padding:0;border-inline:0;background-clip:border-box}
          .dshNavigationTrigger[aria-expanded=true],.dshNavigationTrigger[aria-current=page]{background-color:var(--dsw-alias-interactive-bg-hover)}
          .dshNavigationTrigger:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
          .dshNavigationTrigger:disabled{color:var(--dsw-alias-label-tertiary);cursor:default}
          @media(hover:hover){.dshNavigationTrigger:enabled:hover{background-color:var(--dsw-alias-interactive-bg-hover)}}
          .dshNavigationEntry{position:relative;display:flex;border-inline:var(--dsh-sidebar-paint-inset,3px) solid transparent;border-radius:var(--dsw-radius-md);background-clip:padding-box}
          .dshNavigationEntry>.dshNavigationTrigger{flex:1;min-width:0;width:100%;border-inline:0;background:transparent;padding-inline-end:38px}
          .dshNavigationUnpin{border-radius:var(--dsw-radius-sm);width:28px;height:28px;color:var(--dsw-alias-label-caption);cursor:pointer;background:transparent;border:0;justify-content:center;align-items:center;padding:0;display:inline-flex;position:absolute;top:2px;inset-inline-end:0}
          .dshNavigationUnpin:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
          .dshNavigationLabelRow{min-width:0;display:flex;align-items:center;gap:6px;flex:1}
          .dshNavigationBadge{flex:none;margin-inline-start:auto;padding:1px 5px;border-radius:4px;font-size:11px;line-height:17px;white-space:nowrap}
          .dshPrimaryNavigation[data-enterprise-layout] .dshNavigationTrigger,.dshPrimaryNavigation[data-enterprise-layout] .dshNavigationEntry{border-radius:8px;min-height:35px}
          .dshPrimaryNavigation[data-enterprise-layout] .dshNavigationTrigger{gap:10px;font-size:14px}
          .dshPrimaryNavigation[data-enterprise-layout] .dshNavigationTrigger[aria-current=page],.dshNavigationMenuEntry:has([data-id^="web:"][aria-current=page]) [role=menuitem][aria-current=page],.dshNavigationBadge{background-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#1854db) 11%,transparent);color:var(--dsw-alias-state-business-primary,#1854db)}
          .dshNavigationMenuHeading,.dshNavigationMenuEmpty{padding:6px 10px;color:var(--dsw-alias-label-caption);font-size:12px;line-height:18px}
          .dshNavigationMenuEmpty{font-size:13px}
          .dshNavigationCustomize{border-top:1px solid color-mix(in srgb,currentColor 12%,transparent);padding-top:6px;margin-top:6px}
          .dshSidebarEditor{
            position:fixed;inset:auto;margin:0;box-sizing:border-box;display:flex;flex-direction:column;
            background:var(--dsw-alias-bg-layer-3,Canvas);color:var(--dsw-alias-label-primary,CanvasText);
            border:1px solid var(--dsw-alias-border-l2,#0002);border-radius:14px;padding:4px 6px;
            box-shadow:0 4px 16px #0001,0 1px 4px #0001;overflow:hidden;user-select:none;-webkit-app-region:no-drag;
            font-size:14px;line-height:20px;--editor-blue:var(--dsw-alias-state-business-primary,#0675e8)
          }
          .dshSidebarEditor button{font:inherit;border:0;padding:0;background:none;cursor:pointer;color:var(--editor-blue);border-radius:5px}
          .dshSidebarEditor button:focus-visible{outline:2px solid var(--editor-blue);outline-offset:-2px}
          .dshSidebarEditor button:disabled{opacity:.6;cursor:default}
          .dshSidebarEditor header,.dshSidebarEditor footer,.dshSidebarEditor [role=alert]{display:flex;align-items:center;justify-content:space-between;flex:none;min-height:32px;padding:0 7px;color:var(--dsw-alias-label-secondary,#767676);font-size:13px}
          .dshSidebarEditor footer{border-top:1px solid var(--dsw-alias-border-l2,#0001);margin-top:4px;font-size:12px}
          .dshSidebarEditor footer button:only-child{color:inherit}
          .dshSidebarEditor footer button:hover,.dshSidebarEditor header button:hover{text-decoration:underline}
          .dshEditorResetDetail{padding:6px 7px;font-size:13px;line-height:20px;white-space:normal}
          .dshEditorList{overflow-y:auto;overscroll-behavior:contain;min-height:0;scrollbar-width:thin}
          .dshSidebarEditor .dshEditorRow{display:flex;align-items:center;width:100%;min-width:0;height:32px;padding:0 7px;gap:9px;border-radius:7px;cursor:grab;color:inherit;text-align:left;font-size:14px}
          .dshEditorRow:hover{background:var(--dsw-alias-interactive-bg-hover,#8881)}
          .dshSidebarEditor .dshEditorRow:active{cursor:grabbing}
          .dshEditorRow>:is(img,svg){flex:none;width:16px;height:16px;pointer-events:none}
          .dshEditorGrip{flex:none;margin-left:auto;width:8px;height:12px;color:var(--dsw-alias-label-tertiary,#999);background:radial-gradient(circle,currentColor 1px,transparent 1.2px) 0 0/4px 4px;pointer-events:none}
          .dshEditorDivider{display:flex;align-items:center;gap:9px;height:32px;padding:0 7px;color:var(--dsw-alias-label-secondary,#767676);font-size:12px}
          .dshEditorDivider:after{content:'';flex:1;height:1px;background:var(--dsw-alias-border-l2,#0002)}
          .dshEditorEmpty{margin:2px 5px;min-height:36px;padding:8px 4px;border:1px dashed var(--dsw-alias-border-l2,#0002);border-radius:7px;color:var(--dsw-alias-label-secondary,#767676);text-align:center;font-size:12px}
          .dshEditorList [data-drop=inside]{border-color:var(--editor-blue);color:var(--editor-blue)}
          .dshEditorList [data-drop=before]{box-shadow:inset 0 2px var(--editor-blue)}
          .dshEditorList [data-drop=after]{box-shadow:inset 0 -2px var(--editor-blue)}
          .dshNavigationMenuEntry{position:relative}
          .dshNavigationMenuEntry:has(.dshNavigationPinAnchor) [role=menuitem]:not(.dshNavigationPinButton){padding-inline-end:34px}
          .dshNavigationPinAnchor{align-items:center;display:flex;position:absolute;top:0;bottom:0;inset-inline-end:6px}
          .dshNavigationMenuEntry .dshNavigationPinButton{appearance:none;box-sizing:border-box;width:22px;height:22px;min-width:22px;margin:0;padding:0;border:0;border-radius:var(--dsw-radius-sm);background:transparent;box-shadow:none;outline:none;color:var(--dsw-alias-label-tertiary)}
          .dshNavigationMenuEntry .dshNavigationPinButton:is(:hover,:active,:focus):not(:disabled){border:0;background:transparent;box-shadow:none}
          .dshNavigationMenuEntry .dshNavigationPinButton:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
          .dshNavigationEntry:has(>.dshNavigationTrigger[aria-current=page]){background-color:var(--dsw-alias-interactive-bg-hover)}
          @media(hover:hover){
            .dshNavigationUnpin{opacity:0}
            .dshNavigationEntry:hover{background-color:var(--dsw-alias-interactive-bg-hover)}
            .dshNavigationEntry>.dshNavigationTrigger:hover{background:transparent}
            .dshNavigationEntry>.dshNavigationTrigger{padding-inline-end:7px}
            .dshNavigationUnpin:hover{color:var(--dsw-alias-label-primary)}
            .dshNavigationEntry:hover .dshNavigationUnpin,.dshNavigationEntry:has(:focus-visible) .dshNavigationUnpin{opacity:1}
            .dshNavigationPinAnchor{opacity:0}
            .dshNavigationMenuEntry:hover .dshNavigationPinAnchor,html[data-input-modality=keyboard] .dshNavigationMenuEntry:focus-within .dshNavigationPinAnchor{opacity:1}
            .dshNavigationMenuEntry:hover>div>button,.dshNavigationMenuEntry:hover>button[role=menuitem]{background-color:var(--dsw-alias-interactive-bg-hover)}
            .dshNavigationMenuEntry .dshNavigationPinButton:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:transparent;border:0;box-shadow:none}
          }
          .dshModes{grid-column:2 / -1;min-width:0;min-height:0;width:100%;height:100%;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
          .dshModesHeader{height:56px;flex:none;display:flex;align-items:center;justify-content:center}
          html[data-platform=darwin] .dshModesHeader{-webkit-app-region:drag}
          .dshModesTabs{position:relative;isolation:isolate;display:grid;grid-template-columns:repeat(2,1fr);padding:3px;border-radius:24px;background:var(--dsw-alias-bg-layer-2);-webkit-app-region:no-drag}
          /* Keep one indicator mounted so it can slide without delaying the mode change. */
          .dshModesTabs::before{content:'';position:absolute;inset-block:3px;inset-inline-start:3px;width:calc(50% - 3px);z-index:-1;border-radius:20px;background:var(--dsw-alias-interactive-bg-hover-solid);pointer-events:none;transform:translateX(0);transition:transform 200ms cubic-bezier(.35,0,.25,1)}
          .dshModesTabs:has(>#dsh-mode-work[aria-selected=true])::before{transform:translateX(100%)}
          .dshModesTabs:dir(rtl):has(>#dsh-mode-work[aria-selected=true])::before{transform:translateX(-100%)}
          .dshModesTabs button{font:inherit;font-size:13px;min-width:96px;height:30px;padding:0 20px;border:0;border-radius:20px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
          .dshModesTabs button[aria-selected=true]{color:var(--dsw-alias-label-primary)}
          .dshModes button:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
          .dshModeStage{flex:1;min-width:0;min-height:0;display:grid;grid-template: minmax(0,1fr) / minmax(0,1fr)}
          .dshModeBody{grid-area:1/1;min-width:0;min-height:0;display:flex;flex-direction:column;position:relative}.dshModeBody[hidden]{display:none}
          /* Chat is measured and revealed before its DOM panel is unhidden. Keep the grip
             inside the sidebar throughout the shared landing so the native view never resizes at handoff. */
          :has(.dshModes :is(#dsh-panel-chat:not([hidden]), #dsh-panel-work[data-keep-landing-layout])) > [data-side="sidebar"]{margin-left:-8px}
          #dsh-panel-chat::before{content:'';position:absolute;inset:0 0 auto;height:var(--dsh-module-chrome-height,0px);background:var(--dsh-square-chrome-fill,transparent);pointer-events:none}
          html[data-platform=darwin] #dsh-panel-chat::after{content:'';position:absolute;inset:0 var(--dsh-module-drag-right,0px) auto var(--dsh-module-drag-left,100%);height:var(--dsh-module-chrome-height,0px);-webkit-app-region:drag}
          .dshWorkContent{display:grid;grid-template-rows:minmax(0,1fr);isolation:isolate}.dshWorkContent[hidden]{display:none}
          /* The contributed handle keeps frame coordinates; anchor it to the nested right track. */
          .dshWorkContent > [data-side="rightbar"]{grid-column:2;left:0!important}
          /* Keep Harness's column ResizeObserver at the real width while its landing is behind Chat. */
          .dshWorkContent[hidden][data-keep-landing-layout]{display:grid;visibility:hidden;opacity:0;pointer-events:none}
          /* Replay the Work cards when its retained landing becomes visible. */
          .dshWorkContent[hidden] .dso-quick-card{animation-name:none}
          .dshWorkContent[data-dsh-case-entry-held] :is(.dso-quick-card,.bsw-quick-card){animation-play-state:paused}
          .dshWorkContent [data-dsh-landing-morph-placeholder]{flex:none;anchor-name:--dso-hero-composer,--bsw-hero-composer}
          .dshWorkContent [data-composer-card][data-dsh-landing-morph-card]{position:fixed;max-width:none;min-height:0;margin:0;padding-block-end:var(--dsh-morph-footer-clearance,0px);overflow:clip;z-index:2;anchor-name:none!important}
          .dshWorkContent [data-dsh-landing-morph-card]:has(>[data-dsh-landing-morph-footer]) > :not([data-dsh-landing-morph-footer]){flex-shrink:1;min-block-size:0;overflow:clip}
          .dshWorkContent [data-dsh-landing-morph-footer]{position:absolute;inset-inline:0;inset-block-end:0;z-index:1}
          .dshWorkContent [data-dsh-landing-morph-model]{position:relative;box-sizing:border-box;justify-content:flex-end}
          .dshWorkContent [data-dsh-landing-morph-model-label]{position:absolute;inset-inline:8px 24px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;pointer-events:none}
          /* The Work slot places the conversation column before the rightbar. The frame owns the resize handle. */
          html[data-platform=darwin] .dshWorkContent > :has(+ [data-rightbar-col]){border-left:0}
          /* rc.5 places the default badge beside the title slot; enterprise branding has no badge. */
          .dshWorkContent [data-content-phase="hero"] span:has(> [data-slot="conversation.hero.brand.title"]) + span {display:none}
          /* The model menu is portaled to body. Its sticky title needs an opaque backing over the scrolling rows. */
          [data-menu-material="translucent"] > [id$="-models"] > [data-menu-group] > [data-menu-group-heading][data-stuck] {
            background: linear-gradient(var(--dsw-menu-surface-fill), var(--dsw-menu-surface-fill)),
              var(--dsw-alias-bg-base);
          }
          /* Preserve the native inline max-height and shrink-wrap short command lists. */
          .dshWorkContent [data-content-phase="hero"] [data-composer-overlay] :is(
            [data-trigger-menu],
            :is([data-slot="conversation.input.overlay"], [data-slot="conversation.input.overlay"] > [data-slot-item])
              > :is([data-menu-material="translucent"]:has(> input[type="text"]), [data-dsh-work-knowledge-picker])
          ) {
            height: calc-size(auto, min(size, var(--bsw-trigger-menu-space)));
          }
          .dshWorkContent[data-reveal-controls=true] [data-content-phase="hero"] :has(> [data-slot="conversation.hero.workspace"]) {
            animation: dshWorkControlsRise 240ms cubic-bezier(.25,.5,.35,1);
          }
          /* Clip the rising row at its lower edge so it emerges above the composer. */
          @keyframes dshWorkControlsRise {
            from { opacity: 0; translate: 0 16px; clip-path: inset(-8px -8px 16px); }
            72% { opacity: 1; translate: 0 -2px; clip-path: inset(-8px); }
            to { opacity: 1; translate: 0 0; clip-path: inset(-8px); }
          }
          @media(prefers-reduced-motion:reduce){
            .dshModesTabs::before{transition:none}
            .dshWorkContent[data-reveal-controls=true] [data-content-phase="hero"] :has(> [data-slot="conversation.hero.workspace"]){animation:none}
          }
          .dshSharedCollection{min-width:0}
          /* The native drag preview mounts a keyless copy of the workspace row under body. */
          .dshSharedCollection,
          body > [inert][aria-hidden=true]:has(> [role=treeitem][aria-expanded][draggable=true]:not([data-row-key])){
            /* The native toolbar's 28px buttons and 4px gap put their centers 32px apart. */
            --bsw-sidebar-action-gap:calc(32px - (var(--bsw-sidebar-create-size) + var(--bsw-sidebar-menu-size)) / 2);
            --bsw-sidebar-action-inset:1px;
            --bsw-sidebar-create-size:28px;
            --bsw-sidebar-menu-size:22px;
            --bsw-sidebar-action-icon-size:16px;
          }
          /* Match project actions while keeping the native workspace controls in the row's flex layout. */
          .dshSharedCollection [role=treeitem][data-row-key^="workspace:"],
          body > [inert][aria-hidden=true] > [role=treeitem][aria-expanded][draggable=true]:not([data-row-key]){
            & > span:has(> button){
              gap:var(--bsw-sidebar-action-gap);
              /* Compensate for the native row's 8px trailing padding and transparent border. */
              margin-inline-end:calc(var(--bsw-sidebar-action-inset) - 8px - var(--dsh-sidebar-paint-inset,3px));
            }
            & > span > button{
              width:var(--bsw-sidebar-create-size);height:var(--bsw-sidebar-create-size);margin:0;
            }
            & > span > button[data-context-menu-trigger]{
              width:var(--bsw-sidebar-menu-size);height:var(--bsw-sidebar-menu-size);
            }
            & > span > button > svg{
              width:var(--bsw-sidebar-action-icon-size);height:var(--bsw-sidebar-action-icon-size);
            }
          }
          /* Draw the drag surface within the row's paint inset and keep its hover controls visible. */
          body > [inert][aria-hidden=true]:has(> [role=treeitem][aria-expanded][draggable=true]:not([data-row-key])){
            background:transparent;
            & > [role=treeitem]{
              background-color:var(--dsw-alias-interactive-bg-hover-solid);
              & > span:has(> svg[data-icon^="dsw-icon-folder-"]){display:none}
              & > span:has(> svg[data-icon="dsw-icon-triangle-right-fill-regular"],> button){display:inline-flex}
            }
          }
          .dshRecentHistory{margin-top:12px;min-width:0}
          .dshRecentHistoryRows{display:flex;flex-direction:column;gap:2px}
          .dshUngroupedWorkSessions .dshChatProjectHeading{--bsw-chat-project-title-clearance:8px}
          /* Match the native workspace section's title inset, line height and spacing. */
          .dshHistoryHeading{box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;height:36px;margin-block-end:4px;padding-inline-start:4px;color:var(--dsw-alias-label-tertiary);line-height:20px}
          /* The workspace label sits 1px before its row padding; align only the conversation heading. */
          .dshRecentHistory>.dshHistoryHeading,.dshChatProjects>.dshHistoryHeading{padding-inline-start:calc(var(--dsh-sidebar-row-padding,12px) - 1px);font-family:inherit;font-size:14px;font-weight:400;line-height:20px}
          .dshEnterpriseSectionToggle{display:inline-flex;align-items:center;gap:6px;min-width:0;padding:0;border:0;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:14px;font-weight:400;line-height:20px;text-align:start;cursor:pointer}
          .dshEnterpriseSectionChevron{display:inline-flex;flex:none;width:12px;height:12px}
          .dshEnterpriseSectionToggle svg{flex:none;width:12px;height:12px}
          .dshEnterpriseSectionToggle:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
          .dshRecentHistory>div[hidden],.dshChatProjects>div[hidden]{display:none}
          .dshChatProjects{margin-top:12px;min-width:0}
          .dshChatProject + .dshChatProject{margin-block-start:4px}
          /* Align both creation actions with the workspace toolbar's button size and trailing inset. */
          .dshChatProjects>.dshHistoryHeading>.dshChatProjectAction,.dshChatProjectHeading .dshChatProjectStart{width:var(--bsw-sidebar-create-size);height:var(--bsw-sidebar-create-size);margin-inline-end:var(--bsw-sidebar-action-inset)}
          .dshSidebarItem{position:relative;min-width:0;border-radius:var(--dsw-radius-md)}
          .dshSidebarItem:is(:hover,[data-selected],[data-menu-open],:has(:focus-visible)){background-color:var(--dsw-alias-interactive-bg-hover)}
          .dshSidebarItemTools{position:absolute;inset-block:0;inset-inline-end:8px;display:flex;align-items:center;gap:var(--bsw-sidebar-action-gap);pointer-events:none}
          .dshChatProjectHeading{
            --bsw-chat-project-title-clearance:calc(64px - var(--dsh-sidebar-paint-inset,3px));
            border-inline:var(--dsh-sidebar-paint-inset,3px) solid transparent;
            background-clip:padding-box;
          }
          .dshChatProjectHeading>.dshSidebarItemTools{inset-inline-end:calc(-1 * var(--dsh-sidebar-paint-inset,3px))}
          .dshSidebarItemTools :is(.dshChatProjectAction,.dshCloudHistoryActions){opacity:0;pointer-events:none}
          /* Hidden tools stay in the Tab order. Focus reveals the tools even without a pointer. */
          .dshSidebarItem:is(:hover,[data-menu-open],:has(:focus-visible)) .dshSidebarItemTools :is(.dshChatProjectAction,.dshCloudHistoryActions){opacity:1;pointer-events:auto}
          .dshChatProjectToggle,.dshChatProjectCreate,.dshHistoryRow{box-sizing:border-box;display:flex;align-items:center;gap:6px;min-width:0;width:100%;border:0;border-radius:inherit;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:start;cursor:pointer}
          .dshChatProjectToggle{height:32px;padding:0 8px;padding-inline-start:calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,3px));gap:var(--dsh-sidebar-label-gap,6px)}
          .dshChatProjectToggle > :is(.dshChatProjectFolder,.dshChatProjectChevron){flex:none;width:16px;height:20px;display:inline-flex;align-items:center;justify-content:center}
          .dshChatProjectName,.dshHistoryTitle{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;line-height:20px}
          .dshChatProjectFolder[data-current]{color:var(--dsw-alias-state-business-primary)}
          .dshChatProjectToggle > .dshChatProjectChevron{display:none;color:var(--dsw-alias-label-caption)}
          .dshChatProjectToggle[aria-expanded=true] .dshChatProjectChevron svg{transform:rotate(90deg)}
          .dshChatProjectHeading:is(:hover,[data-menu-open],:has(:focus-visible)) .dshChatProjectFolder{display:none}
          .dshChatProjectHeading:is(:hover,[data-menu-open],:has(:focus-visible)) .dshChatProjectChevron{display:inline-flex}
          .dshChatProjectHeading:is(:hover,[data-menu-open],:has(:focus-visible)) .dshChatProjectToggle{padding-inline-end:var(--bsw-chat-project-title-clearance)}
          .dshChatProjectAction,.dshCloudHistoryActions{display:inline-grid;place-items:center;flex:none;width:var(--bsw-sidebar-menu-size);height:var(--bsw-sidebar-menu-size);padding:0;border:0;border-radius:var(--dsw-radius-xs);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}
          :is(.dshChatProjectAction,.dshCloudHistoryActions) svg{width:var(--bsw-sidebar-action-icon-size);height:var(--bsw-sidebar-action-icon-size)}
          :is(.dshChatProjectAction,.dshCloudHistoryActions):is(:hover,[aria-expanded=true]){color:var(--dsw-alias-label-primary)}
          .dshChatProjectAction:disabled{opacity:.5;cursor:default}
          .dshChatProjectCreate{width:100%;padding:6px 8px;border-radius:8px;color:var(--dsw-alias-label-secondary)}.dshChatProjectCreate:hover{background:var(--dsw-alias-interactive-bg-hover)}
          .dshChatProjectEmpty{padding:6px 8px 6px 32px;font-size:12px;color:var(--dsw-alias-label-tertiary)}.dshChatProject .dshHistoryRow{padding-left:32px}
          .dshChatProjectForm{display:grid;gap:12px}.dshChatProjectForm label{display:grid;gap:6px;color:var(--dsw-alias-label-primary)}
          .dshChatProjectForm input{box-sizing:border-box;min-width:0;width:100%;padding:8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit}
          .dshChatProjectForm input:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
          .dshCloudHistoryMenu{anchor-scope:--dsh-chat-project-menu-row}
          .dshCloudHistoryMenu button[aria-haspopup=menu]{anchor-name:--dsh-chat-project-menu-row}
          .dshCloudHistoryMenu button[aria-haspopup=menu][aria-expanded=true]{background:var(--dsw-alias-interactive-bg-hover)}
          /* Native submenus are meant for short lists. Fit project lists on screen and
             bridge the gap from the parent row even when the child menu scrolls. */
          .dshCloudHistoryMenu [role=menu]{
            position:fixed;position-anchor:--dsh-chat-project-menu-row;top:anchor(top);bottom:auto;left:calc(anchor(right) + 6px);
            position-try-fallbacks:flip-block,flip-inline,flip-block flip-inline;margin:0 12px 12px 0;
            max-width:240px;max-height:min(260px,calc(50dvh - 20px));overflow:auto;overscroll-behavior:contain
          }
          /* Keep both hover bridges outside the parent menu's scrollable area. */
          .dshCloudHistoryMenu button[aria-haspopup=menu][aria-expanded=true]::before,
          .dshCloudHistoryMenu button[aria-haspopup=menu][aria-expanded=true]::after{
            content:'';position:fixed;position-anchor:--dsh-chat-project-menu-row;
            top:anchor(top);height:anchor-size(height);width:6px
          }
          .dshCloudHistoryMenu button[aria-haspopup=menu][aria-expanded=true]::before{right:anchor(left)}
          .dshCloudHistoryMenu button[aria-haspopup=menu][aria-expanded=true]::after{left:anchor(right)}
          .dshCloudHistoryMenu [role=menu]>[role=menuitem]{flex:none}
          /* Menu's submenu accepts only actionable rows. Draw dividers on the
             following row so there is no extra keyboard stop or duplicate line. */
          .dshCloudHistoryMenu [role=menu]>button:is(button:has(.dshChatProjectMenuCreate)+button,:has(.dshChatProjectMenuRemove)){
            position:relative;margin-block-start:7px
          }
          .dshCloudHistoryMenu [role=menu]>button:is(button:has(.dshChatProjectMenuCreate)+button,:has(.dshChatProjectMenuRemove))::before{
            content:'';position:absolute;inset-block-start:-4px;inset-inline:2px;height:1px;
            background:var(--dsw-alias-border-l2);pointer-events:none
          }
          .dshHistoryRow{height:32px;padding:0 8px 0 28px;user-select:none}
          .dshHistoryTitle{flex:1}
          .dshHistoryRow time{flex:none;color:var(--dsw-alias-label-tertiary);font-size:10px;white-space:nowrap}
          .dshCloudHistoryRow:is(:hover,[data-menu-open],:has(:focus-visible)) .dshHistoryRow{padding-inline-end:36px}
          .dshCloudHistoryRow:is(:hover,[data-menu-open],:has(:focus-visible)) time{display:none}
          .dshHistoryTitle:is([data-scrolled],[data-clipped]){text-overflow:clip}
          .dshHistoryTitle[data-scrolled]{mask-image:linear-gradient(90deg,transparent,black 12px)}
          .dshHistoryTitle[data-clipped]{mask-image:linear-gradient(270deg,transparent,black 12px)}
          .dshHistoryTitle[data-scrolled][data-clipped]{mask-image:linear-gradient(90deg,transparent,black 12px calc(100% - 12px),transparent)}
          /* Harness's compact hover card uses a dark surface in both themes. */
          .dshCloudHistoryPreview{
            display:grid;gap:4px;overflow-wrap:anywhere;color:var(--dsw-alias-toast-label)
          }
          .dshCloudHistoryPreview time{
            font-size:12px;color:color-mix(in srgb,var(--dsw-alias-toast-label) 80%,transparent)
          }
          .dshCloudHistoryStatus{display:flex;align-items:center;gap:6px;font-size:12px;color:inherit}
          .dshHistoryStatus{position:absolute;inset-block:0;inset-inline-start:8px;width:16px;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary);pointer-events:none}
          .dshChatProject .dshHistoryStatus{inset-inline-start:12px}
          .dshVisuallyHidden{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
          .dshChatRenameInput{box-sizing:border-box;width:100%;height:44px;padding:7px 14px;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-lg);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px;outline:none}
          .dshChatRenameInput:disabled{color:var(--dsw-alias-label-dimmed)}
          .dshChatRenameStatus{margin:8px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
          .dshChatRenameError{margin-top:8px;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}.dshChatRenameError p{margin:0}
          @media(hover:none){
            .dshSidebarItem .dshSidebarItemTools :is(.dshChatProjectAction,.dshCloudHistoryActions){opacity:1;pointer-events:auto}
            .dshChatProjectHeading .dshChatProjectToggle{padding-inline-end:var(--bsw-chat-project-title-clearance)}
            .dshCloudHistoryRow .dshHistoryRow{padding-inline-end:36px}
          }
          .dshHistoryNotice{padding:8px;font:inherit;font-size:12px;color:var(--dsw-alias-label-secondary);background:transparent;border:0;text-align:left}.dshHistoryNotice:is(button){cursor:pointer}
          .dshSharedCollection button:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
          .dshChatSignInDescription{margin:0;font-size:14px;line-height:1.6;color:var(--dsw-alias-label-secondary)}
          .dshChatSignInActions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px}
          .dshChatStatus{margin:auto;text-align:center;font-size:14px;color:var(--dsw-alias-label-secondary)}
          .dshChatStatus button{font:inherit;color:inherit;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:8px 16px;cursor:pointer}
        `
        document.head.appendChild(style)
        return () => style.remove()
      })
      ctx.slots.inject('sidebar.primaryNavigation', () => registerPrimaryNavigation(ctx, navigation))
      ctx.slots.inject('sidebar.workspaces.title', () => ctx.slots.register({ name: 'sidebar.workspaces.title', inject: () => ({ navigation, t: ctx.locale.bind(MODES_NS) }) }, WorkspaceSectionTitle))
      ctx.slots.inject('desktop.mode.content', () => ctx.slots.register({ name: 'desktop.mode.content', id: 'desktop-chat-work', inject: () => ({ navigation, t: ctx.locale.bind(MODES_NS), locale: ctx.locale }) }, DesktopModes))
      ctx.slots.inject('sidebar.workspaces.collection', () => ctx.slots.register({ name: 'sidebar.workspaces.collection', id: 'desktop-shared-collection', inject: () => ({ navigation, t: ctx.locale.bind(MODES_NS), projectText: ctx.locale.bind(PROJECTS_NS), deleteText: ctx.locale.bind(CLOUD_DELETE_NS) }) }, SharedCollection))
      return navigation
    }

const RESOURCE_NS = 'desktop-work-resources';

const RESOURCE_COPY = {
      zh: { tools: '工具', toolRefreshing: '工具列表正在刷新，请稍后重试。', toolsHint: '选择本次任务使用的工具', skills: '技能', skillsHint: '选择本次任务使用的技能', skillGroupUploaded: '已上传技能', skillGroupProvided: '企业与内置技能', skillGroupLocal: '本地技能', knowledge: '知识空间', knowledgeHint: '选择本次任务检索的知识空间', search: '搜索知识空间', empty: '暂无可用知识空间', noMatch: '没有匹配的知识空间', loading: '正在加载知识空间…', retry: '重试', selectKnowledge: '选择知识空间', unavailable: '已从输入框移除不可用的知识空间。', limit: '最多选择 50 个空间' },
      en: { tools: 'Tools', toolRefreshing: 'The tool list is refreshing. Please try again shortly.', toolsHint: 'Choose tools for this task', skills: 'Skills', skillsHint: 'Choose a skill for this task', skillGroupUploaded: 'Uploaded skills', skillGroupProvided: 'Enterprise and built-in skills', skillGroupLocal: 'Local skills', knowledge: 'Knowledge spaces', knowledgeHint: 'Choose knowledge spaces to search in this task', search: 'Search knowledge spaces', empty: 'No knowledge spaces available', noMatch: 'No matching knowledge spaces', loading: 'Loading knowledge spaces…', retry: 'Retry', selectKnowledge: 'Select knowledge spaces', unavailable: 'Unavailable knowledge spaces were removed from the draft.', limit: 'Select up to 50 spaces' }
    };

async function workResourceRequest(operation, sessionId, spaceIds, signal) {
      const response = await fetch('/api/enterprise.work-resources', {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal,
        body: JSON.stringify({ operation, sessionId, ...(spaceIds === undefined ? {} : { spaceIds }) })
      })
      const result = await response.json().catch(() => ({ error: `Knowledge service unavailable (${response.status})` }))
      if (!response.ok) throw new Error(result.error || `Knowledge request failed (${response.status})`)
      return result
    }

const SKILL_GROUPS = [['uploaded', 'skillGroupUploaded'], ['provided', 'skillGroupProvided'], ['local', 'skillGroupLocal']];

async function workSkillRequest(body, signal) {
      const response = await fetch('/api/enterprise.work-skills', {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal, body: JSON.stringify(body)
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Skill request failed.')
      return data
    }

async function workToolRequest(body, signal, t) {
      const response = await fetch('/api/enterprise.work-tools', {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal, body: JSON.stringify(body)
      })
      const result = await response.json()
      if (!response.ok && result.code === 'TOOL_CATALOG_REFRESHING' && t) throw new Error(t('toolRefreshing'))
      if (!response.ok) throw new Error(result.error || 'Tool request failed.')
      return result
    }

const TOOL_REFERENCE_SOURCE = 'desktop-tool';

const validToolLabel = label => typeof label === 'string' && label.trim().length > 0 && !/[\u0000-\u001f\u007f]/u.test(label);

const validToolName = name => typeof name === 'string' && name.startsWith('mcp__bisheng__') && name.length > 'mcp__bisheng__'.length;

const decodeToolReference = ref => {
      const tool = JSON.parse(ref)
      if (!tool || !validToolName(tool.name) || !validToolLabel(tool.label) || typeof tool.connectionKey !== 'string' || !tool.connectionKey) throw new Error('Invalid tool reference.')
      return tool
    };

const createToolReferenceSource = (t = key => RESOURCE_COPY.zh[key]) => ({
      trigger: '/', name: TOOL_REFERENCE_SOURCE, candidates: async () => [], onPick: () => undefined, openReference: () => false,
      selectReferenceBeforeDelete: true,
      codec: {
        clipboardText: ref => `/${decodeToolReference(ref).label}`,
        serialize: async (ref, signal) => {
          const tool = decodeToolReference(ref)
          await workToolRequest({ operation: 'validate', names: [tool.name], connectionKey: tool.connectionKey }, signal, t)
          return ` [Selected tool: ${tool.name}; label: ${JSON.stringify(tool.label)}] `
        }
      }
    });

const workToolMessageRule = {
      id: TOOL_REFERENCE_SOURCE, order: 20,
      match(text, from) {
        const pattern = /\[Selected tool: (mcp__bisheng__[^;\]\r\n]+)(?:; label: ("(?:[^"\\\r\n]|\\.)*"))?\]/gu
        pattern.lastIndex = from
        for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
          let label
          if (match[2] !== undefined) {
            try { label = JSON.parse(match[2]) } catch { continue }
            if (!validToolLabel(label)) continue
          }
          return { id: TOOL_REFERENCE_SOURCE, start: match.index, end: pattern.lastIndex, data: { name: match[1], ...(label === undefined ? {} : { label }) } }
        }
      }
    };

function WorkToolMessage({ node, t }) {
      // Legacy messages carry only an ID. A neutral label keeps their meaning
      // without resolving that ID against a different enterprise account.
      const label = node.data.label ?? t('selectedTool')
      return React.createElement('span', { className: 'dshWorkToolReference', title: label },
        React.createElement(NavigationIcon, { id: 'tools', size: 14 }), label)
    }

function installWorkToolMessages(ctx) {
      const ns = 'desktop.toolMessage'
      ctx.effect(() => ctx.locale.register(ns, { zh: { selectedTool: '已选工具' }, en: { selectedTool: 'Selected tool' } }), 'desktop tool message locale')
      ctx.effect(() => ctx.uiConversation.userText.register(workToolMessageRule), 'desktop tool message rule')
      ctx.slots.inject('conversation.user.text.node', () => ctx.slots.register({
        name: 'conversation.user.text.node', key: TOOL_REFERENCE_SOURCE, priority: 100,
        inject: () => ({ t: ctx.locale.bind(ns) })
      }, WorkToolMessage))
      ctx.effect(() => {
        const style = document.createElement('style')
        style.dataset.plugin = 'dsh-desktop-tool-message'
        style.textContent = '.dshWorkToolReference{color:var(--dsw-alias-state-business-primary);overflow-wrap:anywhere}.dshWorkToolReference svg{vertical-align:text-bottom;margin-inline-end:4px}'
        document.head.appendChild(style)
        return () => style.remove()
      })
    }

const SKILL_REFERENCE_SOURCE = 'desktop-skill';

const decodeSkillReference = ref => {
      const value = JSON.parse(ref)
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.name) || typeof value.label !== 'string') throw new Error('Invalid skill reference.')
      return value
    };

const skillReferenceSource = {
      trigger: '/', name: SKILL_REFERENCE_SOURCE, candidates: async () => [], onPick: () => undefined, openReference: () => false,
      selectReferenceBeforeDelete: true,
      codec: {
        clipboardText: ref => `/${decodeSkillReference(ref).label}`,
        serialize: async (ref, signal) => {
          const skill = decodeSkillReference(ref)
          if (skill.enterprise) await workSkillRequest({ operation: 'validate', names: [skill.name] }, signal)
          return ` /${skill.name} `
        }
      }
    };

const KNOWLEDGE_REFERENCE_SOURCE = 'desktop-knowledge';
const MAX_WORK_KNOWLEDGE_SPACES = 50
const KNOWLEDGE_ICON_MASK = 'data:image/svg+xml,' + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      RESOURCE_ICON_PATHS.knowledge.map(d => `<path d="${d}"/>`).join('') + '</svg>'
    )

function createWorkKnowledgeComposer({ inputFor, ensureSession, request, notifyRevoked }) {
      const used = new WeakSet()
      const decode = ref => {
        const space = JSON.parse(ref)
        if (!Number.isSafeInteger(space.id) || space.id <= 0 || typeof space.name !== 'string') throw new Error('Invalid knowledge reference.')
        return space
      }
      const read = sessionId => inputFor(sessionId).input.state.getSnapshot().occurrences
        .filter(item => item.source === KNOWLEDGE_REFERENCE_SOURCE).map(item => decode(item.ref))
      const update = (sessionId, spaces, captureInsertion) => {
        const { input, scope } = inputFor(sessionId)
        if (!['plain', 'claimed'].includes(input.state.getSnapshot().phase)) throw new Error('Wait for the current submission to finish, then choose knowledge spaces.')
        const wanted = new Set(spaces.map(space => space.id))
        const snapshot = input.state.getSnapshot()
        let shift = 0
        const removed = []
        for (const item of snapshot.occurrences) {
          if (item.source === KNOWLEDGE_REFERENCE_SOURCE && !wanted.has(decode(item.ref).id)) removed.push(item.offset - shift)
          shift += item.length - 1
        }
        for (const start of removed.reverse()) {
          const state = input.state.getSnapshot()
          if (!scope.bail(scope, 'slash/input-insert-text', { text: '', span: { start, end: start + 1, draftRev: state.draftRev } })) throw new Error('Knowledge selection changed. Please try again.')
        }
        const present = new Set(read(sessionId).map(space => space.id))
        for (const space of spaces) {
          if (present.has(space.id)) continue
          const ref = JSON.stringify({ id: space.id, name: space.name })
          if (!input.insertReference({ source: KNOWLEDGE_REFERENCE_SOURCE, appearance: 'folder', ref, label: space.name, clipboardText: `@${space.name}` }, captureInsertion())) throw new Error('Knowledge selection changed. Please try again.')
          present.add(space.id)
        }
        used.add(inputFor(sessionId).input)
      }
      const source = {
        trigger: '@', name: KNOWLEDGE_REFERENCE_SOURCE,
        selectReferenceBeforeDelete: true,
        candidates: async () => [],
        onPick: () => undefined,
        openReference: () => false,
        codec: { clipboardText: ref => `@${decode(ref).name}`, serialize: async ref => `@${decode(ref).name}` },
      }
      const catalogFor = async (sessionId, signal) => {
        const { input } = inputFor(sessionId)
        const catalog = await request('catalog', sessionId, undefined, signal)
        signal?.throwIfAborted()
        if (inputFor(sessionId).input !== input) throw new Error('Work task changed.')
        return catalog.spaces
      }
      const refresh = async (sessionId, signal) => {
        if (read(sessionId).length === 0) return
        const spaces = await catalogFor(sessionId, signal)
        const { input } = inputFor(sessionId)
        if (['plain', 'claimed'].includes(input.state.getSnapshot().phase)) {
          const allowed = new Set(spaces.map(space => space.id))
          const current = read(sessionId)
          const retained = current.filter(space => allowed.has(space.id))
          if (retained.length < current.length) {
            update(sessionId, retained)
            notifyRevoked?.(input)
          }
        }
      }
      const setSelected = (sessionId, space, selected, captureInsertion) => {
        // The picker displays the authorized catalog. Refresh reconciles draft access, and prepare rechecks on send.
        const { id } = space
        const current = read(sessionId)
        if (!selected) {
          update(sessionId, current.filter(space => space.id !== id))
          return
        }
        const selectedIds = new Set(current.map(space => space.id))
        if (selectedIds.has(id)) return
        if (selectedIds.size >= MAX_WORK_KNOWLEDGE_SPACES) return 'limit'
        update(sessionId, [...current, space], () => {
          // Place the chip after the current selection without replacing selected text.
          const span = captureInsertion()
          return { ...span, start: span.end }
        })
      }
      const prepare = async ({ sessionId, references, signal, command }) => {
        // Goal control commands keep the active objective's retrieval scope.
        if (command && (command.name !== 'goal' || !command.args.trim() || /^(?:clear|pause|resume|edit)$/i.test(command.args.trim()))) return
        signal.throwIfAborted()
        const ids = [...new Set(references.filter(item => item.source === KNOWLEDGE_REFERENCE_SOURCE).map(item => decode(item.ref).id))]
        if (!ids.length && !used.has(inputFor(sessionId).input)) return
        await ensureSession(sessionId, signal)
        await request('select', sessionId, ids, signal)
        used.add(inputFor(sessionId).input)
      }
      return { read, update, source, prepare, refresh, setSelected, state: sessionId => inputFor(sessionId).input.state }
    }

function WorkKnowledgeAccess({ sessionId, knowledge }) {
      const [accessError, setAccessError] = React.useState('')
      React.useEffect(() => {
        let pending
        let signature
        const refresh = () => {
          pending?.abort()
          const abort = new AbortController()
          pending = abort
          knowledge.refresh(sessionId, abort.signal)
            .then(() => { if (!abort.signal.aborted) setAccessError('') })
            .catch(reason => { if (!abort.signal.aborted) setAccessError(reason.message) })
        }
        const changed = () => {
          const state = knowledge.state(sessionId).getSnapshot()
          const next = JSON.stringify([state.phase, knowledge.read(sessionId)])
          if (next === signature) return
          signature = next
          if (['plain', 'claimed'].includes(state.phase)) refresh()
        }
        const visible = () => { if (document.visibilityState === 'visible') refresh() }
        const unsubscribe = knowledge.state(sessionId).subscribe(changed)
        changed()
        window.addEventListener('focus', refresh)
        document.addEventListener('visibilitychange', visible)
        const timer = setInterval(visible, 30_000)
        return () => {
          pending?.abort(); unsubscribe(); clearInterval(timer)
          window.removeEventListener('focus', refresh)
          document.removeEventListener('visibilitychange', visible)
        }
      }, [sessionId, knowledge])
      return accessError && React.createElement('div', { role: 'alert', className: 'dshWorkResourceError' }, accessError)
    }

function WorkKnowledgePicker({ sessionId, controls, t, inputActions, knowledge, focusComposer }) {
      const [openSession, setOpenSession] = React.useState(null)
      const open = openSession === sessionId
      const [spaces, setSpaces] = React.useState([])
      const [selectedIds, setSelectedIds] = React.useState([])
      const [keyword, setKeyword] = React.useState('')
      const [loading, setLoading] = React.useState(false)
      const [loadError, setLoadError] = React.useState('')
      const [selectionError, setSelectionError] = React.useState('')
      const [revision, retry] = React.useReducer(value => value + 1, 0)
      const descriptionPrefix = React.useId()
      const panelRef = React.useRef(null)
      const searchRef = React.useRef(null)
      const maxHeight = useAnchoredMaxHeight(panelRef, 320, open)
      React.useEffect(() => {
        const control = { open: () => {
          if (open) return
          setKeyword(''); setSpaces([]); setLoadError(''); setSelectionError(''); setLoading(true)
          setOpenSession(sessionId)
        } }
        controls.set(sessionId, control)
        return () => { if (controls.get(sessionId) === control) controls.delete(sessionId) }
      }, [sessionId, controls, open])
      React.useEffect(() => {
        if (!open) return
        const sync = () => setSelectedIds(knowledge.read(sessionId).map(space => space.id))
        const unsubscribe = knowledge.state(sessionId).subscribe(sync)
        sync()
        return unsubscribe
      }, [open, sessionId, knowledge])
      React.useEffect(() => {
        if (!open) return
        const abort = new AbortController()
        setLoading(true); setLoadError('')
        workResourceRequest('catalog', sessionId, undefined, abort.signal)
          .then(catalog => { if (!abort.signal.aborted) setSpaces(catalog.spaces) })
          .catch(reason => { if (!abort.signal.aborted) setLoadError(reason.message) })
          .finally(() => { if (!abort.signal.aborted) setLoading(false) })
        return () => abort.abort()
      }, [open, revision, sessionId, knowledge])
      React.useEffect(() => {
        if (!open) return
        searchRef.current?.focus({ preventScroll: true })
        const dismissOutside = event => {
          if (panelRef.current?.contains(event.target)) return
          setOpenSession(null)
        }
        document.addEventListener('pointerdown', dismissOutside, true)
        return () => document.removeEventListener('pointerdown', dismissOutside, true)
      }, [open])
      const toggle = (space, checked) => {
        try {
          const error = knowledge.setSelected(sessionId, space, checked, () => inputActions.captureInsertion())
          setSelectionError(error ? t(error) : '')
        }
        catch (reason) { setSelectionError(reason.message) }
      }
      if (!open) return null
      const visible = spaces.filter(space => space.name.toLowerCase().includes(keyword.trim().toLowerCase())).sort((a, b) => {
        const an = a.name.trim(), bn = b.name.trim()
        const aIsEn = an.length > 0 && an.charCodeAt(0) < 128
        const bIsEn = bn.length > 0 && bn.charCodeAt(0) < 128
        return aIsEn !== bIsEn ? (aIsEn ? -1 : 1) : an.localeCompare(bn, aIsEn ? 'en' : 'zh-Hans-u-co-pinyin', { sensitivity: 'base' })
      })
      const rows = ['department', 'mine', 'joined'].flatMap(group => visible.filter(space => space.group === group))
      const selected = new Set(selectedIds)
      return React.createElement(MenuSurface, {
        ref: panelRef, className: 'dshWorkKnowledgePanel', 'data-dsh-work-knowledge-picker': '', style: { maxHeight },
        role: 'region', 'aria-label': t('selectKnowledge'),
        onKeyDown: event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') {
            event.preventDefault(); event.stopPropagation()
            setOpenSession(null); focusComposer()
            return
          }
          const searching = event.target === searchRef.current
          if (!['Enter', 'ArrowDown', 'ArrowUp'].includes(event.key)) return
          const options = Array.from(event.currentTarget.querySelectorAll('.dshWorkKnowledgeRow input:enabled'))
          const index = options.indexOf(event.target)
          if (index < 0 && !searching) return
          if (event.key === 'Enter') {
            event.preventDefault(); event.stopPropagation()
            options[searching ? 0 : index]?.click()
            return
          }
          const nextIndex = index + (event.key === 'ArrowDown' ? 1 : -1)
          const next = nextIndex === -1 ? searchRef.current : options[nextIndex]
          if (!next) return
          event.preventDefault(); event.stopPropagation()
          next.focus()
        }
      },
          React.createElement('input', { ref: searchRef, className: 'dshWorkKnowledgeSearch', type: 'text', role: 'searchbox', placeholder: t('search'), 'aria-label': t('search'), value: keyword, onChange: event => setKeyword(event.target.value) }),
          selectionError && React.createElement('p', { role: 'alert', className: 'dshWorkKnowledgeSelectionError' }, selectionError),
          !selectionError && selected.size >= MAX_WORK_KNOWLEDGE_SPACES && React.createElement('p', { role: 'status', className: 'dshWorkKnowledgeLimit' }, t('limit')),
          React.createElement('div', { className: 'dshWorkKnowledgeList scrollable', 'aria-busy': loading },
            loading ? React.createElement('p', { role: 'status', className: 'dshWorkKnowledgeMessage' }, t('loading')) :
            loadError ? React.createElement('div', { role: 'alert', className: 'dshWorkKnowledgeMessage' }, loadError, React.createElement(Button, { variant: 'outline', onClick: retry }, t('retry'))) :
            rows.length === 0 ? React.createElement('p', { role: 'status', className: 'dshWorkKnowledgeMessage' }, t(keyword ? 'noMatch' : 'empty')) :
            rows.map(space => {
              const checked = selected.has(space.id)
              const description = typeof space.description === 'string' ? space.description.trim() : ''
              const descriptionId = description ? descriptionPrefix + '-' + space.id : undefined
              return React.createElement('label', { key: space.id, className: 'dshWorkKnowledgeRow',
                onMouseDown: event => {
                  // The focusable composer wraps this label. Keep focus in the picker until the checkbox activates.
                  if (event.button === 0) event.preventDefault()
                } },
                React.createElement('input', { type: 'checkbox', checked, 'aria-label': space.name, 'aria-describedby': descriptionId, disabled: !checked && selected.size >= MAX_WORK_KNOWLEDGE_SPACES, onChange: event => toggle(space, event.target.checked) }),
                React.createElement('span', { className: 'dshWorkKnowledgeName', title: space.name }, space.name),
                description && React.createElement('span', { id: descriptionId, className: 'dshWorkKnowledgeDescription' }, description),
                React.createElement('span', { className: 'dshWorkKnowledgeCheck', 'aria-hidden': true }, checked && React.createElement(IconCheckOutlineRegular, { size: 14 })))
            })))
    }

function insertWorkPopupReference(ctx, sessionId, token, reference, failure) {
      const scope = ctx.sessions.scope(sessionId)
      if (!scope) throw new Error('Work task changed.')
      const input = ctx.conversation.input.for(scope)
      if (!['plain', 'claimed'].includes(input.state.getSnapshot().phase)) throw new Error(failure)
      scope.bail(scope, 'slash/input-consume-token', { guard: { kind: 'bare-token', token } })
      const { draftRev, occurrences } = input.state.getSnapshot()
      if (reference.source === TOOL_REFERENCE_SOURCE &&
          occurrences.some(item => item.source === TOOL_REFERENCE_SOURCE && decodeToolReference(item.ref).name === decodeToolReference(reference.ref).name)) return
      // Settle the pick with the editor focused so returning from the popup cannot replace the new caret.
      input.focus()
      if (!input.insertReference(reference, { start: 0, end: 0, draftRev })) throw new Error(failure)
    }

function installWorkResources(ctx) {
      const controls = new Map()
      const ensureSession = (sessionId, signal) => ctx.sessions.using(sessionId, { source: 'workResources', signal }, async () => undefined)
      ctx.effect(() => ctx.locale.register(RESOURCE_NS, RESOURCE_COPY), 'desktop Work resources locale')
      const t = ctx.locale.bind(RESOURCE_NS)
      const knowledge = createWorkKnowledgeComposer({ ensureSession, request: workResourceRequest, notifyRevoked: input => input.notify('info', t('unavailable')), inputFor: sessionId => {
        const scope = ctx.sessions.scope(sessionId)
        if (!scope) throw new Error('Work task changed.')
        return { scope, input: ctx.conversation.input.for(scope) }
      } })
      ctx.effect(() => ctx.inputTriggers.registerSource(knowledge.source), 'desktop knowledge references')
      ctx.effect(() => ctx.inputTriggers.registerSource(skillReferenceSource), 'desktop skill references')
      ctx.effect(() => ctx.inputTriggers.registerSource(createToolReferenceSource(t)), 'desktop tool references')
      ctx.on('conversation/input-before-submit', knowledge.prepare)
      const available = session => ctx.sessions.subagentAddress(session.sessionId) === undefined
      ctx.commandUi.register({ name: 'skills', label: () => t('skills'), description: () => t('skillsHint'), icon: props => React.createElement(ResourceIcon, { ...props, id: 'skills' }), available,
        ui: { kind: 'popupSelect', searchMode: 'fuzzy-label',
          options: ({ sessionId }, signal) => ctx.sessions.using(sessionId, { source: 'workSkillPicker', signal }, async () => {
            const catalog = await workSkillRequest({ operation: 'catalog' }, signal)
            const labels = new Map(catalog.skills.map(skill => [skill.name, skill.displayName]))
            const uploaded = new Set(catalog.skills.filter(skill => skill.uploaded === true).map(skill => skill.name))
            const result = await ctx.remote.skills.list({ sessionId }, signal)
            if (!result.ok) throw new Error(result.error.message)
            // Within "provided", published skills come before the client's bundled ones;
            // each keeps the registry's order.
            const options = result.value.skills.map(skill => ({
              rank: uploaded.has(skill.name) ? 0 : labels.has(skill.name) ? 1 : skill.source === 'bundled' ? 2 : 3,
              id: JSON.stringify({ name: skill.name, label: labels.get(skill.name) || skill.name, enterprise: labels.has(skill.name) }),
              label: labels.get(skill.name) || skill.name,
              badgeIcon: labels.has(skill.name) ? props => React.createElement(ResourceIcon, { ...props, id: 'skills', size: 12 }) : undefined,
              detail: skill.description
            }))
            const groupOf = rank => SKILL_GROUPS[[0, 1, 1, 2][rank]]
            // The popup keeps groups in first-occurrence order, so emit them in display order.
            return options.sort((a, b) => a.rank - b.rank).map(({ rank, ...option }) => {
              const [name, key] = groupOf(rank)
              return { ...option, group: { name, label: t(key) } }
            })
          }),
          onSelect: (option, { sessionId }) => {
            insertWorkPopupReference(ctx, sessionId, '/skills', {
              source: SKILL_REFERENCE_SOURCE, appearance: 'skill', ref: option.id, label: option.label, clipboardText: `/${option.label}`
            }, 'Finish editing the current command, then choose a skill.')
          }
        } })
      ctx.commandUi.register({ name: 'tools', label: () => t('tools'), description: () => t('toolsHint'), icon: props => React.createElement(ResourceIcon, { ...props, id: 'tools' }), available,
        ui: { kind: 'popupSelect', searchMode: 'fuzzy-label',
          options: async (_session, signal) => {
            const catalog = await workToolRequest({ operation: 'catalog' }, signal, t)
            return catalog.tools.map(tool => ({ id: JSON.stringify({ name: tool.name, label: tool.label, connectionKey: catalog.connectionKey }), label: tool.label, detail: tool.description }))
          },
          onSelect: (option, { sessionId }) => {
            insertWorkPopupReference(ctx, sessionId, '/tools', {
              source: TOOL_REFERENCE_SOURCE, appearance: 'tool', ref: option.id, label: option.label, clipboardText: `/${option.label}`
            }, 'Finish editing the current command, then choose a tool.')
          }
        } })
      ctx.commandUi.register({ name: 'knowledge', label: () => t('knowledge'), description: () => t('knowledgeHint'), icon: props => React.createElement(ResourceIcon, { ...props, id: 'knowledge' }), available,
        ui: { kind: 'action', run: ({ sessionId }) => controls.get(sessionId)?.open() } })
      ctx.slots.inject('conversation.input.accessory', () => ctx.slots.register({ name: 'conversation.input.accessory', id: 'desktop-work-resources', order: 20, inject: sessionId => ({ sessionId, knowledge }) }, WorkKnowledgeAccess))
      ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
        name: 'conversation.input.overlay', id: 'desktop-work-knowledge-picker', order: 20,
        inject: sessionId => ({
          sessionId, controls, t, knowledge,
          focusComposer: () => {
            const scope = ctx.sessions.scope(sessionId)
            if (scope) ctx.conversation.input.for(scope).focus()
          }
        })
      }, WorkKnowledgePicker))
      ctx.effect(() => {
        if (document.getElementById('desktop-work-resources-style')) return
        const style = document.createElement('style')
        style.dataset.plugin = 'bisheng-work-ui'
        style.id = 'desktop-work-resources-style'
        // Use the model selector's menu material, row geometry and selection treatment on the composer anchor.
        style.textContent = `
          /* Keep the native chip's size and color while displaying the book for this reference source. */
          [data-composer-chip="${KNOWLEDGE_REFERENCE_SOURCE}"] > span > svg{background-color:currentColor;mask:url("${KNOWLEDGE_ICON_MASK}") center / contain no-repeat}
          [data-composer-chip="${KNOWLEDGE_REFERENCE_SOURCE}"] > span > svg > *{display:none}
          .dshWorkKnowledgePanel[data-dsh-work-knowledge-picker]{position:absolute;inset-inline:0;bottom:calc(100% + 4px);z-index:100;box-sizing:border-box;display:flex;flex-direction:column;padding:4px;overflow:hidden;color:var(--dsw-alias-label-primary);font-size:13px;line-height:18px;--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}
          .dshWorkKnowledgeSearch{flex:none;margin:2px 2px 3px;padding:5px 7px;border:.5px solid transparent;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font-size:12px;outline:none}
          .dshWorkKnowledgeSearch::placeholder{color:var(--dsw-alias-label-caption)}
          .dshWorkKnowledgeList{flex:1;min-height:0;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain}
          .dshWorkKnowledgeRow{position:relative;box-sizing:border-box;display:flex;align-items:center;gap:6px;min-height:34px;padding:5px 7px;border-radius:var(--dsw-radius-md);cursor:pointer;min-width:0}
          .dshWorkKnowledgeRow input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;pointer-events:none}
          .dshWorkKnowledgeRow:has(input:disabled){color:var(--dsw-alias-label-dimmed);cursor:not-allowed}
          .dshWorkKnowledgeRow:has(input:focus-visible){background:var(--dsw-alias-interactive-bg-hover);outline:none}
          @media(hover:hover){.dshWorkKnowledgeRow:not(:has(input:disabled)):hover{background:var(--dsw-alias-interactive-bg-hover)}}
          .dshWorkKnowledgeName{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
          .dshWorkKnowledgeName:has(+ .dshWorkKnowledgeDescription){flex:none;max-width:50%}
          .dshWorkKnowledgeDescription{flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:var(--dsw-alias-label-tertiary)}
          .dshWorkKnowledgeCheck{display:grid;place-items:center;flex:0 0 14px;color:var(--dsw-alias-label-primary)}
          .dshWorkKnowledgeMessage{display:flex;margin:0;padding:8px;align-items:center;justify-content:center;flex-direction:column;gap:4px;color:var(--dsw-alias-label-tertiary);font-size:12px;text-align:center}
          .dshWorkKnowledgeLimit,.dshWorkKnowledgeSelectionError{margin:0;padding:2px 6px;color:var(--dsw-alias-label-tertiary);font-size:12px}
          .dshWorkKnowledgeSelectionError{color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}
          .dshWorkResourceError{padding:8px 12px;color:var(--dsw-alias-state-error-primary);font-size:12px}
          @media(pointer:coarse){.dshWorkKnowledgeRow{min-height:44px}.dshWorkKnowledgeSearch{font-size:16px}}
        `
        document.head.appendChild(style)
        return () => style.remove()
      })
    }

function installWorkCompletionNotifications(ctx, navigation) {
      const bridge = window.dshDesktopNotifications
      if (!bridge) return
      ctx.effect(() => {
        const observed = new Map()
        const startedAt = Date.now()
        const report = () => {
          const list = ctx.sessions.list.getSnapshot()
          // Completion projections arrive independently of catalog metadata. Work
          // notifications follow those facts even while the catalog loads or fails.
          for (const [id, projection] of Object.entries(list.projectionsBySession)) {
            const completion = projection.values.desktopWorkCompletion
            if (!completion) continue
            const previous = observed.get(id)
            observed.set(id, Math.max(previous ?? 0, completion.count))
            // Baselines carry history. A first read can also contain a fast task completed since subscription.
            if (previous === undefined ? completion.count === 0 || completion.time < startedAt : completion.count <= previous) continue
            void bridge.completed({ sessionId: id, turn: completion.turn, seq: completion.seq,
              count: previous === undefined ? 1 : completion.count - previous }).catch(error => {
              console.error('[desktop-notification] completion delivery failed', error)
            })
          }
        }
        const unsubscribe = ctx.sessions.list.subscribe(report)
        report()
        const unclick = bridge.onClicked(sessionId => {
          navigation.select('work')
          ctx.uiWorkspace.openSession(sessionId)
        })
        return () => { unsubscribe(); unclick(); observed.clear() }
      })
    }
function apply(ctx) {
  ctx.effect(observeCloudHostOcclusion, 'enterprise: native cloud overlays')
  const navigation = installDesktopModes(ctx)
  installWorkCompletionNotifications(ctx, navigation)
  ctx.inject(['desktopWorkbenches'], scoped => scoped.effect(() => navigation.bindWorkbench(scoped.desktopWorkbenches)))
  ctx.inject(['uiConversation'], installWorkToolMessages)
  ctx.inject(['commandUi', 'inputTriggers', 'conversation', 'remote.skills'], installWorkResources)
  ctx.slots.inject('conversation.hero.brand.mark', () => ctx.slots.register({ name: 'conversation.hero.brand.mark', id: 'enterprise-welcome-mark', priority: -100, inject: () => ({ navigation }) }, ConversationBrandMark))
  ctx.slots.inject('conversation.hero.brand.title', () => ctx.slots.register({ name: 'conversation.hero.brand.title', id: 'enterprise-welcome-title', inject: () => ({ navigation, t: ctx.locale.bind(MODES_NS) }) }, ConversationBrandTitle))
  return navigation
}
return { apply, createWorkKnowledgeComposer, skillReferenceSource, toolReferenceSource: createToolReferenceSource(), installWorkCompletionNotifications }
}
