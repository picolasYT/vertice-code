import MonacoEditor, { DiffEditor, loader } from '@monaco-editor/react'
// Editor core plus syntax highlighting. Monaco's language servers and their workers are
// left out: they cannot be re-bundled by OpenCode's build.
import * as monaco from 'monaco-editor/editor/editor.api'
import 'monaco-editor/languages/definitions/register.all'
import 'monaco-editor/features/find/register'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker&inline'
import { useEffect, useState } from 'react'
import { invoke } from './platform'
import { useStore } from './store'

// Monaco from the bundle: the app must not load code from a CDN.
self.MonacoEnvironment = { getWorker: () => new EditorWorker() }
loader.config({ monaco })

export default function Editor() {
  const { openFile, dark } = useStore()
  const [disk, setDisk] = useState<string>()
  const [draft, setDraft] = useState('')
  const [diff, setDiff] = useState(false)
  const [error, setError] = useState<string>()

  const load = () => {
    if (!openFile) return
    setDisk(undefined)
    setError(undefined)
    invoke<string>('read_file', { path: openFile }).then((c) => { setDisk(c); setDraft(c) }, (e) => setError(String(e)))
  }
  useEffect(load, [openFile])

  const save = () => {
    invoke('write_file', { path: openFile, content: draft }).then(() => { setDisk(draft); setDiff(false) }, (e) => setError(String(e)))
  }

  if (!openFile) return <p className="muted" style={{ padding: 16 }}>Elegí un archivo en el explorador.</p>
  const theme = dark ? 'vs-dark' : 'light'
  const dirty = disk !== undefined && draft !== disk
  return (
    <div className="pane center" onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); if (dirty) save() } }}>
      <div className="bar">
        <span>{openFile.split(/[\\/]/).pop()}{dirty ? ' •' : ''}</span>
        <span className="spacer" />
        <button disabled={!dirty} onClick={() => setDiff(!diff)}>{diff ? 'Editar' : 'Diferencias'}</button>
        <button onClick={load}>Recargar</button>
        <button className="primary" disabled={!dirty} onClick={save}>Guardar</button>
      </div>
      {error && <p className="error" style={{ padding: 10 }}>{error}</p>}
      <div style={{ flex: 1, minHeight: 0 }}>
        {disk === undefined ? null : diff ? (
          <DiffEditor theme={theme} original={disk} modified={draft} options={{ readOnly: true, automaticLayout: true }} />
        ) : (
          <MonacoEditor theme={theme} path={openFile} value={draft} onChange={(v) => setDraft(v ?? '')}
            options={{ automaticLayout: true, minimap: { enabled: false }, fontFamily: 'Geist Mono, monospace' }} />
        )}
      </div>
    </div>
  )
}
