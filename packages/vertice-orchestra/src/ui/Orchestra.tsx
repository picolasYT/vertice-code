import { Component, lazy, Suspense, useState, type ReactNode } from 'react'
import { Group, Panel, Separator } from 'react-resizable-panels'
import type { Run } from '../core/types'
import { Patch } from './Messages'
import { Inspector } from './Inspector'
import { startTeam, useStore, type ViewName } from './store'

type ViewProps = { run: Run; selected?: string; onSelect: (id: string) => void }
const VIEWS: Record<ViewName, { label: string; view: React.LazyExoticComponent<(p: ViewProps) => ReactNode> }> = {
  office: { label: 'Oficina', view: lazy(() => import('./views/OfficeView')) },
  dna: { label: 'ADN', view: lazy(() => import('./views/DnaView')) },
  orbital: { label: 'Orbital', view: lazy(() => import('./views/OrbitalView')) },
  graph: { label: 'Grafo', view: lazy(() => import('./views/GraphView')) },
  kanban: { label: 'Kanban', view: lazy(() => import('./views/KanbanView')) },
}

/** A broken view must never take the running team down with it. */
class Boundary extends Component<{ children: ReactNode }, { error?: string }> {
  state: { error?: string } = {}
  static getDerivedStateFromError(e: Error) { return { error: e.message } }
  render() {
    return this.state.error ? <p className="error" style={{ padding: 16 }}>Esta vista falló: {this.state.error}</p> : this.props.children
  }
}

const RUN_LABEL = { planning: 'Planificando', running: 'En ejecución', paused: 'En pausa', done: 'Completado', failed: 'Con errores', cancelled: 'Cancelado' }

export function Orchestra() {
  const { run, history, view, selected, orchestrator, error, visible } = useStore()
  const [goal, setGoal] = useState('')
  const [diff, setDiff] = useState<string>()
  const [applied, setApplied] = useState<string>()
  const live = !!run && orchestrator?.run.id === run.id
  const active = live && (run.status === 'running' || run.status === 'planning')
  const View = VIEWS[view].view
  const onSelect = (id: string) => useStore.setState({ selected: id })
  const report = (e: unknown) => useStore.setState({ error: String(e instanceof Error ? e.message : e) })
  const tokens = run?.agents.reduce((n, a) => n + a.tokensIn + a.tokensOut, 0) ?? 0
  const requests = run?.agents.reduce((n, a) => n + a.requests, 0) ?? 0

  return (
    <>
      <div className="bar">
        {(Object.keys(VIEWS) as ViewName[]).map((v) => (
          <button key={v} className={view === v ? 'on' : ''} onClick={() => useStore.setState({ view: v })}>{VIEWS[v].label}</button>
        ))}
        <span className="spacer" />
        {run && <span className="muted">{RUN_LABEL[run.status]} · {requests} solicitudes · {tokens.toLocaleString('es')} tokens</span>}
        {history.length > 0 && !active && (
          <select value="" aria-label="Ejecuciones anteriores" style={{ maxWidth: 160 }}
            onChange={(e) => { const r = history.find((h) => h.id === e.target.value); useStore.setState({ run: r, selected: undefined }); setDiff(undefined) }}>
            <option value="" disabled>Anteriores</option>
            {history.map((h) => <option key={h.id} value={h.id}>{h.goal.slice(0, 60)}</option>)}
          </select>
        )}
        {active && <button onClick={() => orchestrator!.cancelRun()}>Cancelar todo</button>}
        {live && run.branch && !active && (
          <>
            <button onClick={() => diff === undefined ? orchestrator!.diff().then(setDiff, report) : setDiff(undefined)}>{diff === undefined ? 'Ver cambios' : 'Ocultar cambios'}</button>
            <button className="primary" disabled={applied === run.id}
              onClick={() => orchestrator!.apply().then(() => setApplied(run.id), report)}>
              {applied === run.id ? 'Aplicado ✓' : 'Aplicar al proyecto'}
            </button>
          </>
        )}
        {run && !active && <button onClick={() => { useStore.setState({ run: undefined, selected: undefined }); setDiff(undefined) }}>Nuevo objetivo</button>}
      </div>

      {!run ? (
        <div className="scroll">
          <div className="msg" style={{ marginTop: 40 }}>
            <h2>🐧 Byte arma el equipo</h2>
            <p className="muted">Describí el objetivo. Byte lo divide en tareas, crea los agentes y los coordina. Cada solicitud a la API gasta créditos.</p>
            <textarea rows={5} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="Desarrollá un juego de supervivencia en Roblox Studio (scripts Luau organizados para Rojo)…" />
            <p><button className="primary" disabled={!goal.trim()} onClick={() => void startTeam(goal.trim())}>Crear equipo y empezar</button></p>
            {error && <p className="error">{error}</p>}
          </div>
        </div>
      ) : (
        <div style={{ flex: 1, minHeight: 0 }}>
          <Group orientation="horizontal">
            <Panel minSize="35%">
              {diff !== undefined ? (
                <div className="pane center"><div className="scroll"><Patch text={diff || 'No hay cambios.'} /></div></div>
              ) : visible && (
                <Boundary key={view}>
                  <Suspense fallback={<p className="muted" style={{ padding: 16 }}>Cargando vista…</p>}>
                    <View run={run} selected={selected} onSelect={onSelect} />
                  </Suspense>
                </Boundary>
              )}
            </Panel>
            <Separator className="sep-h" />
            <Panel defaultSize="30%" minSize="240px" collapsible><Inspector live={live} /></Panel>
          </Group>
        </div>
      )}
    </>
  )
}
