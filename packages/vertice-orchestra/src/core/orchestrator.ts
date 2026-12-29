import type { OcEvent, OpenCode } from './opencode'
import { directorPrompt, parsePlan, type PlannedTask } from './plan'
import type { Activity, Agent, Host, Role, Run, RunOptions, Task, TeamMessage } from './types'
import { Workspace } from './workspace'

const MAX_TASKS = 20
const DIRECTOR = 'director'

type Outcome = { error?: string; aborted?: boolean; text: string }
type Waiter = { resolve: (o: Outcome) => void; error?: string; lastEvent: number }

const ACTIVITY: Record<string, Activity> = {
  write: 'writing', edit: 'writing', apply_patch: 'writing',
  read: 'reading', glob: 'searching', grep: 'searching', webfetch: 'searching', websearch: 'searching',
  bash: 'terminal', team_send: 'talking', team_delegate: 'talking',
}

let counter = 0
const uid = (p: string) => `${p}-${Date.now().toString(36)}-${(counter++).toString(36)}`

export class Orchestrator {
  run: Run
  private workspace?: Workspace
  private waiters = new Map<string, Waiter>()
  private sessionAgent = new Map<string, string>()
  private dirs = new Map<string, string>() // agentId -> directory
  private usage = new Map<string, Map<string, { in: number; out: number }>>()
  private handledCalls = new Set<string>()
  private inbox = new Map<string, string[]>()
  private resumers = new Map<string, () => void>()
  private active = new Set<string>() // task ids being executed
  private abortReason = new Map<string, 'pause' | 'cancel' | 'restart'>()
  private unsubscribe?: () => void
  private finished?: (r: Run) => void
  private stallTimer?: ReturnType<typeof setInterval>

  constructor(
    private oc: OpenCode,
    private host: Host,
    private projectDir: string,
    private options: RunOptions,
    private onChange: (run: Run) => void,
    private stallMs = 5 * 60_000,
  ) {
    this.run = {
      id: uid('run'), goal: '', status: 'planning', agents: [], tasks: [],
      messages: [], permissions: [], createdAt: Date.now(),
    }
  }

  private emit() {
    this.onChange({
      ...this.run,
      agents: this.run.agents.map((a) => ({ ...a, tools: [...a.tools] })),
      tasks: this.run.tasks.map((t) => ({ ...t })),
      messages: [...this.run.messages],
      permissions: [...this.run.permissions],
    })
  }

  private say(from: string, to: string, kind: TeamMessage['kind'], text: string) {
    this.run.messages.push({ id: uid('msg'), from, to, kind, text, at: Date.now() })
  }

  agent(id: string) {
    return this.run.agents.find((a) => a.id === id)
  }

  private task(id: string) {
    return this.run.tasks.find((t) => t.id === id)
  }

  private newAgent(id: string, name: string, role: Role, model: string, instructions = ''): Agent {
    const a: Agent = {
      id, name, role, model, instructions, status: 'idle', activity: 'none', tools: [],
      tokensIn: 0, tokensOut: 0, requests: 0, lastText: '',
    }
    this.run.agents.push(a)
    return a
  }

  /** Plans and executes the goal. Resolves when nothing else can run. */
  async start(goal: string): Promise<Run> {
    this.run.goal = goal
    this.unsubscribe?.()
    await new Promise<void>((ready) => {
      this.unsubscribe = this.oc.subscribe((e) => this.handle(e), () => ready())
    })
    this.stallTimer = setInterval(() => this.checkStalls(), 10_000)
    const done = new Promise<Run>((r) => (this.finished = r))
    try {
      const plan = await this.plan(goal)
      if ((this.run.status as string) === 'cancelled') throw new Error('Cancelado.')
      this.workspace = await Workspace.open(this.host, this.projectDir, this.run.id)
      this.run.branch = this.workspace.branch
      for (const p of plan) this.addTask(p)
      if ((this.run.status as string) === 'planning') this.run.status = 'running'
      this.emit()
      this.pump()
    } catch (e) {
      this.run.status = (this.run.status as string) === 'cancelled' ? 'cancelled' : 'failed'
      this.run.error = e instanceof Error ? e.message : String(e)
      const d = this.agent(DIRECTOR)
      if (d) { d.status = 'error'; d.error = this.run.error }
      this.finish()
    }
    return done
  }

