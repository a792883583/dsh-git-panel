/** 只读 AI 工具：注册、路径门禁、状态统计、diff 截断、异常路径。 */
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { GitService, type GitRunner } from '../src/host/git-service.ts'
import { registerGitPanelTools, gitStatusSnapshot, gitFileDiff, gitRecentLog, parsePorcelain, safeRelativeFile, GIT_TOOL_GUIDANCE } from '../src/host/ai-tools.ts'

let failed = 0
function check(name: string, ok: boolean, extra = ''): void { console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`); if (!ok) failed += 1 }
async function rejects(fn: () => Promise<unknown>): Promise<string | null> { try { await fn(); return null } catch (error) { return error instanceof Error ? error.message : String(error) } }

const root = realpathSync(mkdtempSync(join(tmpdir(), 'gitpanel-ai-')))
const repo = join(root, 'repo')
const scratch = join(root, 'not-a-repo')
const logRepo = join(root, 'log-repo')
const emptyRepo = join(root, 'empty-repo')
mkdirSync(repo); mkdirSync(scratch); mkdirSync(logRepo); mkdirSync(emptyRepo)
const git = (args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
git(['init', '-b', 'main']); git(['config', 'user.email', 'test@example.com']); git(['config', 'user.name', 'Test User'])
writeFileSync(join(repo, 'a.txt'), 'alpha\nbeta\n')
writeFileSync(join(repo, 'big.txt'), 'small\n')
git(['add', '-A']); git(['commit', '-m', 'initial commit'])
writeFileSync(join(repo, 'a.txt'), 'alpha\nBETA\n')
writeFileSync(join(repo, 'c.txt'), 'staged file\n')
writeFileSync(join(repo, 'new.txt'), 'untracked\n')
writeFileSync(join(repo, 'big.txt'), 'x'.repeat(3000) + '\n')
git(['add', 'c.txt'])

const logGit = (args: string[]) => execFileSync('git', args, { cwd: logRepo, encoding: 'utf8' })
logGit(['init', '-b', 'main']); logGit(['config', 'user.email', 'test@example.com']); logGit(['config', 'user.name', 'Test User'])
mkdirSync(join(logRepo, 'src'))
writeFileSync(join(logRepo, 'src', 'app.ts'), 'v1\n'); writeFileSync(join(logRepo, 'README.md'), 'r1\n')
mkdirSync(join(logRepo, 'many'))
for (let i = 0; i < 101; i += 1) writeFileSync(join(logRepo, 'many', `f-${String(i).padStart(3, '0')}.txt`), 'x\n')
logGit(['add', '-A']); logGit(['commit', '--date=2026-12-01T10:00:00+08:00', '-m', 'feat: initial app'])
writeFileSync(join(logRepo, 'src', 'app.ts'), 'v2\n'); logGit(['add', '-A']); logGit(['commit', '--date=2026-12-02T11:30:00+08:00', '-m', 'fix: app behavior'])
writeFileSync(join(logRepo, 'README.md'), 'r2\n'); logGit(['add', '-A']); logGit(['commit', '--date=2026-12-03T09:15:00+08:00', '-m', 'docs: update readme'])
execFileSync('git', ['init', '-b', 'main'], { cwd: emptyRepo, encoding: 'utf8' })

console.log('纯函数：状态解析与路径校验')
const parsed = parsePorcelain(' M a.txt\nA  c.txt\n?? new.txt\nUU conflict.ts\nR  old.txt -> new-name.txt\n')
check('解析 5 条 porcelain 行并保留 code', parsed.length === 5 && parsed[0].code === ' M' && parsed[0].unstaged && !parsed[0].staged, JSON.stringify(parsed[0]))
check('已暂存 / 未暂存 / 未跟踪 / 冲突标记正确', parsed[1].staged && parsed[2].untracked && !parsed[2].staged && parsed[3].conflicted && parsed[4].staged)
check('短行 / 空行被忽略', parsePorcelain('\n M\n M a.txt\n').length === 1)
check('safeRelativeFile 接受工作区相对路径', safeRelativeFile('src/a.ts') && safeRelativeFile('./a.txt') && safeRelativeFile('docs/中文.md'))
check('safeRelativeFile 拒绝绝对路径、..、空值与 NUL', !safeRelativeFile('/etc/passwd') && !safeRelativeFile('C:\\x\\y') && !safeRelativeFile('../x') && !safeRelativeFile('a/../../x') && !safeRelativeFile('  ') && !safeRelativeFile('a\u0000b'))

const runner: GitRunner = {
  run(argv, cwd) {
    return new Promise((resolve) => {
      try {
        const stdout = execFileSync('git', argv, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
        resolve({ exitCode: 0, stdout, stderr: '' })
      } catch (error) {
        const e = error as { status?: number; stdout?: string; stderr?: string }
        resolve({ exitCode: e.status ?? 1, stdout: String(e.stdout ?? ''), stderr: String(e.stderr ?? '') })
      }
    })
  },
}
const service = new GitService(runner, async (path) => (path === repo || path === scratch || path === logRepo || path === emptyRepo) ? ({ ok: true, canonical: path }) : ({ ok: false, error: { code: 'workspace-unknown', message: 'path is not a registered workspace' } }))

async function main(): Promise<void> {
console.log('注册与 guidance')
const defs = new Map<string, { execute: (args: Record<string, unknown>) => Promise<unknown>; output: { render: (a: Record<string, unknown>, v: unknown) => Array<{ text: string }> }; parameters: Record<string, unknown> }>()
let guidance: { name: string; order: number; text: string } | null = null
let guidanceDisposed = false
const ctx = { get(name: string) { if (name === 'tools') return { register(def: unknown) { const item = def as { name: string; execute: (args: Record<string, unknown>) => Promise<unknown>; output: { render: (a: Record<string, unknown>, v: unknown) => Array<{ text: string }> }; parameters: Record<string, unknown> }; defs.set(item.name, item); return () => { defs.delete(item.name) } } }; if (name === 'systemPrompt') return { getSectionOrder: () => 2500, section(definition: { name: string; order: number; text: string }) { guidance = definition; return () => { guidanceDisposed = true } } }; return undefined } }
const dispose = registerGitPanelTools(ctx as never, service)
check('注册 git_panel_status / diff / log', defs.size === 3 && defs.has('git_panel_status') && defs.has('git_panel_diff') && defs.has('git_panel_log'), [...defs.keys()].join(','))
check('注册 systemPrompt guidance（名称/顺序/只读提示）', guidance !== null && guidance.name === 'tool:git-panel' && guidance.order === 2500 && GIT_TOOL_GUIDANCE.includes('只读') && GIT_TOOL_GUIDANCE.includes('绝不 stage'))
check('schema 要求 path 必填', (() => { const p = defs.get('git_panel_status')?.parameters as { required?: string[] }; return p.required?.includes('path') === true })())
check('无 tools 服务时安全跳过', (() => { const d = registerGitPanelTools({ get: () => undefined } as never, service); return typeof d === 'function' })())

console.log('git_panel_status')
const status = await defs.get('git_panel_status')!.execute({ path: repo }) as Record<string, any>
check('返回仓库名与当前分支', status.repo === basename(repo) && status.branch === 'main' && status.detached === false, JSON.stringify({ repo: status.repo, branch: status.branch }))
check('统计 staged=1 unstaged=2 untracked=1 conflicts=0，共 4 个文件', status.counts.staged === 1 && status.counts.unstaged === 2 && status.counts.untracked === 1 && status.counts.conflicted === 0 && status.totalFiles === 4, JSON.stringify(status.counts))
check('文件清单含正确 code 与标志', status.files.some((f: any) => f.path === 'a.txt' && f.unstaged && f.code === ' M') && status.files.some((f: any) => f.path === 'new.txt' && f.untracked) && status.files.some((f: any) => f.path === 'c.txt' && f.staged))
check('没有上游时 ahead/behind 为 null，且 clean=false', status.ahead === null && status.behind === null && status.clean === false)
check('output.render 输出可解析 JSON 并包含 branch', (() => { const content = defs.get('git_panel_status')!.output.render({}, status); return content[0]?.type === 'text' && JSON.parse(content[0].text).branch === 'main' })())
check('未注册工作区路径被拒绝', ((await rejects(() => gitStatusSnapshot(service, '/tmp/not-a-registered-workspace'))) ?? '').includes('registered workspace'))
check('缺失 path 拒绝', ((await rejects(() => defs.get('git_panel_status')!.execute({}))) ?? '').includes('path must be'))
check('非 git 目录返回明确错误', ((await rejects(() => gitStatusSnapshot(service, scratch))) ?? '').length > 0)

console.log('git_panel_diff')
const diff = await defs.get('git_panel_diff')!.execute({ path: repo, file: 'a.txt' }) as Record<string, any>
check('已跟踪修改返回 diff（含 -beta / +BETA）', diff.diff.includes('-beta') && diff.diff.includes('+BETA') && diff.truncated === false && diff.file === 'a.txt')
const big = await defs.get('git_panel_diff')!.execute({ path: repo, file: 'big.txt', maxChars: 100 }) as Record<string, any>
check('maxChars 下限钳制为 500 并截断', big.truncated === true && big.diff.length === 500 && big.totalChars > 500, JSON.stringify({ returned: big.diff.length, total: big.totalChars }))
const untracked = await defs.get('git_panel_diff')!.execute({ path: repo, file: 'new.txt' }) as Record<string, any>
check('未跟踪文件返回空 diff + 提示 note', untracked.diff === '' && String(untracked.note).includes('Untracked'))
const aStaged = await defs.get('git_panel_diff')!.execute({ path: repo, file: 'a.txt', scope: 'staged' }) as Record<string, any>
check('scope=staged：未暂存修改不出现在 staged diff 且提示明确', aStaged.diff === '' && aStaged.scope === 'staged' && String(aStaged.note).includes('No staged changes'))
const aUnstaged = await defs.get('git_panel_diff')!.execute({ path: repo, file: 'a.txt', scope: 'unstaged' }) as Record<string, any>
check('scope=unstaged：返回工作区相对暂存区的 diff', aUnstaged.diff.includes('-beta') && aUnstaged.diff.includes('+BETA') && aUnstaged.scope === 'unstaged')
const cStaged = await defs.get('git_panel_diff')!.execute({ path: repo, file: 'c.txt', scope: 'staged' }) as Record<string, any>
check('scope=staged：新暂存文件返回完整 diff', cStaged.diff.includes('+staged file') && cStaged.scope === 'staged')
const cUnstaged = await defs.get('git_panel_diff')!.execute({ path: repo, file: 'c.txt', scope: 'unstaged' }) as Record<string, any>
check('scope=unstaged：仅暂存文件返回空并说明没有未暂存改动', cUnstaged.diff === '' && String(cUnstaged.note).includes('No unstaged changes'))
check('非法 scope 被明确拒绝', ((await rejects(() => gitFileDiff(service, repo, 'a.txt', 12000, 'bogus'))) ?? '').includes('scope must be one of'))
check('diff 工具拒绝 ../ 路径', ((await rejects(() => gitFileDiff(service, repo, '../outside.txt', 12000))) ?? '').includes('workspace-relative'))
check('diff 工具拒绝绝对路径', ((await rejects(() => gitFileDiff(service, repo, '/etc/passwd', 12000))) ?? '').includes('workspace-relative'))
check('diff 工具拒绝未注册工作区', ((await rejects(() => gitFileDiff(service, '/tmp/no-such-ws', 'a.txt', 12000))) ?? '').includes('registered workspace'))
check('diff 缺失 file 拒绝', ((await rejects(() => gitFileDiff(service, repo, '', 12000))) ?? '').includes('file must be'))

console.log('git_panel_log')
const log = await defs.get('git_panel_log')!.execute({ path: logRepo }) as Record<string, any>
check('默认倒序返回 3 条提交且字段完整、不附 files', log.repo === basename(logRepo) && log.branch === 'main' && log.limit === 10 && log.includeFiles === false && log.returned === 3 && log.truncated === false && log.commits.length === 3 && log.commits[0].subject === 'docs: update readme' && log.commits[2].subject === 'feat: initial app' && log.commits[0].hash.length === 40 && log.commits[0].shortHash.length >= 7 && log.commits[0].author === 'Test User' && log.commits[0].email === 'test@example.com' && log.commits[0].date === '2026-12-03T09:15:00+08:00' && log.commits[0].files === undefined, JSON.stringify(log.commits[0]))
const fileLog = await defs.get('git_panel_log')!.execute({ path: logRepo, file: 'src/app.ts' }) as Record<string, any>
check('file 仅返回该文件历史 2 条', fileLog.file === 'src/app.ts' && fileLog.commits.length === 2 && fileLog.commits.map((c: any) => c.subject).join('|') === 'fix: app behavior|feat: initial app')
const oneLog = await defs.get('git_panel_log')!.execute({ path: logRepo, limit: 1 }) as Record<string, any>
check('limit=1 截断并标 truncated', oneLog.limit === 1 && oneLog.commits.length === 1 && oneLog.returned === 1 && oneLog.truncated === true && oneLog.commits[0].subject === 'docs: update readme')
check('limit 下限 0 → 1、上限 999 → 30、非法回默认', (await gitRecentLog(service, logRepo, 0)).limit === 1 && (await gitRecentLog(service, logRepo, 999)).limit === 30 && (await gitRecentLog(service, logRepo, Number.NaN)).limit === 10)
check('无历史文件返回空列表并提示 file', await (async () => { const r = await gitRecentLog(service, logRepo, 10, 'src/new.ts'); return Array.isArray(r.commits) && r.commits.length === 0 && r.truncated === false && r.file === 'src/new.ts' && String(r.note).includes('No commits found for this file') })())
const emptyLog = await defs.get('git_panel_log')!.execute({ path: emptyRepo }) as Record<string, any>
check('空仓库返回空列表并提示 No commits yet', emptyLog.commits.length === 0 && emptyLog.returned === 0 && emptyLog.truncated === false && emptyLog.note === 'No commits yet.')
check('log 拒绝 ../、绝对 file', ((await rejects(() => gitRecentLog(service, logRepo, 10, '../outside.txt'))) ?? '').includes('workspace-relative') && ((await rejects(() => gitRecentLog(service, logRepo, 10, '/etc/passwd'))) ?? '').includes('workspace-relative'))
check('log 拒绝未注册工作区、缺失 path、空 file', ((await rejects(() => gitRecentLog(service, '/tmp/no-such-ws-daily', 10))) ?? '').includes('registered workspace') && ((await rejects(() => defs.get('git_panel_log')!.execute({}))) ?? '').includes('path must be') && ((await rejects(() => gitRecentLog(service, logRepo, 10, '  '))) ?? '').includes('file must be'))
check('log output.render 可解析 JSON', (() => { const c = defs.get('git_panel_log')!.output.render({}, log); return c[0]?.type === 'text' && JSON.parse(c[0].text).commits.length === 3 })())
check('schema 暴露可选 includeFiles boolean', (() => { const props = (defs.get('git_panel_log')!.parameters as { properties?: Record<string, { type?: string }> }).properties; return props?.includeFiles?.type === 'boolean' })())
const logWithFiles = await defs.get('git_panel_log')!.execute({ path: logRepo, includeFiles: true }) as Record<string, any>
check('includeFiles=true 每条提交附正确变更文件', logWithFiles.includeFiles === true && JSON.stringify(logWithFiles.commits[0].files) === '["README.md"]' && logWithFiles.commits[0].filesTruncated === false && JSON.stringify(logWithFiles.commits[1].files) === '["src/app.ts"]' && logWithFiles.commits[1].filesTruncated === false, JSON.stringify(logWithFiles.commits.slice(0, 2)))
const fileLogWithFiles = await gitRecentLog(service, logRepo, 10, 'src/app.ts', true) as Record<string, any>
check('file 过滤 + includeFiles 仅列该文件变更', fileLogWithFiles.commits.length === 2 && fileLogWithFiles.commits.every((c: any) => JSON.stringify(c.files) === '["src/app.ts"]'), JSON.stringify(fileLogWithFiles.commits))
check('单提交变更文件超过 100 时截断并标 filesTruncated', logWithFiles.commits[2].files.length === 100 && logWithFiles.commits[2].filesTruncated === true && logWithFiles.commits[2].files.includes('README.md') && logWithFiles.commits[2].files.includes('many/f-000.txt'), JSON.stringify({ n: logWithFiles.commits[2].files.length, flag: logWithFiles.commits[2].filesTruncated }))
check('includeFiles 非 boolean 被明确拒绝', ((await rejects(() => gitRecentLog(service, logRepo, 10, undefined, 'yes'))) ?? '').includes('includeFiles must be a boolean'))

dispose()
check('dispose 清理工具与 guidance', defs.size === 0 && guidanceDisposed === true)
rmSync(root, { recursive: true, force: true })
if (failed > 0) { console.error(`\n❌ test-ai-tools: ${failed} 项失败`); process.exit(1) }
console.log('\n✅ test-ai-tools 全部通过')
}
main().catch((error) => { console.error(error); process.exit(1) })
