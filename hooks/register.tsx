import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { AgentRow, AgentRunStatus, SentNote } from '../types'
import { PALETTE, barSvg, barText, colorOf, crabSvg, crabText } from './art'
import { MODEL_CHOICES, costOf, costOfUsage, formatCost, modelName } from './pricing'

const PANE = 'subagent-monitor'
const TITLE = 'Subagents'
const HISTORY = 'history'
const DEFAULT_STEPS = 15

const agents = atom({ plugin: 'subagent-monitor', key: 'agents' } as const, [])
const now = atom({ plugin: 'subagent-monitor', key: 'now' } as const, 0)
const isPaneOpen = atom({ plugin: 'subagent-monitor', key: 'isPaneOpen' } as const, false)
// Set once the person closes the pane, so new agents stop popping it back open.
const isPaneDismissed = atom({ plugin: 'subagent-monitor', key: 'isPaneDismissed' } as const, false)
const expandedId = atom({ plugin: 'subagent-monitor', key: 'expandedId' } as const, '')
const viewingId = atom({ plugin: 'subagent-monitor', key: 'viewingId' } as const, '')
const drafts = atom({ plugin: 'subagent-monitor', key: 'drafts' } as const, {})
const isFollowing = atom({ plugin: 'subagent-monitor', key: 'isFollowing' } as const, true)
const MAX_BOX_ROWS = 6

// Per agent type: how many runs finished and how many model steps they took in all.
type History = Record<string, { runs: number; steps: number }>

let ticker: Timer | undefined
// Only ever counts up, so a cleared agent's color is not handed straight back out.
let nextColor = 0

async function expectedSteps($: EngineInterface, type: string): Promise<number> {
  const history = ((await $.store.get(HISTORY)) ?? {}) as History
  const seen = history[type]
  return seen && seen.runs > 0 ? Math.max(3, seen.steps / seen.runs) : DEFAULT_STEPS
}

async function recordRun($: EngineInterface, type: string, steps: number) {
  const history = ((await $.store.get(HISTORY)) ?? {}) as History
  const seen = history[type] ?? { runs: 0, steps: 0 }
  // Keep the average recent: older runs weigh less once there are 20.
  const runs = Math.min(seen.runs, 19)
  const avg = seen.runs > 0 ? seen.steps / seen.runs : steps
  history[type] = { runs: runs + 1, steps: avg * runs + steps }
  await $.store.set(HISTORY, history)
}

function blankRow(id: string, at: number, colorIndex: number): AgentRow {
  return {
    id,
    description: 'Subagent',
    type: 'agent',
    model: '',
    startedAt: at,
    status: 'running',
    steps: 0,
    toolCalls: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    activity: 'Getting started',
    expectedSteps: DEFAULT_STEPS,
    colorIndex,
    cost: 0,
    messagesSent: 0,
  }
}

// Changes one agent's row, adding it first if an event for it beat its spawn.
async function patch($: EngineInterface, id: string, fn: (row: AgentRow) => AgentRow) {
  const at = await $.clock.now()
  await update($, agents, rows => {
    if (rows.some(row => row.id === id)) return rows.map(row => (row.id === id ? fn(row) : row))
    // After a reload the counter starts over: never go below the colors on show.
    const colorIndex = Math.max(nextColor, ...rows.map(row => (row.colorIndex ?? -1) + 1))
    nextColor = colorIndex + 1
    return [...rows, fn(blankRow(id, at, colorIndex))].slice(-50)
  })
}

// While View follows, bring the pane to its end once the new content is drawn.
async function followView($: EngineInterface, agentId: string) {
  if ((await read($, viewingId)) !== agentId || !(await read($, isFollowing))) return
  $.clock.after(120, () => {
    void $.ui.scroll({ to: 'end', in: PANE }).catch(() => undefined)
  })
}

async function syncTicker($: EngineInterface) {
  const list = await read($, agents)
  const isAnyRunning = list.some(row => row.status === 'running')
  if (isAnyRunning && !ticker) {
    const t = await $.clock.now()
    await update($, now, () => t)
    ticker = $.clock.every(1000, () => {
      void $.clock.now().then(t => update($, now, () => t))
    })
  } else if (!isAnyRunning && ticker) {
    ticker.cancel()
    ticker = undefined
  }
}

