import { useCallback, useEffect, useState } from 'react'
import { invoke, join } from './platform'
import { useStore } from './store'

type Entry = { name: string; dir: boolean }

function Folder({ path, depth, version }: { path: string; depth: number; version: number }) {
  const [entries, setEntries] = useState<Entry[]>([])
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const openFile = useStore((s) => s.openFile)
  useEffect(() => {
    invoke<Entry[]>('list_dir', { path }).then(setEntries, (e) => useStore.setState({ error: String(e) }))
  }, [path, version])
  return (
    <>
      {entries.map((e) => {
        const full = join(path, e.name)
        return (
          <div key={e.name}>
            <button
              className={`item ${openFile === full ? 'on' : ''}`}
              style={{ paddingLeft: 6 + depth * 12 }}
              onClick={() => e.dir ? setOpen({ ...open, [e.name]: !open[e.name] }) : useStore.setState({ openFile: full, center: 'editor' })}
            >
              {e.dir ? (open[e.name] ? '▾ ' : '▸ ') : '· '}{e.name}
            </button>
            {e.dir && open[e.name] && <Folder path={full} depth={depth + 1} version={version} />}
          </div>
        )
      })}
    </>
  )
}

export function Explorer() {
  const project = useStore((s) => s.project)!
  const oc = useStore((s) => s.oc)
  const [version, setVersion] = useState(0)
  const refresh = useCallback(() => setVersion((v) => v + 1), [])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = oc?.subscribe(({ payload }) => {
      if (payload.type !== 'file.edited' && payload.type !== 'session.idle') return
      clearTimeout(timer)
      timer = setTimeout(refresh, 400)
    })
    return () => { stop?.(); clearTimeout(timer) }
  }, [oc, refresh])
  return (
    <div className="pane">
      <div className="bar">
        <b style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{project.split(/[\\/]/).pop()}</b>
        <span className="spacer" />
        <button onClick={refresh} title="Actualizar">↻</button>
      </div>
      <div className="scroll" style={{ padding: 4 }}><Folder path={project} depth={0} version={version} /></div>
    </div>
  )
}
