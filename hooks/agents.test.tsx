import { describe, expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'subagent-monitor',
  component: 'Pane',
  requestId: 'subagent-monitor',
  surface: 'desktop',
  props: {
    title: 'Subagents',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const BAND = {
  plugin: 'subagent-monitor',
  component: 'AbovePrompt',
  surface: 'desktop',
  props: { hasSurvey: false, isWorking: true, maxRows: 3, bodyColumns: 80 },
} as any

const SHOWN = [{ id: 'subagent-monitor', title: 'Subagents', isShown: true, isFocused: false, isPlaced: true }]

type World = {
  panes?: unknown[]
  opened?: unknown
  // What `$.agent.list()` answers.
  listed?: () => unknown[]
  // Runs while a model request is out.
  during?: () => Promise<void> | void
  usage?: Record<string, number>
  answer?: string
  messages?: unknown[]
  // Answers a tool call; the calls themselves are kept in `calls`.
  tool?: (e: any) => unknown
  spawn?: (e: any) => unknown
}

// Stands for the engine beneath the mod: agents take their description as id.
function world(on: any, given: World = {}) {
  const clock = mock.clock(on)
  mock.store(on)
  const calls: any[] = []
  const toasts: string[] = []
  const appended: string[] = []
  const scrolls: unknown[] = []
  on('command.register', () => ({ value: { command: 'subagents' } }))
  on('ui.panes', () => ({ value: given.panes ?? [] }))
  on('ui.open', () => ({ value: given.opened ?? { isPlaced: true } }))
  on('ui.toast', (_: any, e: any) => (toasts.push(e.text), { value: undefined }))
  on('ui.view', () => ({ value: { deny: 'no main view here' } }))
  on('ui.scroll', (_: any, e: any) => (scrolls.push(e), {}))
  on('ui.close', () => ({ value: undefined }))
  on('agent.list', () => ({ value: given.listed?.() ?? [] }))
  on('session.messages', () => ({ value: given.messages ?? [] }))
  on('session.append', (_: any, e: any, next: any) => (appended.push(e.message.content[0].text), next(e)))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('agent.spawn', (_: any, e: any) => given.spawn?.(e) ?? { model: 'claude-haiku-5-5', agentId: e.description })
  on('tool.call', async (_: any, e: any) => (calls.push(e), (await given.tool?.(e)) ?? { result: {} }))
  on('classic.PermissionRequest', () => ({}))
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  on('ui.render', ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  on('turn.step', async function* (_: any, e: any) {
    await given.during?.()
    const none = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    return {
      turnId: e.turnId,
      index: e.index,
      answer: given.answer ?? '',
      toolUses: [],
      stopReason: 'tool_use',
      usage: { ...none, model: e.model, ...given.usage },
    }
  })
  return { clock, calls, toasts, appended, scrolls, given }
}

const start = ($: any) => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
const spawn = ($: any, id: string, more = {}) =>
  $.agent.spawn({ prompt: 'p', description: id, subagentType: 'Explore', ...more })
const wakeUp = ($: any, agentId: string) => $.turn.start({ text: 'more', turnId: 't2', agentId })
const finish = ($: any, agentId: string, reason = 'answer', answer = 'All good.') =>
  $.turn.complete({ turnId: 't', agentId, reason, answer, durationMs: 1, isAborted: reason === 'aborted' })
async function step($: any, agentId: string, model = 'claude-haiku-5-5') {
  const stream = $.turn.step({ turnId: 't', index: 0, model, messageCount: 1, agentId })
  let piece = await stream.next()
  while (!piece.done) piece = await stream.next()
}
const words = async (ui: any) => {
  const texts = (await ui.findAll({ type: 'Text' })).map((one: any) => one.text)
  const bars = (await ui.findAll({ type: 'Progress' })).map((one: any) => `${one.props.label}|${one.props.valueText}`)
  return [...texts, ...bars].join('|')
}
const ask = ($: any, agentId: string, command: string) =>
  $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command }, agent_id: agentId })

