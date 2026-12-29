import '@xyflow/react/dist/style.css'
import './ui/styles.css'
import { createRoot } from 'react-dom/client'
import { Panel } from './ui/Panel'
import { init, openProject, useStore } from './ui/store'

export interface Server { url: string; authorization?: string }

/** Mounted once into OpenCode's window. It stays alive while hidden, so a team keeps working. */
export function mount(element: HTMLElement, server: Server, events: { onClose(): void; onNeedsKey(): void }) {
  const root = createRoot(element)
  root.render(<Panel onClose={events.onClose} />)
  const ready = init(server).then(() => {
    if (!useStore.getState().hasKey) events.onNeedsKey()
  })
  return {
    show(directory?: string) {
      useStore.setState({ visible: true })
      void ready.then(async () => {
        const { project, oc, recent, hasKey } = useStore.getState()
        if (!hasKey || !oc) return
        const known = await oc.projects().catch(() => [])
        useStore.setState({ projects: known })
        const next = directory ?? project ?? recent[0] ?? known[0]
        if (next && next !== project) await openProject(next)
      })
    },
    hide() { useStore.setState({ visible: false }) },
    unmount() { root.unmount() },
  }
}
