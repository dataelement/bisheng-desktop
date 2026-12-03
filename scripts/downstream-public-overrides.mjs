// Explicitly reviewed public files carried by the downstream product branch.
// The blob ids make this an exact allowlist. Any local edit requires a new
// review entry instead of silently weakening the upstream boundary gate.
export const PUBLIC_OVERRIDES = [
  { file: 'cordis.yml', oid: '85a037023111579a8c3f0ec80ef720ba52f5f776', reason: 'enterprise runtime composition' },
  { file: 'docs/desktop-deep-links.md', oid: '28d640560366021e4b2f1cca57eb42bc4e114392', reason: 'downstream deep-link contract' },
  { file: 'docs/desktop-product-identity.md', oid: 'd0764cc748db650fca5e3bab674a88f69230c7c9', reason: 'upstream candidate: configurable product deep-link protocol documentation' },
  { file: 'docs/enterprise-workbench-offline-install.md', oid: '6398c7ad1b65465b4817a26985b52da765b2b7ad', reason: 'enterprise workbench install guide' },
  { file: 'packages/dsh-desktop-client-ui/client.js', oid: '65fd90ac1adf4c8bd338f3b9421a6a58e522ed40', reason: 'upstream 8f70b180: phone port busy message stays on its own sidebar row' },
  { file: 'packages/dsh-desktop-workbenches/client.js', oid: 'aef4e08bb855ec12fe0d7eadc75214d039e14ceb', reason: 'downstream workbench UI integration' },
  { file: 'src/main/mobile/lan-mobile-bridge.ts', oid: '2936a7ff900f69ac32b114db9d2c4cabff7e8db1', reason: 'upstream 8f652158: fall back to an ephemeral port when the preferred phone port is busy' },
  { file: 'src/main/shell/app.ts', oid: 'c24280bdd66eba06805b83e621053573878191f7', reason: 'upstream 8f652158: shell asks the phone bridge to listen on a free port when its port is busy' },
  { file: 'src/main/shell/deep-links.ts', oid: '773bac89cc2bb952c2c7098fb2d5ec77eca3d12b', reason: 'enterprise deep-link routing' },
  { file: 'src/main/shell/mobile-pairing.ts', oid: 'b82a63f2587acb75961c8fefb1b8dde2fd493215', reason: 'upstream 8f70b180: translate a busy phone port into the sidebar sentence' },
  { file: 'src/main/shell/product-identity.ts', oid: 'cb05239f6d749634d4be2fb74e2a99debdc0cc45', reason: 'upstream candidate: configurable product deep-link protocol scheme' },
  { file: 'src/preload/app.ts', oid: '2f78c2dc587e30860aa4b84b7daedc79a0136979', reason: 'upstream 8f70b180: phone open may resolve with ok and error' },
  { file: 'src/shared/desktop-daily-messages.ts', oid: 'da774cce298610c59c7c8139fec1989dccb5443f', reason: 'upstream 8f70b180: localized phone port busy sentence' },
  { file: 'test/desktop-client-locales.test.mjs', oid: '5bc5e52caab6b0451105b42d7818a35ab6b1ed5a', reason: 'downstream client UI regression coverage' },
  { file: 'test/desktop-client-ui.test.ts', oid: 'fe02280edbf0cbff7d9ae9468d8329de784c47ac', reason: 'downstream client UI regression coverage' },
  { file: 'test/lan-mobile-bridge.test.ts', oid: '05b753545d096178f7a1cbd46ef249a173342862', reason: 'upstream 8f652158: busy phone port falls back to one shared ephemeral listen' },
  { file: 'test/linux-packaging.test.ts', oid: 'e1dd535053182f68c9fb16b3e689b5ec5ac104cc', reason: 'BISHENG Linux packaging coverage' },
  { file: 'test/packaged-layout.test.mjs', oid: 'a600a0d3a071fcc42cd2c7d0398c248c0e19cc34', reason: 'BISHENG package layout coverage' },
  { file: 'test/release-ci-scheduling.test.mjs', oid: '34d617e312dcd1dadb50c099e704a6ecc672cf67', reason: 'BISHENG release names and no pull-request release trigger' },
  { file: 'test/repair-draft-ui.test.ts', oid: '9bdf2672f0d58c4a18cc54e3be8f5cc6fb2d3229', reason: 'upstream 8f70b180: sidebar phone error keeps the utility buttons' },
  { file: 'test/shell/mobile-pairing.test.ts', oid: '031479989092e8705609dc5958eafd1d5bca0b9e', reason: 'upstream 8f70b180: busy phone port maps to the sidebar sentence' },
  { file: 'test/shell/mobile-window-locales.test.ts', oid: '1881f4c8a769d2ee61f5e328a0feff64c25630fe', reason: 'upstream 8f70b180: phone port busy copy exists in every locale' },
  { file: 'test/shell/deep-links.test.ts', oid: '804387cceb609ee3d3f5cbdf6afcf5a87e5275ec', reason: 'enterprise deep-link regression coverage' },
  { file: 'test/shell/product-identity.test.ts', oid: '0638a19805e219cbe07d406fe4120ee770c8323a', reason: 'upstream candidate: product protocol scheme regression coverage' },
  { file: 'test/shell/rc4-product-boundaries.test.ts', oid: '176a05676855c1175c4d4b9713031c2c1a7f5ff4', reason: 'BISHENG application update feed regression coverage' },
  { file: 'test/workbench-client.test.mjs', oid: '2b5c9b6314d7846a3d9e12d648079c4f63c893e8', reason: 'downstream workbench regression coverage' },
  { file: 'test/workspace-unread-patch.test.ts', oid: 'bf6ca467dd8faa8dbb39b77e631077de87d8ada5', reason: 'downstream workspace regression coverage' }
]

export const PUBLIC_OVERRIDE_BY_FILE = new Map(PUBLIC_OVERRIDES.map(entry => [entry.file, entry]))