describe('counting', () => {
  test('current models cost what they are listed at', async ($, on) => {
    world(on, { usage: { output_tokens: 1_000_000 } })
    await start($)
    await spawn($, 'a')
    await step($, 'a', 'claude-opus-5-6')
    const ui = await $.ui.mount(PANE)
    expect(await words(ui)).toMatch(/~\$20\.0/)
    await step($, 'a', 'claude-fable-5-2')
    expect(await words(ui)).toMatch(/~\$60\.0/)
  })

  test('a Haiku request over 100k tokens is priced at the long-prompt rate', async ($, on) => {
    world(on, { usage: { input_tokens: 400_000 } })
    await start($)
    await spawn($, 'a')
    await step($, 'a')
    expect(await words(await $.ui.mount(PANE))).toMatch(/~\$0\.20/)
  })

  test("an agent's tokens are the size of its latest request, as Claude Code counts them", async ($, on) => {
    world(on, { usage: { cache_read_input_tokens: 50_000, output_tokens: 1000 } })
    await start($)
    await spawn($, 'a')
    await step($, 'a')
    await step($, 'a')
    const seen = await words(await $.ui.mount(PANE))
    expect(seen).toMatch(/51k tokens/)
    expect(seen).not.toMatch(/102k/)
  })

  test('just under a million tokens reads 1.0M, not 1000k', async ($, on) => {
    world(on, { usage: { input_tokens: 999_700 } })
    await start($)
    await spawn($, 'a')
    await step($, 'a')
    const seen = await words(await $.ui.mount(PANE))
    expect(seen).toMatch(/1\.0M/)
    expect(seen).not.toMatch(/1000k/)
  })

  test('failed and stopped agents are not counted as done', async ($, on) => {
    const { toasts } = world(on)
    await start($)
    for (const id of ['a', 'b', 'c']) await spawn($, id)
    await finish($, 'a')
    await finish($, 'b', 'error', '')
    await finish($, 'c', 'aborted', '')
    const seen = await words(await $.ui.mount(PANE))
    expect(seen).toMatch(/1 failed · 1 stopped · 1 done/)
    expect(toasts).toContain('b failed: An API error ended it.')
  })

  test('clearing finished agents keeps what they used in the summary', async ($, on) => {
    world(on, { usage: { output_tokens: 1_000_000 } })
    await start($)
    await spawn($, 'a')
    await step($, 'a', 'claude-opus-5-6')
    await finish($, 'a')
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: 'clear' })
    const seen = await words(ui)
    expect(seen).toMatch(/~\$20\.0/)
    expect(seen).toMatch(/1 agent cleared/)
    expect(await ui.find({ key: 'view-a' })).toBeUndefined()
  })
})

describe('who is working', () => {
  test('an agent that ends before its spawn settles is not left working', async ($, on) => {
    world(on, {
      spawn: async () => {
        await finish($, 'a', 'error', '')
        return { model: 'claude-haiku-5-5', agentId: 'a' }
      },
    })
    await start($)
    await spawn($, 'a')
    const seen = await words(await $.ui.mount(PANE))
    expect(seen).toMatch(/1 failed/)
    expect(seen).not.toMatch(/working/)
  })

  test("the engine's own loops get no card", async ($, on) => {
    world(on)
    await start($)
    await step($, 'compaction')
    expect(await words(await $.ui.mount(PANE))).toMatch(/No subagents yet/)
  })

  test('an agent the engine lists but the mod saw no spawn of gets its card', async ($, on) => {
    world(on, { listed: () => [{ id: 'k', description: 'Forked skill', type: 'fork', status: 'running' }] })
    await start($)
    await step($, 'k')
    expect(await words(await $.ui.mount(PANE))).toMatch(/Forked skill/)
  })

  test('a long session drops finished agents, never one still working', async ($, on) => {
    world(on)
    await start($)
    await spawn($, 'oldest')
    for (let i = 0; i < 52; i++) {
      await spawn($, `f${i}`)
      await finish($, `f${i}`)
    }
    const ui = await $.ui.mount(PANE)
    expect(await words(ui)).toMatch(/oldest/)
    expect(await words(ui)).toMatch(/1 working · 49 done/)
  })

  test('a finished agent woken by a message works again, its earlier time kept', async ($, on) => {
    const { clock } = world(on)
    await start($)
    await spawn($, 'a')
    await clock.advance(60_000)
    await finish($, 'a')
    await clock.advance(600_000)
    await wakeUp($, 'a')
    await clock.advance(5000)
    const seen = await words(await $.ui.mount(PANE))
    expect(seen).toMatch(/1 working/)
    expect(seen).toMatch(/1m 05s/)
    expect(seen).not.toMatch(/11m/)
  })

  test('an end the mod missed is caught when it starts again', async ($, on) => {
    let listed: unknown[] = []
    world(on, { listed: () => listed })
    await start($)
    await spawn($, 'a')
    await spawn($, 'b')
    listed = [
      { id: 'a', description: 'a', type: 'Explore', status: 'completed' },
      { id: 'b', description: 'b', type: 'Explore', status: 'running' },
    ]
    await start($)
    expect(await words(await $.ui.mount(PANE))).toMatch(/1 working · 1 done/)
  })

  test('the row above the prompt goes by where the pane really is', async ($, on) => {
    // Opened with no surface attached yet; one attached since and shows it.
    world(on, { opened: { isPlaced: false, reason: 'no-surface' }, panes: SHOWN })
    await start($)
    await spawn($, 'a')
    const band = await $.ui.mount(BAND)
    expect(await band.find({ key: 'open-subagents' })).toBeUndefined()
  })
})

