// Explicitly reviewed public files carried by the downstream product branch.
// The blob ids make this an exact allowlist. Any local edit requires a new
// review entry instead of silently weakening the upstream boundary gate.
export const PUBLIC_OVERRIDES = [
  { file: 'build/dsh-desktop-git-bash.patch.yml', oid: '385ee7cb12540f9ff336c0f490f87dc37c3c40be', reason: 'PR 237 experimental Windows Git Bash fallback' },
  { file: 'docs/windows-git-bash.md', oid: 'e6cf0e585602973f75b6ba751adbccabda5e2922', reason: 'PR 237 experimental Windows Git Bash fallback' },
  { file: 'packages/dsh-desktop-client-ui/repair-preset.js', oid: 'cf2fd24d8cb92d7a0f77017b1a6679c74dcb2fe5', reason: 'PR 237 experimental Windows Git Bash fallback' },
  { file: 'scripts/git-bash/lock.json', oid: '9957fd6db8a5f2080a47a8791d5ea3143ce8948e', reason: 'PR 237 experimental Windows Git Bash fallback' },
  { file: 'scripts/git-bash/payload.cjs', oid: '4ab64a0d69d617cc32ba67cd597fac813a19e93a', reason: 'PR 237 experimental Windows Git Bash fallback' },
  { file: 'scripts/git-bash/prepare.mjs', oid: 'c40095e34a7a43343770dcf9270e2dfaef9d85cf', reason: 'PR 237 experimental Windows Git Bash fallback' },
  { file: 'src/host/git-bash.ts', oid: 'c9de4b2e22fe4e0ce08b124ba1cd68ce104ca20c', reason: 'PR 237 experimental Windows Git Bash fallback' },
  { file: 'src/host/index.ts', oid: 'b9836145273bb59fcfd963007e01bb8a00b110bc', reason: 'PR 237 experimental Windows Git Bash fallback' },
  { file: 'src/host/upstream-api.ts', oid: '0f8d2ca797269ae9db12042dd2eab9e1a19a8ab2', reason: 'PR 237 experimental Windows Git Bash fallback' },
  { file: 'test/git-bash-package.test.mjs', oid: 'd75ccab6d8f43b40eb283abd2c71eb279f53eaf8', reason: 'PR 237 experimental Windows Git Bash fallback' },
  { file: 'test/host/git-bash-windows.test.ts', oid: '42a2c2f84c34426d33cbb620b5bc200f211fed75', reason: 'PR 237 experimental Windows Git Bash fallback' },
  { file: 'test/host/git-bash.test.ts', oid: '1165a9a440e7677386efe4938970a653c574015b', reason: 'PR 237 experimental Windows Git Bash fallback' },
  { file: 'test/repair-preset.test.mjs', oid: '025a7378233e22d3b45a9beae34189d0e5042daf', reason: 'PR 237 experimental Windows Git Bash fallback' },
  { file: 'upstream-baseline.json', oid: 'ad5fcd4a0f6cd3f888bd38f28e8c4e84e158a0f8', reason: 'PR 237 experimental Windows Git Bash fallback' },
  { file: 'cordis.yml', oid: '85a037023111579a8c3f0ec80ef720ba52f5f776', reason: 'enterprise runtime composition' },
  { file: 'docs/desktop-deep-links.md', oid: '28d640560366021e4b2f1cca57eb42bc4e114392', reason: 'downstream deep-link contract' },
  { file: 'docs/desktop-product-identity.md', oid: 'd0764cc748db650fca5e3bab674a88f69230c7c9', reason: 'upstream candidate: configurable product deep-link protocol documentation' },
  { file: 'docs/enterprise-workbench-offline-install.md', oid: '6398c7ad1b65465b4817a26985b52da765b2b7ad', reason: 'enterprise workbench install guide' },
  { file: 'packages/dsh-desktop-client-ui/client.js', oid: 'e2ddeb3689f05a49f3869cc2c935468f78c42c45', reason: 'downstream client UI extension points and Office template controls' },
  { file: 'packages/dsh-desktop-workbenches/client.js', oid: 'aef4e08bb855ec12fe0d7eadc75214d039e14ceb', reason: 'downstream workbench UI integration' },
  { file: 'patches/@deepseek-ai+dsh-agent-instructions+0.2.3-alpha.3.patch', oid: 'eb1aa6d19ca790ca2dadd47b3b6b55150319771a', reason: 'BISHENG Windows mapped-drive project marker discovery pending upstream support' },
  { file: 'patches/@deepseek-ai+dsh-api-session-controller+0.2.3-alpha.3.patch', oid: '022d33caeaf494e252da609b96a176a627d1aa37', reason: 'BISHENG Windows mapped-drive session directory compatibility pending upstream support' },
  { file: 'patches/@deepseek-ai+dsh-working-directory+0.2.3-alpha.3.patch', oid: '2a19d1d31492c7c91366c8af878ea45633b9f201', reason: 'BISHENG Windows mapped-drive session directory compatibility pending upstream support' },
  { file: 'patches/@deepseek-ai+dsh-workspace+0.2.3-alpha.3.patch', oid: 'dc27310a32fcde3c08e663840a09d80c793c984a', reason: 'BISHENG Windows mapped-drive session directory compatibility pending upstream support' },
  { file: 'src/main/shell/deep-links.ts', oid: '773bac89cc2bb952c2c7098fb2d5ec77eca3d12b', reason: 'enterprise deep-link routing' },
  { file: 'src/main/shell/product-identity.ts', oid: 'cb05239f6d749634d4be2fb74e2a99debdc0cc45', reason: 'upstream candidate: configurable product deep-link protocol scheme' },
  { file: 'test/desktop-client-locales.test.mjs', oid: '5bc5e52caab6b0451105b42d7818a35ab6b1ed5a', reason: 'downstream client UI regression coverage' },
  { file: 'test/desktop-client-ui.test.ts', oid: 'fe02280edbf0cbff7d9ae9468d8329de784c47ac', reason: 'downstream client UI regression coverage' },
  { file: 'test/linux-packaging.test.ts', oid: 'e1dd535053182f68c9fb16b3e689b5ec5ac104cc', reason: 'BISHENG Linux packaging coverage' },
  { file: 'test/packaged-layout.test.mjs', oid: 'a600a0d3a071fcc42cd2c7d0398c248c0e19cc34', reason: 'BISHENG package layout coverage' },
  { file: 'test/release-ci-scheduling.test.mjs', oid: '34d617e312dcd1dadb50c099e704a6ecc672cf67', reason: 'BISHENG release names and no pull-request release trigger' },
  { file: 'test/repair-draft-ui.test.ts', oid: '4ed0e86106c1a16c4c26d19147f607bbcc3bb7a5', reason: 'downstream repair UI coverage' },
  { file: 'test/shell/deep-links.test.ts', oid: '804387cceb609ee3d3f5cbdf6afcf5a87e5275ec', reason: 'enterprise deep-link regression coverage' },
  { file: 'test/shell/product-identity.test.ts', oid: '0638a19805e219cbe07d406fe4120ee770c8323a', reason: 'upstream candidate: product protocol scheme regression coverage' },
  { file: 'test/shell/rc4-product-boundaries.test.ts', oid: '176a05676855c1175c4d4b9713031c2c1a7f5ff4', reason: 'BISHENG application update feed regression coverage' },
  { file: 'test/workbench-client.test.mjs', oid: '2b5c9b6314d7846a3d9e12d648079c4f63c893e8', reason: 'downstream workbench regression coverage' },
  { file: 'test/workspace-unread-patch.test.ts', oid: 'bf6ca467dd8faa8dbb39b77e631077de87d8ada5', reason: 'downstream workspace regression coverage' }
]

export const PUBLIC_OVERRIDE_BY_FILE = new Map(PUBLIC_OVERRIDES.map(entry => [entry.file, entry]))
