/**
 * 给模型用的只读 Git 查询工具：状态快照 + 单文件 diff + 最近提交日志。
 * 写操作仍只能由 Git 面板 UI 或用户授权的命令行完成，这些工具不执行任何变更。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { GitService, DiffScope } from './git-service.ts'

interface ToolRegistryLike {
  register(tool: unknown): unknown
}

interface SystemPromptLike {
  section(definition: { name: string; order: number; text: string }): unknown
  getSectionOrder?(name: string): number
}

interface ToolContent {
  type: 'text'
  text: string
}

interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: {
    schema: Record<string, unknown>
    render: (args: Record<string, unknown>, value: unknown) => ToolContent[]
  }
  execute: (args: Record<string, unknown>) => Promise<unknown>
}

const OUTPUT_SCHEMA = { type: 'object', additionalProperties: true }
const CONFLICT_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])
const DEFAULT_DIFF_CHARS = 12000
const MIN_DIFF_CHARS = 500
const MAX_DIFF_CHARS = 40000
const MAX_STATUS_FILES = 100
const DEFAULT_LOG_LIMIT = 10
const MAX_LOG_LIMIT = 30

export const GIT_TOOL_GUIDANCE = [
  '## dsh-git-panel（Git 面板）',
  '本机已安装 dsh-git-panel 插件，右侧栏的 Git 标签与分支胶囊由它提供。',
  '用户问「现在改了哪些文件」「当前分支领先/落后多少」「这个文件的 git diff」「最近提交了什么」时，优先使用只读工具：',
  '- git_panel_status({ path })：返回仓库名、当前分支、ahead/behind、按状态统计的变更文件（最多列出 100 个，其余有 truncatedFiles 标记）。',
  '- git_panel_diff({ path, file, scope?, maxChars? })：返回单个已跟踪文件的 diff；scope 可为 head（默认，含暂存+未暂存）/ staged（仅暂存）/ unstaged（仅未暂存）；file 必须是工作区内相对路径。',
  '- git_panel_log({ path, limit?, file?, includeFiles? })：返回最近提交历史（完整/短 hash、作者、日期、主题）；includeFiles=true 时每条附本次变更的 files（最多 100 个，超出 filesTruncated=true）；limit 默认 10（钳制 1–30），file 为可选工作区相对路径用于过滤该文件历史。',
  'path 必须是 DSH 已注册工作区的绝对路径；三个工具都只读，绝不 stage / commit / push / 切换分支。需要写操作请使用 Git 面板或经用户授权的常规命令。',
].join('\n')

function render(_args: Record<string, unknown>, value: unknown): ToolContent[] {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

function textArg(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${name} must be a non-empty string`)
  return value.trim()
}

function clampDiffChars(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_DIFF_CHARS
  return Math.max(MIN_DIFF_CHARS, Math.min(MAX_DIFF_CHARS, Math.floor(value)))
}

function clampLogLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_LOG_LIMIT
  return Math.max(1, Math.min(MAX_LOG_LIMIT, Math.floor(value)))
}

function readScope(value: unknown): DiffScope {
  if (value === undefined) return 'head'
  if (value === 'head' || value === 'staged' || value === 'unstaged') return value
  throw new Error('scope must be one of: head, staged, unstaged')
}

function readIncludeFiles(value: unknown): boolean {
  if (value === undefined) return false
  if (typeof value !== 'boolean') throw new Error('includeFiles must be a boolean')
  return value
}

/** 仅允许工作区相对路径，拒绝绝对路径与 `..`（GitService 还会再校验一次）。 */
export function safeRelativeFile(file: string): boolean {
  const trimmed = file.trim()
  if (trimmed === '' || trimmed.includes('\u0000')) return false
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[A-Za-z]:/.test(trimmed)) return false
  return !trimmed.split(/[\\/]+/).includes('..')
}

/** 解析 porcelain 行（XY + 空格 + path），返回结构化状态。 */
export interface GitPorcelainEntry {
  path: string
  code: string
  staged: boolean
  unstaged: boolean
  untracked: boolean
  conflicted: boolean
}

