// Orchestrator behaviour with a scripted OpenCode server and real git. Costs no API credits.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { OcEvent, OpenCode } from '../src/core/opencode'
import { Orchestrator } from '../src/core/orchestrator'
import { parsePlan } from '../src/core/plan'
import type { Host, Run } from '../src/core/types'

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) { if (cond()) return; await tick(10) }
  throw new Error(`timeout: ${what}`)
}

interface Prompt { dir: string; session: string; model: string; text: string }

function fake(plan: object, onPrompt: (p: Prompt, finish: (o?: { error?: string }) => void) => void) {
  let emit: (e: OcEvent) => void = () => undefined
  const sessions = new Map<string, any[]>()
  const prompts: Prompt[] = []
  const idle = (session: string) => emit({ payload: { type: 'session.idle', properties: { sessionID: session } } })
  const answer = (session: string, text: string, error?: object) =>
    sessions.get(session)!.push({ info: { role: 'assistant', error }, parts: [{ type: 'text', text }] })
  const oc = {
    subscribe(h: typeof emit, ready: () => void) { emit = h; ready(); return () => undefined },
    async createSession() { const id = `s${sessions.size}`; sessions.set(id, []); return { id } },
    async messages(_d: string, id: string) { return sessions.get(id)! },
    async prompt(dir: string, session: string, model: string, parts: { text: string }[]) {
      const p = { dir, session, model, text: parts[0].text }
      sessions.get(session)!.push({ info: { role: 'user' }, parts })
      prompts.push(p)
      const finish = (o: { error?: string } = {}) => {
        if (o.error) emit({ payload: { type: 'session.error', properties: { sessionID: session, error: { name: 'APIError', data: { message: o.error } } } } })
        answer(session, o.error ? '' : 'hecho', o.error ? { name: 'APIError', data: { message: o.error } } : undefined)
        idle(session)
      }
      if (session === 's0') { answer(session, JSON.stringify(plan)); setTimeout(() => idle(session), 5) }
      else setTimeout(() => onPrompt(p, finish), 5)
    },
    async abort(_d: string, session: string) {
      answer(session, '', { name: 'MessageAbortedError' })
      setTimeout(() => idle(session), 40) // late idle, like the real server
      return true
    },
  }
  return { oc: oc as unknown as OpenCode, prompts }
}

function setup(plan: object, onPrompt: Parameters<typeof fake>[1], maxAttempts = 2) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vo-'))
  const project = path.join(tmp, 'p')
  fs.mkdirSync(project)
  fs.writeFileSync(path.join(project, 'shared.txt'), 'base\n')
  const host: Host = {
    workspaceRoot: path.join(tmp, 'w'),
    join: path.join,
    exec: (cwd, cmd, args) => new Promise((resolve) => execFile(cmd, args, { cwd }, (err, stdout, stderr) =>
      resolve({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr }))),
  }
  const f = fake(plan, onPrompt)
  let run!: Run
  const orch = new Orchestrator(f.oc, host, project,
    { directorModel: 'a', models: ['a', 'b'], maxParallel: 2, maxAttempts, templates: [] }, (r) => (run = r))
  const done = orch.start('objetivo').finally(() => orch.dispose())
  return { orch, done, project, prompts: f.prompts, run: () => run }
}

const task = (id: string, deps: string[] = []) => ({ id, title: `Tarea ${id}`, description: 'x', role: 'programmer', name: `ag-${id}`, model: 'a', deps })

test('rejects invalid plans', () => {
  assert.throws(() => parsePlan('nada', ['a']), /JSON/)
  assert.throws(() => parsePlan(JSON.stringify({ tasks: [task('t1', ['t2']), task('t2', ['t1'])] }), ['a']), /circulares/)
  assert.throws(() => parsePlan(JSON.stringify({ tasks: [task('t1', ['zz'])] }), ['a']), /no existe/)
})

test('a failing model is replaced and the task still finishes', async () => {
  const s = setup({ tasks: [task('t1')] }, (p, finish) => finish(p.model === 'a' ? { error: 'boom' } : {}))
  const run = await s.done
  assert.equal(run.status, 'done')
  assert.equal(run.agents[1].model, 'b')
})

test('a failed task blocks its dependents, and retry recovers both', async () => {
  let broken = true
  const s = setup({ tasks: [task('t1'), task('t2', ['t1'])] }, (_p, finish) => finish(broken ? { error: 'caído' } : {}))
  const run = await s.done
  assert.deepEqual(run.tasks.map((t) => t.status), ['failed', 'blocked'])
  broken = false
  s.orch.retry('t1')
  await until(() => s.run().status === 'done', 'reintento')
  s.orch.dispose()
})

test('pause and immediate resume survive the late idle of the aborted turn', async () => {
  let release = false
  const s = setup({ tasks: [task('t1')] }, (_p, finish) => { if (release) finish() })
  await until(() => s.prompts.length === 2, 'tarea en curso')
  s.orch.pause('agent-t1')
  await until(() => s.run().agents[1].status === 'paused', 'pausa')
  s.orch.resume('agent-t1')
  await tick(120) // the late idle arrives here and must be ignored
  assert.equal(s.run().tasks[0].status, 'running')
  release = true
  s.orch.reassign('t1', { model: 'b' })
  const run = await s.done
  assert.equal(run.status, 'done')
  assert.equal(s.prompts.at(-1)!.model, 'b')
})

test('cancel stops one agent and leaves the rest running', async () => {
  const s = setup({ tasks: [task('t1'), task('t2')] }, (p, finish) => { if (p.text.includes('TU TAREA: Tarea t2')) setTimeout(finish, 60) })
  await until(() => s.prompts.length === 3, 'dos tareas en curso')
  s.orch.cancel('agent-t1')
  const run = await s.done
  assert.deepEqual(run.tasks.map((t) => t.status), ['cancelled', 'done'])
})

test('cancelRun ends everything', async () => {
  const s = setup({ tasks: [task('t1'), task('t2', ['t1'])] }, () => undefined)
  await until(() => s.prompts.length === 2, 'tarea en curso')
  s.orch.cancelRun()
  const run = await s.done
  assert.equal(run.status, 'cancelled')
  assert.ok(run.tasks.every((t) => t.status === 'cancelled'))
})

test('conflicting edits are resolved by an agent and applied to the project', async () => {
  let n = 0
  const s = setup({ tasks: [task('t1'), task('t2')] }, (p, finish) => {
    const file = path.join(p.dir, 'shared.txt')
    fs.writeFileSync(file, p.text.includes('conflictos de git') ? 'uno\ndos\n' : n++ === 0 ? 'uno\n' : 'dos\n')
    finish()
  })
  const run = await s.done
  assert.equal(run.status, 'done')
  assert.ok(run.messages.some((m) => m.text.startsWith('Conflicto')), 'hubo conflicto')
  assert.equal(fs.readFileSync(path.join(s.project, 'shared.txt'), 'utf8'), 'base\n') // untouched until apply
  await s.orch.apply()
  assert.equal(fs.readFileSync(path.join(s.project, 'shared.txt'), 'utf8'), 'uno\ndos\n')
})
