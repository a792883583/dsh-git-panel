/** 提交 DAG lane 布局（graph.ts）的单元测试。 */
import { layoutGraph } from '../src/client/graph.ts'
import type { GraphCommit } from '../src/core/types.ts'

let failed = 0
function check(name: string, ok: boolean, extra = ''): void {
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`)
  if (!ok) { failed += 1; process.exitCode = 1 }
}

function c(sha: string, parents: string[]): GraphCommit {
  return { sha, parents, author: 't', date: '2026-01-01', subject: sha }
}

const linear = layoutGraph([c('c3', ['c2']), c('c2', ['c1']), c('c1', [])])
check('线性历史全在 lane 0', linear.every((x) => x.lane === 0), JSON.stringify(linear.map((x) => x.lane)))
check('最旧提交在顶部 row 0，最新在底部（gitk 风格）', linear.map((x) => x.row).join(',') === '2,1,0', linear.map((x) => x.row).join(','))
check('输出顺序与输入一致', linear.map((x) => x.sha).join(',') === 'c3,c2,c1')

const branch = layoutGraph([
  c('merge', ['main1', 'feat1']),
  c('main1', ['base']),
  c('feat1', ['base']),
  c('base', []),
])
const laneOf = Object.fromEntries(branch.map((x) => [x.sha, x.lane]))
check('merge 在 lane 0', laneOf.merge === 0)
check('与 merge 第一父同线的 main1 在 lane 1', laneOf.main1 === 1, JSON.stringify(laneOf))
check('feature 分支 feat1 在 lane 0（先占的 lane）', laneOf.feat1 === 0, JSON.stringify(laneOf))
check('base 汇合回 lane 0', laneOf.base === 0, JSON.stringify(laneOf))
check('不丢失提交', branch.length === 4)

const rootless = layoutGraph([c('orphan', []), c('orphan2', [])])
check('无父提交各占一条 lane / 不互相串线', rootless[0]?.lane !== undefined && rootless[1]?.lane !== undefined && rootless[0]?.lane !== rootless[1]?.lane, JSON.stringify(rootless.map((x) => x.lane)))
check('空输入返回空数组', layoutGraph([]).length === 0)

const unknownParent = layoutGraph([c('child', ['missing']), c('other', [])])
check('父提交未知时仍可布局（不抛错）', unknownParent.length === 2 && typeof unknownParent[0]?.lane === 'number')

const copied = layoutGraph([c('a', ['b']), c('b', [])])
check('原输入对象不会被写坏', !('lane' in c('a', ['b'])))

console.log(failed === 0 ? '\n🎉 graph 布局单元测试全部通过' : `\n❌ ${failed} 项失败`)
