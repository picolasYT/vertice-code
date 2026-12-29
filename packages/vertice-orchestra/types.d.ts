export interface Server { url: string; authorization?: string }
export function mount(
  element: HTMLElement,
  server: Server,
  events: { onClose(): void; onNeedsKey(): void },
): { show(directory?: string): void; hide(): void; unmount(): void }
