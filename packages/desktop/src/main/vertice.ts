/**
 * Vértice Orchestra's side of the main process: the API key, the provider configuration
 * handed to the OpenCode sidecar, and the git, file and storage commands the panel uses.
 */
import { opencodeConfig } from "@vertice/orchestra/config"
import { execFile } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { app, BrowserWindow, dialog, ipcMain, net, safeStorage } from "electron"

const API = "https://vertice-api-u7tm.onrender.com/v1"
const PREFERRED = ["gpt-6-luna", "deepseek-v4.1-flash", "mimo-v2.6-flash"]

const roots = new Set<string>()
let database: DatabaseSync | undefined

const userData = (...parts: string[]) => path.join(app.getPath("userData"), ...parts)
const keyFile = () => userData("vertice-key.bin")
const workspaces = () => userData("worktrees")

function db() {
  if (database) return database
  database = new DatabaseSync(userData("orchestra.db"))
  database.exec(`
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS projects(path TEXT PRIMARY KEY, opened_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, project TEXT NOT NULL, updated_at INTEGER NOT NULL, data TEXT NOT NULL);
  `)
  return database
}

const setting = (key: string) =>
  (db().prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null
const putSetting = (key: string, value: string) =>
  db().prepare("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value)

function readKey() {
  if (!existsSync(keyFile())) return ""
  const bytes = readFileSync(keyFile())
  return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(bytes) : ""
}

function writeKey(key: string) {
  if (!key.trim()) throw new Error("La API key está vacía.")
  if (!safeStorage.isEncryptionAvailable()) throw new Error("El sistema no ofrece cifrado para guardar la clave.")
  writeFileSync(keyFile(), safeStorage.encryptString(key.trim()), { mode: 0o600 })
}

async function api(endpoint: string, body?: unknown, timeout = 120_000) {
  const key = readKey()
  if (!key) throw new Error("No hay una API key guardada.")
  // Chromium's network stack follows the system proxy and certificates.
  const response = await net.fetch(`${API}${endpoint}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(timeout),
  })
  const data = (await response.json().catch(() => ({}))) as any
  if (!response.ok) throw new Error(data?.error?.message ?? `Vértice API respondió HTTP ${response.status}`)
  return data
}

async function listModels(timeout?: number): Promise<string[]> {
  const data = await api("/models", undefined, timeout)
  const models = (data.data as { id: string }[]).map((m) => m.id)
  if (!models.length) throw new Error("Vértice API no devolvió modelos.")
  putSetting("models", JSON.stringify(models))
  return models
}

/** Two turns with a tool: an agent model must call the tool and accept its result. */
async function checkModel(model: string) {
  const tools = [{ type: "function", function: { name: "ping", description: "Returns pong", parameters: { type: "object", properties: {} } } }]
  const messages: unknown[] = [{ role: "user", content: "Call the ping tool." }]
  const first = await api("/chat/completions", { model, messages, tools })
  const message = first.choices?.[0]?.message
  const id = message?.tool_calls?.[0]?.id
  if (!id) throw new Error("El modelo no usa herramientas.")
  await api("/chat/completions", { model, tools, messages: [...messages, message, { role: "tool", tool_call_id: id, content: "pong" }] })
}

/** Must run before the OpenCode sidecar is spawned: it inherits this environment. */
export async function prepareVertice() {
  mkdirSync(userData(), { recursive: true })

  // Keep this app's sessions and cache apart from a separately installed OpenCode.
  process.env.XDG_DATA_HOME = userData("data")
  process.env.XDG_CACHE_HOME = userData("cache")

  // The team_send and team_delegate tools. Copied so OpenCode can write next to them.
  const bundled = app.isPackaged
    ? path.join(process.resourcesPath, "opencode-config")
    : path.resolve(app.getAppPath(), "../vertice-orchestra/resources")
  const configDir = userData("opencode-config")
  cpSync(bundled, configDir, { recursive: true })
  process.env.OPENCODE_CONFIG_DIR = configDir

  const key = readKey()
  if (!key) return
  process.env.VERTICE_API_KEY = key

  const models = await listModels(15_000).catch(() => JSON.parse(setting("models") ?? "[]") as string[])
  if (!models.length) return
  const settings = JSON.parse(setting("settings") ?? "{}")
  const preferred = [settings.model, ...PREFERRED].find((m) => models.includes(m)) ?? models[0]
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify(
    opencodeConfig([preferred, ...models.filter((m) => m !== preferred)], settings.permissions ?? { edit: "allow", bash: "ask", webfetch: "ask" }),
  )
}

/** Resolves a path and rejects anything outside the opened projects and agent worktrees. */
function allowed(target: string) {
  const full = path.resolve(target)
  let existing = full
  while (!existsSync(existing) && path.dirname(existing) !== existing) existing = path.dirname(existing)
  const real = path.join(realpathSync(existing), path.relative(existing, full))
  mkdirSync(workspaces(), { recursive: true })
  const inside = [...roots, workspaces()].some((root) => {
    const relative = path.relative(realpathSync(root), real)
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))
  })
  if (!inside) throw new Error("La ruta está fuera de los proyectos abiertos.")
  return full
}

function git(cwd: string, args: string[]) {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd: allowed(cwd), maxBuffer: 20_000_000, windowsHide: true }, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") return reject(new Error(`No se pudo ejecutar git (¿está instalado?): ${error.message}`))
      resolve({ code: error ? Number(error.code) : 0, stdout, stderr })
    })
  })
}

const commands: Record<string, (args: any, relaunch: () => void) => unknown> = {
  has_api_key: () => !!readKey(),
  set_api_key: (a) => writeKey(a.key),
  delete_api_key: () => rmSync(keyFile(), { force: true }),
  list_models: () => listModels(),
  check_model: (a) => checkModel(a.model),
  relaunch: (_a, relaunch) => relaunch(),
  workspace_root: () => workspaces(),
  open_project: (a) => {
    if (!statSync(a.path).isDirectory()) throw new Error("La carpeta no existe.")
    roots.add(path.resolve(a.path))
    db().prepare("INSERT INTO projects(path, opened_at) VALUES(?, ?) ON CONFLICT(path) DO UPDATE SET opened_at = excluded.opened_at")
      .run(a.path, Date.now())
  },
  recent_projects: () =>
    (db().prepare("SELECT path FROM projects ORDER BY opened_at DESC LIMIT 12").all() as { path: string }[]).map((r) => r.path),
  pick_folder: async () => {
    const window = BrowserWindow.getFocusedWindow()
    const options = { properties: ["openDirectory" as const, "createDirectory" as const] }
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    return result.filePaths[0] ?? null
  },
  git: (a) => git(a.cwd, a.args),
  list_dir: (a) =>
    readdirSync(allowed(a.path), { withFileTypes: true })
      .filter((e) => e.name !== ".git" && e.name !== "node_modules")
      .map((e) => ({ name: e.name, dir: e.isDirectory() }))
      .sort((x, y) => Number(y.dir) - Number(x.dir) || x.name.localeCompare(y.name)),
  read_file: (a) => {
    const file = allowed(a.path)
    if (statSync(file).size > 2_000_000) throw new Error("El archivo supera los 2 MB.")
    return readFileSync(file, "utf8")
  },
  write_file: (a) => writeFileSync(allowed(a.path), a.content),
  db_get: (a) => setting(a.key),
  db_set: (a) => void putSetting(a.key, a.value),
  save_run: (a) =>
    void db().prepare(
      "INSERT INTO runs(id, project, updated_at, data) VALUES(?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
    ).run(a.id, a.project, Date.now(), a.data),
  list_runs: (a) =>
    (db().prepare("SELECT data FROM runs WHERE project = ? ORDER BY updated_at DESC LIMIT 20").all(a.project) as { data: string }[])
      .map((r) => r.data),
}

export function registerVerticeHandlers(relaunch: () => void) {
  ipcMain.handle("vertice", async (event, command: string, args: unknown) => {
    const url = event.senderFrame?.url ?? ""
    const trusted = url.startsWith("oc://renderer") || (!app.isPackaged && url.startsWith("http://localhost:"))
    if (!trusted) throw new Error("Origen no permitido.")
    if (!Object.hasOwn(commands, command)) throw new Error(`Comando desconocido: ${command}`)
    return commands[command](args ?? {}, relaunch)
  })
}