  private addTask(p: PlannedTask) {
    const template = this.options.templates.find((t) => t.name === p.name)
    const agentId = `agent-${p.id}`
    // "Byte" is the director; a teammate with the same name would make messages ambiguous.
    const name = /^byte$/i.test(p.name) ? `${p.role} ${p.id}` : p.name
    this.newAgent(agentId, name, p.role, template?.model || p.model, template?.instructions ?? '')
    this.run.tasks.push({
      id: p.id, title: p.title, description: p.description, role: p.role, deps: p.deps,
      status: 'pending', agentId, attempts: 0, files: [],
    })
    this.say(DIRECTOR, agentId, 'delegation', p.title)
  }

  private async plan(goal: string): Promise<PlannedTask[]> {
    const director = this.newAgent(DIRECTOR, 'Byte', 'director', this.options.directorModel)
    const models = this.options.models
    let prompt = directorPrompt(goal, models, this.options.maxParallel, this.options.templates)
    let lastError = ''
    let session = ''
    for (let attempt = 0; attempt < this.options.maxAttempts + 1; attempt++) {
      if (!session) session = await this.openSession(director, this.projectDir, 'Byte · plan')
      director.status = 'working'
      director.activity = 'thinking'
      this.emit()
      const out = await this.send(director, this.projectDir, prompt)
      if ((this.run.status as string) === 'cancelled') throw new Error('Cancelado.')
      if (out.error) {
        lastError = out.error
        director.model = this.nextModel(director.model)
        session = ''
        prompt = directorPrompt(goal, models, this.options.maxParallel, this.options.templates)
        continue
      }
      try {
        const plan = parsePlan(out.text, models)
        director.status = 'done'
        director.lastText = `Plan de ${plan.length} tareas: ${plan.map((t) => t.title).join(' · ')}`
        director.activity = 'none'
        return plan
      } catch (e) {
        lastError = (e as Error).message
        prompt = `Tu respuesta no es válida: ${lastError}\nRespondé de nuevo SOLO con el JSON.`
      }
    }
    throw new Error(`El director no pudo armar el plan: ${lastError}`)
  }

  private nextModel(current: string) {
    const m = this.options.models
    return m[(m.indexOf(current) + 1) % m.length] ?? current
  }

  private async openSession(agent: Agent, directory: string, title: string) {
    const { id } = await this.oc.createSession(directory, title)
    agent.sessionId = id
    this.sessionAgent.set(id, agent.id)
    this.dirs.set(agent.id, directory)
    return id
  }

  /** Sends a prompt and waits until the session goes idle. */
  private async send(agent: Agent, directory: string, text: string): Promise<Outcome> {
    const session = agent.sessionId!
    agent.lastText = ''
    agent.error = undefined
    const result = new Promise<Outcome>((resolve) => {
      this.waiters.set(session, { resolve, lastEvent: Date.now() })
    })
    try {
      await this.oc.prompt(directory, session, agent.model, [{ type: 'text', text }], agent.instructions || undefined,
        agent.id === DIRECTOR ? { '*': false } : undefined)
    } catch (e) {
      this.settle(session, { error: (e as Error).message, text: '' })
    }
    return result
  }

  private settle(session: string, outcome: Outcome) {
    const w = this.waiters.get(session)
    if (!w) return
    this.waiters.delete(session)
    w.resolve(outcome)
  }