async function openPane($: EngineInterface) {
  const opened = await $.ui.open({ id: PANE, title: TITLE })
  // A pane the surface could not place yet counts as closed: the row above the prompt stays.
  await update($, isPaneOpen, () => opened.isPlaced)
  return opened
}

async function pickModel($: EngineInterface, row: AgentRow, model: string) {
  await patch($, row.id, one => ({ ...one, modelOverride: model, model }))
  $.ui.toast(`${clip(row.description, 30)} switches to ${modelName(model)} from its next step`)
}

const NOTE_PREFIX = 'Message from the person, sent from the Subagents sidebar:\n\n'

// The person's note joins the agent's conversation as a user message, read at
// its next step. (SendMessage is the model's tool: under auto mode a send with
// no model request behind it gets no verdict and is refused.)
async function sendNote($: EngineInterface, row: AgentRow, text: string) {
  if (!text.trim()) return
  const before = await $.session.messages({ agentId: row.id }).catch(() => undefined)
  const afterCount = Array.isArray(before) ? before.length : Number.MAX_SAFE_INTEGER
  const added = await $.session
    .append({
      agentId: row.id,
      message: {
        type: 'user',
        content: [{ type: 'text', text: `${NOTE_PREFIX}${text}` }],
      },
    })
    .catch((error: unknown) => ({ deny: error instanceof Error ? error.message : String(error) }))
  if (added.deny !== undefined) {
    $.ui.toast(`Couldn't message ${clip(row.description, 30)}: ${added.deny}`)
    return
  }
  await update($, drafts, all => {
    const { [row.id]: _sent, ...rest } = all
    return rest
  })
  const note: SentNote = { text, sentAt: await $.clock.now(), afterCount, isSeen: false }
  await patch($, row.id, one => ({
    ...one,
    messagesSent: (one.messagesSent ?? 0) + 1,
    notes: [...(one.notes ?? []), note],
  }))
  await followView($, row.id)
  $.ui.toast(`Sent to ${clip(row.description, 30)}`)
}

function clip(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? one.slice(0, max - 1) + '…' : one
}

function describeTool(e: Record<string, unknown>): string {
  const tool = String(e.tool)
  const pick = (key: string) => (typeof e[key] === 'string' ? (e[key] as string) : undefined)
  const path = pick('file_path') ?? pick('path') ?? pick('notebook_path')
  const detail =
    pick('description') ??
    (path ? path.split('/').pop() : undefined) ??
    pick('pattern') ??
    pick('query') ??
    pick('command') ??
    pick('url')
  return detail ? `${tool} · ${clip(detail, 40)}` : tool
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1000) return `${Math.round(n / 1000)}k`
  return String(n)
}

function formatTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

function tokensOf(row: AgentRow): number {
  return (
    (row.inputTokens ?? 0) +
    (row.cacheReadTokens ?? 0) +
    (row.cacheWriteTokens ?? 0) +
    (row.outputTokens ?? 0)
  )
}

function elapsedOf(row: AgentRow, tick: number): number {
  return (row.endedAt ?? Math.max(tick, row.startedAt)) - row.startedAt
}

// No agent says how far along it is, so this estimates from model steps taken
// against how many steps agents of this type have needed before. It eases
// toward 95% and only reaches 100% when the agent actually finishes.
function progressOf(row: AgentRow): number {
  if (row.status === 'done') return 1
  const ratio = row.steps / row.expectedSteps
  return Math.min(0.95, 1 - Math.exp(-1.6 * ratio))
}