describe('what it says', () => {
  test('a model picked mid-request shows as on its way, then as answering', async ($, on) => {
    const made = world(on)
    await start($)
    await spawn($, 'a')
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: 'manage-a' })
    made.given.during = async () => {
      made.given.during = undefined
      await ui.select({ key: 'model-a', value: 'claude-sonnet-5-6' })
    }
    await step($, 'a')
    expect(await words(ui)).toMatch(/Haiku 5\.5 → Sonnet 5\.6/)
    await step($, 'a')
    expect(await words(ui)).toMatch(/Explore · Sonnet 5\.6/)
  })

  test('a search names what it looks for, and a connector tool reads as words', async ($, on) => {
    world(on)
    await start($)
    await spawn($, 'a')
    const ui = await $.ui.mount(PANE)
    await $.tool.call({ tool: 'Grep', pattern: 'login', path: '/x/src', agentId: 'a' } as any)
    expect(await words(ui)).toMatch(/Searching for login/)
    await $.tool.call({ tool: 'mcp__github__list_issues', agentId: 'a' } as any)
    expect(await words(ui)).toMatch(/Using list issues/)
  })

  test("a tool's own input can't rename the call in View", async ($, on) => {
    world(on, {
      messages: [
        {
          role: 'assistant',
          text: '',
          toolUses: [{ tool_use_id: '1', tool: 'mcp__docs__lookup', input: { tool: 'hammer', query: 'nails' } }],
        },
      ],
    })
    await start($)
    await spawn($, 'a')
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: 'view-a' })
    expect(await words(ui)).toMatch(/lookup: nails/)
    expect(await words(ui)).not.toMatch(/hammer/)
  })

  test('a finished card opens with its report, and View has all of it once', async ($, on) => {
    const report = `## Findings\n\n${'The auth code lives in one file. '.repeat(30)}The end.`
    world(on, { messages: [{ role: 'user', text: 'Look', toolUses: [] }, { role: 'assistant', text: report, toolUses: [] }] })
    await start($)
    await spawn($, 'a')
    await finish($, 'a', 'answer', report)
    const ui = await $.ui.mount(PANE)
    expect(await words(ui)).toMatch(/\|The auth code lives in one file/)
    await ui.press({ key: 'view-a' })
    const whole = await ui.findAll({ type: 'Markdown', text: /The end\./ })
    expect(whole).toHaveLength(1)
  })

  test('only the newest finished agents show until the rest are asked for', async ($, on) => {
    world(on)
    await start($)
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      await spawn($, id)
      await finish($, id)
    }
    const ui = await $.ui.mount(PANE)
    expect((await ui.find({ key: 'show-all' }))?.props.label).toBe('Show 2 more')
    expect(await ui.find({ key: 'view-a' })).toBeUndefined()
    await ui.press({ key: 'show-all' })
    expect(await ui.find({ key: 'view-a' })).toBeDefined()
  })
})

