/** 只读 AI 工具：注册、路径门禁、状态统计、diff 截断、异常路径。 */
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { GitService, type GitRunner } from '../src/host/git-service.ts'
import { registerGitPanelTools, gitStatusSnapshot, gitFileDiff, parsePorcelain, safeRelativeFile, GIT_TOOL_GUIDANCE } from '../src/host/ai-tools.ts'

let failed = 0
function check(name: string, ok: boolean, extra = ''): void { console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`); if (!ok) failed += 1 }
async function rejects(fn: () => Promise<unknown>): Promise<string | null> { try { await fn(); return null } catch (error) { return error instanceof Error ? error.message : String(error) } }

const root = realpathSync(mkdtempSync(join(tmpdir(), 'gitpanel-ai-')))
const repo = join(root, 'repo')
const scratch = join(root, 'not-a-repo')
mkdirSync(repo); mkdirSync(scratch)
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
const service = new GitService(runner, async (path) => (path === repo || path === scratch) ? ({ ok: true, canonical: path }) : ({ ok: false, error: { code: 'workspace-unknown', message: 'path is not a registered workspace' } }))

async function main(): Promise<void> {
console.log('注册与 guidance')
const defs = new Map<string, { execute: (args: Record<string, unknown>) => Promise<unknown>; output: { render: (a: Record<string, unknown>, v: unknown) => Array<{ text: string }> }; parameters: Record<string, unknown> }>()
let guidance: { name: string; order: number; text: string } | null = null
let guidanceDisposed = false
const ctx = { get(name: string) { if (name === 'tools') return { register(def: unknown) { const item = def as { name: string; execute: (args: Record<string, unknown>) => Promise<unknown>; output: { render: (a: Record<string, unknown>, v: unknown) => Array<{ text: string }> }; parameters: Record<string, unknown> }; defs.set(item.name, item); return () => { defs.delete(item.name) } } }; if (name === 'systemPrompt') return { getSectionOrder: () => 2500, section(definition: { name: string; order: number; text: string }) { guidance = definition; return () => { guidanceDisposed = true } } }; return undefined } }
const dispose = registerGitPanelTools(ctx as never, service)
check('注册 git_panel_status 与 git_panel_diff', defs.size === 2 && defs.has('git_panel_status') && defs.has('git_panel_diff'), [...defs.keys()].join(','))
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

dispose()
check('dispose 清理工具与 guidance', defs.size === 0 && guidanceDisposed === true)
rmSync(root, { recursive: true, force: true })
if (failed > 0) { console.error(`\n❌ test-ai-tools: ${failed} 项失败`); process.exit(1) }
console.log('\n✅ test-ai-tools 全部通过')
}
main().catch((error) => { console.error(error); process.exit(1) })
