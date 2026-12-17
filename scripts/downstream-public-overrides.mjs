// Explicitly reviewed public files carried by the downstream product branch.
// The blob ids make this an exact allowlist. Any local edit requires a new
// review entry instead of silently weakening the upstream boundary gate.
export const PUBLIC_OVERRIDES = [
  { file: 'cordis.yml', oid: '85a037023111579a8c3f0ec80ef720ba52f5f776', reason: 'enterprise runtime composition' },
  { file: 'docs/desktop-deep-links.md', oid: '28d640560366021e4b2f1cca57eb42bc4e114392', reason: 'downstream deep-link contract' },
  { file: 'docs/desktop-product-identity.md', oid: 'd0764cc748db650fca5e3bab674a88f69230c7c9', reason: 'upstream candidate: configurable product deep-link protocol documentation' },
  { file: 'docs/enterprise-workbench-offline-install.md', oid: '6398c7ad1b65465b4817a26985b52da765b2b7ad', reason: 'enterprise workbench install guide' },
  { file: 'packages/dsh-desktop-workbenches/client.js', oid: '0e89720ae31bc85c863a170a57c51375fecb3763', reason: 'downstream workbench UI integration; F009 "make my workbench" opens a conversation with the cloud workbench guide' },
  { file: 'src/main/shell/app.ts', oid: 'ff21e4ed4d75e2ecdcc779078896a2e6d16edcad', reason: 'BiSheng login finishes before web import and Host launch' },
  { file: 'src/main/shell/backend/backend-controller.ts', oid: '6c3cef1112bccf5657ce2c9aa8a465831e4b2ab9', reason: 'BiSheng startup can cancel Host preparation' },
  { file: 'src/main/shell/deep-links.ts', oid: '773bac89cc2bb952c2c7098fb2d5ec77eca3d12b', reason: 'enterprise deep-link routing' },
  { file: 'src/main/shell/product-entry.ts', oid: '395f861c22f77995908498b53acff58945a00a90', reason: 'BiSheng product still starts in Safe Mode' },
  { file: 'src/main/shell/product-identity.ts', oid: 'cb05239f6d749634d4be2fb74e2a99debdc0cc45', reason: 'upstream candidate: configurable product deep-link protocol scheme' },
  { file: 'src/main/shell/product-runtime.ts', oid: 'e58fedbd52eff3938a08db6e845a82045a27176e', reason: 'BiSheng login gate waits before Host launch' },
  { file: 'test/linux-packaging.test.ts', oid: 'e1dd535053182f68c9fb16b3e689b5ec5ac104cc', reason: 'BISHENG Linux packaging coverage' },
  { file: 'test/packaged-layout.test.mjs', oid: 'a600a0d3a071fcc42cd2c7d0398c248c0e19cc34', reason: 'BISHENG package layout coverage' },
  { file: 'test/profile/legacy-model-list.test.ts', oid: '1dd7ad03ad1c413b676f6bebde38adb01d808c70', reason: 'BiSheng startup still restores models after profile copy' },
  { file: 'test/release-ci-scheduling.test.mjs', oid: '262f34b86b6f935984b419842d16a516724cc428', reason: 'BISHENG release names and no pull-request release trigger' },
  { file: 'test/shell/deep-links.test.ts', oid: '804387cceb609ee3d3f5cbdf6afcf5a87e5275ec', reason: 'enterprise deep-link regression coverage' },
  { file: 'test/shell/product-access-startup.test.ts', oid: '58115453c57a86dd2e62f51cd1aae94102938bc1', reason: 'BiSheng login waits before import and Host launch' },
  { file: 'test/shell/product-entry.test.ts', oid: '6a896b316431c6bd658f9e069ef18987cf637bb5', reason: 'BiSheng product still starts in Safe Mode' },
  { file: 'test/shell/product-identity.test.ts', oid: '0638a19805e219cbe07d406fe4120ee770c8323a', reason: 'upstream candidate: product protocol scheme regression coverage' },
  { file: 'test/shell/product-runtime-backend.test.ts', oid: '7ecb4adc8733734dce41ee3dfd31d664d4de5456', reason: 'BiSheng startup can cancel Host preparation' },
  { file: 'test/shell/product-runtime.test.ts', oid: '458f6efbd8fc13d2310b13ae21f6205d4884b01b', reason: 'BiSheng login gate waits before Host launch' },
  { file: 'test/shell/quit-integration.test.ts', oid: '238ac1320097053e4f8f7c85d6a4e82cb483d606', reason: 'BiSheng startup quit stays separate from normal quit' },
  { file: 'test/shell/rc4-product-boundaries.test.ts', oid: '67f7ff3c854d4b9dc6ea86c995e455e96c9e96d3', reason: 'BISHENG application update feed regression coverage' },
  { file: 'test/shell/renderer-boot-failure.test.ts', oid: '1cf3ed13943536c5f57aee7d032517501a374604', reason: 'BiSheng quit does not report a startup failure' },
  { file: 'test/shell/startup-quit-continuation.test.ts', oid: '5e60c05f274ba0597cf54bb640a079ef2829ee6d', reason: 'BiSheng startup quit waits for the active write' },
  { file: 'test/shell/web-import-offer.test.ts', oid: '94abef0bdf44bc3c3d109edda3473862f7cd5cfe', reason: 'BiSheng import still happens after login and before profile copy' },
  { file: 'test/workbench-client.test.mjs', oid: '407fb7ac1d2720f1376a7b8d82a2f25fad368c84', reason: 'downstream workbench regression coverage, incl. the F009 make-my-workbench entry' },
  { file: 'test/workspace-unread-patch.test.ts', oid: 'bf6ca467dd8faa8dbb39b77e631077de87d8ada5', reason: 'downstream workspace regression coverage' }
]

export const PUBLIC_OVERRIDE_BY_FILE = new Map(PUBLIC_OVERRIDES.map(entry => [entry.file, entry]))