  private async onIdle(session: string) {
    const w = this.waiters.get(session)
    if (!w) return
    const agentId = this.sessionAgent.get(session)!
    let text = this.agent(agentId)?.lastText ?? ''
    let error = w.error
    try {
      const all = await this.oc.messages(this.dirs.get(agentId)!, session)
      const tail = all[all.length - 1]
      // Idle can arrive late: after an abort, or before a new prompt has any answer.
      if (!error && (tail?.info.role !== 'assistant' || tail.info.error?.name === 'MessageAbortedError')) return
      const last = [...all].reverse().find((m) => m.info.role === 'assistant')
      if (last) {
        text = last.parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n')
        if (last.info.error) error = last.info.error.data?.message ?? last.info.error.name
      }
    } catch (e) {
      error ??= (e as Error).message
    }
    this.settle(session, { error, text })
  }

  private checkStalls() {
    for (const [session, w] of this.waiters) {
      const agent = this.agent(this.sessionAgent.get(session)!)
      if (!agent || agent.status === 'waiting' || Date.now() - w.lastEvent < this.stallMs) continue
      void this.oc.abort(this.dirs.get(agent.id)!, session).catch(() => undefined)
      this.settle(session, { error: 'El modelo dejó de responder.', text: '' })
    }
  }

  private handle({ payload }: OcEvent) {
    const p = payload.properties
    const session: string | undefined = p?.sessionID ?? p?.part?.sessionID ?? p?.info?.sessionID
    if (!session) return
    const agent = this.agent(this.sessionAgent.get(session) ?? '')
    if (!agent) return
    const waiter = this.waiters.get(session)
    if (waiter) waiter.lastEvent = Date.now()

    switch (payload.type) {
      case 'message.part.delta':
        if (p.field !== 'text') return
        agent.lastText = (agent.lastText + p.delta).slice(-4000)
        break
      case 'message.part.updated': {
        const part = p.part
        if (part.type === 'reasoning') agent.activity = 'thinking'
        if (part.type !== 'tool') return
        const s = part.state
        const call = {
          id: part.callID, tool: part.tool, status: s.status, title: s.title ?? '',
          input: s.input, output: (s.output ?? s.error)?.slice(0, 4000), at: Date.now(),
        }
        const i = agent.tools.findIndex((t) => t.id === call.id)
        if (i >= 0) agent.tools[i] = { ...call, at: agent.tools[i].at }
        else agent.tools = [...agent.tools, call].slice(-60)
        agent.activity = s.status === 'running' ? (ACTIVITY[part.tool] ?? 'thinking') : 'thinking'
        if (s.status === 'completed' && !this.handledCalls.has(part.callID)) {
          this.handledCalls.add(part.callID)
          if (part.tool === 'team_send') this.onTeamSend(agent, s.input)
          if (part.tool === 'team_delegate') this.onDelegate(agent, s.input)
        }
        break
      }
      case 'message.updated': {
        const info = p.info
        if (info.role !== 'assistant' || !info.tokens) return
        const seen = this.usage.get(agent.id) ?? new Map()
        this.usage.set(agent.id, seen)
        seen.set(info.id, {
          in: info.tokens.input + (info.tokens.cache?.read ?? 0),
          out: info.tokens.output + (info.tokens.reasoning ?? 0),
        })
        agent.requests = seen.size
        agent.tokensIn = [...seen.values()].reduce((n, u) => n + u.in, 0)
        agent.tokensOut = [...seen.values()].reduce((n, u) => n + u.out, 0)
        break
      }
      case 'permission.asked':
        this.run.permissions.push({
          id: p.id, agentId: agent.id, sessionId: session, directory: this.dirs.get(agent.id)!,
          permission: p.permission, patterns: p.patterns ?? [],
        })
        agent.status = 'waiting'
        break
      case 'permission.replied':
        this.run.permissions = this.run.permissions.filter((r) => r.id !== p.requestID)
        if (agent.status === 'waiting') agent.status = 'working'
        break
      case 'session.error':
        if (waiter && p.error?.name !== 'MessageAbortedError') {
          waiter.error = p.error?.data?.message ?? p.error?.name ?? 'Error desconocido'
        }
        return
      case 'session.idle':
        void this.onIdle(session)
        return
      default:
        return
    }
    this.emit()
  }

