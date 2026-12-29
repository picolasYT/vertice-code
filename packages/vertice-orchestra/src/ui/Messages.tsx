import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

// A link must not replace the application window with a web page.
const NoNavigation = ({ href, children }: { href?: string; children?: React.ReactNode }) => (
  <span title={href}><u>{children}</u> <code className="muted">{href}</code></span>
)

export function Messages({ messages }: { messages: { info: any; parts: any[] }[] }) {
  return (
    <>
      {messages.map((m) => (
        <div key={m.info.id} className={`msg ${m.info.role}`}>
          {m.parts.map((p) => {
            if (p.type === 'text' && !p.synthetic) return <Markdown key={p.id} remarkPlugins={[remarkGfm]} components={{ a: NoNavigation }}>{p.text}</Markdown>
            if (p.type === 'tool') {
              const s = p.state
              return (
                <details key={p.id} className="tool">
                  <summary>{s.status === 'error' ? '✕' : s.status === 'completed' ? '✓' : '…'} {p.tool} {s.title ?? ''}</summary>
                  {s.input && <pre>{JSON.stringify(s.input, null, 2)}</pre>}
                  {(s.output || s.error) && <pre>{s.output ?? s.error}</pre>}
                </details>
              )
            }
            return null
          })}
          {m.info.error && m.info.error.name !== 'MessageAbortedError' && <p className="error">{m.info.error.data?.message ?? m.info.error.name}</p>}
        </div>
      ))}
    </>
  )
}

export function Patch({ text }: { text: string }) {
  return (
    <pre>
      {text.split('\n').map((line, i) => (
        <div key={i} style={{ color: /^\+(?!\+\+)/.test(line) ? 'var(--ok)' : /^-(?!--)/.test(line) ? 'var(--err)' : undefined }}>{line || ' '}</div>
      ))}
    </pre>
  )
}