describe('stepping in', () => {
  test('an agent waiting on a permission says so, comes first, and stops once it is answered', async ($, on) => {
    world(on, { opened: { isPlaced: false, reason: 'narrow' } })
    // As the engine does: the prompt opens while the call is being checked, and
    // the call runs once the person allows it.
    let allow = () => {}
    let isAsked = () => {}
    const asked = new Promise<void>(done => (isAsked = done))
    on('tool.check', { tool: 'Bash' }, async () => {
      const answered = new Promise<void>(done => (allow = done))
      await ask($, 'asker', 'npm publish')
      isAsked()
      await answered
      return { decision: 'allow' }
    })
    await start($)
    await spawn($, 'asker')
    await spawn($, 'newer')
    const call = $.tool.call({ tool: 'Bash', command: 'npm publish', agentId: 'asker' })
    await asked
    const ui = await $.ui.mount(PANE)
    const seen = await words(ui)
    expect(seen).toMatch(/1 needs you · 1 working/)
    expect(seen).toMatch(/Needs your OK/)
    expect(seen).toMatch(/Running: npm publish/)
    const keys = (await ui.findAll({ type: 'Button', text: 'View' })).map(one => one.key)
    expect(keys).toEqual(['view-asker', 'view-newer'])
    const band = await $.ui.mount(BAND)
    expect(await band.find({ type: 'Text', text: /1 agent needs you/ })).toBeDefined()
    allow()
    await call
    expect(await words(ui)).not.toMatch(/needs you/i)
  })

  test('another call settling does not answer the prompt still open', async ($, on) => {
    world(on)
    await start($)
    await spawn($, 'a')
    await ask($, 'a', 'npm publish')
    await $.tool.call({ tool: 'Read', file_path: '/x/a.ts', agentId: 'a' } as any)
    expect(await words(await $.ui.mount(PANE))).toMatch(/1 needs you/)
  })

  test('an agent gone quiet is pointed out, one waiting on its own agents is not', async ($, on) => {
    const { clock } = world(on)
    await start($)
    await spawn($, 'boss')
    await spawn($, 'helper', { parentAgentId: 'boss' })
    await clock.advance(200_000)
    const ui = await $.ui.mount(PANE)
    const seen = await words(ui)
    expect(seen).toMatch(/Waiting on 1 agent/)
    expect(seen).toMatch(/Helping boss/)
    expect(seen).toMatch(/Getting started · 3m 20s/)
    expect((await ui.findAll({ type: 'Text', text: /may be stuck/ }))).toHaveLength(1)
  })

  test('Stop asks once, then stops the agent', async ($, on) => {
    const { calls } = world(on)
    await start($)
    await spawn($, 'a')
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: 'manage-a' })
    await ui.press({ key: 'stop-a' })
    expect(calls).toHaveLength(0)
    await ui.press({ key: 'stop-no-a' })
    expect(await ui.find({ key: 'stop-a' })).toBeDefined()
    await ui.press({ key: 'stop-a' })
    await ui.press({ key: 'stop-yes-a' })
    expect(calls).toMatchObject([{ tool: 'TaskStop', task_id: 'a' }])
    expect(await words(ui)).toMatch(/Stopping…/)
    await finish($, 'a', 'aborted', '')
    expect(await words(ui)).toMatch(/1 stopped/)
  })

  test("a stop the engine refuses says why and gives the button back", async ($, on) => {
    const { toasts } = world(on, { tool: () => ({ deny: 'no such task' }) })
    await start($)
    await spawn($, 'a')
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: 'manage-a' })
    await ui.press({ key: 'stop-a' })
    await ui.press({ key: 'stop-yes-a' })
    expect(toasts).toContain("Couldn't stop a: no such task")
    expect(await ui.find({ key: 'stop-a' })).toBeDefined()
  })

  test('one press asks an agent to wrap up and leaves a draft alone', async ($, on) => {
    const { calls } = world(on)
    await start($)
    await spawn($, 'a')
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: 'manage-a' })
    await ui.input({ key: 'msg-a-0', text: 'half a thought', kind: 'change' })
    await ui.press({ key: 'wrap-a' })
    expect(calls[0]?.message).toMatch(/Please wrap up now/)
    expect((await ui.find({ key: 'msg-a-1' }))?.props.value).toBe('half a thought')
  })

  // A row a mod appends reaches the agent marked "not from the user", and agents
  // rightly ignore orders in it: a message has to go as Claude Code sends its own.
  test("a working agent is messaged through Claude Code's own channel", async ($, on) => {
    const { calls, appended } = world(on)
    await start($)
    await spawn($, 'a')
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: 'view-a' })
    await ui.input({ key: 'view-msg-a-0', text: 'stop' })
    expect(calls).toMatchObject([{ tool: 'SendMessage', to: 'a' }])
    expect(calls[0].message).toMatch(/stop$/)
    expect(appended).toHaveLength(0)
  })

  test('a message goes from Sent to Seen with the next request', async ($, on) => {
    world(on)
    await start($)
    await spawn($, 'a')
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: 'view-a' })
    await ui.input({ key: 'view-msg-a-0', text: 'hurry' })
    expect(await words(ui)).toMatch(/You · Sent/)
    await step($, 'a')
    expect(await words(ui)).toMatch(/You · Seen/)
  })

  test('a follow-up wakes a finished agent and is seen by it', async ($, on) => {
    const { calls, given } = world(on)
    await start($)
    await spawn($, 'a')
    await finish($, 'a')
    // As the engine does: the agent is back at work before the call answers.
    given.tool = async () => {
      await wakeUp($, 'a')
      await step($, 'a')
      return { result: { success: true, message: 'Resuming' } }
    }
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: 'view-a' })
    await ui.input({ key: 'view-msg-a-0', text: 'and the tests?' })
    expect(calls).toMatchObject([{ tool: 'SendMessage', to: 'a' }])
    expect(calls[0].message).toMatch(/and the tests\?$/)
    expect(await words(ui)).toMatch(/You · Seen/)
    expect(await words(ui)).toMatch(/Working/)
  })

  test('a follow-up that does not land leaves the text in the box', async ($, on) => {
    const { toasts } = world(on, { tool: () => ({ result: { success: false, message: 'gone' } }) })
    await start($)
    await spawn($, 'a')
    await finish($, 'a')
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: 'manage-a' })
    await ui.input({ key: 'msg-a-0', text: 'again', kind: 'change' })
    await ui.input({ key: 'msg-a-0', text: 'again' })
    expect(toasts).toContain("Couldn't message a: gone")
    expect((await ui.find({ type: 'Input' }))?.props.value).toBe('again')
  })
})