  private findAgent(ref: string) {
    const r = ref.trim().toLowerCase()
    return this.run.agents.find((a) => a.id.toLowerCase() === r || a.name.toLowerCase() === r)
      ?? this.run.agents.find((a) => a.taskId?.toLowerCase() === r || a.role === r)
  }

  private onTeamSend(from: Agent, input: { to?: string; message?: string }) {
    const to = this.findAgent(String(input?.to ?? ''))
    const text = String(input?.message ?? '')
    if (!to || !text || to === from) return
    this.say(from.id, to.id, 'message', text)
    const note = `[Mensaje de ${from.name}]: ${text}`
    if (to.sessionId && this.waiters.has(to.sessionId)) {
      void this.oc.prompt(this.dirs.get(to.id)!, to.sessionId, to.model, [{ type: 'text', text: note }], to.instructions || undefined)
    } else {
      this.inbox.set(to.id, [...(this.inbox.get(to.id) ?? []), note])
    }
  }

  private onDelegate(from: Agent, input: { title?: string; description?: string; role?: string }) {
    if (!input?.title || !input.description || this.run.tasks.length >= MAX_TASKS) return
    const role = (input.role ?? 'programmer') as Role
    const id = `t${this.run.tasks.length + 1}d`
    // A delegated task starts from the delegator's finished work.
    this.addTask({
      id, title: input.title, description: input.description, role,
      name: `${input.role ?? 'agente'} ${id}`, model: this.options.models[0],
      deps: from.taskId ? [from.taskId] : [],
    })
    this.say(from.id, `agent-${id}`, 'delegation', input.title)
  }

  private pump() {
    if (this.run.status !== 'running') return
    for (const t of this.run.tasks) {
      if (t.status !== 'pending' && t.status !== 'blocked') continue
      const deps = t.deps.map((d) => this.task(d)!)
      const broken = deps.find((d) => d.status === 'failed' || d.status === 'cancelled' || d.status === 'blocked')
      const next = broken ? 'blocked' : 'pending'
      if (t.status !== next) {
        t.status = next
        t.error = broken ? `Depende de "${broken.title}", que no terminó.` : undefined
        const a = this.agent(t.agentId)!
        a.status = broken ? 'blocked' : 'idle'
      }
      if (next === 'pending' && deps.every((d) => d.status === 'done') && this.active.size < this.options.maxParallel) {
        this.active.add(t.id)
        t.status = 'running'
        void this.execute(t).finally(() => {
          this.active.delete(t.id)
          this.emit()
          this.pump()
        })
      }
    }
    this.emit()
    if (this.active.size === 0 && !this.run.tasks.some((t) => t.status === 'pending' || t.status === 'running')) {
      this.run.status = this.run.tasks.every((t) => t.status === 'done') ? 'done' : 'failed'
      this.finish()
    }
  }

  private finish() {
    this.emit()
    this.finished?.(this.run)
  }

  dispose() {
    this.unsubscribe?.()
    clearInterval(this.stallTimer)
  }

  private taskPrompt(task: Task, agent: Agent) {
    const deps = task.deps.map((d) => this.task(d)!)
      .map((d) => `### ${d.title} (${this.agent(d.agentId)!.name})\n${(d.result ?? '').slice(0, 3000)}\nArchivos: ${d.files.join(', ') || 'ninguno'}`)
    const roster = this.run.tasks
      .filter((t) => t.id !== task.id)
      .map((t) => `- ${this.agent(t.agentId)!.name}: ${t.title} [${t.status}]`)
    const mail = this.inbox.get(agent.id) ?? []
    this.inbox.delete(agent.id)
    for (const d of task.deps) this.say(this.task(d)!.agentId, agent.id, 'result', this.task(d)!.title)
    return [
      `Sos ${agent.name} (${agent.role}) en un equipo. Objetivo general: ${this.run.goal}`,
      `TU TAREA: ${task.title}\n${task.description}`,
      deps.length ? `RESULTADOS DE LOS QUE DEPENDÉS (ya integrados en tu carpeta):\n${deps.join('\n\n')}` : '',
      roster.length ? `EQUIPO:\n${roster.join('\n')}` : '',
      mail.length ? `MENSAJES RECIBIDOS:\n${mail.join('\n')}` : '',
      'Trabajá solo en la carpeta actual, que es tu copia aislada del proyecto; tus cambios se integran al terminar. Usá team_send para avisar o preguntar algo a un compañero y team_delegate solo si aparece trabajo que nadie tiene. Al final respondé con un resumen breve: qué hiciste, qué verificaste y qué quedó pendiente.',
    ].filter(Boolean).join('\n\n')
  }

