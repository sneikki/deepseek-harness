/**
 * Progressive tool disclosure. Tools whose name starts with a configured
 * prefix are hidden from every agent with a scoped `tools.restrict()`; the
 * model lists and loads them through `tool_search`, which replaces the
 * restriction so the loaded tools join the next request.
 * @module @deepseek-ai/dsh-tool-search
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

export const name = 'tool-search'
export const inject = ['tools']

/** Deployment policy for hidden tools. */
export interface Config {
  /** Name prefixes of tools hidden until loaded, e.g. `mcp__ledger__`. */
  hide: string[]
  /** Maximum tools one search returns (default 10). */
  maxResults?: number
}

/** Schemastery configuration for tool search. */
export const Config: z<Config> = z.object({
  hide: z.array(z.string()).default([]),
  maxResults: z.number().step(1).min(1).default(10),
})

/** Per-agent disclosure state. */
interface AgentState {
  /** Hidden names the model has loaded; kept for the agent's life. */
  readonly loaded: Set<string>
  /** Signature of the applied hidden set, `undefined` before the first sync. */
  sig?: string | undefined
  lift?: (() => void) | undefined
  unregister?: (() => void) | undefined
}

/** Case-insensitive all-words match on name and description. */
function matches(def: ToolDefinition, query: string): boolean {
  const hay = `${def.name} ${def.description}`.toLowerCase()
  return query.toLowerCase().split(/\s+/).filter(Boolean).every(word => hay.includes(word))
}

function describeTool(def: ToolDefinition): string {
  return `## ${def.name}\n${def.description}\nparameters: ${JSON.stringify(def.parameters)}`
}

/**
 * Wire hiding into the agent lifecycle.
 * @returns `track`, which starts hiding for one agent (called on `agent/created`).
 */
export function attach(ctx: Context, config: Config): { track(agent: Pick<Agent, 'id' | 'ctx'>): void } {
  const prefixes = config.hide
  const max = config.maxResults ?? 10
  const states = new Map<string, AgentState>()
  const live = new Map<string, Pick<Agent, 'id' | 'ctx'>>()

  const hiddenNow = (): ToolDefinition[] =>
    ctx.tools.definitions().filter(def => def.name !== 'tool_search' && prefixes.some(p => def.name.startsWith(p)))

  /** Idempotent: reapply the restriction and tool_search description when the hidden set changed. */
  function sync(agent: Pick<Agent, 'id' | 'ctx'>): void {
    const state = states.get(agent.id)
    if (state === undefined) return
    const hidden = hiddenNow().filter(def => !state.loaded.has(def.name))
    const sig = hidden.map(def => def.name).sort().join('\n')
    if (sig === state.sig) return
    state.sig = sig // set first: restrict() emits tools/change, which re-enters here
    state.lift?.()
    state.lift = undefined
    state.unregister?.()
    state.unregister = undefined
    if (hidden.length > 0) {
      state.lift = agent.ctx.tools.restrict({ deny: hidden.map(def => def.name) })
    }
    state.unregister = agent.ctx.tools.register(searchTool(agent, state, hidden.map(def => def.name)))
  }

  function searchTool(agent: Pick<Agent, 'id' | 'ctx'>, state: AgentState, hiddenNames: string[]): ToolDefinition {
    return defineTool({
      name: 'tool_search',
      description: 'Load hidden tools. Hidden tools are not callable until loaded: search by `query` (words matched against name and description) or pass exact `names`; matched tools are returned with their parameters and become callable on your next step. '
        + `Hidden tools (${hiddenNames.length}): ${hiddenNames.join(', ') || '(none)'}`,
      parameters: {
        query: { type: 'string', description: 'Words to match against hidden tool names and descriptions.' },
        names: { type: 'array', items: { type: 'string' }, description: 'Exact hidden tool names to load.' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute(args) {
        const pool = hiddenNow().filter(def => !state.loaded.has(def.name))
        const picked = new Map<string, ToolDefinition>()
        for (const n of args.names ?? []) {
          const def = pool.find(d => d.name === n)
          if (def) picked.set(n, def)
        }
        const query = args.query?.trim() ?? ''
        if (query !== '') {
          for (const def of pool.filter(d => matches(d, query))) picked.set(def.name, def)
        }
        const found = [...picked.values()].slice(0, max)
        if (found.length === 0) return Promise.resolve('No hidden tool matched.')
        for (const def of found) state.loaded.add(def.name)
        sync(agent)
        const more = picked.size > found.length ? `\n(${picked.size - found.length} more matched; narrow the query)` : ''
        return Promise.resolve(`Loaded ${found.length} tool(s); callable on your next step.\n\n${found.map(describeTool).join('\n\n')}${more}`)
      },
    })
  }

  // Registry changes (late MCP connect, reconnect, HMR) reapply every agent's set.
  ctx.on('tools/change', () => { for (const agent of live.values()) sync(agent) })
  ctx.on('agent/disposed', ({ agent }) => {
    const state = states.get(agent.id)
    live.delete(agent.id)
    // `loaded` survives (states stays) so a resumed agent with the same id keeps its tools.
    if (state) { state.lift = undefined; state.unregister = undefined; state.sig = undefined }
  })

  return {
    track(agent) {
      if (prefixes.length === 0) return
      const state = states.get(agent.id) ?? { loaded: new Set<string>() }
      state.sig = undefined
      states.set(agent.id, state)
      live.set(agent.id, agent)
      sync(agent)
    },
  }
}

/** Plugin entry: hide configured prefixes for every created agent. */
export function apply(ctx: Context, config: Config): void {
  const tracker = attach(ctx, config)
  ctx.on('agent/created', ({ agent }) => { tracker.track(agent) })
}
