/**
 * dsh-git-panel — 宿主侧部分：以工作区为边界约束的 git 服务及其
 * 在共享 webserver 上的 /git-panel/* HTTP 路由。浏览器侧部分
 * （导出 "./client"）由同包的 dsh.client 声明通过 client-modules 提供。
 * 宿主侧的 git 写操作仍由 UI 触发；AI 只能通过只读查询工具读取状态与 diff。
 * @module dsh-git-panel
 */

import { realpath } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-workspace'
import { GitService, subprocessRunner, type WorkspaceGate } from './host/git-service.ts'
import { registerGitPanelRoutes } from './host/routes.ts'
import { registerGitPanelTools } from './host/ai-tools.ts'

export { registerGitPanelTools, gitStatusSnapshot, gitFileDiff, parsePorcelain, safeRelativeFile, GIT_TOOL_GUIDANCE } from './host/ai-tools.ts'

/** 所需服务：路由注册表、托管子进程接缝和 workspace 注册表。 */
export const inject = ['webServer', 'subprocess', 'workspaceRegistry']

/** 兼容 DSH 0.2 的 workspace.path 与 0.4 的 defaultEnvironmentId → environments.resources[].path */
export function workspaceMatches(registry: unknown, workspace: unknown, canonical: string): boolean {
  if (typeof workspace !== 'object' || workspace === null) return false
  const w = workspace as { path?: unknown; defaultEnvironmentId?: unknown }
  if (w.path === canonical) return true
  if (typeof w.defaultEnvironmentId !== 'string' || typeof registry !== 'object' || registry === null) return false
  const envs = (registry as { environments?: unknown }).environments
  if (typeof envs !== 'object' || envs === null) return false
  const get = (envs as { get?: unknown }).get
  if (typeof get !== 'function') return false
  try {
    const env: unknown = get.call(envs, w.defaultEnvironmentId)
    if (typeof env !== 'object' || env === null) return false
    const resources = (env as { resources?: unknown }).resources
    if (!Array.isArray(resources) || resources.length === 0) return false
    const first: unknown = resources[0]
    return typeof first === 'object' && first !== null && (first as { path?: unknown }).path === canonical
  } catch {
    return false
  }
}

/** 工作区归属门禁：规范化路径并要求它是已注册的 workspace。 */
function createWorkspaceGate(ctx: Context): WorkspaceGate {
  return async (path) => {
    let canonical: string
    try {
      canonical = await realpath(path)
    } catch {
      return { ok: false, error: { code: 'workspace-unknown', message: 'path does not resolve on disk' } }
    }
    if (ctx.workspaceRegistry.list().some((workspace) => workspaceMatches(ctx.workspaceRegistry, workspace, canonical))) {
      return { ok: true, canonical }
    }
    return { ok: false, error: { code: 'workspace-unknown', message: 'path is not a registered workspace' } }
  }
}

/** 挂载 git 服务及其路由。 */
export function apply(ctx: Context): void {
  const service = new GitService(subprocessRunner(ctx), createWorkspaceGate(ctx))
  ctx.effect(() => registerGitPanelRoutes(ctx, service), 'dsh-git-panel: /git-panel routes')
  ctx.effect(() => registerGitPanelTools(ctx, service), 'dsh-git-panel: read-only AI tools')
}

/** Cordis 插件入口——命名导出与默认导出并存，确保加载器总能解析到。 */
export default { apply, inject }
