/** 三语词典一致性、占位符与语言切换的单元测试。 */
import { DICTS, initI18n, t, tError } from '../src/client/i18n.ts'

let failed = 0
function check(name: string, ok: boolean, extra = ''): void {
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`)
  if (!ok) { failed += 1; process.exitCode = 1 }
}

const zhKeys = Object.keys(DICTS.zh)
const enKeys = Object.keys(DICTS.en)
const esKeys = Object.keys(DICTS.es)
check('三种语言 key 数量一致', zhKeys.length === enKeys.length && zhKeys.length === esKeys.length, `${zhKeys.length}/${enKeys.length}/${esKeys.length}`)
check('en 无缺漏/多余 key', enKeys.every((k) => k in DICTS.zh) && zhKeys.every((k) => k in DICTS.en))
check('es 无缺漏/多余 key', esKeys.every((k) => k in DICTS.zh) && zhKeys.every((k) => k in DICTS.es))

const placeholders = (s: string): string => (s.match(/\{\w+\}/g) ?? []).sort().join(',')
const mismatch = zhKeys.filter((k) => placeholders(DICTS.zh[k] ?? '') !== placeholders(DICTS.en[k] ?? '') || placeholders(DICTS.zh[k] ?? '') !== placeholders(DICTS.es[k] ?? ''))
check('所有 key 的占位符三种语言一致', mismatch.length === 0, mismatch.slice(0, 5).join(','))
const emptyTranslations = zhKeys.filter((k) => (DICTS.zh[k] ?? '').trim() === '' || (DICTS.en[k] ?? '').trim() === '' || (DICTS.es[k] ?? '').trim() === '')
check('无空译文', emptyTranslations.length === 0, emptyTranslations.slice(0, 5).join(','))

Object.defineProperty(globalThis, 'navigator', { value: { language: 'en-US' }, configurable: true })

let active = 'zh'
const listeners = new Set<() => void>()
initI18n({ getLocale: () => ({ active }), subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) } })

check('中文环境 t() 取中文', t('guide.gitDescription') === DICTS.zh['guide.gitDescription'], t('guide.gitDescription'))
check('带占位符的 t() 替换参数', t('diff.linesAdded', { count: '3' }).includes('3'), t('diff.linesAdded', { count: '3' }))
check('未知 key 原样返回', t('no.such.key') === 'no.such.key')
check('缺参数时占位符原样保留', t('diff.linesAdded', {}) === '{count} 行新增', t('diff.linesAdded', {}))
check('tError 中文码', tError('invalid-file', 'x') === '非法文件路径', tError('invalid-file', 'x'))
check('tError 未收录码回退原文', tError('weird-code', 'raw message') === 'raw message')

active = 'en'
for (const fn of listeners) fn()
check('切到英文后 t() 变为英文', t('guide.gitDescription') === DICTS.en['guide.gitDescription'], t('guide.gitDescription'))
check('切到英文后 tError 变英文', tError('invalid-file', 'x') === 'Invalid file path', tError('invalid-file', 'x'))

active = 'zh'
for (const fn of listeners) fn()
check('切回中文生效', t('guide.gitDescription') === DICTS.zh['guide.gitDescription'])
active = 'en'
for (const fn of listeners) fn()

console.log(failed === 0 ? '\n🎉 i18n 单元测试全部通过' : `\n❌ ${failed} 项失败`)
