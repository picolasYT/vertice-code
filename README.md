# Vértice Orchestra

Fork de la app de escritorio de [OpenCode](https://github.com/anomalyco/opencode) v1.19.6 (MIT) con un equipo de
agentes en paralelo sobre Vértice API.

**Estado: versión preliminar.** Probada en Linux; todavía no en un Windows real. El instalador está en [Releases](https://github.com/picolasYT/vertice-code/releases).

La versión anterior para Android está en la rama [`primera-version`](https://github.com/picolasYT/vertice-code/tree/primera-version).

## Uso en Windows

1. Instalá [Git para Windows](https://git-scm.com/download/win). El equipo lo necesita para aislar el trabajo de cada agente.
2. Ejecutá el instalador. No está firmado: SmartScreen pide «Más información» → «Ejecutar de todas formas».
3. Pegá la API key de Vértice. Se guarda cifrada (DPAPI) y la app se reinicia para detectar los modelos.
4. El chat, los archivos y la terminal son los de OpenCode. El botón **✦ Orchestra** abre el equipo.
5. Abrí una carpeta, describí el objetivo y aprobá los permisos que pidan los agentes.
6. Al terminar, **Aplicar al proyecto** integra el resultado en tu carpeta.

Si la carpeta no es un repositorio, la app ejecuta `git init` y crea un commit inicial. Con cambios sin commitear no arranca.

**Los permisos no son un sandbox.** Un comando `bash` aprobado corre con tus permisos de usuario. Leelo antes de
aceptar; «Siempre» deja de preguntar.

**Consumo.** Cada paso de cada agente es una solicitud. Una landing de tres archivos usó entre 30 y 50 solicitudes y
de 340.000 a 800.000 tokens. El plan gratis de Vértice da 300 créditos por día.

## Arquitectura

| Parte | Dónde | Qué hace |
| --- | --- | --- |
| Orquestador | `packages/vertice-orchestra/src/core/orchestrator.ts` | Byte genera un plan (grafo de tareas); un planificador lanza una sesión de OpenCode por tarea, con reintentos, cambio de modelo y detección de agentes trabados |
| Aislamiento | `packages/vertice-orchestra/src/core/workspace.ts` | Un worktree de git por tarea, rama `orchestra/<id>` de integración, fusiones de a una y agente que resuelve conflictos |
| Comunicación | `packages/vertice-orchestra/resources/tool/` | Herramientas `team_send` y `team_delegate`; el orquestador enruta los mensajes |
| Panel | `packages/vertice-orchestra/src/ui/` | React, montado dentro de la interfaz SolidJS de OpenCode. Vistas: Oficina (PixiJS), ADN (Three.js), Orbital, Grafo (React Flow), Kanban |
| Proceso principal | `packages/desktop/src/main/vertice.ts` | Clave cifrada, modelos, git, archivos (solo dentro de proyectos abiertos) y SQLite |
| Botón | `packages/app/src/components/vertice-orchestra.tsx` | Entrada a Orchestra desde la interfaz de OpenCode |

Las vistas leen el estado del orquestador, que se arma con los eventos reales del servidor de OpenCode.

## Configuración

- Base URL: `https://vertice-api-u7tm.onrender.com/v1` (`packages/vertice-orchestra/src/core/config.ts` y `vertice.ts`).
- Datos de la app: `%APPDATA%\app.vertice.orchestra` (clave, `orchestra.db`, sesiones, worktrees y logs). Es
  independiente de un OpenCode instalado.
- En **Ajustes del equipo**: modelos por agente, máximo en paralelo, plantillas de agentes y permisos.
- El actualizador de OpenCode está desactivado para que no reemplace esta app.

## Compilar

Desde la raíz, con Bun y Node:

```bash
bun install
(cd packages/vertice-orchestra && npx vite build && bun test ./test)
(cd packages/opencode && bun script/build-node.ts)
cd packages/desktop
bun scripts/copy-icons.ts prod
OPENCODE_CHANNEL=prod npx electron-vite build
OPENCODE_CHANNEL=prod npx electron-builder --win nsis --x64 --config electron-builder.config.ts
```

Para compilar el instalador desde Linux: agregá `VERTICE_TARGET=win32-x64` a los dos últimos comandos, extraé
`@lydell/node-pty-win32-x64` y `@parcel/watcher-win32-x64` (con `npm pack`) en `packages/desktop/node_modules/` e
instalá Wine de 64 y 32 bits.

## Licencias

OpenCode es MIT (ver `LICENSE`). Detalle en `packages/vertice-orchestra/LICENCIAS.md`. No es un proyecto oficial de OpenCode.