const STATUS_WORD: Record<AgentRunStatus, string> = {
  running: '',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'subagents',
      description: 'Show the subagent monitor pane',
    })
    const isOpen = (await $.ui.panes()).some(pane => pane.id === PANE)
    await update($, isPaneOpen, () => isOpen)
    await syncTicker($)

    return next(e)
  })

  on('command.run', { command: 'subagents' }, async $ => {
    await update($, isPaneDismissed, () => false)
    await openPane($)

    return { text: 'Subagent monitor opened.' }
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    await next(e)
    await update($, isPaneOpen, () => false)
    if (e.origin.kind === 'person') await update($, isPaneDismissed, () => true)
  })

  // The person scrolling up in View stops the following; back at the end, it resumes.
  on('ui.scroll', { requestId: PANE }, async ($, e, next) => {
    const result = await next(e)
    if (e.origin.kind === 'person' && (await read($, viewingId))) {
      const isAtEnd = e.offset >= e.contentRows - e.bodyRows - 1
      if (isAtEnd !== (await read($, isFollowing))) await update($, isFollowing, () => isAtEnd)
    }
    return result
  })

  on('agent.spawn', async ($, e, next) => {
    const result = await next(e)
    if (result.deny !== undefined || !result.agentId) return result

    const id = result.agentId
    const expected = await expectedSteps($, e.subagentType)
    const at = await $.clock.now()
    await patch($, id, row => ({
      ...row,
      description: e.description || row.description,
      type: e.subagentType,
      model: result.model,
      expectedSteps: expected,
      status: 'running',
      // A resumed run keeps its counts but restarts its clock.
      startedAt: e.resume ? at : row.startedAt,
      endedAt: undefined,
    }))
    if (!(await read($, isPaneDismissed))) void openPane($)
    await syncTicker($)

    return result
  }).catch(($, e, next) => next(e))

  on('turn.step', async function* ($, e, next) {
    // A model picked in the pane takes over from the agent's next request.
    const id = e.agentId
    const picked = id === undefined ? undefined : (await read($, agents)).find(row => row.id === id)?.modelOverride
    const asked = picked && picked !== e.model ? { ...e, model: picked } : e
    // This request carries every note sent so far: they count as seen.
    if (id !== undefined) {
      const rows = await read($, agents)
      if (rows.find(row => row.id === id)?.notes?.some(note => !note.isSeen)) {
        await patch($, id, row => ({ ...row, notes: row.notes?.map(note => ({ ...note, isSeen: true })) }))
      }
    }
    const result = yield* next(asked)
    if (id !== undefined) {
      const usage = result.usage
      const answeredBy = usage?.model ?? asked.model
      await patch($, id, row => ({
        ...row,
        steps: row.steps + 1,
        model: answeredBy,
        cost: costOf(row) + (usage ? costOfUsage(answeredBy, usage) : 0),
        inputTokens: (row.inputTokens ?? 0) + (usage?.input_tokens ?? 0),
        cacheReadTokens: (row.cacheReadTokens ?? 0) + (usage?.cache_read_input_tokens ?? 0),
        cacheWriteTokens: (row.cacheWriteTokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0),
        outputTokens: (row.outputTokens ?? 0) + (usage?.output_tokens ?? 0),
        activity: result.toolUses.length === 0 && result.answer ? 'Writing report' : row.activity,
      }))
      await followView($, id)
    }

    return result
  })

  on('tool.call', async ($, e, next) => {
    if (e.agentId === undefined) return next(e)

    await patch($, e.agentId, row => ({
      ...row,
      toolCalls: row.toolCalls + 1,
      activity: describeTool(e as unknown as Record<string, unknown>),
    }))
    await followView($, e.agentId)

    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) return next(e)

    const at = await $.clock.now()
    const status: AgentRunStatus =
      e.reason === 'answer' ? 'done' : e.reason === 'aborted' ? 'stopped' : 'failed'
    let finished: AgentRow | undefined
    await patch($, e.agentId, row => {
      finished = { ...row, status, endedAt: at, activity: STATUS_WORD[status] }
      return finished
    })
    await followView($, e.agentId)
    if (finished && status === 'done' && finished.steps > 0) {
      await recordRun($, finished.type, finished.steps)
    }
    await syncTicker($)

    return next(e)
  })

  // The way back: while the pane is closed or behind another tab, a slim crab
  // row above the prompt offers to open it again.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const list = await read($, agents)
    const isOpen = await read($, isPaneOpen)
    if (e.props.hasSurvey || list.length === 0) return next(e)
    const pane = (await $.ui.panes()).find(one => one.id === PANE)
    if (isOpen && pane?.isShown && pane.isPlaced) return next(e)

    const { Box, Text, Button } = $.ui.resolve(e)
    // What other mods draw in the band, kept beside ours so their buttons
    // stay on screen too.
    const rest = await next(e)
    const running = list.filter(row => row.status === 'running').length
    const label =
      running > 0
        ? `${running} ${running === 1 ? 'agent' : 'agents'} working`
        : `${list.length} ${list.length === 1 ? 'agent' : 'agents'} done`

    return (
      <Box flexDirection="row" gap="sm" alignItems="center">
        <Box flexDirection="row" gap="sm" alignItems="center" flexGrow={1}>
          <Text color={running > 0 ? 'claude' : 'success'}>🦀</Text>
          <Text dimColor>{label}</Text>
          <Button
            key="open-subagents"
            label="Open"
            onPress={async () => {
              await update($, isPaneDismissed, () => false)
              await openPane($)
            }}
          />
        </Box>
        {rest}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Text, Button } = table
    // The terminal has no Svg: there the crab and bar are drawn in text.
    const Svg = e.surface !== 'terminal' && 'Svg' in table ? table.Svg : undefined
    // The mobile app draws no picker or text field yet: there a card offers View alone.
    const Select = e.surface !== 'mobile' && 'Select' in table ? table.Select : undefined
    const Input = e.surface !== 'mobile' && 'Input' in table ? table.Input : undefined
    const list = await read($, agents)
    const tick = await read($, now)
    const expanded = await read($, expandedId)
    const viewingAt = await read($, viewingId)
    const viewing = list.find(row => row.id === viewingAt)
    const draftOf = await read($, drafts)
    const following = await read($, isFollowing)

    // The message box: grows a line at a time with what's typed, up to
    // MAX_BOX_ROWS, then scrolls inside. Enter sends, Shift+Enter breaks the line,
    // and the draft is kept in state so a redraw or a view change never loses it.
    const composer = (row: AgentRow, where: 'card' | 'view', indent: number) => {
      if (!Input) return null
      const draft = draftOf[row.id] ?? ''
      const perLine = Math.max(16, (e.props.bodyColumns ?? 40) - indent)
      const wrapped = draft
        .split('\n')
        .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / perLine)), 0)
      const rows = Math.min(MAX_BOX_ROWS, Math.max(1, wrapped))
      const n = row.messagesSent ?? 0
      return (
        <Box flexDirection="column" gap="xs">
          <Input
            key={where === 'card' ? `msg-${row.id}-${n}` : `view-msg-${row.id}-${n}`}
            placeholder="Message this agent"
            submitLabel="send"
            rows={rows}
            value={draft}
            onInput={text => void update($, drafts, all => ({ ...all, [row.id]: text }))}
            onSubmit={text => void sendNote($, row, text)}
          />
          <Text size="caption" dimColor>
            Enter to send · Shift+Enter for a new line
          </Text>
        </Box>
      )
    }

    if (viewing) {
      const color = colorOf(viewing.colorIndex ?? 0, viewing.status)
      const found = await $.session.messages({ agentId: viewing.id })
      const back = (
        <Button key="back" label="← All agents" dimColor onPress={() => update($, viewingId, () => '')} />
      )
      if ('deny' in found) {
        return (
          <Box flexDirection="column" gap="sm" padding={Svg ? 'sm' : 0}>
            {back}
            <Text dimColor>Can't read this agent's conversation: {found.deny}</Text>
          </Box>
        )
      }
      // The newest 40 messages; tool results are left out, the calls say enough.
      const firstUser = found.find(message => message.role === 'user')
      const start = Math.max(0, found.length - 40)
      const notes = viewing.notes ?? []
      // The person's notes that came after the message at `count`, in order.
      const notesAt = (count: number) =>
        notes
          .map((note, n) => ({ note, n }))
          .filter(({ note }) =>
            count === found.length ? note.afterCount >= count : note.afterCount === count,
          )
          .map(({ note, n }) => ({ key: `note-${n}`, who: 'You', text: note.text, note }))
      type Line = { key: string; who: string; text: string; note?: SentNote }
      const lines: Line[] = found.slice(start).flatMap((message, offset) => {
        const at = start + offset
        const out: Line[] = []
        const text = message.text.trim()
        if (text && message.role === 'assistant') {
          out.push({ key: `${at}-t`, who: 'Agent', text: clip(text, 400) })
        } else if (text && message === firstUser) {
          out.push({ key: `${at}-t`, who: 'Task', text: clip(text, 400) })
        }
        message.toolUses.forEach((use, n) =>
          out.push({
            key: `${at}-u${n}`,
            who: '→',
            text: describeTool({ tool: use.tool, ...use.input }),
          }),
        )
        return [...out, ...notesAt(at + 1)]
      })
      if (start === 0) lines.unshift(...notesAt(0))
      const bubbleColor = PALETTE[(viewing.colorIndex ?? 0) % PALETTE.length]
      const noteStatus = (note: SentNote) =>
        note.isSeen ? 'Seen' : viewing.status === 'running' ? 'Sent' : 'Not seen · agent finished'
      return (
        <Box flexDirection="column" gap="sm" padding={Svg ? 'sm' : 0}>
          <Box flexDirection="row" justifyContent="space-between" alignItems="center">
            {back}
            <Text color={color} weight="semibold" bold>
              {clip(viewing.description, 32)}
            </Text>
          </Box>
          {!following && (
            <Button
              key="jump-latest"
              label="↓ Jump to latest"
              onPress={async () => {
                await update($, isFollowing, () => true)
                await $.ui.scroll({ to: 'end', in: PANE })
              }}
            />
          )}
          {lines.length === 0 && <Text dimColor>Nothing yet.</Text>}
          {lines.map(line =>
            line.note ? (
              // The person's own message: a bubble on the right in the agent's color.
              <Box key={line.key} flexDirection="column" alignItems="flex-end" marginY={Svg ? 'xs' : 0}>
                <Box
                  flexDirection="column"
                  paddingX={1}
                  backgroundColor={Svg ? bubbleColor : undefined}
                  borderStyle={Svg ? undefined : 'round'}
                  borderColor={Svg ? undefined : bubbleColor}
                >
                  <Text color={Svg ? '#1B1B1F' : undefined}>{line.text}</Text>
                </Box>
                <Text size="caption" dimColor>
                  You · {noteStatus(line.note)}
                </Text>
              </Box>
            ) : (
            <Box key={line.key} flexDirection="row" gap="sm">
              <Text color={line.who === '→' ? color : undefined} dimColor={line.who !== 'Agent'} bold={line.who !== '→'}>
                {line.who}
              </Text>
              <Text dimColor={line.who === '→'} size={line.who === '→' ? 'footnote' : 'body'}>
                {line.text}
              </Text>
            </Box>
            ),
          )}
          {viewing.status === 'running' ? (
            composer(viewing, 'view', 4)
          ) : (
            <Text size="caption" dimColor>
              This agent has finished, so it can't get new messages.
            </Text>
          )}
        </Box>
      )
    }
    const isTerminal = Svg === undefined
    const frame = Math.floor(tick / 1000)

    if (list.length === 0) {
      return (
        <Box flexDirection="column" alignItems="center" padding="md" gap="sm">
          {Svg === undefined ? (
            crabText('stopped', 0).map(line => <Text dimColor>{line}</Text>)
          ) : (
            <Svg source={crabSvg('#9A9A9A', 'stopped', 0)} alt="A sleeping crab" width={48} />
          )}
          <Text dimColor>No subagents yet</Text>
        </Box>
      )
    }

    const running = list.filter(row => row.status === 'running').length
    const totalCost = list.reduce((sum, row) => sum + costOf(row), 0)
    const totalTime = list.reduce((sum, row) => sum + elapsedOf(row, tick), 0)
    const totalTokens = list.reduce((sum, row) => sum + tokensOf(row), 0)
    const hasFinished = list.some(row => row.status !== 'running')

    // Running agents first, newest first within each group.
    const ordered = [...list].reverse().sort((a, b) => {
      const ar = a.status === 'running' ? 0 : 1
      const br = b.status === 'running' ? 0 : 1
      return ar - br
    })

    const stat = (key: string, value: string, label: string) => (
      <Box key={key} flexDirection="column" flexGrow={1}>
        <Text size="heading" weight="bold" tabular>
          {value}
        </Text>
        <Text size="caption" dimColor>
          {label}
        </Text>
      </Box>
    )

    const summary = isTerminal ? (
      <Text tabular>
        <Text bold>~{formatCost(totalCost)}</Text>
        <Text dimColor> · </Text>
        <Text bold>{formatTime(totalTime)}</Text>
        <Text dimColor> · </Text>
        <Text bold>{formatTokens(totalTokens)}</Text>
        <Text dimColor> tokens</Text>
      </Text>
    ) : (
      <Box flexDirection="row" gap="md">
        {stat('cost', `~${formatCost(totalCost)}`, 'cost')}
        {stat('time', formatTime(totalTime), 'agent time')}
        {stat('tokens', formatTokens(totalTokens), 'tokens')}
      </Box>
    )

    return (
      <Box flexDirection="column" gap="md" padding={isTerminal ? 0 : 'sm'}>
        {summary}
        <Box flexDirection="row" justifyContent="space-between" alignItems="center">
          <Text size="caption" dimColor>
            {running > 0 ? `${running} working · ` : ''}
            {list.length - running} done
          </Text>
          {hasFinished && (
            <Button
              key="clear"
              label="Clear done"
              onPress={() => update($, agents, rows => rows.filter(row => row.status === 'running'))}
            />
          )}
        </Box>
        {ordered.map(row => {
          const color = colorOf(row.colorIndex ?? 0, row.status)
          const fraction = progressOf(row)
          const isRunning = row.status === 'running'
          const meta = [row.type, modelName(row.model), formatTime(elapsedOf(row, tick)), `${formatTokens(tokensOf(row))} tok`]
            .filter(Boolean)
            .join(' · ')
          const percent = isRunning ? `${Math.round(fraction * 100)}%` : STATUS_WORD[row.status]

          return (
            <Box key={row.id} flexDirection="row" gap="sm" alignItems="center">
              <Box flexDirection="column" flexShrink={0}>
                {Svg === undefined ? (
                  crabText(row.status, frame + (row.colorIndex ?? 0)).map(line => (
                    <Text color={color}>{line}</Text>
                  ))
                ) : (
                  <Svg
                    source={crabSvg(color, row.status, row.colorIndex ?? 0)}
                    alt={`Crab for ${row.description}`}
                    width={48}
                    isInteractive
                  />
                )}
              </Box>
              <Box flexDirection="column" flexGrow={1} gap={isTerminal ? 0 : 'xs'}>
                <Box flexDirection="row" justifyContent="space-between">
                  <Text weight="semibold" bold>
                    {clip(row.description, 32)}
                  </Text>
                  <Text color={color} tabular>
                    {percent}
                  </Text>
                </Box>
                {isRunning && (
                  <Text size="footnote" dimColor italic>
                    {clip(row.activity, 44)}
                  </Text>
                )}
                {Svg === undefined ? (
                  <Text color={color}>{barText(fraction)}</Text>
                ) : (
                  <Svg
                    source={barSvg(color, fraction, isRunning)}
                    alt={`${Math.round(fraction * 100)} percent`}
                    width={200}
                    height={8}
                    isInteractive={isRunning}
                  />
                )}
                <Text size="caption" dimColor tabular>
                  {meta}
                </Text>
                <Box flexDirection="row" gap="sm">
                  <Button
                    key={`view-${row.id}`}
                    label="View"
                    dimColor
                    onPress={async () => {
                      // Where the main view can't switch to an agent, show it in the pane.
                      const shown = await $.ui.view({ agentId: row.id })
                      if (shown.deny) {
                        await update($, viewingId, () => row.id)
                        await update($, isFollowing, () => true)
                        await followView($, row.id)
                      }
                    }}
                  />
                  {isRunning && Select && Input && (
                    <Button
                      key={`manage-${row.id}`}
                      label={expanded === row.id ? 'Hide controls' : 'Model & message'}
                      dimColor
                      onPress={() => update($, expandedId, id => (id === row.id ? '' : row.id))}
                    />
                  )}
                </Box>
                {isRunning && expanded === row.id && Select && Input && (
                  <Box flexDirection="column" gap="xs">
                    <Select
                      key={`model-${row.id}`}
                      label="Model"
                      options={
                        MODEL_CHOICES.some(choice => row.model.includes(choice.value)) || !row.model
                          ? MODEL_CHOICES
                          : [{ value: row.model, label: modelName(row.model) }, ...MODEL_CHOICES]
                      }
                      value={
                        row.modelOverride ??
                        MODEL_CHOICES.find(choice => row.model.includes(choice.value))?.value ??
                        (row.model || undefined)
                      }
                      onSelect={value => void pickModel($, row, value)}
                    />
                    {composer(row, 'card', 16)}
                  </Box>
                )}
              </Box>
            </Box>
          )
        })}
      </Box>
    )
  })
}
