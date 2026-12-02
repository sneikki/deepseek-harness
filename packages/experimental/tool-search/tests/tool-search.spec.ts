import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { attach } from '../src/index.ts'

const signal = new AbortController().signal

async function setup(hide = ['mcp__ledger__']) {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  const key = { id: 'a1' as SessionId } as Agent
  let scope!: ReturnType<typeof createScope>
  await ctx.plugin(Object.assign((inner: Context) => { scope = createScope(inner, key) }, { inject: ['tools', 'systemPrompt'] }))
  Object.assign(key, { ctx: scope.ctx })
  const tracker = attach(ctx, { hide })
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

  it('re-tracking the same agent id (resume) keeps loaded tools', async () => {
    const { ctx, key, track } = await setup()
    ctx.tools.register(tool('mcp__ledger__a'))
    track()
    await call(ctx, key, 'tool_search', { names: ['mcp__ledger__a'] })
    expect(visible(ctx, key)).toContain('mcp__ledger__a')
    // same agent, state kept: second track must not hide the loaded tool again
    track()
    expect(visible(ctx, key)).toContain('mcp__ledger__a')
  })

  it('does nothing with an empty hide list', async () => {
    const { ctx, key, track } = await setup([])
    ctx.tools.register(tool('mcp__ledger__a'))
    track()
    expect(visible(ctx, key)).toEqual(['mcp__ledger__a'])
  })
})
