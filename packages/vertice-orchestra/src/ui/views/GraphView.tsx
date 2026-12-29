import {
  memo,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import {
  ReactFlow,
  Background,
  Controls,
  Handle,
  Position,
  applyNodeChanges,
  type Node,
  type Edge,
  type NodeProps,
  type OnNodesChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import type { Run, Agent, Task, TeamMessage } from '../../core/types';

type Props = {
  run: Run;
  selected?: string;
  onSelect: (agentId: string) => void;
};

type CardData = {
  kind: 'director' | 'task';
  title: string;
  agentId: string;
  agentName: string;
  model: string;
  status: string;
  statusPrefix: string;
  detail: string;
  isError: boolean;
  files: string[];
  highlighted: boolean;
  selectAgent: (agentId: string) => void;
};

type GraphNode = Node<CardData, 'orchestra'>;
type GraphEdge = Edge;
type Graph = { nodes: GraphNode[]; edges: GraphEdge[] };
type Point = { x: number; y: number };

const DIRECTOR_NODE = 'director';
const CARD_WIDTH = 292;
const CARD_HEIGHT = 248;
const COLUMN_GAP = 370;
const ROW_GAP = 286;
const MESSAGE_LIFETIME = 8_000;
const FRAME_INTERVAL = 1_000 / 30;

const taskNodeId = (id: string): string => `task:${id}`;
const firstLine = (text?: string): string => text?.split(/\r?\n/, 1)[0] ?? '';

function statusTone(status: string): string {
  if (status === 'done') return 'ok';
  if (status === 'failed' || status === 'error') return 'err';
  if (
    status === 'running' ||
    status === 'working' ||
    status === 'review' ||
    status === 'waiting' ||
    status === 'blocked' ||
    status === 'paused'
  ) {
    return 'warn';
  }
  return 'neutral';
}

const OrchestraNode = memo(function OrchestraNode({
  data,
}: NodeProps<GraphNode>) {
  return (
    <div
      className={[
        'vo-graph-card',
        `vo-graph-tone-${statusTone(data.status)}`,
        data.highlighted ? 'vo-graph-card-selected' : '',
      ].join(' ')}
      role="button"
      tabIndex={0}
      aria-label={`${data.title}. ${data.agentName}. ${data.status}`}
      aria-pressed={data.highlighted}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          event.stopPropagation();
          data.selectAgent(data.agentId);
        }
      }}
    >
      {data.kind === 'task' && (
        <Handle
          type="target"
          position={Position.Left}
          isConnectable={false}
        />
      )}

      <div className="vo-graph-card-heading">
        {data.kind === 'director' && (
          <svg
            className="vo-graph-penguin"
            width="28"
            height="32"
            viewBox="0 0 14 16"
            aria-hidden="true"
            shapeRendering="crispEdges"
          >
            <path
              fill="var(--fg)"
              d="M4 0h6v1h2v3h1v7h-1v3h-2v1H4v-1H2v-3H1V4h1V1h2z"
            />
            <path
              fill="var(--bg)"
              d="M4 3h6v4H4zM4 8h6v5H4z"
            />
            <path
              fill="var(--fg)"
              d="M5 4h1v1H5zM8 4h1v1H8z"
            />
            <path
              fill="var(--muted)"
              d="M6 6h2v2H6zM2 14h4v2H2zM8 14h4v2H8z"
            />
          </svg>
        )}
        <div className="vo-graph-heading-text">
          <div className="vo-graph-eyebrow">
            {data.kind === 'director' ? 'DIRECTOR · PINGÜINO ROBÓTICO' : 'TAREA'}
          </div>
          <div className="vo-graph-title" title={data.title}>
            {data.title}
          </div>
        </div>
      </div>

      <div className="vo-graph-agent" title={data.agentName}>
        {data.agentName}
      </div>
      <div className="vo-graph-model" title={data.model || 'Modelo no disponible'}>
        {data.model || 'Modelo: —'}
      </div>

      <div className="vo-graph-status">
        <span className="vo-graph-status-dot" />
        {data.statusPrefix}{data.status}
      </div>

      <div
        className={`vo-graph-detail${data.isError ? ' vo-graph-detail-error' : ''}`}
        title={data.detail}
      >
        {data.detail || '—'}
      </div>

      {data.kind === 'task' && (
        <div
          className="vo-graph-files nodrag nowheel"
          aria-label="Archivos de la tarea"
        >
          <div className="vo-graph-files-heading">
            Archivos · {data.files.length}
          </div>
          {data.files.length === 0 ? (
            <span className="vo-graph-empty">—</span>
          ) : (
            <ul>
              {data.files.map((file, index) => (
                <li key={`${index}:${file}`} title={file}>
                  {file}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <Handle
        type="source"
        position={Position.Right}
        isConnectable={false}
      />
    </div>
  );
});

const NODE_TYPES = { orchestra: OrchestraNode };

/**
 * Kahn por capas. Las referencias externas no generan nodos ficticios.
 * Los ciclos y sus descendientes quedan en una última columna: no existe
 * un orden topológico válido para ese subgrafo.
 */
function dependencyLevels(tasks: Task[]): Map<string, number> {
  const ids = new Set(tasks.map((task) => task.id));
  const pending = new Map<string, number>();
  const children = new Map<string, string[]>();
  const levels = new Map<string, number>();

  for (const task of tasks) {
    const deps = [...new Set(task.deps)].filter((id) => ids.has(id));
    pending.set(task.id, deps.length);
    for (const dep of deps) {
      const list = children.get(dep) ?? [];
      list.push(task.id);
      children.set(dep, list);
    }
  }

  const queue = tasks
    .filter((task) => pending.get(task.id) === 0)
    .map((task) => task.id);

  for (const id of queue) levels.set(id, 0);

  let maximum = 0;
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index];
    if (id === undefined) continue;
    const level = levels.get(id) ?? 0;
    maximum = Math.max(maximum, level);

    for (const child of children.get(id) ?? []) {
      levels.set(child, Math.max(levels.get(child) ?? 0, level + 1));
      const remaining = (pending.get(child) ?? 1) - 1;
      pending.set(child, remaining);
      if (remaining === 0) queue.push(child);
    }
  }

  const visited = new Set(queue);
  for (const task of tasks) {
    if (!visited.has(task.id)) levels.set(task.id, maximum + 1);
  }
  return levels;
}

function buildGraph(
  run: Run,
  selected: string | undefined,
  positions: Map<string, Point>,
  messages: Iterable<TeamMessage>,
  selectAgent: (agentId: string) => void,
): Graph {
  const agents = new Map<string, Agent>(
    run.agents.map((agent) => [agent.id, agent]),
  );
  const taskIds = new Set(run.tasks.map((task) => task.id));
  const director = agents.get('director');
  const levels = dependencyLevels(run.tasks);
  const rows = new Map<number, number>();

  const nodes: GraphNode[] = [
    {
      id: DIRECTOR_NODE,
      type: 'orchestra',
      position: positions.get(DIRECTOR_NODE) ?? { x: 0, y: 0 },
      selected: selected === 'director',
      style: { width: CARD_WIDTH, height: CARD_HEIGHT },
      data: {
        kind: 'director',
        title: 'Byte',
        agentId: 'director',
        agentName: director?.name ?? 'Byte',
        model: director?.model ?? '',
        status: director?.status ?? run.status,
        statusPrefix: director ? '' : 'Ejecución: ',
        detail: director?.error || firstLine(director?.lastText),
        isError: Boolean(director?.error),
        files: [],
        highlighted: selected === 'director',
        selectAgent,
      },
    },
  ];

  for (const task of run.tasks) {
    const agent = agents.get(task.agentId);
    const level = levels.get(task.id) ?? 0;
    const row = rows.get(level) ?? 0;
    rows.set(level, row + 1);

    nodes.push({
      id: taskNodeId(task.id),
      type: 'orchestra',
      position: positions.get(taskNodeId(task.id)) ?? {
        x: (level + 1) * COLUMN_GAP,
        y: row * ROW_GAP,
      },
      selected: selected !== undefined && selected === task.agentId,
      style: { width: CARD_WIDTH, height: CARD_HEIGHT },
      data: {
        kind: 'task',
        title: task.title,
        agentId: task.agentId,
        agentName: agent?.name || task.agentId || 'Sin agente asignado',
        model: agent?.model ?? '',
        status: task.status,
        statusPrefix: '',
        detail: task.error || firstLine(task.result),
        isError: Boolean(task.error),
        files: [...task.files],
        highlighted: selected !== undefined && selected === task.agentId,
        selectAgent,
      },
    });
  }

  const edges: GraphEdge[] = [];
  for (const task of run.tasks) {
    for (const dep of new Set(task.deps)) {
      if (!taskIds.has(dep)) continue;
      edges.push({
        id: `dependency:${JSON.stringify([dep, task.id])}`,
        source: taskNodeId(dep),
        target: taskNodeId(task.id),
        animated: task.status === 'running',
        className: 'vo-graph-dependency',
        style: { stroke: 'var(--muted)', strokeWidth: 1.5 },
      });
    }

    if (task.deps.length === 0) {
      edges.push({
        id: `delegation:${task.id}`,
        source: DIRECTOR_NODE,
        target: taskNodeId(task.id),
        animated: task.status === 'running',
        className: 'vo-graph-delegation',
        style: {
          stroke: 'var(--line)',
          strokeWidth: 1.5,
          strokeDasharray: '5 5',
        },
      });
    }
  }

  const endpoint = (agentId: string): string | undefined => {
    if (agentId === 'director') return DIRECTOR_NODE;
    if (agentId === 'user' || agentId === 'system') return undefined;

    const assignedTask = agents.get(agentId)?.taskId;
    if (assignedTask && taskIds.has(assignedTask)) {
      return taskNodeId(assignedTask);
    }

    const task = run.tasks.find((candidate) => candidate.agentId === agentId);
    return task ? taskNodeId(task.id) : undefined;
  };

  for (const message of messages) {
    const source = endpoint(message.from);
    const target = endpoint(message.to);
    if (!source || !target) continue;

    edges.push({
      id: `message:${message.id}`,
      source,
      target,
      animated: true,
      className: 'vo-graph-message',
      label: message.kind,
      data: { messageId: message.id, text: message.text },
      style: {
        stroke: 'var(--fg)',
        strokeWidth: 2,
        strokeDasharray: '2 9',
      },
      labelStyle: {
        fill: 'var(--fg)',
        fontFamily: 'var(--font)',
        fontSize: 10,
      },
      labelBgStyle: { fill: 'var(--panel)' },
      labelBgPadding: [5, 3],
      interactionWidth: 16,
      zIndex: 2,
    });
  }

  return { nodes, edges };
}

export default function GraphView({ run, selected, onSelect }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const propsRef = useRef({ run, selected, onSelect });
  propsRef.current = { run, selected, onSelect };

  const positionsRef = useRef(new Map<string, Point>());
  const selectRef = useRef((agentId: string) => {
    if (agentId) propsRef.current.onSelect(agentId);
  });

  const [graph, setGraph] = useState<Graph>(() =>
    buildGraph(
      run,
      selected,
      positionsRef.current,
      [],
      selectRef.current,
    ),
  );
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [hidden, setHidden] = useState(
    () => typeof document !== 'undefined' && document.hidden,
  );

  const onNodesChange: OnNodesChange<GraphNode> = (changes) => {
    for (const change of changes) {
      if (change.type === 'position' && change.position) {
        positionsRef.current.set(change.id, { ...change.position });
      }
    }

    // La selección pertenece a las props; React Flow conserva sus medidas
    // y posiciones sin reemplazar la escena durante el streaming.
    const applicable = changes.filter((change) => change.type !== 'select');
    if (applicable.length > 0) {
      setGraph((current) => ({
        ...current,
        nodes: applyNodeChanges(applicable, current.nodes),
      }));
    }
  };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const measure = () => {
      const width = host.clientWidth;
      const height = host.clientHeight;
      setSize((previous) =>
        previous.width === width && previous.height === height
          ? previous
          : { width, height },
      );
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let disposed = false;
    let frame: number | null = null;
    let lastFrame = -Infinity;
    let previousRun: Run | undefined;
    let previousSelected: string | undefined;
    let runId = propsRef.current.run.id;

    const seen = new Set<string>();
    const active = new Map<string, TeamMessage>();

    const tick = (timestamp: number) => {
      frame = null;
      if (disposed || document.hidden) return;

      if (timestamp - lastFrame >= FRAME_INTERVAL) {
        lastFrame = timestamp;
        const current = propsRef.current;
        const now = Date.now();
        let dirty =
          previousRun !== current.run ||
          previousSelected !== current.selected;

        if (runId !== current.run.id) {
          runId = current.run.id;
          positionsRef.current.clear();
          seen.clear();
          active.clear();
          dirty = true;
        }

        for (const message of current.run.messages) {
          if (seen.has(message.id)) continue;
          seen.add(message.id);

          const age = now - message.at;
          if (age >= 0 && age < MESSAGE_LIFETIME) {
            active.set(message.id, message);
            dirty = true;
          }
        }

        const presentMessages = new Set(
          current.run.messages.map((message) => message.id),
        );
        for (const [id, message] of active) {
          if (
            now - message.at >= MESSAGE_LIFETIME ||
            !presentMessages.has(id)
          ) {
            active.delete(id);
            dirty = true;
          }
        }

        if (dirty) {
          const validNodes = new Set([
            DIRECTOR_NODE,
            ...current.run.tasks.map((task) => taskNodeId(task.id)),
          ]);
          for (const id of positionsRef.current.keys()) {
            if (!validNodes.has(id)) positionsRef.current.delete(id);
          }

          const next = buildGraph(
            current.run,
            current.selected,
            positionsRef.current,
            active.values(),
            selectRef.current,
          );

          setGraph((previous) => {
            const existing = new Map(
              previous.nodes.map((node) => [node.id, node]),
            );
            return {
              ...next,
              nodes: next.nodes.map((node) => {
                const old = existing.get(node.id);
                return old ? { ...old, ...node } : node;
              }),
            };
          });

          previousRun = current.run;
          previousSelected = current.selected;
        }
      }

      frame = requestAnimationFrame(tick);
    };

    const onVisibilityChange = () => {
      setHidden(document.hidden);
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      if (!document.hidden && !disposed) {
        lastFrame = -Infinity;
        frame = requestAnimationFrame(tick);
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    if (!document.hidden) frame = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      if (frame !== null) cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      active.clear();
      seen.clear();
    };
  }, []);

  const flowStyle: CSSProperties = {
    width: size.width,
    height: size.height,
    background: 'var(--bg)',
    color: 'var(--fg)',
    fontFamily: 'var(--font)',
  };

  return (
    <div
      ref={hostRef}
      className={`vo-graph${hidden ? ' vo-graph-paused' : ''}`}
      aria-label="Grafo interactivo de agentes y tareas"
    >
      <style>{`
        .vo-graph {
          position: relative;
          width: 100%;
          height: 100%;
          min-width: 0;
          min-height: 0;
          overflow: hidden;
          background: var(--bg);
          color: var(--fg);
          font-family: var(--font);
        }
        .vo-graph *, .vo-graph *::before, .vo-graph *::after {
          box-sizing: border-box;
        }
        .vo-graph .react-flow {
          --xy-background-color: var(--bg);
          --xy-edge-stroke: var(--muted);
          --xy-connectionline-stroke: var(--fg);
          --xy-controls-button-background-color: var(--panel);
          --xy-controls-button-background-color-hover: var(--bg);
          --xy-controls-button-color: var(--fg);
          --xy-controls-button-color-hover: var(--fg);
          --xy-controls-button-border-color: var(--line);
          --xy-controls-box-shadow: none;
          --xy-attribution-background-color: var(--panel);
          --xy-attribution-color: var(--muted);
        }
        .vo-graph .react-flow__node-orchestra {
          border: 0;
          padding: 0;
          border-radius: 0;
          background: none;
          font-family: var(--font);
        }
        .vo-graph-card {
          width: ${CARD_WIDTH}px;
          height: ${CARD_HEIGHT}px;
          padding: 15px;
          border: 1px solid var(--line);
          background: var(--panel);
          color: var(--fg);
          font-size: 12px;
          cursor: grab;
          overflow: hidden;
        }
        .vo-graph-card:active { cursor: grabbing; }
        .vo-graph-card-selected {
          border-color: var(--fg);
          outline: 2px solid var(--fg);
          outline-offset: 3px;
        }
        .vo-graph-card:focus-visible {
          outline: 2px solid var(--fg);
          outline-offset: 3px;
        }
        .vo-graph-card-heading {
          display: flex;
          align-items: center;
          gap: 10px;
          min-height: 40px;
          margin-bottom: 8px;
        }
        .vo-graph-penguin { flex-shrink: 0; }
        .vo-graph-heading-text { min-width: 0; }
        .vo-graph-eyebrow {
          margin-bottom: 4px;
          font-size: 9px;
          letter-spacing: .08em;
          color: var(--muted);
        }
        .vo-graph-title {
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
          font-size: 14px;
          line-height: 18px;
          font-weight: 650;
        }
        .vo-graph-agent, .vo-graph-model, .vo-graph-detail {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          line-height: 19px;
        }
        .vo-graph-agent { font-weight: 550; }
        .vo-graph-model { font-size: 11px; color: var(--muted); }
        .vo-graph-status {
          display: flex;
          align-items: center;
          gap: 7px;
          margin: 9px 0;
          font-size: 11px;
          color: var(--muted);
        }
        .vo-graph-status-dot {
          width: 6px;
          height: 6px;
          flex-shrink: 0;
          background: var(--muted);
        }
        .vo-graph-tone-ok .vo-graph-status { color: var(--ok); }
        .vo-graph-tone-ok .vo-graph-status-dot { background: var(--ok); }
        .vo-graph-tone-warn .vo-graph-status { color: var(--warn); }
        .vo-graph-tone-warn .vo-graph-status-dot { background: var(--warn); }
        .vo-graph-tone-err .vo-graph-status { color: var(--err); }
        .vo-graph-tone-err .vo-graph-status-dot { background: var(--err); }
        .vo-graph-detail { color: var(--muted); font-size: 11px; }
        .vo-graph-detail-error { color: var(--err); }
        .vo-graph-files {
          height: 66px;
          margin-top: 9px;
          padding-top: 7px;
          overflow: auto;
          border-top: 1px solid var(--line);
          scrollbar-width: thin;
          scrollbar-color: var(--muted) var(--panel);
          cursor: default;
        }
        .vo-graph-files-heading {
          color: var(--muted);
          font-size: 10px;
          margin-bottom: 4px;
        }
        .vo-graph-files ul { list-style: none; padding: 0; margin: 0; }
        .vo-graph-files li {
          font-size: 10px;
          line-height: 16px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .vo-graph-empty { color: var(--muted); }
        .vo-graph .react-flow__handle {
          width: 7px;
          height: 7px;
          border: 1px solid var(--panel);
          border-radius: 0;
          background: var(--muted);
        }
        .vo-graph .react-flow__controls {
          border: 1px solid var(--line);
          box-shadow: none;
        }
        .vo-graph .react-flow__controls-button {
          width: 30px;
          height: 30px;
          color: var(--fg);
          background: var(--panel);
          border-bottom: 1px solid var(--line);
        }
        .vo-graph .react-flow__controls-button:hover {
          background: var(--bg);
        }
        .vo-graph .react-flow__controls-button svg { fill: currentColor; }
        .vo-graph .react-flow__edge.animated path.react-flow__edge-path {
          animation: vo-graph-dash 1s steps(30, end) infinite;
        }
        .vo-graph-paused .react-flow__edge.animated path.react-flow__edge-path {
          animation-play-state: paused;
        }
        @keyframes vo-graph-dash {
          from { stroke-dashoffset: 22; }
          to { stroke-dashoffset: 0; }
        }
        @media (prefers-reduced-motion: reduce) {
          .vo-graph .react-flow__edge.animated path.react-flow__edge-path {
            animation: none;
          }
        }
      `}</style>

      {size.width > 0 && size.height > 0 && (
        <ReactFlow<GraphNode, GraphEdge>
          nodes={graph.nodes}
          edges={graph.edges}
          nodeTypes={NODE_TYPES}
          onNodesChange={onNodesChange}
          onNodeClick={(_, node) => selectRef.current(node.data.agentId)}
          nodesConnectable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          nodesDraggable
          fitView
          fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
          minZoom={0.15}
          maxZoom={2}
          style={flowStyle}
          defaultEdgeOptions={{ type: 'smoothstep' }}
          deleteKeyCode={null}
          aria-label="Dependencias y delegaciones de tareas"
        >
          <Background gap={24} size={1} color="var(--line)" />
          <Controls showInteractive={false} />
        </ReactFlow>
      )}
    </div>
  );
}