  private async execute(task: Task) {
    const agent = this.agent(task.agentId)!
    agent.taskId = task.id
    agent.status = 'working'
    agent.activity = 'thinking'
    task.error = undefined
    this.abortReason.delete(agent.id)
    const ws = this.workspace!
    try {
      const key = `${task.id}-${uid('w')}`
      const dir = await ws.create(key)
      agent.sessionId = undefined
      let prompt = ''
      let failures = 0
      for (;;) {
        if ((task.status as TaskStatus) === 'cancelled') return
        if (!agent.sessionId) {
          await this.openSession(agent, dir, task.title)
          prompt = this.taskPrompt(task, agent)
        }
        task.attempts++
        agent.status = 'working'
        this.emit()
        const out = await this.send(agent, dir, prompt)
        const reason = this.abortReason.get(agent.id)
        this.abortReason.delete(agent.id)
        if (reason === 'cancel') return
        if (reason === 'pause') {
          agent.status = 'paused'
          agent.activity = 'none'
          this.emit()
          await new Promise<void>((r) => this.resumers.set(agent.id, r))
          prompt = 'Continuá tu tarea desde donde quedaste.'
          continue
        }
        if (reason === 'restart') {
          agent.sessionId = undefined
          continue
        }
        if (!out.error) {
          task.status = 'review'
          task.result = out.text
          agent.activity = 'none'
          this.emit()
          task.files = await ws.integrate(dir, key, task.title, (d, files) => this.resolveConflict(agent, d, files))
          task.status = 'done'
          agent.status = 'done'
          this.say(agent.id, DIRECTOR, 'result', out.text.slice(0, 1000))
          return
        }
        agent.error = out.error
        if (++failures >= this.options.maxAttempts) throw new Error(out.error)
        const previous = agent.model
        agent.model = this.nextModel(agent.model)
        this.say('system', agent.id, 'intervention', `${previous} falló (${out.error}). Se reintenta con ${agent.model}.`)
        // A new session avoids replaying history the failing model produced.
        agent.sessionId = undefined
      }
    } catch (e) {
      if ((task.status as TaskStatus) === 'cancelled') return
      task.status = 'failed'
      task.error = e instanceof Error ? e.message : String(e)
      agent.status = 'error'
      agent.error = task.error
      agent.activity = 'none'
    }
  }

  private async resolveConflict(agent: Agent, dir: string, files: string[]) {
    const session = agent.sessionId
    const previousDir = this.dirs.get(agent.id)!
    this.say('system', agent.id, 'intervention', `Conflicto al integrar: ${files.join(', ')}`)
    await this.openSession(agent, dir, 'Resolver conflictos')
    agent.status = 'working'
    const out = await this.send(agent, dir, `Hay conflictos de git en: ${files.join(', ')}. Editá esos archivos para combinar ambos trabajos y eliminá todos los marcadores <<<<<<< ======= >>>>>>>. No ejecutes git.`)
    if (out.error) throw new Error(out.error)
    agent.sessionId = session
    this.dirs.set(agent.id, previousDir)
  }

  // ----- user controls -----

  private abortAgent(agent: Agent, reason: 'pause' | 'cancel' | 'restart') {
    const session = agent.sessionId
    if (!session || !this.waiters.has(session)) return false
    this.abortReason.set(agent.id, reason)
    void this.oc.abort(this.dirs.get(agent.id)!, session).catch(() => undefined)
    this.settle(session, { aborted: true, text: '' })
    this.run.permissions = this.run.permissions.filter((r) => r.agentId !== agent.id)
    return true
  }

