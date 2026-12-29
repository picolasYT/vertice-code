import { useEffect, useState } from 'react'
import { Messages } from './Messages'
import { useStore } from './store'

const STATUS = { idle: 'disponible', working: 'trabajando', waiting: 'esperando', blocked: 'bloqueado', paused: 'en pausa', done: 'terminado', error: 'error', cancelled: 'cancelado' }

export function Inspector({ live }: { live: boolean }) {
  const { run, selected, orchestrator, models, oc } = useStore()
  const [text, setText] = useState('')
  const [chat, setChat] = useState<{ info: any; parts: any[] }[]>()
  const agent = run?.agents.find((a) => a.id === selected)
  const task = run?.tasks.find((t) => t.agentId === selected)
  const report = (e: unknown) => useStore.setState({ error: String(e instanceof Error ? e.message : e) })
  useEffect(() => setChat(undefined), [selected])

  // While the private chat is open, follow the agent's real session.
  const open = chat !== undefined
  const session = agent?.sessionId
  const stamp = `${agent?.lastText.length}-${agent?.tools.length}-${agent?.status}`
  useEffect(() => {
    if (!open || !session || !oc) return
    const directory = run!.permissions.find((p) => p.sessionId === session)?.directory
    const t = setTimeout(() => {
      oc.messages(directory ?? useStore.getState().project!, session).then(setChat, report)
    }, 250)
    return () => clearTimeout(t)
  }, [open, session, stamp]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!run) return null
  const name = (id: string) => run.agents.find((a) => a.id === id)?.name ?? (id === 'user' ? 'Vos' : 'Sistema')
  const permissions = run.permissions.filter((p) => !agent || p.agentId === agent.id)

  return (
    <div className="pane">
      <div className="scroll">
        {permissions.map((p) => (
          <div key={p.id} className="perm">
            <b>{name(p.agentId)} pide permiso: {p.permission}</b>
            <pre>{p.patterns.join('\n')}</pre>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <button className="primary" disabled={!live} onClick={() => orchestrator!.approve(p.id, 'once').catch(report)}>Permitir</button>
              <button disabled={!live} onClick={() => orchestrator!.approve(p.id, 'always').catch(report)}>Siempre</button>
              <button disabled={!live} onClick={() => orchestrator!.approve(p.id, 'reject').catch(report)}>Rechazar</button>
            </div>
          </div>
        ))}
        {!agent ? (
          <>
            <h3>Equipo</h3>
            {run.agents.map((a) => (
              <button key={a.id} className="item" onClick={() => useStore.setState({ selected: a.id })}>
                {a.name} <span className="muted">· {STATUS[a.status]} · {a.model}</span>
              </button>
            ))}
            <h3>Intercambios</h3>
            {[...run.messages].reverse().slice(0, 40).map((m) => (
              <p key={m.id}><b>{name(m.from)} → {name(m.to)}</b><br /><span className="muted">{m.text.slice(0, 220)}</span></p>
            ))}
          </>
        ) : (
          <>
            <button onClick={() => useStore.setState({ selected: undefined })}>← Equipo</button>
            <h2 style={{ margin: '8px 0 0' }}>{agent.name}</h2>
            <p className="muted">{agent.role} · {STATUS[agent.status]} · {agent.requests} solicitudes · {(agent.tokensIn + agent.tokensOut).toLocaleString('es')} tokens</p>
            <select value={agent.model} disabled={!live || !task} aria-label="Modelo del agente" style={{ width: '100%' }}
              onChange={(e) => orchestrator!.reassign(task!.id, { model: e.target.value })}>
              {models.map((m) => <option key={m}>{m}</option>)}
            </select>
            <div className="row" style={{ flexWrap: 'wrap', marginTop: 8 }}>
              <button disabled={!live || agent.status !== 'working' || !task} onClick={() => orchestrator!.pause(agent.id)}>Pausar</button>
              <button disabled={!live || agent.status !== 'paused'} onClick={() => orchestrator!.resume(agent.id)}>Reanudar</button>
              <button disabled={!live || !task || ['done', 'review', 'cancelled'].includes(task.status)} onClick={() => orchestrator!.cancel(agent.id)}>Cancelar</button>
              <button disabled={!live || !task || !['failed', 'cancelled', 'blocked'].includes(task.status)} onClick={() => orchestrator!.retry(task!.id)}>Reintentar</button>
            </div>
            {agent.error && <p className="error">{agent.error}</p>}
            {task && (
              <>
                <h3>Tarea · {task.status} · intento {task.attempts}</h3>
                <b>{task.title}</b>
                <p className="muted">{task.description}</p>
                {task.files.length > 0 && <p>Archivos: {task.files.join(', ')}</p>}
                {task.result && <><h3>Resultado</h3><pre>{task.result}</pre></>}
              </>
            )}
            <h3>Herramientas</h3>
            {agent.tools.length === 0 && <p className="muted">Todavía no usó herramientas.</p>}
            {[...agent.tools].reverse().map((t) => (
              <details key={t.id} className="tool">
                <summary>{t.status === 'error' ? '✕' : t.status === 'completed' ? '✓' : '…'} {t.tool} {t.title}</summary>
                <pre>{JSON.stringify(t.input, null, 2)}</pre>
                {t.output && <pre>{t.output}</pre>}
              </details>
            ))}
            <h3>Conversación privada</h3>
            <button disabled={!live || !agent.sessionId} onClick={() => setChat(open ? undefined : [])}>{open ? 'Ocultar' : 'Ver conversación'}</button>
            {chat && <Messages messages={chat} />}
          </>
        )}
      </div>
      {agent && live && (
        <form className="composer row" onSubmit={(e) => { e.preventDefault(); if (text.trim()) orchestrator!.intervene(agent.id, text.trim()).then(() => setText(''), report) }}>
          <input style={{ flex: 1 }} value={text} onChange={(e) => setText(e.target.value)} placeholder={`Escribile a ${agent.name}…`} />
          <button disabled={!text.trim()}>Enviar</button>
        </form>
      )}
    </div>
  )
}
