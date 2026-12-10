import { writeFileSync } from 'node:fs'

writeFileSync(process.env.FIXTURE_REPORT, JSON.stringify({
  home: process.env.DSH_HOME, profile: process.env.DSH_DESKTOP_PROFILE,
  productName: process.env.DSH_DESKTOP_PRODUCT_NAME
}))
// The parent delivers the session credential only after `starting`, and rejects
// a ready event that arrives before that handoff.
process.send?.({ type: 'starting', runId: '00000000-0000-4000-8000-000000000001' })
process.on('message', message => {
  if (message?.type === 'desktop-auth') {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(message.secret)) process.exit(2)
    process.send?.({ type: 'ready', url: 'http://127.0.0.1:9/', injections: [] })
  }
  if (message?.type === 'shutdown') {
    process.send?.({ type: 'shutdown-complete' }, () => process.exit(0))
  }
})