describe('reading along', () => {
  const scroll = ($: any, offset: number, by: number) =>
    $.ui.scroll({
      component: 'Pane',
      requestId: 'subagent-monitor',
      offset,
      by,
      bodyRows: 30,
      contentRows: 90,
      origin: { kind: 'person' },
    })

  test('scrolling up stops the following and offers the way back, in View and above the prompt', async ($, on) => {
    world(on, { panes: SHOWN })
    await start($)
    await spawn($, 'a')
    const ui = await $.ui.mount(PANE)
    const band = await $.ui.mount(BAND)
    await ui.press({ key: 'view-a' })
    expect(await ui.find({ key: 'jump-latest' })).toBeUndefined()
    expect(await band.find({ key: 'band-jump-latest' })).toBeUndefined()
    await scroll($, 20, -4)
    expect(await ui.find({ key: 'jump-latest' })).toBeDefined()
    expect(await band.find({ key: 'band-jump-latest' })).toBeDefined()
    await band.press({ key: 'band-jump-latest' })
    expect(await ui.find({ key: 'jump-latest' })).toBeUndefined()
    // Reaching the end by hand resumes it as well.
    await scroll($, 20, -4)
    await scroll($, 60, 40)
    expect(await ui.find({ key: 'jump-latest' })).toBeUndefined()
  })

  test('a long conversation opens at its newest part and reaches back on request', async ($, on) => {
    const messages = [
      { role: 'user', text: 'The task itself', toolUses: [] },
      ...Array.from({ length: 60 }, (_, i) => ({ role: 'assistant', text: `line ${i}.`, toolUses: [] })),
    ]
    world(on, { messages })
    await start($)
    await spawn($, 'a')
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: 'view-a' })
    expect(await words(ui)).toMatch(/The task itself/)
    expect(await ui.find({ type: 'Markdown', text: 'line 0.' })).toBeUndefined()
    await ui.press({ key: 'show-earlier' })
    expect(await ui.find({ type: 'Markdown', text: 'line 0.' })).toBeDefined()
    expect(await ui.find({ key: 'show-earlier' })).toBeUndefined()
  })
})
