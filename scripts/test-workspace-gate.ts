import { workspaceMatches } from '../src/index.ts'

let failed = 0
function check(name: string, ok: boolean): void {
  console.log(`${ok ? '✅' : '❌'} ${name}`)
  if (!ok) failed += 1
}

const canonical = '/tmp/workspace-a'
const oldRegistry = { list: () => [{ path: canonical }] }
check('兼容 DSH 0.2：workspace.path 命中', workspaceMatches(oldRegistry, oldRegistry.list()[0], canonical))
check('DSH 0.2：不同路径不命中', !workspaceMatches(oldRegistry, oldRegistry.list()[0], '/tmp/workspace-b'))

const envId = 'env-1'
const newWorkspace = { id: 'ws-1', defaultEnvironmentId: envId, title: 'A' }
const newRegistry = {
  list: () => [newWorkspace],
  environments: { get: (id: string) => (id === envId ? { id, resources: [{ kind: 'directory', path: canonical }] } : undefined) },
}
check('DSH 0.4：defaultEnvironmentId → environments.resources[].path 命中', workspaceMatches(newRegistry, newWorkspace, canonical))
check('DSH 0.4：不同路径不命中', !workspaceMatches(newRegistry, newWorkspace, '/tmp/workspace-b'))
check('DSH 0.4：环境不存在时安全拒绝', !workspaceMatches(newRegistry, { defaultEnvironmentId: 'missing' }, canonical))
check('DSH 0.4：get 抛错时安全拒绝', !workspaceMatches({ environments: { get: () => { throw new Error('boom') } } }, newWorkspace, canonical))
check('空对象 / 畸形注册表安全拒绝', !workspaceMatches(null, null, canonical) && !workspaceMatches({}, {}, canonical) && !workspaceMatches(undefined, newWorkspace, canonical))

if (failed) {
  console.error(`❌ workspace gate: ${failed} 项失败`)
  process.exit(1)
}
console.log('✅ workspace gate 全部通过')
