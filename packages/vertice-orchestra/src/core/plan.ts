import type { Role } from './types'

export interface PlannedTask {
  id: string
  title: string
  description: string
  role: Role
  name: string
  model: string
  deps: string[]
}

const ROLES: Role[] = ['architect', 'programmer', 'designer', 'researcher', 'tester', 'reviewer', 'optimizer', 'custom']

export function directorPrompt(goal: string, models: string[], maxParallel: number, templates: { name: string; role: Role; instructions: string }[]) {
  return `Sos Byte, el director de proyecto de un equipo de agentes de software. Dividí el objetivo en tareas y armá el equipo.

OBJETIVO:
${goal}

Reglas:
- Entre 2 y 10 tareas. Cada una la ejecuta un agente distinto, con acceso a archivos y terminal dentro del proyecto.
- Hasta ${maxParallel} agentes trabajan a la vez: hacé independientes las tareas que puedan serlo y que no editen los mismos archivos.
- "deps" lista los id de tareas que deben terminar antes. Sin ciclos.
- La primera tarea suele ser de arquitectura (contratos, estructura de archivos). Incluí una revisión o testing al final.
- "role" es uno de: ${ROLES.join(', ')}.
- "model" es uno de: ${models.join(', ')}.
- La descripción debe bastar por sí sola: archivos a crear, interfaces y criterio de terminado.
${templates.length ? `- Agentes personalizados disponibles (usá su "name" si conviene): ${templates.map((t) => `${t.name} (${t.role}): ${t.instructions}`).join(' | ')}` : ''}

Respondé SOLO con JSON, sin herramientas y sin texto alrededor:
{"tasks":[{"id":"t1","title":"...","description":"...","role":"architect","name":"Nombre corto del agente","model":"...","deps":[]}]}`
}

/** Extracts and validates the director's plan. Throws with a message that can be sent back to the model. */
export function parsePlan(text: string, models: string[]): PlannedTask[] {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('No hay un objeto JSON en la respuesta.')
  const data = JSON.parse(text.slice(start, end + 1))
  if (!Array.isArray(data.tasks) || data.tasks.length === 0) throw new Error('"tasks" debe ser una lista no vacía.')
  if (data.tasks.length > 20) throw new Error('Demasiadas tareas (máximo 20).')

  const tasks: PlannedTask[] = data.tasks.map((t: any, i: number) => {
    if (!t?.title || !t?.description) throw new Error(`La tarea ${i + 1} no tiene title o description.`)
    const role: Role = ROLES.includes(t.role) ? t.role : 'programmer'
    return {
      id: String(t.id ?? `t${i + 1}`),
      title: String(t.title),
      description: String(t.description),
      role,
      name: String(t.name || role),
      model: models.includes(t.model) ? t.model : models[0],
      deps: Array.isArray(t.deps) ? t.deps.map(String) : [],
    }
  })

  const byId = new Map(tasks.map((t) => [t.id, t]))
  if (byId.size !== tasks.length) throw new Error('Hay ids de tarea repetidos.')
  const state = new Map<string, 'visiting' | 'ok'>()
  const visit = (t: PlannedTask) => {
    if (state.get(t.id) === 'ok') return
    if (state.get(t.id) === 'visiting') throw new Error(`Dependencias circulares en ${t.id}.`)
    state.set(t.id, 'visiting')
    for (const d of t.deps) {
      const dep = byId.get(d)
      if (!dep) throw new Error(`La tarea ${t.id} depende de ${d}, que no existe.`)
      visit(dep)
    }
    state.set(t.id, 'ok')
  }
  tasks.forEach(visit)
  return tasks
}
