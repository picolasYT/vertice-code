import { create } from 'zustand'
import type { Permissions } from '../core/config'
import { OpenCode } from '../core/opencode'
import { Orchestrator } from '../core/orchestrator'
import type { AgentTemplate, Host, Run } from '../core/types'
import { invoke, join, pickFolder } from './platform'

export interface Settings {
  model: string
  directorModel: string
  teamModels: string[]
  maxParallel: number
  permissions: Permissions
  templates: AgentTemplate[]
}

const DEFAULTS: Settings = {
  model: '',
  directorModel: '',
  teamModels: [],
  maxParallel: 3,
  permissions: { edit: 'allow', bash: 'ask', webfetch: 'ask' },
  templates: [],
}
const PREFERRED = ['gpt-6-luna', 'deepseek-v4.1-flash', 'mimo-v2.6-flash']

export type Center = 'editor' | 'orchestra'
export type ViewName = 'office' | 'dna' | 'orbital' | 'graph' | 'kanban'

interface State {
  ready: boolean
  hasKey: boolean
  settings: Settings
  models: string[]
  recent: string[]
  project?: string
  oc?: OpenCode
  busy?: string
  error?: string
  center: Center
  visible: boolean
  dark: boolean
  /** OpenCode's known project folders */
  projects: string[]
  view: ViewName
  openFile?: string
  run?: Run
  /** past runs of this project, read only */
  history: Run[]
  orchestrator?: Orchestrator
  selected?: string
}

export const useStore = create<State>(() => ({
  ready: false, hasKey: false, settings: DEFAULTS, models: [], recent: [],
  center: 'orchestra', visible: false, dark: true, projects: [], view: 'office', history: [],
}))

const set = useStore.setState
const get = useStore.getState
const fail = (e: unknown) => set({ error: e instanceof Error ? e.message : String(e), busy: undefined })

export async function init(server: { url: string; authorization?: string }) {
  set({ oc: new OpenCode(server.url, server.authorization ? { authorization: server.authorization } : {}) })
  try {
    const saved = await invoke<string | null>('db_get', { key: 'settings' })
    const settings: Settings = { ...DEFAULTS, ...(saved ? JSON.parse(saved) : {}) }
    set({ settings, hasKey: await invoke<boolean>('has_api_key'), recent: await invoke<string[]>('recent_projects') })
    if (get().hasKey) await loadModels()
  } catch (e) {
    fail(e)
  }
  set({ ready: true })
}

export async function saveSettings(patch: Partial<Settings>) {
  const settings = { ...get().settings, ...patch }
  set({ settings })
  await invoke('db_set', { key: 'settings', value: JSON.stringify(settings) }).catch(fail)
}

export async function loadModels() {
  const models = await invoke<string[]>('list_models')
  const s = get().settings
  const preferred = PREFERRED.filter((m) => models.includes(m))
  const fallback = preferred[0] ?? models[0]
  set({ models })
  const teamModels = s.teamModels.filter((m) => models.includes(m))
  await saveSettings({
    model: models.includes(s.model) ? s.model : fallback,
    directorModel: models.includes(s.directorModel) ? s.directorModel : fallback,
    teamModels: teamModels.length ? teamModels : preferred.length ? preferred : [fallback],
  })
}

export async function saveKey(key: string) {
  set({ busy: 'Comprobando la API key…', error: undefined })
  try {
    await invoke('set_api_key', { key })
    await loadModels()
    // OpenCode reads the key and the model list when it starts
    set({ busy: 'Reiniciando para aplicar…' })
    await invoke('relaunch')
  } catch (e) {
    fail(e)
  }
}

export async function chooseProject() {
  const path = await pickFolder()
  if (path) await openProject(path)
}

export async function openProject(path: string) {
  const running = get().run
  if (running && (running.status === 'running' || running.status === 'planning')) {
    return fail('Hay un equipo trabajando. Cancelalo antes de cambiar de proyecto.')
  }
  set({ error: undefined })
  try {
    await invoke('open_project', { path })
    if (!get().models.length) await loadModels()
    const history = (await invoke<string[]>('list_runs', { project: path })).map((r) => JSON.parse(r) as Run)
    get().orchestrator?.dispose()
    set({
      project: path, history, run: undefined, orchestrator: undefined, selected: undefined,
      openFile: undefined, center: 'orchestra', recent: await invoke<string[]>('recent_projects'),
    })
  } catch (e) {
    fail(e)
  }
}

let saveTimer: ReturnType<typeof setTimeout> | undefined
function persist(project: string, run: Run) {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    void invoke('save_run', { id: run.id, project, data: JSON.stringify(run) }).catch(fail)
  }, 500)
}

export async function startTeam(goal: string) {
  const { oc, project, settings } = get()
  if (!oc || !project) return
  set({ error: undefined, center: 'orchestra', selected: undefined })
  try {
    const host: Host = {
      workspaceRoot: await invoke<string>('workspace_root'),
      join: (...parts) => parts.reduce(join),
      exec: (cwd, cmd, args) => {
        if (cmd !== 'git') throw new Error('Solo se permite git.')
        return invoke('git', { cwd, args })
      },
    }
    get().orchestrator?.dispose()
    // Events arrive much faster than the screen needs: publish at most 15 times a second.
    let pending: Run | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const publish = (run: Run) => {
      pending = run
      timer ??= setTimeout(() => {
        timer = undefined
        set({ run: pending })
        persist(project, pending!)
      }, 66)
    }
    const orchestrator = new Orchestrator(oc, host, project, {
      directorModel: settings.directorModel,
      models: settings.teamModels,
      maxParallel: settings.maxParallel,
      maxAttempts: Math.max(2, Math.min(3, settings.teamModels.length)),
      templates: settings.templates,
    }, publish)
    set({ orchestrator, run: orchestrator.run })
    const run = await orchestrator.start(goal)
    if (run.error) set({ error: run.error })
  } catch (e) {
    fail(e)
  }
}
