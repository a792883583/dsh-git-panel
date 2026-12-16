/**
 * GitStatusCache 单元测试：状态字母映射、TTL、并发去重、通知与错误容错。
 * 用 GitPanelApi 实例的 fileStatus 替换为内存假实现，不发网络。
 */
import { GitStatusCache, statusLetter } from '../src/client/git-status.ts'
import { GitPanelApi, type Envelope } from '../src/client/api.ts'
import type { FileStatusView } from '../src/core/types.ts'

let failed = 0
function check(name: string, ok: boolean, extra = ''): void {
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`)
  if (!ok) { failed += 1; process.exitCode = 1 }
}

const letterCases: Array<[string, string]> = [
  ['??', 'U'], ['!!', 'U'], [' M', 'M'], ['M ', 'M'], ['MM', 'M'],
  ['A ', 'A'], ['AM', 'A'], [' D', 'D'], ['D ', 'D'], ['R ', 'R'], ['UU', 'C'], ['AA', 'C'], ['DD', 'C'],
]
for (const [code, want] of letterCases) check(`statusLetter(${JSON.stringify(code)}) = ${want}`, statusLetter(code) === want, statusLetter(code))

function view(entries: Array<{ path: string; code: string }>): FileStatusView {
  return { workspace: '/w', toplevel: '/w', entries }
}

async function main(): Promise<void> {
  const api = new GitPanelApi()
  let calls = 0
  let reply: Envelope<FileStatusView> = { ok: true, value: view([{ path: 'a.ts', code: ' M' }, { path: 'b.ts', code: 'A ' }]) }
  api.fileStatus = async (_path: string) => { calls += 1; return reply }

  const cache = new GitStatusCache(api)
  check('未拉取时 letterOf 为 undefined', cache.letterOf('/w', 'a.ts') === undefined)
  check('未拉取时 isChanged 保守为 false', cache.isChanged('/w', 'a.ts') === false)
  check('未拉取时 viewOf 为 undefined', cache.viewOf('/w') === undefined)

  await cache.ensure('/w')
  check('ensure 只发 1 次请求', calls === 1, String(calls))
  check('拉取后 a.ts = M / b.ts = A', cache.letterOf('/w', 'a.ts') === 'M' && cache.letterOf('/w', 'b.ts') === 'A')
  check('viewOf 返回最近快照', cache.viewOf('/w')?.entries.length === 2)
  check('roots() 包含已拉取根', cache.roots().includes('/w'))
  check('未知路径返回 undefined', cache.letterOf('/w', 'nope.ts') === undefined)

  await cache.ensure('/w')
  check('TTL 内重复 ensure 不再请求', calls === 1, String(calls))
  await cache.ensure('/w', true)
  check('fresh=true 强制重新请求', calls === 2, String(calls))

  let notified = 0
  const unsub = cache.subscribe(() => { notified += 1 })
  const versionBefore = cache.version
  await cache.ensure('/w', true)
  check('内容未变：不通知、version 不增', notified === 0 && cache.version === versionBefore, `${notified}/${cache.version}`)

  reply = { ok: true, value: view([{ path: 'a.ts', code: 'M ' }, { path: 'b.ts', code: 'A ' }]) }
  await cache.ensure('/w', true)
  check('内容变化：通知 1 次且 version 递增', notified === 1 && cache.version === versionBefore + 1, `${notified}/${cache.version}`)
  check('变化后可读到新状态', cache.letterOf('/w', 'a.ts') === 'M')

  reply = { ok: false, error: { code: 'status-failed', message: 'boom' } }
  await cache.ensure('/w', true)
  check('失败 envelope：不抛错且保留旧快照', cache.viewOf('/w')?.entries.length === 2)
  check('失败不触发通知', notified === 1)

  api.fileStatus = async () => { throw new Error('network down') }
  let threw = false
  try { await cache.ensure('/w', true) } catch { threw = true }
  check('请求 reject 时 ensure 吞掉异常', !threw)

  let slow = 0
  let resolveSlow: ((v: Envelope<FileStatusView>) => void) | undefined
  api.fileStatus = () => { slow += 1; return new Promise<Envelope<FileStatusView>>((resolve) => { resolveSlow = resolve }) }
  const p1 = cache.ensure('/w', true)
  const p2 = cache.ensure('/w', true)
  resolveSlow?.({ ok: true, value: view([]) })
  await Promise.all([p1, p2])
  check('in-flight 去重：两次 ensure 只发 1 个请求', slow === 1, String(slow))

  const before = calls
  await cache.ensure('')
  check('空根路径直接跳过', calls === before)

  unsub()
  reply = { ok: true, value: view([{ path: 'z.ts', code: '??' }]) }
  await cache.ensure('/w', true)
  check('退订后不再收到通知', notified === 1, String(notified))

  console.log(failed === 0 ? '\n🎉 GitStatusCache 单元测试全部通过' : `\n❌ ${failed} 项失败`)
  if (failed > 0) process.exit(1)
}

main().catch((error) => { console.error('测试失败:', error); process.exit(1) })