  pause(agentId: string) {
    const a = this.agent(agentId)
    if (a) this.abortAgent(a, 'pause')
  }

  resume(agentId: string) {
    const r = this.resumers.get(agentId)
    this.resumers.delete(agentId)
    r?.()
  }

  cancel(agentId: string) {
    const a = this.agent(agentId)
    if (!a) return
    const t = this.task(a.taskId ?? this.run.tasks.find((x) => x.agentId === agentId)?.id ?? '')
    if (!t || t.status === 'done' || t.status === 'review') return
    t.status = 'cancelled'
    a.status = 'cancelled'
    a.activity = 'none'
    this.abortAgent(a, 'cancel')
    this.resume(agentId)
    this.emit()
    this.pump()
  }

  cancelRun() {
    if (['done', 'failed', 'cancelled'].includes(this.run.status)) return
    this.run.status = 'cancelled'
    for (const t of this.run.tasks) {
      if (t.status === 'done' || t.status === 'review') continue
      t.status = 'cancelled'
      const a = this.agent(t.agentId)!
      a.status = 'cancelled'
      this.abortAgent(a, 'cancel')
      this.resume(a.id)
    }
    const d = this.agent(DIRECTOR)
    if (d?.status === 'working') this.abortAgent(d, 'cancel')
    this.finish()
  }

  /** Changes model, role or instructions. A running agent restarts in the same workspace. */
  reassign(taskId: string, change: { model?: string; role?: Role; instructions?: string; description?: string }) {
    const t = this.task(taskId)
    if (!t) return
    const a = this.agent(t.agentId)!
    if (change.model) a.model = change.model
    if (change.role) { a.role = change.role; t.role = change.role }
    if (change.instructions !== undefined) a.instructions = change.instructions
    if (change.description) t.description = change.description
    this.say('user', a.id, 'intervention', `Tarea reasignada (${a.model})`)
    if (t.status === 'running' && !this.abortAgent(a, 'restart')) {
      a.sessionId = undefined
      this.resume(a.id)
    }
    this.emit()
  }

  /** Puts a failed, cancelled or blocked task back in the queue. */
  retry(taskId: string) {
    const t = this.task(taskId)
    if (!t || this.active.has(t.id) || !['failed', 'cancelled', 'blocked'].includes(t.status)) return
    t.status = 'pending'
    t.error = undefined
    t.attempts = 0
    this.agent(t.agentId)!.status = 'idle'
    this.run.status = 'running'
    this.pump()
  }

  /** A message from the user to one agent, during or after its task. */
  async intervene(agentId: string, text: string) {
    const a = this.agent(agentId)
    if (!a?.sessionId) {
      this.inbox.set(agentId, [...(this.inbox.get(agentId) ?? []), `[Mensaje del usuario]: ${text}`])
    } else {
      // Work done after the task finished would never be integrated, so only talk then.
      const talkOnly = !this.waiters.has(a.sessionId) && a.status !== 'paused'
      await this.oc.prompt(this.dirs.get(agentId)!, a.sessionId, a.model, [{ type: 'text', text }], a.instructions || undefined,
        talkOnly ? { write: false, edit: false, apply_patch: false, bash: false } : undefined)
    }
    this.say('user', agentId, 'intervention', text)
    this.emit()
  }

  async approve(permissionId: string, reply: 'once' | 'always' | 'reject') {
    const r = this.run.permissions.find((x) => x.id === permissionId)
    if (!r) return
    await this.oc.replyPermission(r.directory, r.id, reply)
    this.run.permissions = this.run.permissions.filter((x) => x.id !== permissionId)
    const a = this.agent(r.agentId)
    if (a?.status === 'waiting') a.status = 'working'
    this.emit()
  }

  apply() {
    return this.workspace!.apply()
  }

  diff() {
    return this.workspace!.diff()
  }
}

type TaskStatus = Task['status']
