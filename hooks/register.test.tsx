import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'subagent-monitor',
  component: 'Pane',
  requestId: 'subagent-monitor',
  props: {
    title: 'Subagents',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

type Drawn = { type: string; props?: Record<string, unknown>; children?: unknown[] }

// Every Svg in a drawn tree, as { alt, source }.
function svgsOf(node: unknown): { alt: string; source: string }[] {
  if (!node || typeof node !== 'object') return []
  const el = node as Drawn
  const own = el.type === 'Svg' ? [{ alt: String(el.props?.alt), source: String(el.props?.source) }] : []
  return [...own, ...(el.children ?? []).flatMap(svgsOf)]
}

const BAND = {
  plugin: 'subagent-monitor',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isWorking: true, maxRows: 3, bodyColumns: 80 },
} as any

// The engine fills in the rest of what a spawn carries.
const spawn = ($: any, given: object) => $.agent.spawn(given)

test('each subagent gets a crab, a colored bar and a summary above', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  on('command.register', () => ({ value: { command: 'subagents' } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('agent.spawn', (_, e) => ({
    model: 'claude-haiku-5-5',
    agentId: e.description === 'Search auth' ? 'a1' : 'a2',
  }))
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await spawn($, { prompt: 'Find the auth code', description: 'Search auth', subagentType: 'Explore' })
  await spawn($, { prompt: 'Read the docs', description: 'Read docs', subagentType: 'Explore' })
  await $.tool.call({ tool: 'Grep', pattern: 'login', agentId: 'a1' })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /Search auth/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Explore · Haiku 5\.5/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /2 working/ })).toBeDefined()
    if (surface === 'terminal') {
      expect(await ui.find({ type: 'Text', text: /Searching for login/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /just started/ })).toBeDefined()
      // The text crab's face.
      expect(await ui.find({ type: 'Text', text: /°▽°|-▽-/ })).toBeDefined()
    } else {
      // The surface's own bar, named by what the agent is doing, in the agent's color.
      if (surface === 'mobile') {
        expect((await ui.findAll({ type: 'Progress' })).map(bar => bar.props.color)).toContain('#E8765A')
      } else {
        expect(await ui.find({ type: 'Text', text: /^Searching for login just started$/ })).toBeDefined()
        const fills = (await ui.findAll({ type: 'Box' })).map(box => box.props.backgroundColor)
        expect(fills).toContain('#E8765A')
        expect(fills).toContain('#4FA3E0')
      }
      expect(svgsOf(await ui.drawn()).some(svg => svg.alt === 'Crab for Search auth')).toBe(true)
      expect(await ui.find({ type: 'Text', text: /agent time/ })).toBeDefined()
    }
    await ui.unmount()
  }
})

