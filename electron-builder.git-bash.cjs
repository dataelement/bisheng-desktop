// Explicit opt-in: the standard Windows configuration never includes PortableGit.
const path = require('node:path')
const { Arch } = require('builder-util')
const build = require('./electron-builder.dev.cjs')
const lock = require('./scripts/git-bash/lock.json')
const { verifyPayload } = require('./scripts/git-bash/payload.cjs')

module.exports = {
  ...build,
  artifactName: build.artifactName.replace('.${ext}', '-git-bash.${ext}'),
  nsis: { ...build.nsis, artifactName: build.nsis.artifactName.replace('.${ext}', '-git-bash.${ext}') },
  extraMetadata: { ...build.extraMetadata, dshDesktopGitBash: { schema: 1, mode: 'fallback', version: lock.version } },
  win: { ...build.win, extraResources: [
    ...(build.win.extraResources ?? []),
    { from: '.build/git-bash', to: 'git-bash' },
    { from: 'build/dsh-desktop-git-bash.patch.yml', to: 'dsh-desktop-git-bash.patch.yml' }
  ] },
  beforePack: async context => {
    if (context.electronPlatformName !== 'win32' || context.arch !== Arch.x64) throw new Error('Git Bash custom packages require win32/x64')
    const { prepareGitBash } = await import('./scripts/git-bash/prepare.mjs')
    await prepareGitBash({ root: context.packager.projectDir })
    verifyPayload(path.join(context.packager.projectDir, '.build/git-bash'), lock)
    await require('./scripts/release/prepare-dmg-background.cjs')(context)
  },
  afterPack: async context => {
    verifyPayload(path.join(context.appOutDir, 'resources/git-bash'), lock)
    await require('./scripts/release/after-pack.cjs')(context)
  }
}
