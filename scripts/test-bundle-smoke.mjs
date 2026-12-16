/** 构建产物冒烟：package exports 指向的文件存在、host/client 两个 bundle 能被加载。 */
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
let failed = 0
function check(name, ok, extra = '') {
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`)
  if (!ok) { failed += 1; process.exitCode = 1 }
}
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

for (const [key, target] of Object.entries(pkg.exports ?? {})) {
  // exports 的 types 指向 lib/types/**，构建可能没开 d.ts（本项目没有声明产物），只检查 default。
  const def = typeof target === 'string' ? target : target?.default
  if (def) check(`exports ${key} → ${def} 存在`, existsSync(join(root, def)))
}
for (const file of ['cordis.patch.yml', 'README.md', 'README.en.md', 'README.es.md', 'CHANGELOG.md']) {
  check(`发布文件 ${file} 存在`, existsSync(join(root, file)))
}

const host = await import('../lib/index.js')
check('host bundle 导出 apply 函数', typeof host.apply === 'function')
check('host bundle inject 是字符串数组', Array.isArray(host.inject) && host.inject.every((x) => typeof x === 'string'))
check('host bundle default 导出', host.default !== undefined)

let captured
globalThis.window = { __ModuleLoader__: { load(def) { captured = def } } }
await import('../lib/client.js')
check('client bundle 通过 __ModuleLoader__.load 注册', captured !== undefined)
check('client module id 正确', captured?.id === pkg.name, String(captured?.id))
check('client factory 是函数', typeof captured?.factory === 'function')

if (failed > 0) { console.error(`${failed} check(s) failed`); process.exit(1) }
console.log('\n🎉 bundle 冒烟测试全部通过')
