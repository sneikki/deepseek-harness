/**
 * Progressive tool disclosure. Tools whose name starts with a configured
 * prefix are hidden from every agent with a scoped `tools.restrict()`; the
 * model lists and loads them through `tool_search`, which replaces the
 * restriction so the loaded tools join the next request.
 * @module @deepseek-ai/dsh-experimental-tool-search
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session-projection'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

export const name = 'tool-search'
export const inject = ['tools', 'sessionProjections', 'agents']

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

/** Agent fields tool search uses. */
type TrackedAgent = Pick<Agent, 'id' | 'ctx' | 'session'>

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** Hidden tools the model loaded with `tool_search`; replayed on resume so they stay loaded. */
    'tool-search/load': { names: string[] }
  }
}

const loadedSchema = zod.array(zod.string())

/** Per-agent disclosure state. */
interface AgentState {
  /** Hidden definitions applied by the last sync (the agent's own pool). */
  hidden: ToolDefinition[]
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
 * @param ctx - plugin context carrying `tools` and `sessionProjections`.
 * @param config - hide policy.
 * @returns `track`, which starts hiding for one agent (called on `agent/created` and for agents that already exist).
 */
export async function attach(ctx: Context, config: Config): Promise<{ track(agent: TrackedAgent): void }> {
  const prefixes = config.hide
  const max = config.maxResults ?? 10
  const states = new Map<string, AgentState>()
  const live = new Map<string, TrackedAgent>()
  let busy = false
  // Loaded names are session events folded here, so a resumed process sees them.
  const projection = await ctx.sessionProjections.register<string, string[]>({
    key: 'toolSearch',
    stateVersion: 1,
    stateSchema: loadedSchema,
    init: () => [],
    apply: (state, event) => {
      if (event.type !== 'tool-search/load') return state
      const fresh = event.data.names.filter(n => !state.includes(n))
      return fresh.length === 0 ? state : [...state, ...fresh]
    },
  })
  const loadedOf = (agent: TrackedAgent): Set<string> => new Set(projection.stateOf(agent.session))

  /** Reapply the agent's restriction and tool_search from its own visible set. Not re-entrant: lift/restrict emit tools/change. */
  function sync(agent: TrackedAgent): void {
    const state = states.get(agent.id)
    if (state === undefined || busy) return
    busy = true
    try {
      state.lift?.()
      state.lift = undefined
      state.unregister?.()
      state.unregister = undefined
      // With our restriction lifted this is what the agent could call (a child's allow list applies).
      const loaded = loadedOf(agent)
      state.hidden = agent.ctx.tools.definitions(agent)
        .filter(def => def.name !== 'tool_search' && prefixes.some(p => def.name.startsWith(p)) && !loaded.has(def.name))
      if (state.hidden.length > 0) {
        try {
          state.lift = agent.ctx.tools.restrict({ deny: state.hidden.map(def => def.name) })
        } catch (error) {
          // e.g. a prefixed tool in the agent's own scope, which restrict() cannot name.
          // Fail open: every tool stays visible until the next tools/change retries.
          ctx.logger.warn(`tool-search: restrict failed, nothing hidden for agent ${agent.id}: ${String(error)}`)
          state.hidden = []
        }
      }
      state.unregister = agent.ctx.tools.register(searchTool(agent, state))
    } finally {
      busy = false
    }
  }

  function searchTool(agent: TrackedAgent, state: AgentState): ToolDefinition {
    const hiddenNames = state.hidden.map(def => def.name)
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
        const pool = state.hidden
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
        agent.session.append('tool-search/load', { names: found.map(def => def.name) })
        sync(agent)
        const more = picked.size > found.length ? `\n(${picked.size - found.length} more matched; narrow the query)` : ''
        return Promise.resolve(`Loaded ${found.length} tool(s); callable on your next step.\n\n${found.map(describeTool).join('\n\n')}${more}`)
      },
    })
  }

  // Registry changes (late MCP connect, reconnect, HMR) reapply every agent's set.
  ctx.on('tools/change', () => { for (const agent of live.values()) sync(agent) })
  ctx.on('agent/disposed', ({ agent }) => {
    live.delete(agent.id)
    states.delete(agent.id)
  })
  // Plugin reload: agent.ctx effects outlive this plugin, so lift them here.
  ctx.effect(() => () => {
    const all = [...states.values()]
    // Clear first: lifting emits tools/change, which would resync and re-restrict.
    states.clear()
    live.clear()
    for (const state of all) {
      state.lift?.()
      state.unregister?.()
    }
  }, 'tool-search: lift agent restrictions')

  return {
    track(agent) {
      if (prefixes.length === 0) return
      const old = states.get(agent.id)
      // Drop the old state first: lifting emits tools/change, and a sync on it would orphan a restriction.
      states.delete(agent.id)
      old?.lift?.()
      old?.unregister?.()
      states.set(agent.id, { hidden: [] })
      live.set(agent.id, agent)
      sync(agent)
    },
  }
}

/** Plugin entry: hide configured prefixes for every created and already live agent. */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const tracker = await attach(ctx, config)
  ctx.on('agent/created', ({ agent }) => { tracker.track(agent) })
  for (const agent of ctx.agents.list()) tracker.track(agent)
}
