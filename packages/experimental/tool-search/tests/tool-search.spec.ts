import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import * as ToolSearch from '../src/index.ts'
import { attach } from '../src/index.ts'

const signal = new AbortController().signal

async function newCtx(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  await ctx.plugin(SessionProjectionRegistry)
  return ctx
}

/** A fake agent over its own session and scoped ctx. */
async function makeAgent(ctx: Context, session: Session = ctx.sessions.create()): Promise<Agent> {
  const key = { id: session.id, session } as unknown as Agent
  let scope!: ReturnType<typeof createScope>
  await ctx.plugin(Object.assign((inner: Context) => { scope = createScope(inner, key) }, { inject: ['tools', 'systemPrompt'] }))
  Object.assign(key, { ctx: scope.ctx })
  return key
}

async function setup(hide = ['mcp__ledger__']) {
  const ctx = await newCtx()
  const key = await makeAgent(ctx)
  const tracker = await attach(ctx, { hide })
  return { ctx, key, track: () => { tracker.track(key) } }
}

function tool(name: string, description = `does ${name}`): ToolDefinition {
  return {
    name,
    description,
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v as string }] },
    execute: () => Promise.resolve(`ran:${name}`),
  }
}

const visible = (ctx: Context, key: Agent): string[] => ctx.tools.schemas(key).map(t => t.name).sort()

async function call(ctx: Context, key: Agent, name: string, args: unknown = {}): Promise<string> {
  const r = await executeToolFixture(ctx, { signal, callId: ToolCallId('c'), name, arguments: args, agent: key })
  const first = r.content[0]
  return first?.type === 'text' ? first.text : ''
}

