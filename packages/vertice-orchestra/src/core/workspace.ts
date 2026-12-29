import type { Host } from './types'

/**
 * Git-based isolation. Each task edits its own worktree; finished work is merged, one at a
 * time, into an integration worktree on the branch orchestra/<runId>. The user's checkout
 * is only touched by apply().
 */
export class Workspace {
  private lock: Promise<unknown> = Promise.resolve()
  readonly branch: string
  readonly integrationDir: string

  private constructor(private host: Host, readonly projectDir: string, private runId: string) {
    this.branch = `orchestra/${runId}`
    this.integrationDir = host.join(host.workspaceRoot, runId, 'integration')
  }

  private async git(cwd: string, args: string[], allowFail = false) {
    const r = await this.host.exec(cwd, 'git', [
      '-c', 'core.longpaths=true', '-c', 'user.name=Vertice Orchestra', '-c', 'user.email=orchestra@vertice.local', ...args,
    ])
    if (r.code !== 0 && !allowFail) throw new Error(`git ${args[0]}: ${(r.stderr || r.stdout).trim()}`)
    return r
  }

  static async open(host: Host, projectDir: string, runId: string): Promise<Workspace> {
    const ws = new Workspace(host, projectDir, runId)
    const inside = await ws.git(projectDir, ['rev-parse', '--show-toplevel'], true)
    if (inside.code !== 0) {
      await ws.git(projectDir, ['init', '-q'])
      await ws.git(projectDir, ['add', '-A'])
      await ws.git(projectDir, ['commit', '-q', '--allow-empty', '-m', 'Estado inicial'])
    } else {
      const head = await ws.git(projectDir, ['rev-parse', '--verify', 'HEAD'], true)
      if (head.code !== 0) await ws.git(projectDir, ['commit', '-q', '--allow-empty', '-m', 'Estado inicial'])
      const dirty = await ws.git(projectDir, ['status', '--porcelain'])
      if (dirty.stdout.trim()) {
        throw new Error('El proyecto tiene cambios sin confirmar. Hacé commit (o descartalos) antes de iniciar el equipo.')
      }
    }
    await ws.git(projectDir, ['worktree', 'add', '-q', '-b', ws.branch, ws.integrationDir, 'HEAD'])
    return ws
  }

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.lock.then(fn, fn)
    this.lock = next.catch(() => undefined)
    return next
  }

  /** New worktree starting from everything integrated so far. */
  create(taskKey: string): Promise<string> {
    return this.locked(async () => {
      const dir = this.host.join(this.host.workspaceRoot, this.runId, taskKey)
      await this.git(this.integrationDir, ['worktree', 'add', '-q', '-b', `${this.branch}-${taskKey}`, dir, 'HEAD'])
      return dir
    })
  }

  /**
   * Commits the task's work and merges it. On conflict the merge is left open in the
   * integration worktree and `resolve` must remove every conflict before returning.
   */
  integrate(taskDir: string, taskKey: string, title: string, resolve: (dir: string, files: string[]) => Promise<void>): Promise<string[]> {
    return this.locked(async () => {
      await this.git(taskDir, ['add', '-A'])
      const staged = await this.git(taskDir, ['diff', '--cached', '--name-only'])
      if (staged.stdout.trim()) await this.git(taskDir, ['commit', '-q', '-m', title])
      const base = (await this.git(this.integrationDir, ['rev-parse', 'HEAD'])).stdout.trim()
      const changed = await this.git(this.integrationDir, ['diff', '--name-only', `${base}...${this.branch}-${taskKey}`])
      const files = changed.stdout.split('\n').filter(Boolean)
      if (!files.length) return []
      const merge = await this.git(this.integrationDir, ['merge', '--no-ff', '-m', `Integrar: ${title}`, `${this.branch}-${taskKey}`], true)
      if (merge.code === 0) return files
      const conflicts = (await this.git(this.integrationDir, ['diff', '--name-only', '--diff-filter=U'])).stdout.split('\n').filter(Boolean)
      try {
        if (!conflicts.length) throw new Error(merge.stderr || merge.stdout)
        await resolve(this.integrationDir, conflicts)
        const markers = await this.git(this.integrationDir, ['grep', '-nE', '^(<<<<<<<|>>>>>>>) ', '--', ...conflicts], true)
        if (markers.code === 0) throw new Error(`Quedaron conflictos sin resolver:\n${markers.stdout.slice(0, 500)}`)
        await this.git(this.integrationDir, ['add', '-A'])
        await this.git(this.integrationDir, ['commit', '-q', '--no-edit'])
        return files
      } catch (e) {
        await this.git(this.integrationDir, ['merge', '--abort'], true)
        throw e
      }
    })
  }

  /** Commits anything a tester or reviewer left behind in the integration worktree. */
  async apply(): Promise<void> {
    await this.git(this.projectDir, ['merge', '--no-ff', '-m', `Aplicar trabajo de Vértice Orchestra (${this.runId})`, this.branch])
  }

  async diff(): Promise<string> {
    return (await this.git(this.projectDir, ['diff', `HEAD...${this.branch}`])).stdout
  }
}
