// Explicitly reviewed public files carried by the downstream product branch.
// The blob ids make this an exact allowlist. Any local edit requires a new
// review entry instead of silently weakening the upstream boundary gate.
export const PUBLIC_OVERRIDES = [
  // Enterprise desktop updates and session logging. Re-review each changed blob.
  { file: 'src/main/shell/app.ts', oid: '1db111c4e4ca07910e01a3f9f7b1febbed3a48a9', reason: 'BISHENG update checks after host readiness and recovery after failed installation' },
  { file: 'src/main/shell/product-patch.ts', oid: '7bbc3c528f494716b11439cc05ab46661adff820', reason: 'BISHENG session log and feedback-triggered OTel policy for normal and safe mode' },
  { file: 'src/main/update/application-rollback.ts', oid: '6c7989563032ef4952eeea350a9c5f8020bf1480', reason: 'BISHENG verification of the running version after an enterprise update' },
  { file: 'src/main/update/http-executor.ts', oid: '059970c9d619569840fd0e2884be97d2a42e00d3', reason: 'BISHENG authenticated downloads restricted to the selected update source' },
  { file: 'src/main/update/managed-channel.ts', oid: '6c724e492330b584cbbdb275a531a5a5305ab8b5', reason: 'BISHENG account-scoped release selection and pre-install verification' },
  { file: 'src/main/update/managed-update.ts', oid: '0c910f6820bc00bee8e4763282d0a6ea2b408379', reason: 'BISHENG enterprise update provider and release identity checks' },
  { file: 'src/main/update/update-manager.ts', oid: '3bec302b02080541e5d996c074e0f1a8cd1f283f', reason: 'BISHENG login-aware update checks, cancellation and installation' },
  { file: 'src/preload/desktop-update-ui.ts', oid: 'e6f56de1376b2b2428391cdd3a624778ef51e960', reason: 'BISHENG discard stale update prompts and version selections on account changes' },
  { file: 'src/shared/contracts.ts', oid: '6bcf0770dde8773b69b71f0fe6d74c9d4adf3043', reason: 'BISHENG per-session release selection identifier' },
  { file: 'src/shared/desktop-update-messages.ts', oid: '4941b456a8962776c9858f0c9cd90d91d4fe9687', reason: 'BISHENG managed update status and installation failure messages' },
  { file: 'test/desktop-update-ui.test.ts', oid: '17039d0f61694862eafc181b0ceb3741332f7cd7', reason: 'BISHENG update prompt and stale selection regression coverage' },
  { file: 'test/managed-update-manager.test.ts', oid: 'fe4624d0437445da8cd4104a5e979ff7463d9df2', reason: 'BISHENG enterprise update lifecycle regression coverage' },
  { file: 'test/managed-update.test.ts', oid: '0c738ac589b6708ae4e4f68c81e5a5994571cfd2', reason: 'BISHENG update source and release validation regression coverage' },
  { file: 'test/shell/quit-integration.test.ts', oid: '724f23433a97538aabd3e06a225789f13eb0716f', reason: 'BISHENG host recovery after installation failure regression coverage' },
  { file: 'cordis.yml', oid: '85a037023111579a8c3f0ec80ef720ba52f5f776', reason: 'enterprise runtime composition' },
  { file: 'docs/desktop-deep-links.md', oid: '28d640560366021e4b2f1cca57eb42bc4e114392', reason: 'downstream deep-link contract' },
  { file: 'docs/desktop-product-identity.md', oid: 'd0764cc748db650fca5e3bab674a88f69230c7c9', reason: 'upstream candidate: configurable product deep-link protocol documentation' },
  { file: 'docs/enterprise-workbench-offline-install.md', oid: '6398c7ad1b65465b4817a26985b52da765b2b7ad', reason: 'enterprise workbench install guide' },
  { file: 'packages/dsh-desktop-workbenches/client.js', oid: '0e89720ae31bc85c863a170a57c51375fecb3763', reason: 'downstream workbench UI integration; F009 "make my workbench" opens a conversation with the cloud workbench guide' },
  { file: 'src/main/shell/deep-links.ts', oid: '773bac89cc2bb952c2c7098fb2d5ec77eca3d12b', reason: 'enterprise deep-link routing' },
  { file: 'src/main/shell/product-identity.ts', oid: 'cb05239f6d749634d4be2fb74e2a99debdc0cc45', reason: 'upstream candidate: configurable product deep-link protocol scheme' },
  { file: 'test/linux-packaging.test.ts', oid: 'e1dd535053182f68c9fb16b3e689b5ec5ac104cc', reason: 'BISHENG Linux packaging coverage' },
  { file: 'test/packaged-layout.test.mjs', oid: 'a600a0d3a071fcc42cd2c7d0398c248c0e19cc34', reason: 'BISHENG package layout coverage' },
  { file: 'test/release-ci-scheduling.test.mjs', oid: '262f34b86b6f935984b419842d16a516724cc428', reason: 'BISHENG release names and no pull-request release trigger' },
  { file: 'test/shell/deep-links.test.ts', oid: '804387cceb609ee3d3f5cbdf6afcf5a87e5275ec', reason: 'enterprise deep-link regression coverage' },
  { file: 'test/shell/product-identity.test.ts', oid: '0638a19805e219cbe07d406fe4120ee770c8323a', reason: 'upstream candidate: product protocol scheme regression coverage' },
  { file: 'test/shell/rc4-product-boundaries.test.ts', oid: '67f7ff3c854d4b9dc6ea86c995e455e96c9e96d3', reason: 'BISHENG application update feed regression coverage' },
  { file: 'test/workbench-client.test.mjs', oid: '407fb7ac1d2720f1376a7b8d82a2f25fad368c84', reason: 'downstream workbench regression coverage, incl. the F009 make-my-workbench entry' },
  { file: 'test/workspace-unread-patch.test.ts', oid: 'bf6ca467dd8faa8dbb39b77e631077de87d8ada5', reason: 'downstream workspace regression coverage' }
]

export const PUBLIC_OVERRIDE_BY_FILE = new Map(PUBLIC_OVERRIDES.map(entry => [entry.file, entry]))