export function parsePorcelain(output: string): GitPorcelainEntry[] {
  return output.split('\n')
    .filter((line) => line.length >= 3)
    .map((line) => {
      const code = line.slice(0, 2)
      return {
        path: line.slice(3),
        code,
        staged: code[0] !== ' ' && code[0] !== '?',
        unstaged: code[1] !== ' ' && code[1] !== '?',
        untracked: code === '??',
        conflicted: CONFLICT_CODES.has(code),
      }
    })
}

/** 只读状态快照：分支/上游计数 + porch 文件清单（最多 100 条）。 */
export async function gitStatusSnapshot(service: GitService, path: string): Promise<Record<string, unknown>> {
  const workspace = textArg(path, 'path')
  const [status, branches] = await Promise.all([service.status(workspace), service.branches(workspace)])
  if (!status.ok) throw new Error(status.error?.message ?? 'git status failed')
  const files = parsePorcelain(status.output)
  const local = branches.local.find((branch) => branch.current === true)
  return {
    repo: branches.repo,
    branch: branches.current,
    detached: branches.current === '',
    ahead: local?.ahead ?? null,
    behind: local?.behind ?? null,
    clean: files.length === 0,
    mergeMessage: status.mergeMsg ?? '',
    totalFiles: files.length,
    truncatedFiles: files.length > MAX_STATUS_FILES,
    counts: {
      staged: files.filter((file) => file.staged).length,
      unstaged: files.filter((file) => file.unstaged).length,
      untracked: files.filter((file) => file.untracked).length,
      conflicted: files.filter((file) => file.conflicted).length,
    },
    files: files.slice(0, MAX_STATUS_FILES),
  }
}

/** 只读单文件 diff（默认 git diff HEAD；可指定 staged / unstaged），有长度上限，空结果给出说明。 */
export async function gitFileDiff(service: GitService, path: string, file: string, maxChars: unknown, scopeArg: unknown = 'head'): Promise<Record<string, unknown>> {
  const workspace = textArg(path, 'path')
  const relative = textArg(file, 'file')
  if (!safeRelativeFile(relative)) throw new Error('file must be a workspace-relative path without .. or an absolute prefix')
  const limit = clampDiffChars(maxChars)
  const scope = readScope(scopeArg)
  const result = await service.diffFileScoped(workspace, relative, scope)
  if (!result.ok) throw new Error(result.error?.message ?? 'git diff failed')
  const totalChars = result.output.length
  let note: string | undefined
  if (totalChars === 0) {
    const status = await service.fileStatus(workspace)
    const code = status.ok ? status.value?.entries.find((entry) => entry.path === relative)?.code : undefined
    note = code === '??'
      ? 'Untracked file: git diff has no content; read it with the file tools instead.'
      : scope === 'staged' ? 'No staged changes for this file.' : scope === 'unstaged' ? 'No unstaged changes for this file.' : 'No tracked changes against HEAD.'
  }
  const truncated = totalChars > limit
  return {
    file: relative,
    scope,
    diff: truncated ? result.output.slice(0, limit) : result.output,
    totalChars,
    truncated,
    ...(note === undefined ? {} : { note }),
  }
}

/** 只读最近提交日志：可按工作区相对文件过滤，limit 钳制 1–30，空仓库/无历史给出说明。 */
export async function gitRecentLog(service: GitService, path: string, limitArg: unknown, fileArg?: unknown, includeFilesArg?: unknown): Promise<Record<string, unknown>> {
  const workspace = textArg(path, 'path')
  let relative: string | undefined
  if (fileArg !== undefined) {
    const raw = textArg(fileArg, 'file')
    if (!safeRelativeFile(raw)) throw new Error('file must be a workspace-relative path without .. or an absolute prefix')
    relative = raw
  }
  const limit = clampLogLimit(limitArg)
  const includeFiles = readIncludeFiles(includeFilesArg)
  const result = await service.log(workspace, limit, relative, includeFiles)
  if (!result.ok) throw new Error(result.error.message)
  const note = result.note ?? (result.commits.length === 0 ? relative === undefined ? 'No commits found.' : 'No commits found for this file.' : undefined)
  return {
    repo: result.repo,
    branch: result.branch,
    detached: result.branch === '',
    ...(relative === undefined ? {} : { file: relative }),
    limit,
    includeFiles,
    returned: result.commits.length,
    truncated: result.truncated,
    ...(note === undefined ? {} : { note }),
    commits: result.commits,
  }
}

