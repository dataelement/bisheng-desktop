// Explicitly reviewed public files carried by the downstream product branch.
// The blob ids make this an exact allowlist. Any local edit requires a new
// review entry instead of silently weakening the upstream boundary gate.
export const PUBLIC_OVERRIDES = [
  // Enterprise updates and session logging. Re-review each changed blob.
  { file: 'src/main/shell/product-patch.ts', oid: 'ac82a05568d5d8ac12791d87db202d49170382ad', reason: 'BISHENG session log and feedback-triggered OTel policy for normal and safe mode' },
  { file: 'src/main/update/application-rollback.ts', oid: '58c773be2f4f46c817149eed493a96e44e58376d', reason: 'BISHENG track attempted upgrades and acknowledge failed installs without overwriting rollback history' },
  { file: 'src/main/update/http-executor.ts', oid: '8227310ee9a6f05759347a5abecbacb4fb13bfeb', reason: 'BISHENG authenticated downloads restricted to the selected update source' },
  { file: 'src/main/update/managed-channel.ts', oid: 'ed627d3060ee6eb2d231b9018b377972dbea97fa', reason: 'BISHENG account-scoped release selection and pre-install verification' },
  { file: 'src/main/update/managed-update.ts', oid: '0c910f6820bc00bee8e4763282d0a6ea2b408379', reason: 'BISHENG enterprise update provider and release identity checks' },
  { file: 'src/main/update/update-manager.ts', oid: 'a298f710bf37c9761e95efb4eb790986b5bcc981', reason: 'BISHENG login-aware checks, pre-handoff revalidation and startup failure delivery' },
  { file: 'src/preload/desktop-update-ui.ts', oid: '47c04d5bcf814b29539aeec2637d821839d554cb', reason: 'BISHENG discard stale update prompts and version selections on account changes' },
  { file: 'src/shared/contracts.ts', oid: '4c50d28d2f13e20862f1462767a4084ff786b1ff', reason: 'BISHENG per-session release selection identifier' },
  { file: 'src/shared/desktop-update-messages.ts', oid: 'fd0c94f1aefa67d325d86156c3b43c39901d4a47', reason: 'BISHENG managed update status and installation failure messages' },
  { file: 'test/desktop-update-ui.test.ts', oid: '599aa7ac725b743467c9e75ddd03a99ccf68f6ec', reason: 'BISHENG update prompt and stale selection regression coverage' },
  { file: 'test/managed-update-manager.test.ts', oid: 'e0e400a15b2e6efee1a4d8f6a51ea93c28833a17', reason: 'BISHENG enterprise update lifecycle regression coverage' },
  { file: 'test/managed-update.test.ts', oid: '0c738ac589b6708ae4e4f68c81e5a5994571cfd2', reason: 'BISHENG update source and release validation regression coverage' },
  { file: 'test/release-publish-recovery.test.mjs', oid: '4e30cfd73814e80742292cd6dc9b9e26079ded34', reason: 'BISHENG optional enterprise edition and isolation from public release recovery' },
  { file: 'cordis.yml', oid: '85a037023111579a8c3f0ec80ef720ba52f5f776', reason: 'enterprise runtime composition' },
  { file: 'docs/desktop-deep-links.md', oid: '28d640560366021e4b2f1cca57eb42bc4e114392', reason: 'downstream deep-link contract' },
  { file: 'docs/desktop-product-identity.md', oid: 'd0764cc748db650fca5e3bab674a88f69230c7c9', reason: 'upstream candidate: configurable product deep-link protocol documentation' },
  { file: 'docs/enterprise-workbench-offline-install.md', oid: '6398c7ad1b65465b4817a26985b52da765b2b7ad', reason: 'enterprise workbench install guide' },
  { file: 'packages/dsh-desktop-workbenches/client.js', oid: 'c3c247e4e3e5c6612cb21138d07e7c29a13bb300', reason: 'downstream workbench UI integration; F009 "make my workbench" opens a conversation with the cloud workbench guide' },
  // Keep the V1.7.0 pairing window. Take only the isolation hang timeout from #1043 and Windows metadata cleanup from #1050.
  { file: 'test/host/plugin-isolation-product.test.ts', oid: 'cf33ca451409e08dae5a76d388958b9b72d9a133', reason: 'BISHENG keeps the current pairing page and only takes the hang-only 1500ms isolation startup budget' },
  { file: 'scripts/release/clean-windows-metadata.mjs', oid: '8fe179eaf7098256684793c8533ba9847322e589', reason: 'BISHENG takes Windows signing metadata cleanup without advancing past skipped #1043/#1047' },
  { file: 'scripts/release/clean-windows-metadata.d.mts', oid: '4a81472f6e51d5cc8a77539057650e0bd213ff94', reason: 'BISHENG takes Windows signing metadata cleanup without advancing past skipped #1043/#1047' },
  { file: 'test/release-clean-windows-metadata.test.ts', oid: '7617987b35eb3972217c60f6b201f52bcf4e8c7c', reason: 'BISHENG takes Windows signing metadata cleanup without advancing past skipped #1043/#1047' },
  { file: 'src/main/shell/app.ts', oid: 'ed39ba8aa5d31cc8c0eccf2e7fc5b1c11ce43af3', reason: 'BiSheng login before import, update failure acknowledgement on app load and Host recovery' },
  { file: 'src/main/shell/backend/backend-controller.ts', oid: '57aafdca4f7dc7c911945386a480a751f8ec0517', reason: 'BiSheng startup can cancel Host preparation' },
  { file: 'src/main/shell/deep-links.ts', oid: '773bac89cc2bb952c2c7098fb2d5ec77eca3d12b', reason: 'enterprise deep-link routing' },
  { file: 'src/main/shell/product-entry.ts', oid: '395f861c22f77995908498b53acff58945a00a90', reason: 'BiSheng product still starts in Safe Mode' },
  { file: 'src/main/shell/product-identity.ts', oid: 'cb05239f6d749634d4be2fb74e2a99debdc0cc45', reason: 'upstream candidate: configurable product deep-link protocol scheme' },
  { file: 'src/main/shell/product-runtime.ts', oid: '83629540d7f6d869d12ec24a7c358d84428f6bae', reason: 'BiSheng login gate waits before Host launch' },
  { file: 'test/linux-packaging.test.ts', oid: 'e1dd535053182f68c9fb16b3e689b5ec5ac104cc', reason: 'BISHENG Linux packaging coverage' },
  { file: 'test/packaged-layout.test.mjs', oid: 'a600a0d3a071fcc42cd2c7d0398c248c0e19cc34', reason: 'BISHENG package layout coverage' },
  { file: 'test/profile/legacy-model-list.test.ts', oid: '1dd7ad03ad1c413b676f6bebde38adb01d808c70', reason: 'BiSheng startup still restores models after profile copy' },
  { file: 'test/release-ci-scheduling.test.mjs', oid: '825c126d7f644d226bf1ca976a1fe49bcc86db57', reason: 'BISHENG release names, enterprise delivery order and no pull-request release trigger' },
  { file: 'test/shell/deep-links.test.ts', oid: '804387cceb609ee3d3f5cbdf6afcf5a87e5275ec', reason: 'enterprise deep-link regression coverage' },
  { file: 'test/shell/product-access-startup.test.ts', oid: 'b5e5cc320ca93281639574ff0ced24ebb6ae65fa', reason: 'BiSheng login waits before import and Host launch' },
  { file: 'test/shell/product-entry.test.ts', oid: '5f3fcfc053f7ef4c1fe086c726cb83ef40f6559c', reason: 'BiSheng product still starts in Safe Mode' },
  { file: 'test/shell/product-identity.test.ts', oid: '0638a19805e219cbe07d406fe4120ee770c8323a', reason: 'upstream candidate: product protocol scheme regression coverage' },
  { file: 'test/shell/product-runtime-backend.test.ts', oid: '7ecb4adc8733734dce41ee3dfd31d664d4de5456', reason: 'BiSheng startup can cancel Host preparation' },
  { file: 'test/shell/product-runtime.test.ts', oid: 'f2fb2c431b606d9dee07625e7e152b93af9f3940', reason: 'BiSheng login gate waits before Host launch' },
  { file: 'test/shell/quit-integration.test.ts', oid: '45ed19df0eb70ca996bdb4c8d67be9fb137350b5', reason: 'BiSheng startup quit separation, Host recovery and failure dialog readiness' },
  { file: 'test/shell/rc4-product-boundaries.test.ts', oid: '41538ccd670c5bae7956e5b3b41e1ef7c50d55b1', reason: 'BISHENG application update feed regression coverage' },
  { file: 'test/shell/renderer-boot-failure.test.ts', oid: '85d9f28ae6254ea51ca9fc504586f1ded85fc155', reason: 'BiSheng quit does not report a startup failure' },
  { file: 'test/shell/startup-quit-continuation.test.ts', oid: 'c7f767b1479f2f96c00c83cad34c6ac040c1b5cc', reason: 'BiSheng startup quit waits for the active write and skips the pending enterprise update check' },
  { file: 'test/shell/web-import-offer.test.ts', oid: '94abef0bdf44bc3c3d109edda3473862f7cd5cfe', reason: 'BiSheng import still happens after login and before profile copy' },
  { file: 'test/workbench-client.test.mjs', oid: '9e75effed51a82d7746249bbfbdf676ebea58fd3', reason: 'downstream workbench regression coverage, incl. the F009 make-my-workbench entry' }
]

export const PUBLIC_OVERRIDE_BY_FILE = new Map(PUBLIC_OVERRIDES.map(entry => [entry.file, entry]))
