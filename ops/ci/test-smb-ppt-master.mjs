import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { workspaceDirectory } from '../../packages/ppt-runtime/core/lib/workspace-directory.js'

// Use a one-page source and the product tool registration, parser, importer and renderer.
export async function preparePptProject(ctx, execution, source) {
  process.env.DSH_DESKTOP_OFFICE_RESOURCES = path.resolve('.build/office-runtime')
  const { registerPptMasterTools } = await import('../../packages/ppt-runtime/core/lib/ppt-master-tools.js')
  const storage = await fs.mkdtemp(path.join(os.tmpdir(), 'ppt-host-'))
  try {
    const template = { id: 'smb-acceptance', name: 'SMB', origin: 'personal' }
    const folder = path.join(storage, 'saved', template.id)
    await fs.mkdir(folder, { recursive: true })
    await fs.writeFile(path.join(folder, 'source.pptx'), source)
    const service = { limits: { maxSlides: 10 },
      store: { root: storage, personalTemplates: { root: storage, checkedFile: (dir, file) => path.join(dir, file) } },
      state: async () => ({ presentationMode: 'ppt', templates: [template], selectedTemplateId: template.id }) }
    const tools = new Map()
    registerPptMasterTools({ ...ctx, on() {}, tools: { register: tool => tools.set(tool.name, tool) } }, service, {
      workspaceDirectory, sessionId: () => 'acceptance', relativeToWorkspace: (root, target) => path.relative(root, target).split(path.sep).join('/'),
      referenceAttachments: () => undefined, referenceImageSchema: { type: 'string' }
    })
    const mother = { pages: [{ page: 1, role: 'cover', title: 'SMB', blocks: [], series: [] }] }
    const result = await tools.get('pptx_master_prepare').execute({ mode: 'native', project: true, mother_json: JSON.stringify(mother) }, execution)
    const report = JSON.parse(result.report)
    assert.equal(report.status, 'prepared')
    const workspace = await workspaceDirectory(ctx, execution)
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(workspace, report.project.motherFile), 'utf8')), mother)
    console.log('pptx_master_prepare prepared a native PPT project and wrote its mother file to the workspace')
  } finally {
    await fs.rm(storage, { recursive: true, force: true })
  }
}
