export type Role =
  | 'director' | 'architect' | 'programmer' | 'designer'
  | 'researcher' | 'tester' | 'reviewer' | 'optimizer' | 'custom'

export type AgentStatus = 'idle' | 'working' | 'waiting' | 'blocked' | 'paused' | 'done' | 'error' | 'cancelled'
export type TaskStatus = 'pending' | 'running' | 'review' | 'blocked' | 'done' | 'failed' | 'cancelled'
export type RunStatus = 'planning' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled'

/** What the agent is doing right now, derived only from real OpenCode events. */
export type Activity = 'thinking' | 'writing' | 'reading' | 'searching' | 'terminal' | 'talking' | 'none'

export interface ToolCall {
  id: string
  tool: string
  status: 'pending' | 'running' | 'completed' | 'error'
  title: string
  input?: unknown
  output?: string
  at: number
}

export interface Agent {
  id: string
  name: string
  role: Role
  model: string
  instructions: string
  status: AgentStatus
  activity: Activity
  sessionId?: string
  taskId?: string
  tools: ToolCall[]
  tokensIn: number
  tokensOut: number
  requests: number
  lastText: string
  error?: string
}

export interface Task {
  id: string
  title: string
  description: string
  role: Role
  deps: string[]
  status: TaskStatus
  agentId: string
  attempts: number
  result?: string
  error?: string
  files: string[]
}

/** An exchange between two agents. 'user' and 'system' are also valid ends. */
export interface TeamMessage {
  id: string
  from: string
  to: string
  kind: 'delegation' | 'result' | 'message' | 'intervention'
  text: string
  at: number
}

export interface PermissionRequest {
  id: string
  agentId: string
  sessionId: string
  directory: string
  permission: string
  patterns: string[]
}

export interface Run {
  id: string
  goal: string
  status: RunStatus
  agents: Agent[]
  tasks: Task[]
  messages: TeamMessage[]
  permissions: PermissionRequest[]
  createdAt: number
  error?: string
  /** git branch holding the integrated work, when the project uses worktrees */
  branch?: string
}

export interface AgentTemplate {
  id: string
  name: string
  role: Role
  model: string
  instructions: string
}

export interface RunOptions {
  directorModel: string
  /** models the director may assign; the first is the default */
  models: string[]
  maxParallel: number
  maxAttempts: number
  templates: AgentTemplate[]
}

/** Operations the orchestrator needs from the machine it runs on. */
export interface Host {
  exec(cwd: string, cmd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }>
  /** absolute directory where per-run worktrees are created */
  workspaceRoot: string
  join(...parts: string[]): string
}
