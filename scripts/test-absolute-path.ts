/**
 * 文档预览绝对路径自检：文档地址可能把工作区外的绝对路径带进 Git 变更对比
 * （`dsh-resource://file/session/<id>//abs/path`）。file 操作应接受这种路径，
 * 按其所在 git 仓库的 toplevel 运行，而不是报「非法文件路径」。
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GitService, type GitRunner } from '../src/host/git-service.ts'
import { parseFileAddress } from '../src/client/refs.ts'

const runner: GitRunner = {
  run(argv, cwd) {
    return new Promise((resolve) => {
      const child = spawn('git', [...argv], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''; let stderr = ''
      child.stdout.on('data', (d: Buffer) => { stdout += d.toString() })
      child.stderr.on('data', (d: Buffer) => { stderr += d.toString() })
      child.on('close', (code) => resolve({ exitCode: code, stdout, stderr }))
    })
  },
}

const service = new GitService(runner, async (path) => ({ ok: true, canonical: path }))
let failed = 0
function check(name: string, ok: boolean, extra = ''): void {
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`)
  if (!ok) { failed += 1; process.exitCode = 1 }
}

async function main(): Promise<void> {
  const repo = mkdtempSync(join(tmpdir(), 'gitpanel-abs-'))
  const outsideCwd = mkdtempSync(join(tmpdir(), 'gitpanel-cwd-'))
  try {
    const g = (argv: string[]) => runner.run(argv, repo)
    await g(['init', '-q'])
    await g(['config', 'user.email', 't@t.com'])
    await g(['config', 'user.name', 'T'])
    writeFileSync(join(repo, 'package.json'), '{ "version": "1.0.0" }\n')
    await g(['add', '.'])
    await g(['commit', '-qm', 'init'])
    writeFileSync(join(repo, 'package.json'), '{ "version": "1.0.1" }\n')
    const abs = join(repo, 'package.json')
    const address = 'dsh-resource://file/session/session-x/' + abs.split('/').map(encodeURIComponent).join('/')
    const parsed = parseFileAddress(address)
    check('文档地址解析保持绝对路径（原样）', parsed?.path === abs, String(parsed?.path))

    const read = await service.readFile(outsideCwd, abs)
    check('绝对路径可读取工作区外文件', read.ok && read.text.includes('1.0.1'), read.ok ? '' : read.error?.code)
    const head = await service.showHead(outsideCwd, abs)
    check('绝对路径可读 HEAD 版本', head.ok && head.output.includes('1.0.0'), head.ok ? '' : (head.error?.code ?? ''))
    const code = await service.fileCode(outsideCwd, abs)
    check('绝对路径可取得 porcelain 状态', code.ok && code.value === ' M', JSON.stringify(code.value))
    const diff = await service.diffFile(outsideCwd, abs)
    check('绝对路径 diff 正常', diff.ok && diff.output.includes('1.0.1'), diff.ok ? '' : (diff.error?.code ?? ''))
    const staged = await service.stageFile(outsideCwd, abs)
    check('绝对路径可暂存', staged.ok, staged.ok ? '' : (staged.error?.code ?? ''))
    const code2 = await service.fileCode(outsideCwd, abs)
    check('暂存后状态变 M ', code2.ok && code2.value === 'M ', JSON.stringify(code2.value))
    const saved = await service.saveFile(outsideCwd, abs, '{ "version": "1.0.2" }\n')
    check('绝对路径可保存', saved.ok)
    const after = await service.readFile(outsideCwd, abs)
    check('保存后的内容可读回', after.ok && after.text.includes('1.0.2'))

    let rejected = false
    try { await service.readFile(outsideCwd, '../escape.txt') } catch (error) {
      rejected = (error as { gitError?: { code?: string } }).gitError?.code === 'invalid-file'
    }
    check('相对路径仍受门禁约束（拒绝 ..）', rejected)
  } finally {
    rmSync(repo, { recursive: true, force: true })
    rmSync(outsideCwd, { recursive: true, force: true })
  }
  if (failed > 0) console.log(`${failed} check(s) failed`)
}

main().catch((error) => { console.error('测试失败:', error); process.exit(1) })
