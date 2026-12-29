/** Minimal client for the OpenCode HTTP server (`opencode serve`). */
export interface OcEvent {
  directory?: string
  payload: { type: string; properties: any }
}

export class OpenCode {
  constructor(readonly baseUrl: string, private headers: Record<string, string> = {}) {}

  private async req<T>(method: string, path: string, directory?: string, body?: unknown): Promise<T> {
    const url = new URL(path, this.baseUrl)
    if (directory) url.searchParams.set('directory', directory)
    const res = await fetch(url, {
      method,
      headers: { ...this.headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`OpenCode ${method} ${path}: HTTP ${res.status} ${text.slice(0, 300)}`)
    return (text ? JSON.parse(text) : undefined) as T
  }

  health() {
    return this.req<{ healthy: boolean; version: string }>('GET', '/global/health')
  }

  /** Folders OpenCode has already opened, most recent first. */
  async projects(): Promise<string[]> {
    const list = await this.req<{ worktree: string; time: { updated?: number; created: number } }[]>('GET', '/project')
    return list
      .filter((p) => p.worktree && p.worktree !== '/')
      .sort((a, b) => (b.time.updated ?? b.time.created) - (a.time.updated ?? a.time.created))
      .map((p) => p.worktree)
  }

  createSession(directory: string, title: string) {
    return this.req<{ id: string }>('POST', '/session', directory, { title })
  }

  listSessions(directory: string) {
    return this.req<{ id: string; title: string; time: { updated: number } }[]>('GET', '/session', directory)
  }

  deleteSession(directory: string, id: string) {
    return this.req<boolean>('DELETE', `/session/${id}`, directory)
  }

  messages(directory: string, id: string) {
    return this.req<{ info: any; parts: any[] }[]>('GET', `/session/${id}/message`, directory)
  }

  prompt(directory: string, id: string, model: string, parts: unknown[], system?: string, tools?: Record<string, boolean>) {
    return this.req<void>('POST', `/session/${id}/prompt_async`, directory, {
      model: { providerID: 'vertice', modelID: model },
      parts,
      system,
      // Nobody watches a team session to answer a question, and delegation goes through team_delegate.
      tools: { question: false, task: false, ...tools },
    })
  }

  abort(directory: string, id: string) {
    return this.req<boolean>('POST', `/session/${id}/abort`, directory)
  }

  diff(directory: string, id: string) {
    return this.req<{ file: string; patch?: string; additions: number; deletions: number }[]>(
      'GET', `/session/${id}/diff`, directory)
  }

  replyPermission(directory: string, id: string, reply: 'once' | 'always' | 'reject') {
    return this.req<boolean>('POST', `/permission/${id}/reply`, directory, { reply })
  }

  /** Server-sent events for every directory. Reconnects until the returned function is called. */
  subscribe(onEvent: (e: OcEvent) => void, onConnect?: () => void): () => void {
    const ac = new AbortController()
    const loop = async () => {
      while (!ac.signal.aborted) {
        try {
          const res = await fetch(new URL('/global/event', this.baseUrl), { headers: this.headers, signal: ac.signal })
          if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
          onConnect?.()
          const reader = res.body.getReader()
          const decoder = new TextDecoder()
          let buffer = ''
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let end: number
            while ((end = buffer.indexOf('\n\n')) >= 0) {
              const chunk = buffer.slice(0, end)
              buffer = buffer.slice(end + 2)
              if (!chunk.startsWith('data:')) continue
              const event = JSON.parse(chunk.slice(5)) as OcEvent
              if (event.payload) onEvent(event)
            }
          }
        } catch {
          if (ac.signal.aborted) return
        }
        await new Promise((r) => setTimeout(r, 1000))
      }
    }
    void loop()
    return () => ac.abort()
  }
}
