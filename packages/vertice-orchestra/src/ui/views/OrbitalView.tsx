import { useEffect, useId, useRef, useState } from 'react'
import type { Run, Agent, Task, TeamMessage } from '../../core/types'

type Props = {
  run: Run
  selected?: string
  onSelect: (agentId: string) => void
}

type Point = { x: number; y: number }
type Flight = { message: TeamMessage; started: number; duration: number }
type Frame = {
  run: Run
  selected?: string
  width: number
  height: number
  clock: number
  reducedMotion: boolean
  flights: Flight[]
}
type Curve = {
  start: Point
  control: Point
  end: Point
  d: string
}

const MESSAGE_WINDOW = 8_000
const FRAME_INTERVAL = 1_000 / 30

const STATUS_LABEL: Record<Agent['status'], string> = {
  idle: 'Inactivo',
  working: 'Trabajando',
  waiting: 'Esperando',
  blocked: 'Bloqueado',
  paused: 'Pausado',
  done: 'Completado',
  error: 'Error',
  cancelled: 'Cancelado',
}

const ACTIVITY_LABEL: Record<Agent['activity'], string> = {
  thinking: 'Pensando',
  writing: 'Escribiendo',
  reading: 'Leyendo',
  searching: 'Buscando',
  terminal: 'Terminal',
  talking: 'Conversando',
  none: '',
}

function statusColor(status: Agent['status']): string {
  switch (status) {
    case 'done':
      return 'var(--ok)'
    case 'blocked':
    case 'waiting':
    case 'paused':
      return 'var(--warn)'
    case 'error':
      return 'var(--err)'
    case 'working':
      return 'var(--fg)'
    default:
      return 'var(--muted)'
  }
}

function shorten(value: string, length: number): string {
  const characters = Array.from(value)
  return characters.length > length
    ? `${characters.slice(0, length - 1).join('')}…`
    : value
}

function curveBetween(from: Point, to: Point, bend: number): Curve {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const distance = Math.hypot(dx, dy)

  if (distance < 1) {
    const start = { x: from.x - 17, y: from.y - 17 }
    const end = { x: from.x + 17, y: from.y - 17 }
    const control = { x: from.x, y: from.y - 112 }
    return {
      start,
      control,
      end,
      d: `M ${start.x} ${start.y} Q ${control.x} ${control.y} ${end.x} ${end.y}`,
    }
  }

  const ux = dx / distance
  const uy = dy / distance
  const padding = Math.min(27, distance * 0.22)
  const start = { x: from.x + ux * padding, y: from.y + uy * padding }
  const end = { x: to.x - ux * padding, y: to.y - uy * padding }
  const control = {
    x: (start.x + end.x) / 2 - uy * bend,
    y: (start.y + end.y) / 2 + ux * bend,
  }

  return {
    start,
    control,
    end,
    d: `M ${start.x} ${start.y} Q ${control.x} ${control.y} ${end.x} ${end.y}`,
  }
}

function pointOnCurve(curve: Curve, t: number): Point {
  const u = 1 - t
  return {
    x:
      u * u * curve.start.x +
      2 * u * t * curve.control.x +
      t * t * curve.end.x,
    y:
      u * u * curve.start.y +
      2 * u * t * curve.control.y +
      t * t * curve.end.y,
  }
}

function Penguin() {
  return (
    <g shapeRendering="crispEdges" pointerEvents="none">
      <rect x="-12" y="-18" width="24" height="5" fill="var(--fg)" />
      <rect x="-17" y="-13" width="34" height="29" fill="var(--fg)" />
      <rect x="-21" y="-2" width="4" height="15" fill="var(--fg)" />
      <rect x="17" y="-2" width="4" height="15" fill="var(--fg)" />
      <rect x="-11" y="-10" width="22" height="23" fill="var(--bg)" />
      <rect x="-9" y="-7" width="5" height="5" fill="var(--fg)" />
      <rect x="4" y="-7" width="5" height="5" fill="var(--fg)" />
      <rect x="-4" y="1" width="8" height="4" fill="var(--muted)" />
      <rect x="-6" y="8" width="12" height="4" fill="var(--line)" />
      <rect x="-15" y="16" width="11" height="5" fill="var(--muted)" />
      <rect x="4" y="16" width="11" height="5" fill="var(--muted)" />
      <rect x="-2" y="-24" width="4" height="6" fill="var(--muted)" />
    </g>
  )
}

