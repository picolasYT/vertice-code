import { lazy, Suspense, useEffect, useState } from 'react'
import { Group, Panel as Pane, Separator } from 'react-resizable-panels'
import { Explorer } from './Explorer'
import { Orchestra } from './Orchestra'
import { Settings } from './Settings'
import { chooseProject, openProject, saveKey, useStore } from './store'

const Editor = lazy(() => import('./Editor'))

/** Follows OpenCode's light or dark mode. */
function useDark() {
  useEffect(() => {
    const read = () => {
      const scheme = document.documentElement.dataset.colorScheme
      useStore.setState({ dark: scheme ? scheme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches })
    }
    read()
    const observer = new MutationObserver(read)
    observer.observe(document.documentElement, { attributes: true })
    return () => observer.disconnect()
  }, [])
  return useStore((s) => s.dark)
}

function Setup({ onClose }: { onClose: () => void }) {
  const [key, setKey] = useState('')
  const { busy, error } = useStore()
  return (
    <div className="overlay">
      <form className="dialog" onSubmit={(e) => { e.preventDefault(); void saveKey(key) }}>
        <h2>🐧 Vértice Orchestra</h2>
        <p className="muted">Pegá tu API key de Vértice. Se guarda cifrada con la protección de datos de Windows. La app se reinicia para detectar los modelos.</p>
        <input type="password" autoFocus value={key} onChange={(e) => setKey(e.target.value)} placeholder="API key" style={{ width: '100%' }} />
        {error && <p className="error">{error}</p>}
        <p className="row">
          <button className="primary" disabled={!key.trim() || !!busy}>{busy ?? 'Guardar y detectar modelos'}</button>
          <button type="button" onClick={onClose}>Ahora no</button>
        </p>
      </form>
    </div>
  )
}

export function Panel({ onClose }: { onClose: () => void }) {
  const s = useStore()
  const dark = useDark()
  const [settings, setSettings] = useState(false)
  const paths = [...new Set([...(s.project ? [s.project] : []), ...s.recent, ...s.projects])]
  return (
    <div className="vo" data-theme={dark ? 'dark' : 'light'} style={{ height: '100%' }}>
      <div className="app">
        <header className="top">
          <span className="brand">▲ Orchestra</span>
          <select value={s.project ?? ''} onChange={(e) => void openProject(e.target.value)} aria-label="Proyecto" style={{ maxWidth: 320 }}>
            <option value="" disabled>Elegí un proyecto</option>
            {paths.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <button onClick={() => void chooseProject()}>Abrir carpeta</button>
          <span className="spacer" />
          <button className={s.center === 'orchestra' ? 'on' : ''} onClick={() => useStore.setState({ center: 'orchestra' })}>Equipo</button>
          <button className={s.center === 'editor' ? 'on' : ''} disabled={!s.project} onClick={() => useStore.setState({ center: 'editor' })}>Editor</button>
          <button onClick={() => setSettings(true)} disabled={!s.hasKey}>Ajustes del equipo</button>
          <button onClick={onClose}>Volver a OpenCode</button>
        </header>
        {(s.busy || s.error) && s.hasKey && (
          <div className="bar">
            <span className={s.error ? 'error' : 'muted'}>{s.error ?? s.busy}</span>
            {s.error && <button onClick={() => useStore.setState({ error: undefined })}>Cerrar</button>}
          </div>
        )}
        <div className="main">
          {!s.project ? (
            <div style={{ display: 'grid', placeItems: 'center', height: '100%', textAlign: 'center' }}>
              <div>
                <h2>Elegí una carpeta de proyecto</h2>
                <p className="muted">Cada agente trabaja en una copia aislada (git) y vos decidís cuándo aplicar los cambios.</p>
                <button className="primary" onClick={() => void chooseProject()}>Abrir carpeta</button>
              </div>
            </div>
          ) : s.center === 'editor' ? (
            <Group orientation="horizontal" key={s.project}>
              <Pane defaultSize="22%" minSize="160px" collapsible><Explorer /></Pane>
              <Separator className="sep-h" />
              <Pane minSize="40%"><Suspense fallback={null}><Editor /></Suspense></Pane>
            </Group>
          ) : (
            <div className="pane center" key={s.project}><Orchestra /></div>
          )}
        </div>
        {s.ready && !s.hasKey && <Setup onClose={onClose} />}
        {settings && <Settings onClose={() => setSettings(false)} />}
      </div>
    </div>
  )
}
