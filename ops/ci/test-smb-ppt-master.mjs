import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { inspectNativePptx } from '../../packages/ppt-runtime/core/lib/native-pptx.js'
import { workspaceDirectory } from '../../packages/ppt-runtime/core/lib/workspace-directory.js'

// Use a one-page source and the product tool registration, parser, importer and renderer.
export async function preparePptProject(ctx, execution, source, exportDeck = false) {
  process.env.DSH_DESKTOP_OFFICE_RESOURCES = path.resolve('.build/office-runtime')
  const { registerPptMasterTools } = await import('../../packages/ppt-runtime/core/lib/ppt-master-tools.js')
  const storage = await fs.mkdtemp(path.join(os.tmpdir(), 'ppt-host-'))
  try {
    const template = { id: 'smb-acceptance', name: 'SMB', origin: 'personal' }
    const folder = path.join(storage, 'saved', template.id)
    await fs.mkdir(folder, { recursive: true })
    await fs.writeFile(path.join(folder, 'source.pptx'), source)
    const service = { mutate: async () => {}, limits: { maxSlides: 10 },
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
    const workspace = ctx.sandboxPolicy.resolve({ session: execution.agent.session }).workspaceRoot
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(workspace, report.project.motherFile), 'utf8')), mother)
    if (exportDeck) {
      const run = async (name, args) => JSON.parse((await tools.get(name).execute(args, execution)).report)
      const candidate = report.targetPages[0].candidates[0]
      assert.equal((await run('pptx_master_plan_native', { sources: [candidate] })).status, 'native_plan_saved')
      const apply = await run('pptx_master_apply_native_file', { file: 'edits.json', pages_json: JSON.stringify([{ page: 1, layout: 'cover' }]) })
      assert.equal(apply.status, 'authored')
      const output = await run('pptx_master_export', { title: 'SMB', output_directory: 'handle-deck' })
      assert.equal(output.status, 'exported')
      assert.equal(output.outputPath, 'handle-deck/SMB.pptx')
      assert.equal(inspectNativePptx(await fs.readFile(path.join(workspace, output.outputPath))).pages.length, 1)
      console.log('PPT Master prepared, planned, edited, exported and reopened one slide through workspace handles')
    }
    console.log('pptx_master_prepare prepared a native PPT project and wrote its mother file to the workspace')
  } finally {
    await fs.rm(storage, { recursive: true, force: true })
  }
}
