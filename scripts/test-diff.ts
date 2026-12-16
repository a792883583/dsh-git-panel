/**
 * 行级 diff 算法与统计的单元测试：拆行、常见变更形态、编号连续性、超大文本退化路径。
 */
import { diffRows, diffStat, splitLines, type DiffRow } from '../src/client/diff.ts'

let failed = 0
function check(name: string, ok: boolean, extra = ''): void {
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`)
  if (!ok) { failed += 1; process.exitCode = 1 }
}

check('空文本拆成空数组', splitLines('').length === 0)
check('普通换行拆分', JSON.stringify(splitLines('a\nb')) === JSON.stringify(['a', 'b']))
check('CRLF / CR 统一处理', JSON.stringify(splitLines('a\r\nb\rc')) === JSON.stringify(['a', 'b', 'c']))
check('末尾换行产生一个空行', splitLines('a\n').length === 2 && splitLines('a\n')[1] === '')

check('两个空文本 → 无行', diffRows('', '').length === 0)

const same = diffRows('a\nb\nc', 'a\nb\nc')
check('相同文本全为 equal', same.length === 3 && same.every((row) => row.kind === 'equal'))
check('equal 行号自 1 起连续', same.every((row, i) => row.left?.num === i + 1 && row.right?.num === i + 1))

const changed = diffRows('a\nb\nc', 'a\nB\nc')
const mid = changed[1]
check('修改中间一行 → 1 行 change', changed.length === 3 && mid?.kind === 'change' && mid.left?.text === 'b' && mid.right?.text === 'B', JSON.stringify(mid))
check('change 左右行号同为 2', mid?.left?.num === 2 && mid?.right?.num === 2)
check('change 的统计：+1 -1', JSON.stringify(diffStat(changed)) === JSON.stringify({ added: 1, removed: 1 }))

const inserted = diffRows('a\nb', 'a\nx\nb')
check('插入一行 → 1 行 ins 且右侧行号 2', inserted.length === 3 && inserted[1]?.kind === 'ins' && inserted[1]?.left === undefined && inserted[1]?.right?.num === 2, JSON.stringify(inserted[1]))
check('插入只计 added=1', JSON.stringify(diffStat(inserted)) === JSON.stringify({ added: 1, removed: 0 }))

const deleted = diffRows('a\nb\nc', 'a\nc')
check('删除一行 → 1 行 del 且左侧行号 2', deleted.length === 3 && deleted[1]?.kind === 'del' && deleted[1]?.right === undefined && deleted[1]?.left?.num === 2, JSON.stringify(deleted[1]))
check('删除只计 removed=1', JSON.stringify(diffStat(deleted)) === JSON.stringify({ added: 0, removed: 1 }))

const fromEmpty = diffRows('', 'x\ny')
check('空 → 两行全为 ins 且编号 1,2', fromEmpty.length === 2 && fromEmpty.every((row) => row.kind === 'ins') && fromEmpty[0]?.right?.num === 1 && fromEmpty[1]?.right?.num === 2)
const toEmpty = diffRows('x\ny', '')
check('两行 → 空 全为 del 且编号 1,2', toEmpty.length === 2 && toEmpty.every((row) => row.kind === 'del') && toEmpty[0]?.left?.num === 1 && toEmpty[1]?.left?.num === 2)

const allChanged = diffRows('a\nb', 'x\ny')
check('整段替换 → 两行 change 并左右配对', allChanged.length === 2 && allChanged.every((row) => row.kind === 'change') && allChanged[1]?.left?.text === 'b' && allChanged[1]?.right?.text === 'y')

// 左栏/右栏行号各自必须递增 1，且不得出现跳号（渲染对齐依赖它）
function numberingOk(rows: DiffRow[]): boolean {
  let left = 0
  let right = 0
  for (const row of rows) {
    if (row.left !== undefined && row.left.num !== left + 1) return false
    if (row.right !== undefined && row.right.num !== right + 1) return false
    if (row.left !== undefined) left = row.left.num
    if (row.right !== undefined) right = row.right.num
  }
  return true
}
const sample = diffRows('l1\nl2\nl3\nl4', 'l1\nnew\nl2\nl4\nadded')
check('任一样本左右编号严格连续', numberingOk(sample))
check('统计等于各行增删计数之和', (() => {
  const stat = diffStat(sample)
  const manual = sample.reduce((acc, row) => ({ added: acc.added + (row.kind !== 'equal' && row.right !== undefined ? 1 : 0), removed: acc.removed + (row.kind !== 'equal' && row.left !== undefined ? 1 : 0) }), { added: 0, removed: 0 })
  return stat.added === manual.added && stat.removed === manual.removed
})())

// 超过 LCS_CELL_CAP(4,000,000) 的退化路径：2100×2100 全异行
const bigBefore = Array.from({ length: 2100 }, (_, i) => `before-${i}`).join('\n')
const bigAfter = Array.from({ length: 2100 }, (_, i) => `after-${i}`).join('\n')
const started = Date.now()
const big = diffRows(bigBefore, bigAfter)
check('超大中段退化仍输出完整对照行', big.length === 2100 && big.every((row) => row.kind === 'change'), `rows=${big.length}`)
check('超大路径不超时（<3s）', Date.now() - started < 3000, `${Date.now() - started}ms`)
check('超大路径增删统计同为 2100', diffStat(big).added === 2100 && diffStat(big).removed === 2100)

console.log(failed === 0 ? '\n🎉 diff 单元测试全部通过' : `\n❌ ${failed} 项失败`)