/** 注册只读 git_panel_* 工具；tools 服务缺失时安全跳过（旧 DSH 也能加载）。 */
export function registerGitPanelTools(ctx: Context, service: GitService): () => void {
  const tools = ctx.get('tools') as ToolRegistryLike | undefined
  if (tools === undefined || typeof tools.register !== 'function') {
    console.warn('[dsh-git-panel] tools service unavailable; AI tools not registered')
    return () => {}
  }
  const disposers: Array<unknown> = []
  const systemPrompt = ctx.get('systemPrompt') as SystemPromptLike | undefined
  if (systemPrompt !== undefined && typeof systemPrompt.section === 'function') {
    const base = typeof systemPrompt.getSectionOrder === 'function' ? systemPrompt.getSectionOrder('TOOL_SCHEDULE') : 2500
    disposers.push(systemPrompt.section({ name: 'tool:git-panel', order: typeof base === 'number' ? base : 2500, text: GIT_TOOL_GUIDANCE }))
  }
  const defs: ToolDefinition[] = [
    {
      name: 'git_panel_status',
      description: 'Read-only Git snapshot for a registered DSH workspace via dsh-git-panel: repo name, current branch, ahead/behind counts, conflicts and changed files (porcelain status, up to 100 files). Use it when the user asks what changed, which branch they are on, or whether the branch is ahead/behind; never modifies the repo.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Absolute path of a DSH-registered workspace.' } },
        required: ['path'],
        additionalProperties: false,
      },
      output: { schema: OUTPUT_SCHEMA, render },
      execute: (args) => gitStatusSnapshot(service, textArg(args.path, 'path')),
    },
    {
      name: 'git_panel_diff',
      description: 'Read-only git diff for one tracked file in a registered DSH workspace, capped by maxChars. scope defaults to head (all changes vs HEAD); use staged for cached changes only or unstaged for worktree-only changes. file must be workspace-relative. Does not stage, commit, push, or checkout.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Absolute path of a DSH-registered workspace.' },
          file: { type: 'string', description: 'Workspace-relative path of one tracked file (no absolute prefix or ..).' },
          scope: { type: 'string', enum: ['head', 'staged', 'unstaged'], description: 'Diff range: head (default, staged + unstaged vs HEAD), staged (--cached), or unstaged (worktree only).' },
          maxChars: { type: 'number', description: 'Maximum diff characters to return (500–40000, default 12000).' },
        },
        required: ['path', 'file'],
        additionalProperties: false,
      },
      output: { schema: OUTPUT_SCHEMA, render },
      execute: (args) => gitFileDiff(service, textArg(args.path, 'path'), textArg(args.file, 'file'), args.maxChars, args.scope),
    },
    {
      name: 'git_panel_log',
      description: 'Read-only recent commit history for a registered DSH workspace via dsh-git-panel, newest first with full/short hash, author, date and subject. Optional workspace-relative file filters to that path; limit is clamped 1-30 (default 10). Set includeFiles=true to add changed file paths per commit (up to 100, filesTruncated flags more). Never stage, commit, push or checkout.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Absolute path of a DSH-registered workspace.' },
          file: { type: 'string', description: 'Optional workspace-relative path to limit history for that file or directory (no absolute prefix or ..).' },
          limit: { type: 'number', description: 'Maximum commits to return (1–30, default 10).' },
          includeFiles: { type: 'boolean', description: 'When true, each commit includes files changed in that commit (up to 100 paths; filesTruncated=true if more).' },
        },
        required: ['path'],
        additionalProperties: false,
      },
      output: { schema: OUTPUT_SCHEMA, render },
      execute: (args) => gitRecentLog(service, textArg(args.path, 'path'), args.limit, args.file, args.includeFiles),
    },
  ]
  for (const def of defs) {
    const disposer = tools.register(def)
    if (typeof disposer === 'function') disposers.push(disposer)
  }
  console.log('[dsh-git-panel] registered AI tools: ' + defs.map((def) => def.name).join(', '))
  return () => {
    for (const disposer of disposers) {
      try { (disposer as () => void)() } catch { /* 忽略清理失败 */ }
    }
  }
}