describe('tool-search', () => {
  it('hides prefixed tools, keeps others, and lists hidden names in tool_search', async () => {
    const { ctx, key, track } = await setup()
    ctx.tools.register(tool('bash'))
    ctx.tools.register(tool('mcp__ledger__list_issues'))
    ctx.tools.register(tool('mcp__ledger__create_issue'))
    track()
    expect(visible(ctx, key)).toEqual(['bash', 'tool_search'])
    const desc = ctx.tools.schemas(key).find(t => t.name === 'tool_search')!.description
    expect(desc).toContain('Hidden tools (2): mcp__ledger__list_issues, mcp__ledger__create_issue')
    expect(await call(ctx, key, 'mcp__ledger__list_issues')).toContain('unknown tool')
  })

  it('searches by query, returns parameters, unhides matches, and caps results', async () => {
    const { ctx, key, track } = await setup()
    for (let i = 0; i < 12; i++) ctx.tools.register(tool(`mcp__ledger__t${i}`, 'bulk thing'))
    ctx.tools.register(tool('mcp__ledger__create_issue', 'Make a NEW issue'))
    track()
    const one = await call(ctx, key, 'tool_search', { query: 'new ISSUE' })
    expect(one).toContain('## mcp__ledger__create_issue')
    expect(one).toContain('"type":"object"')
    expect(visible(ctx, key)).toContain('mcp__ledger__create_issue')
    expect(await call(ctx, key, 'mcp__ledger__create_issue')).toBe('ran:mcp__ledger__create_issue')
    const many = await call(ctx, key, 'tool_search', { query: 'bulk' })
    expect(many).toContain('Loaded 10 tool(s)')
    expect(many).toContain('2 more matched')
    expect(visible(ctx, key).filter(n => n.startsWith('mcp__ledger__t'))).toHaveLength(10)
    expect(await call(ctx, key, 'tool_search', { query: 'zzz' })).toBe('No hidden tool matched.')
  })

  it('loads by exact names', async () => {
    const { ctx, key, track } = await setup()
    ctx.tools.register(tool('mcp__ledger__a'))
    ctx.tools.register(tool('mcp__ledger__b'))
    track()
    await call(ctx, key, 'tool_search', { names: ['mcp__ledger__b', 'nope'] })
    expect(visible(ctx, key)).toEqual(['mcp__ledger__b', 'tool_search'])
    expect(ctx.tools.schemas(key).find(t => t.name === 'tool_search')!.description).toContain('Hidden tools (1): mcp__ledger__a')
  })

  it('hides tools registered after the agent was tracked', async () => {
    const { ctx, key, track } = await setup()
    track()
    expect(visible(ctx, key)).toEqual(['tool_search'])
    ctx.tools.register(tool('mcp__ledger__late'))
    ctx.tools.register(tool('web'))
    expect(visible(ctx, key)).toEqual(['tool_search', 'web'])
  })

  it('keeps loaded tools through a reconnect and hides tools new after it', async () => {
    const { ctx, key, track } = await setup()
    const off = ctx.tools.register(tool('mcp__ledger__a'))
    ctx.tools.register(tool('mcp__ledger__b'))
    track()
    await call(ctx, key, 'tool_search', { names: ['mcp__ledger__a'] })
    off() // disconnect
    expect(visible(ctx, key)).toEqual(['tool_search'])
    ctx.tools.register(tool('mcp__ledger__a')) // reconnect
    ctx.tools.register(tool('mcp__ledger__c'))
    expect(visible(ctx, key)).toEqual(['mcp__ledger__a', 'tool_search'])
    expect(await call(ctx, key, 'mcp__ledger__a')).toBe('ran:mcp__ledger__a')
  })

  it('resume: a new tracker over a session with a projected load keeps the tool loaded', async () => {
    const first = await setup()
    first.ctx.tools.register(tool('mcp__ledger__a'))
    first.ctx.tools.register(tool('mcp__ledger__b'))
    first.track()
    await call(first.ctx, first.key, 'tool_search', { names: ['mcp__ledger__a'] })
    // A new process: fresh ctx, same session log replayed.
    const ctx = await newCtx()
    const session = ctx.sessions.create()
    session.append('tool-search/load', { names: ['mcp__ledger__a'] })
    const key = await makeAgent(ctx, session)
    ctx.tools.register(tool('mcp__ledger__a'))
    ctx.tools.register(tool('mcp__ledger__b'))
    ;(await attach(ctx, { hide: ['mcp__ledger__'] })).track(key)
    expect(visible(ctx, key)).toEqual(['mcp__ledger__a', 'tool_search'])
  })

  it('plugin dispose lifts restrictions and tool_search; apply tracks existing agents', async () => {
    const ctx = await newCtx()
    await ctx.plugin(AgentRegistry)
    const session = ctx.sessions.create()
    const key = await makeAgent(ctx, session)
    ctx.tools.register(tool('mcp__ledger__a'))
    ctx.tools.register(tool('bash'))
    const registered = await ctx.agents.register({ id: session.id, session, status: 'idle', ctx: key.ctx } as unknown as Agent)
    void registered
    const fiber = await ctx.plugin(ToolSearch, { hide: ['mcp__ledger__'] })
    expect(visible(ctx, key)).toEqual(['bash', 'tool_search'])
    await fiber.dispose()
    expect(visible(ctx, key)).toEqual(['bash', 'mcp__ledger__a'])
  })

  it('a child with an allow list pools only tools it can call', async () => {
    const ctx = await newCtx()
    const key = await makeAgent(ctx)
    ctx.tools.register(tool('mcp__ledger__a'))
    ctx.tools.register(tool('mcp__ledger__b'))
    key.ctx.tools.restrict({ allow: ['mcp__ledger__a'] })
    ;(await attach(ctx, { hide: ['mcp__ledger__'] })).track(key)
    const desc = ctx.tools.schemas(key).find(t => t.name === 'tool_search')!.description
    expect(desc).toContain('Hidden tools (1): mcp__ledger__a')
    expect(await call(ctx, key, 'tool_search', { query: 'mcp' })).toContain('Loaded 1 tool(s)')
    expect(visible(ctx, key)).toEqual(['mcp__ledger__a', 'tool_search'])
  })

  it('fails open when restrict throws and retries on the next change', async () => {
    const { ctx, key, track } = await setup()
    ctx.tools.register(tool('mcp__ledger__a'))
    const real = key.ctx.tools.restrict.bind(key.ctx.tools)
    let fail = true
    key.ctx.tools.restrict = (f) => { if (fail) throw new Error('boom'); return real(f) }
    track()
    expect(visible(ctx, key)).toEqual(['mcp__ledger__a', 'tool_search'])
    fail = false
    ctx.tools.register(tool('mcp__ledger__b')) // tools/change resyncs
    expect(visible(ctx, key)).toEqual(['tool_search'])
  })

  it('tracking the same agent twice leaves one restriction and one tool_search', async () => {
    const { ctx, key, track } = await setup()
    ctx.tools.register(tool('mcp__ledger__a'))
    track()
    track()
    expect(visible(ctx, key)).toEqual(['tool_search'])
    expect(await call(ctx, key, 'tool_search', { names: ['mcp__ledger__a'] })).toContain('Loaded 1 tool(s)')
    expect(visible(ctx, key)).toEqual(['mcp__ledger__a', 'tool_search'])
  })

  it('does nothing with an empty hide list', async () => {
    const { ctx, key, track } = await setup([])
    ctx.tools.register(tool('mcp__ledger__a'))
    track()
    expect(visible(ctx, key)).toEqual(['mcp__ledger__a'])
  })
})