test('the two agents wear different colors', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  on('command.register', () => ({ value: { command: 'subagents' } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  let n = 0
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: `b${++n}` }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await spawn($, { prompt: 'one', description: 'One', subagentType: 'Explore' })
  await spawn($, { prompt: 'two', description: 'Two', subagentType: 'Explore' })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const svgs = svgsOf(await ui.drawn())
  const fillOf = (alt: string) => /fill="(#[0-9A-F]{6})"/.exec(svgs.find(svg => svg.alt === alt)?.source ?? '')?.[1]
  expect(fillOf('Crab for One')).toBeDefined()
  expect(fillOf('Crab for One')).not.toBe(fillOf('Crab for Two'))
  await ui.unmount()
})

test('a pane that is not showing leaves a row above the prompt that reopens it', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  const opened: string[] = []
  on('command.register', () => ({ value: { command: 'subagents' } }))
  on('ui.panes', () => ({ value: [] }))
  // As on a terminal too narrow for an unasked pane: it waits undrawn.
  on('ui.open', (_, e) => (opened.push(e.id), { value: { isPlaced: false, reason: 'narrow' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'c1' }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await spawn($, { prompt: 'x', description: 'X', subagentType: 'Explore' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const band = await $.ui.mount({ ...BAND, surface })
    expect(await band.find({ type: 'Text', text: /1 agent working/ })).toBeDefined()
    const before = opened.length
    await band.press({ key: 'open-subagents' })
    expect(opened.length).toBe(before + 1)
    await band.unmount()
  }
})

test('a card switches the model, messages the agent and opens its transcript', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  const sent: { agentId?: string; text: string }[] = []
  const viewed: unknown[] = []
  on('command.register', () => ({ value: { command: 'subagents' } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'd1' }))
  on('session.append', (_, e, next) => {
    const block = e.message.content[0] as { text?: string }
    sent.push({ agentId: e.agentId, text: String(block?.text) })
    return next(e)
  })
  on('ui.view', (_, e) => (viewed.push(e), { value: {} }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await spawn($, { prompt: 'p', description: 'Dig in', subagentType: 'Explore' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'view-d1' })
    // Controls stay tucked away until asked for.
    expect(await ui.find({ key: 'model-d1' })).toBeUndefined()
    await ui.press({ key: 'manage-d1' })
    await ui.select({ key: 'model-d1', value: 'claude-sonnet-5-6' })
    expect(await ui.find({ type: 'Text', text: /Explore · Haiku 5\.5 → Sonnet 5\.6/ })).toBeDefined()
    const before = sent.length
    await ui.input({ key: `msg-d1-${before}`, text: 'wrap up now' })
    expect(sent.length).toBe(before + 1)
    expect(sent[before]?.agentId).toBe('d1')
    expect(sent[before]?.text).toMatch(/Subagents sidebar:\n\nwrap up now$/)
    // The box starts empty again under a fresh key.
    expect(await ui.find({ key: `msg-d1-${before + 1}` })).toBeDefined()
    await ui.press({ key: 'manage-d1' })
    await ui.unmount()
  }
  expect(viewed.length).toBe(2)
})

test('the mobile app steers by buttons, with no field it may not draw', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  on('command.register', () => ({ value: { command: 'subagents' } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'm1' }))

  await $.session.start({ cwd: '/', surface: 'mobile', isInteractive: true })
  await spawn($, { prompt: 'p', description: 'Phone', subagentType: 'Explore' })
  const ui = await $.ui.mount({ ...PANE, surface: 'mobile' })
  expect(await ui.find({ key: 'view-m1' })).toBeDefined()
  await ui.press({ key: 'manage-m1' })
  expect(await ui.find({ key: 'wrap-m1' })).toBeDefined()
  expect(await ui.find({ key: 'stop-m1' })).toBeDefined()
  expect(await ui.find({ type: 'Input' })).toBeUndefined()
  expect(await ui.find({ type: 'Select' })).toBeUndefined()
  await ui.unmount()
})

test("where the main view can't switch, View shows the conversation in the pane", async ($, on) => {
  mock.clock(on)
  mock.store(on)
  on('command.register', () => ({ value: { command: 'subagents' } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'v1' }))
  on('ui.view', () => ({ value: { deny: 'no main view here' } }))
  on('session.messages', () => ({
    value: [
      { role: 'user', text: 'Read the big file', toolUses: [] },
      { role: 'assistant', text: 'Starting on chunk one.', toolUses: [{ tool_use_id: 't1', tool: 'Read', input: { file_path: '/x/claude-code.d.ts' } }] },
    ],
  }))
  on('session.append', (_, e, next) => next(e))
  on('ui.toast', () => ({ value: undefined }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await spawn($, { prompt: 'p', description: 'Big read', subagentType: 'Explore' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    if (surface === 'terminal') {
      // Send one message from the card, then open the conversation.
      await ui.press({ key: 'manage-v1' })
      await ui.input({ key: 'msg-v1-0', text: 'wrap up now' })
    }
    await ui.press({ key: 'view-v1' })
    expect(await ui.find({ type: 'Markdown', text: /Starting on chunk one/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Reading claude-code\.d\.ts/ })).toBeDefined()
    // The person's message shows as its own bubble, after the messages it followed.
    expect(await ui.find({ type: 'Text', text: /^wrap up now$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /You · Sent/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Task$/ })).toBeDefined()
    await ui.press({ key: 'back' })
    expect(await ui.find({ key: 'view-v1' })).toBeDefined()
    await ui.unmount()
  }
})

test('a long message grows the box, survives hiding it, and sends from View with Enter', async ($, on) => {
  mock.clock(on)
  mock.store(on)
  const sent: string[] = []
  on('command.register', () => ({ value: { command: 'subagents' } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'g1' }))
  on('ui.view', () => ({ value: { deny: 'no main view here' } }))
  on('session.messages', () => ({ value: [{ role: 'user', text: 'Task', toolUses: [] }] }))
  on('session.append', (_, e, next) => {
    sent.push(String((e.message.content[0] as { text?: string }).text))
    return next(e)
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await spawn($, { prompt: 'p', description: 'Grow', subagentType: 'Explore' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const n = sent.length
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'manage-g1' })
    expect((await ui.find({ key: `msg-g1-${n}` }))?.props.rows).toBe(1)

    const long = 'Skip the generated tool results at the end of the file and focus on the UI types. '.repeat(3)
    await ui.input({ key: `msg-g1-${n}`, text: long, kind: 'change' })
    const rows = (await ui.find({ key: `msg-g1-${n}` }))?.props.rows as number
    expect(rows).toBeGreaterThan(1)
    expect(rows).toBeLessThanOrEqual(6)

    // Hiding the controls and opening View keeps the draft.
    await ui.press({ key: 'manage-g1' })
    await ui.press({ key: 'view-g1' })
    expect((await ui.find({ key: `view-msg-g1-${n}` }))?.props.value).toBe(long)

    // Enter sends it; the box is empty again. There is no separate Send button.
    expect(await ui.find({ key: 'view-send-g1' })).toBeUndefined()
    await ui.input({ key: `view-msg-g1-${n}`, text: long })
    expect(sent.length).toBe(n + 1)
    expect(sent[n]).toMatch(/focus on the UI types\. $/)
    expect((await ui.find({ key: `view-msg-g1-${n + 1}` }))?.props.value).toBe('')
    await ui.press({ key: 'back' })
    await ui.unmount()
  }
})

// The kit draws no scrollable window, so the window's own move is checked live;
// this holds that View starts out following, with no Jump button, through updates.
test('View starts out following, with no Jump to latest button', async ($, on) => {
  const clock = mock.clock(on)
  mock.store(on)
  on('command.register', () => ({ value: { command: 'subagents' } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'f1' }))
  on('tool.call', () => ({ result: {} }))
  on('ui.view', () => ({ value: { deny: 'no main view here' } }))
  on('session.messages', () => ({ value: [{ role: 'user', text: 'Task', toolUses: [] }] }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await spawn($, { prompt: 'p', description: 'Follow', subagentType: 'Explore' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'view-f1' })
  await $.tool.call({ tool: 'Grep', pattern: 'x', agentId: 'f1' })
  await clock.advance(500)
  expect(await ui.find({ key: 'jump-latest' })).toBeUndefined()
  expect(await ui.find({ key: 'back' })).toBeDefined()
  await ui.unmount()
})

test("another mod's part of the band stays beside the crab row", async ($, on) => {
  mock.clock(on)
  mock.store(on)
  on('command.register', () => ({ value: { command: 'subagents' } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.open', () => ({ value: { isPlaced: false, reason: 'narrow' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'z1' }))
  // Stands for whatever is beneath this mod in the band (another mod's button).
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>other mod</Text>
  })

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await spawn($, { prompt: 'x', description: 'X', subagentType: 'Explore' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const band = await $.ui.mount({ ...BAND, surface })
    expect(await band.find({ type: 'Text', text: /1 agent working/ })).toBeDefined()
    expect((await band.find({ type: 'Text', text: /other mod/ }))?.text).toBe('other mod')
    await band.unmount()
  }
})
