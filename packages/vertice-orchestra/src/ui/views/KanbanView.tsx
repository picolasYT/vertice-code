import type { Run, TaskStatus } from '../../core/types'

const COLUMNS: { label: string; statuses: TaskStatus[] }[] = [
  { label: 'Pendientes', statuses: ['pending'] },
  { label: 'En ejecución', statuses: ['running'] },
  { label: 'En revisión', statuses: ['review'] },
  { label: 'Bloqueadas', statuses: ['blocked', 'failed', 'cancelled'] },
  { label: 'Completadas', statuses: ['done'] },
]

const STATUS: Partial<Record<TaskStatus, string>> = { failed: 'falló', cancelled: 'cancelada', blocked: 'bloqueada' }
const ACTIVITY = { thinking: 'pensando', writing: 'escribiendo', reading: 'leyendo', searching: 'buscando', terminal: 'en la terminal', talking: 'conversando', none: '' }

export default function KanbanView({ run, selected, onSelect }: { run: Run; selected?: string; onSelect: (agentId: string) => void }) {
  return (
    <div className="vkv">
      <style>{`
        .vkv { display: grid; grid-template-columns: repeat(5, minmax(150px, 1fr)); gap: 10px; height: 100%; width: 100%; overflow: auto; padding: 12px; }
        .vkv section { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 8px; min-height: 0; overflow: auto; }
        .vkv h3 { margin: 0 0 8px; }
        .vkv-card { display: block; width: 100%; text-align: left; white-space: normal; background: var(--bg); margin-bottom: 8px; padding: 8px; animation: in .25s ease; overflow-wrap: anywhere; }
        .vkv-card.on { border-color: var(--fg); }
        .vkv-card small { display: block; color: var(--muted); }
      `}</style>
      {COLUMNS.map((column) => {
        const tasks = run.tasks.filter((t) => column.statuses.includes(t.status))
        return (
          <section key={column.label}>
            <h3>{column.label} · {tasks.length}</h3>
            {tasks.map((task) => {
              const agent = run.agents.find((a) => a.id === task.agentId)
              const deps = task.deps.map((d) => run.tasks.find((t) => t.id === d)?.title ?? d)
              return (
                <button key={task.id} className={`vkv-card ${selected === task.agentId ? 'on' : ''}`} onClick={() => onSelect(task.agentId)}>
                  <b>{task.title}</b>
                  <small>{agent?.name} · {agent?.model}</small>
                  {deps.length > 0 && <small>Depende de: {deps.join(', ')}</small>}
                  {task.status === 'running' && agent && <small>{agent.status === 'waiting' ? 'esperando permiso' : agent.status === 'paused' ? 'en pausa' : ACTIVITY[agent.activity]}</small>}
                  {STATUS[task.status] && <small style={{ color: 'var(--err)' }}>{STATUS[task.status]}{task.error ? `: ${task.error}` : ''}</small>}
                  {task.files.length > 0 && <small>{task.files.join(', ')}</small>}
                </button>
              )
            })}
            {!tasks.length && <p className="muted">Sin tareas</p>}
          </section>
        )
      })}
    </div>
  )
}
