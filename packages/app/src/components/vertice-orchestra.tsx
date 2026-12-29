import { createSignal, onMount, Show } from "solid-js"
import { Portal } from "solid-js/web"
import { useServer } from "@/context/server"
import "@vertice/orchestra/style.css"

type Handle = { show(directory?: string): void; hide(): void }

// Module state: the panel (and a running team) survives the title bar being rebuilt.
let host: HTMLDivElement | undefined
let handle: Promise<Handle> | undefined
const [open, setOpen] = createSignal(false)

function hide() {
  setOpen(false)
  if (host) host.style.display = "none"
  void handle?.then((h) => h.hide())
}

export function OrchestraButton() {
  const server = useServer()
  const available = () => "vertice" in window

  const load = () => {
    const http = server.current?.http
    if (!http) return
    if (!host) {
      host = document.createElement("div")
      host.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:40;display:none;-webkit-app-region:no-drag"
      document.body.appendChild(host)
    }
    handle ??= import("@vertice/orchestra").then(({ mount }) =>
      mount(
        host!,
        {
          url: http.url,
          authorization: http.password ? `Basic ${btoa(`${http.username ?? "opencode"}:${http.password}`)}` : undefined,
        },
        { onClose: hide, onNeedsKey: show },
      ),
    )
    return handle
  }

  function show() {
    const panel = load()
    if (!panel) return
    const titlebar = document.querySelector("header")
    host!.style.top = `${titlebar?.getBoundingClientRect().bottom ?? 40}px`
    host!.style.display = "block"
    setOpen(true)
    void panel.then((h) => h.show())
  }

  // Load at start so a missing API key is asked for right away.
  onMount(() => {
    if (available()) void load()
  })

  return (
    <Show when={available()}>
      <Portal mount={document.body}>
        <button
          type="button"
          aria-pressed={open()}
          onClick={() => (open() ? hide() : show())}
          style={{
            position: "fixed",
            right: "14px",
            bottom: "14px",
            "z-index": 41,
            display: open() ? "none" : "block",
            padding: "8px 16px",
            "border-radius": "999px",
            border: "1px solid var(--border-strong-base, #555)",
            background: "var(--text-strong, #fff)",
            color: "var(--background-base, #000)",
            "font-weight": 600,
            cursor: "pointer",
            "-webkit-app-region": "no-drag",
          }}
        >
          ✦ Orchestra
        </button>
      </Portal>
    </Show>
  )
}
