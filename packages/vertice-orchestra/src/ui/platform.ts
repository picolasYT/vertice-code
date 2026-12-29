/** Commands implemented by the Electron main process (desktop/src/main/vertice.ts). */
declare global {
  interface Window {
    vertice?: { invoke(command: string, args?: Record<string, unknown>): Promise<unknown> }
  }
}

export async function invoke<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!window.vertice) throw new Error('Vértice Orchestra solo funciona en la app de escritorio.')
  return (await window.vertice.invoke(command, args)) as T
}

export const pickFolder = () => invoke<string | null>('pick_folder')

export const join = (dir: string, name: string) => {
  const sep = dir.includes('\\') ? '\\' : '/'
  return dir.replace(/[\\/]$/, '') + sep + name
}
