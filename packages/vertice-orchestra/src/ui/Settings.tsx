import { useState } from 'react'
import type { PermissionMode } from '../core/config'
import type { AgentTemplate, Role } from '../core/types'
import { invoke } from './platform'
import { saveKey, saveSettings, useStore } from './store'

const ROLES: Role[] = ['architect', 'programmer', 'designer', 'researcher', 'tester', 'reviewer', 'optimizer', 'custom']
const MODES: Record<PermissionMode, string> = { allow: 'Permitir', ask: 'Preguntar', deny: 'Bloquear' }

export function Settings({ onClose }: { onClose: () => void }) {
  const { settings, models, busy, error, run } = useStore()
  const running = run?.status === 'running' || run?.status === 'planning'
  const [key, setKey] = useState('')
  const [checks, setChecks] = useState<Record<string, string>>({})
  const [draft, setDraft] = useState<AgentTemplate>({ id: '', name: '', role: 'programmer', model: '', instructions: '' })

  const check = async (model: string) => {
    setChecks((c) => ({ ...c, [model]: '…' }))
    const result = await invoke('check_model', { model }).then(() => '✓ sirve para agentes', (e) => `✕ ${e}`)
    setChecks((c) => ({ ...c, [model]: result }))
  }

  const permissions = async (patch: Partial<typeof settings.permissions>) => {
    await saveSettings({ permissions: { ...settings.permissions, ...patch } })
  }

  const close = () => onClose()

  const toggle = (m: string) => {
    const teamModels = settings.teamModels.includes(m) ? settings.teamModels.filter((x) => x !== m) : [...settings.teamModels, m]
    if (teamModels.length) void saveSettings({ teamModels })
  }

  const select = (value: string, onChange: (v: string) => void, label: string) => (
    <>
      <label>{label}</label>
      <select value={value} onChange={(e) => onChange(e.target.value)} style={{ width: '100%' }}>
        {models.map((m) => <option key={m}>{m}</option>)}
      </select>
    </>
  )

  return (
    <div className="overlay" onClick={() => close()}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <div className="row"><h2 style={{ margin: 0 }}>Ajustes</h2><span className="spacer" /><button onClick={() => close()}>Cerrar</button></div>

        <h3>API key de Vértice</h3>
        <div className="row">
          <input type="password" style={{ flex: 1 }} value={key} onChange={(e) => setKey(e.target.value)} placeholder="Reemplazar la clave guardada" />
          <button disabled={!key.trim() || !!busy} onClick={() => void saveKey(key).then(() => setKey(''))}>Guardar</button>
          <button onClick={() => void invoke('delete_api_key').then(() => invoke('relaunch'))}>Borrar</button>
        </div>
        {error && <p className="error">{error}</p>}

        <h3>Modelos ({models.length})</h3>
        {select(settings.model, (model) => void saveSettings({ model }), 'Modelo por defecto de OpenCode (al reiniciar)')}
        {select(settings.directorModel, (directorModel) => void saveSettings({ directorModel }), 'Director (Byte)')}
        <label>Modelos que el equipo puede usar (también son el respaldo si uno falla)</label>
        <div className="checks">
          {models.map((m) => (
            <label key={m}><input type="checkbox" checked={settings.teamModels.includes(m)} onChange={() => toggle(m)} />{m}</label>
          ))}
        </div>
        <p className="row" style={{ flexWrap: 'wrap' }}>
          <button onClick={() => void Promise.all(settings.teamModels.map(check))}>Comprobar modelos elegidos</button>
          <span className="muted">Gasta 2 solicitudes por modelo.</span>
        </p>
        {Object.entries(checks).map(([m, r]) => <div key={m}>{m}: <span className={r.startsWith('✕') ? 'error' : 'muted'}>{r}</span></div>)}

        <label>Máximo de agentes simultáneos: {settings.maxParallel}</label>
        <input type="range" min={1} max={8} value={settings.maxParallel} onChange={(e) => void saveSettings({ maxParallel: Number(e.target.value) })} />

        <h3>Permisos de los agentes</h3>
        {(['edit', 'bash', 'webfetch'] as const).map((p) => (
          <div key={p} className="row" style={{ marginBottom: 4 }}>
            <span style={{ width: 150 }}>{{ edit: 'Editar archivos', bash: 'Ejecutar comandos', webfetch: 'Leer la web' }[p]}</span>
            <select value={settings.permissions[p]} onChange={(e) => void permissions({ [p]: e.target.value as PermissionMode })}>
              {Object.entries(MODES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
        ))}

        <p className="row">
          <button disabled={running} onClick={() => void invoke('relaunch')}>Reiniciar para aplicar permisos</button>
          {running && <span className="muted">Hay un equipo trabajando.</span>}
        </p>

        <h3>Agentes personalizados</h3>
        {settings.templates.map((t) => (
          <div key={t.id} className="row">
            <span style={{ flex: 1 }}><b>{t.name}</b> <span className="muted">{t.role} · {t.model || 'modelo automático'}</span></span>
            <button onClick={() => setDraft(t)}>Editar</button>
            <button onClick={() => void saveSettings({ templates: settings.templates.filter((x) => x.id !== t.id) })}>Borrar</button>
          </div>
        ))}
        <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
          <input placeholder="Nombre" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          <select value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value as Role })}>
            {ROLES.map((r) => <option key={r}>{r}</option>)}
          </select>
          <select value={draft.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })} style={{ maxWidth: 190 }}>
            <option value="">modelo automático</option>
            {models.map((m) => <option key={m}>{m}</option>)}
          </select>
        </div>
        <textarea rows={3} placeholder="Instrucciones" value={draft.instructions} onChange={(e) => setDraft({ ...draft, instructions: e.target.value })} />
        <button disabled={!draft.name.trim()} onClick={() => {
          const saved = { ...draft, id: draft.id || crypto.randomUUID() }
          void saveSettings({ templates: [...settings.templates.filter((x) => x.id !== saved.id), saved] })
          setDraft({ id: '', name: '', role: 'programmer', model: '', instructions: '' })
        }}>{draft.id ? 'Guardar cambios' : 'Crear agente'}</button>
      </div>
    </div>
  )
}
