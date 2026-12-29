export const VERTICE_BASE_URL = 'https://vertice-api-u7tm.onrender.com/v1'

export type PermissionMode = 'allow' | 'ask' | 'deny'
export interface Permissions { edit: PermissionMode; bash: PermissionMode; webfetch?: PermissionMode }

/** Passed to `opencode serve` in OPENCODE_CONFIG_CONTENT. The key stays in the environment. */
export function opencodeConfig(models: string[], permissions: Permissions) {
  return {
    $schema: 'https://opencode.ai/config.json',
    share: 'disabled',
    autoupdate: false,
    // OpenCode's hosted provider would send project data outside Vértice without the user choosing it
    disabled_providers: ['opencode'],
    model: `vertice/${models[0]}`,
    small_model: `vertice/${models[0]}`,
    provider: {
      vertice: {
        npm: '@ai-sdk/openai-compatible',
        name: 'Vértice',
        options: { baseURL: VERTICE_BASE_URL, apiKey: '{env:VERTICE_API_KEY}' },
        models: Object.fromEntries(models.map((m) => [m, { name: m, tool_call: true, attachment: true }])),
      },
    },
    permission: { ...permissions, external_directory: 'ask' },
  }
}