export default function OrbitalView({ run, selected, onSelect }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const propsRef = useRef({ run, selected, onSelect })
  propsRef.current = { run, selected, onSelect }

  const uniqueId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const arrowId = `ov-arrow-${uniqueId}`
  const dependencyArrowId = `ov-dependency-${uniqueId}`

  const [frame, setFrame] = useState<Frame>(() => ({
    run,
    selected,
    width: 800,
    height: 600,
    clock: 0,
    reducedMotion: false,
    flights: [],
  }))

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    let disposed = false
    let raf = 0
    let width = container.clientWidth || 800
    let height = container.clientHeight || 600
    let previous = 0
    let lastPaint = -Infinity
    let clock = 0
    let currentRunId = propsRef.current.run.id
    let flights: Flight[] = []
    const seen = new Set<string>()
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      width = entry.contentRect.width
      height = entry.contentRect.height
    })
    observer.observe(container)

    const tick = (now: number) => {
      raf = 0
      if (disposed || document.hidden) return

      if (now - lastPaint >= FRAME_INTERVAL) {
        const props = propsRef.current

        if (props.run.id !== currentRunId) {
          currentRunId = props.run.id
          seen.clear()
          flights = []
          clock = 0
          previous = now
        }

        const elapsed = previous === 0 ? 0 : Math.min(now - previous, 100)
        previous = now
        lastPaint = now
        if (!motion.matches && props.run.status !== 'paused') clock += elapsed

        const wallTime = Date.now()
        for (const message of props.run.messages) {
          if (seen.has(message.id)) continue
          seen.add(message.id)

          const age = wallTime - message.at
          if (age < 0 || age >= MESSAGE_WINDOW) continue

          flights.push({
            message,
            started: now,
            duration: Math.min(2_600, MESSAGE_WINDOW - age),
          })
        }

        flights = flights.filter(({ message, started, duration }) => {
          const age = wallTime - message.at
          return (
            age >= 0 &&
            age < MESSAGE_WINDOW &&
            now - started < duration
          )
        })

        setFrame({
          run: props.run,
          selected: props.selected,
          width,
          height,
          clock,
          reducedMotion: motion.matches,
          flights: flights.map((flight) => ({
            ...flight,
            // Store elapsed time in this immutable render snapshot.
            started: now - flight.started,
          })),
        })
      }

      raf = requestAnimationFrame(tick)
    }

    const handleVisibility = () => {
      if (raf) cancelAnimationFrame(raf)
      raf = 0
      previous = 0
      lastPaint = -Infinity
      if (!document.hidden && !disposed) raf = requestAnimationFrame(tick)
    }

    document.addEventListener('visibilitychange', handleVisibility)
    handleVisibility()

    return () => {
      disposed = true
      if (raf) cancelAnimationFrame(raf)
      observer.disconnect()
      document.removeEventListener('visibilitychange', handleVisibility)
      seen.clear()
      flights = []
    }
  }, [])

  const current = frame.run
  const width = Math.max(640, frame.width)
  const height = Math.max(520, frame.height)
  const center = { x: width / 2, y: (height - 54) / 2 + 18 }
  const director = current.agents.find((agent) => agent.id === 'director')
  const orbiters = current.agents.filter((agent) => agent.id !== 'director')
  const twoRings = orbiters.length > 8
  const radiusX = Math.max(110, width / 2 - 102)
  const radiusY = Math.max(95, (height - 190) / 2)
  const positions = new Map<string, Point>()

  if (director) positions.set(director.id, center)

  const inner = twoRings
    ? orbiters.filter((_, index) => index % 2 === 0)
    : orbiters
  const outer = twoRings
    ? orbiters.filter((_, index) => index % 2 !== 0)
    : []

  const placeRing = (agents: Agent[], ring: number) => {
    const factor = twoRings && ring === 0 ? 0.57 : 1
    const direction = ring === 0 ? 1 : -1
    const rotation = frame.clock / 180_000 * Math.PI * 2 * direction

    agents.forEach((agent, index) => {
      const angle =
        -Math.PI / 2 + (index / Math.max(1, agents.length)) * Math.PI * 2 + rotation
      positions.set(agent.id, {
        x: center.x + Math.cos(angle) * radiusX * factor,
        y: center.y + Math.sin(angle) * radiusY * factor,
      })
    })
  }

  placeRing(inner, 0)
  placeRing(outer, 1)

  const externalEndpoints = new Set<string>()
  for (const message of current.messages) {
    if (message.from === 'user' || message.from === 'system') {
      externalEndpoints.add(message.from)
    }
    if (message.to === 'user' || message.to === 'system') {
      externalEndpoints.add(message.to)
    }
  }
  if (externalEndpoints.has('user')) {
    positions.set('user', { x: 54, y: 78 })
  }
  if (externalEndpoints.has('system')) {
    positions.set('system', { x: width - 54, y: 78 })
  }

  const delegationEdges = new Map<string, { to: string; count: number }>()
  for (const message of current.messages) {
    if (message.kind !== 'delegation' || message.from !== 'director') continue
    const edge = delegationEdges.get(message.to)
    delegationEdges.set(message.to, {
      to: message.to,
      count: (edge?.count ?? 0) + 1,
    })
  }

  const taskById = new Map<string, Task>(
    current.tasks.map((task) => [task.id, task]),
  )
  const dependencies: { source: Task; target: Task; key: string }[] = []
  const dependencyKeys = new Set<string>()
  for (const task of current.tasks) {
    for (const dependencyId of task.deps) {
      const source = taskById.get(dependencyId)
      const key = JSON.stringify([dependencyId, task.id])
      if (!source || dependencyKeys.has(key)) continue
      dependencyKeys.add(key)
      dependencies.push({ source, target: task, key })
    }
  }

  const messageCurve = (message: TeamMessage): Curve | undefined => {
    const from = positions.get(message.from)
    const to = positions.get(message.to)
    if (!from || !to) return undefined
    return curveBetween(
      from,
      to,
      message.kind === 'delegation' && message.from === 'director' ? 0 : 24,
    )
  }

  const focused = (from: string, to: string) =>
    !frame.selected || frame.selected === from || frame.selected === to

  return (
    <div ref={containerRef} className="ov-root">
      <style>{`
        .ov-root {
          width: 100%;
          height: 100%;
          min-width: 0;
          min-height: 0;
          overflow: hidden;
          background: var(--bg);
          color: var(--fg);
          font-family: var(--font);
        }
        .ov-root svg {
          display: block;
          width: 100%;
          height: 100%;
          font-family: var(--font);
        }
        .ov-root text { user-select: none; }
        .ov-root .ov-agent { cursor: pointer; outline: none; }
        .ov-root .ov-focus {
          fill: none;
          stroke: var(--fg);
          stroke-width: 2;
          opacity: 0;
        }
        .ov-root .ov-agent:focus-visible .ov-focus,
        .ov-root .ov-agent:hover .ov-focus { opacity: 1; }
        .ov-root .ov-edge { fill: none; pointer-events: stroke; }
        .ov-root .ov-label {
          paint-order: stroke;
          stroke: var(--bg);
          stroke-width: 4px;
          stroke-linejoin: round;
        }
      `}</style>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="xMidYMid meet"
        role="group"
        aria-label="Vista orbital del equipo de agentes"
      >
        <defs>
          <marker
            id={arrowId}
            viewBox="0 0 8 8"
            refX="7"
            refY="4"
            markerWidth="7"
            markerHeight="7"
            orient="auto"
            markerUnits="userSpaceOnUse"
          >
            <path d="M 1 1 L 7 4 L 1 7" fill="none" stroke="var(--muted)" />
          </marker>
          <marker
            id={dependencyArrowId}
            viewBox="0 0 8 8"
            refX="7"
            refY="4"
            markerWidth="7"
            markerHeight="7"
            orient="auto"
            markerUnits="userSpaceOnUse"
          >
            <path d="M 1 1 L 7 4 L 1 7" fill="none" stroke="var(--line)" />
          </marker>
        </defs>

        <text x="22" y="28" fill="var(--fg)" fontSize="14" fontWeight="600">
          Órbita del equipo
        </text>
        <text
          x={width - 22}
          y="28"
          textAnchor="end"
          fill="var(--muted)"
          fontSize="12"
        >
          {current.agents.length} agentes · {current.tasks.length} tareas ·{' '}
          {current.messages.length} intercambios
        </text>

        {[...(twoRings ? [0.57, 1] : [1])].map((factor) => (
          <ellipse
            key={factor}
            cx={center.x}
            cy={center.y}
            rx={radiusX * factor}
            ry={radiusY * factor}
            fill="none"
            stroke="var(--line)"
            strokeDasharray="2 7"
            opacity="0.6"
          />
        ))}

        <g aria-label="Delegaciones del director">
          {Array.from(delegationEdges.values()).map(({ to, count }) => {
            const fromPoint = positions.get('director')
            const toPoint = positions.get(to)
            if (!fromPoint || !toPoint) return null
            return (
              <path
                key={to}
                className="ov-edge"
                d={curveBetween(fromPoint, toPoint, 0).d}
                stroke="var(--muted)"
                strokeWidth="1.3"
                opacity={focused('director', to) ? 0.65 : 0.15}
                markerEnd={`url(#${arrowId})`}
              >
                <title>{`Byte → ${to}: ${count} delegaciones registradas`}</title>
              </path>
            )
          })}
        </g>

        <g aria-label="Dependencias entre tareas">
          {dependencies.map(({ source, target, key }) => {
            const from = positions.get(source.agentId)
            const to = positions.get(target.agentId)
            if (!from || !to) return null
            return (
              <path
                key={key}
                className="ov-edge"
                d={curveBetween(from, to, 42).d}
                stroke="var(--line)"
                strokeWidth="1.4"
                strokeDasharray="5 5"
                opacity={focused(source.agentId, target.agentId) ? 0.95 : 0.2}
                markerEnd={`url(#${dependencyArrowId})`}
              >
                <title>
                  {`${target.title} depende de ${source.title} (${source.status} → ${target.status})`}
                </title>
              </path>
            )
          })}
        </g>

        <g aria-label="Intercambios recientes" pointerEvents="none">
          {frame.flights.map((flight) => {
            const curve = messageCurve(flight.message)
            if (!curve) return null
            const t = Math.min(1, flight.started / flight.duration)
            const point = pointOnCurve(
              curve,
              frame.reducedMotion ? 0.5 : t,
            )
            const result = flight.message.kind === 'result'
            const intervention = flight.message.kind === 'intervention'
            const color = result
              ? 'var(--ok)'
              : intervention
                ? 'var(--warn)'
                : 'var(--fg)'

            return (
              <g key={flight.message.id}>
                <title>
                  {`${flight.message.from} → ${flight.message.to}: ${flight.message.text}`}
                </title>
                <path
                  d={curve.d}
                  fill="none"
                  stroke="var(--muted)"
                  strokeWidth="1"
                  opacity="0.3"
                />
                <circle
                  cx={point.x}
                  cy={point.y}
                  r={result ? 4.5 : 3.5}
                  fill={color}
                  stroke="var(--bg)"
                  strokeWidth="1.5"
                />
              </g>
            )
          })}
        </g>

        {Array.from(externalEndpoints).map((id) => {
          const point = positions.get(id)
          if (!point) return null
          return (
            <g key={id} transform={`translate(${point.x} ${point.y})`}>
              <rect
                x="-30"
                y="-13"
                width="60"
                height="26"
                rx="5"
                fill="var(--panel)"
                stroke="var(--line)"
              />
              <text
                textAnchor="middle"
                dominantBaseline="central"
                fill="var(--muted)"
                fontSize="11"
              >
                {id === 'user' ? 'Usuario' : 'Sistema'}
              </text>
            </g>
          )
        })}

        {!director && (
          <text
            x={center.x}
            y={center.y}
            textAnchor="middle"
            fill="var(--muted)"
            fontSize="12"
          >
            Sin director
          </text>
        )}

        {current.agents.map((agent) => {
          const point = positions.get(agent.id)
          if (!point) return null
          const isDirector = agent.id === 'director'
          const isSelected = frame.selected === agent.id
          const color = statusColor(agent.status)
          const active = agent.status === 'working'
          const pulse =
            active && !frame.reducedMotion
              ? (Math.sin(frame.clock / 430) + 1) / 2
              : 0
          const name = isDirector ? 'Byte' : agent.name
          const activity = ACTIVITY_LABEL[agent.activity]
          const description =
            activity && active
              ? `${STATUS_LABEL[agent.status]} · ${activity}`
              : STATUS_LABEL[agent.status]

          return (
            <g
              key={agent.id}
              className="ov-agent"
              transform={`translate(${point.x} ${point.y})`}
              role="button"
              tabIndex={0}
              aria-pressed={isSelected}
              aria-label={`${name}, ${agent.role}, ${description}`}
              onClick={() => propsRef.current.onSelect(agent.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  propsRef.current.onSelect(agent.id)
                }
              }}
            >
              <title>
                {`${name}\n${agent.role} · ${agent.model}\n${description}${
                  agent.error ? `\n${agent.error}` : ''
                }`}
              </title>
              <circle r="35" className="ov-focus" />
              {isSelected && (
                <circle
                  r="32"
                  fill="none"
                  stroke="var(--fg)"
                  strokeWidth="2"
                  strokeDasharray="4 3"
                />
              )}
              {active && (
                <circle
                  r={27 + pulse * 4}
                  fill="none"
                  stroke={color}
                  opacity={0.15 + pulse * 0.25}
                />
              )}
              <circle
                r="26"
                fill="var(--panel)"
                stroke={color}
                strokeWidth={active ? 2 : 1.5}
              />
              {isDirector ? (
                <Penguin />
              ) : (
                <g pointerEvents="none">
                  <rect
                    x="-12"
                    y="-12"
                    width="24"
                    height="24"
                    rx="3"
                    fill="var(--bg)"
                    stroke="var(--muted)"
                  />
                  <text
                    y="1"
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill="var(--fg)"
                    fontSize="11"
                    fontWeight="600"
                  >
                    {Array.from(agent.name.trim()).slice(0, 2).join('').toUpperCase()}
                  </text>
                </g>
              )}
              <circle
                cx="20"
                cy="19"
                r="5"
                fill={color}
                stroke="var(--bg)"
                strokeWidth="2"
              />
              <text
                className="ov-label"
                y="47"
                textAnchor="middle"
                fill="var(--fg)"
                fontSize="12"
                fontWeight={isSelected || isDirector ? 600 : 400}
              >
                {shorten(name, 21)}
              </text>
              <text
                className="ov-label"
                y="63"
                textAnchor="middle"
                fill={color}
                fontSize="10"
              >
                {description}
              </text>
            </g>
          )
        })}

        <g transform={`translate(0 ${height - 58})`} aria-label="Leyenda">
          <rect width={width} height="58" fill="var(--panel)" />
          <path d={`M 0 0 H ${width}`} stroke="var(--line)" />
          <g fontSize="10" fill="var(--muted)">
            <path d="M 20 18 H 47" stroke="var(--muted)" />
            <text x="55" y="22">Delegación de Byte</text>
            <path d="M 198 18 H 225" stroke="var(--line)" strokeDasharray="5 4" />
            <text x="233" y="22">Dependencia de tareas</text>
            <circle cx="412" cy="18" r="3.5" fill="var(--fg)" />
            <text x="423" y="22">Mensaje</text>
            <circle cx="501" cy="18" r="3.5" fill="var(--ok)" />
            <text x="512" y="22">Resultado</text>

            <circle cx="23" cy="43" r="3.5" fill="var(--fg)" />
            <text x="33" y="47">Trabajando: pulso</text>
            <circle cx="163" cy="43" r="3.5" fill="var(--ok)" />
            <text x="173" y="47">Completado</text>
            <circle cx="263" cy="43" r="3.5" fill="var(--warn)" />
            <text x="273" y="47">Espera / bloqueo / pausa</text>
            <circle cx="435" cy="43" r="3.5" fill="var(--err)" />
            <text x="445" y="47">Error</text>
            <circle cx="499" cy="43" r="3.5" fill="var(--muted)" />
            <text x="509" y="47">Inactivo / cancelado</text>
          </g>
        </g>
      </svg>
    </div>
  )
}
