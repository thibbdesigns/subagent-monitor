import type { EngineInterface, RenderElement, RenderInput } from 'claude-code'

import type { AgentRow, AgentRunStatus, SentNote } from '../types'
import {
  QUIET_MS,
  WRAP_UP,
  askToStop,
  clearFinished,
  closeView,
  elapsedOf,
  jumpToLatest,
  keepDraft,
  openView,
  pickModel,
  readAll,
  sendNote,
  showEarlier,
  stopAgent,
  toggleAll,
  toggleControls,
  tokensOf,
} from './agents'
import { RESTING, barText, colorOf, crabSvg, crabText, ownColor } from './art'
import { MODEL_CHOICES, costOf, formatCost, modelName } from './pricing'
import { clip, describeTool, formatTime, formatTokens, plural } from './words'

const MAX_BOX_ROWS = 6
// Finished agents the list shows before "Show more".
const FINISHED_SHOWN = 3
// Longest a message is drawn in View, in characters.
const MAX_MESSAGE = 6000

const STATUS_WORD: Record<AgentRunStatus, string> = {
  running: 'Working',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
}

// No agent says how far along it is, so this estimates from the steps its run
// has taken against how many steps agents of this type have needed before. It
// eases toward 95% and only a finished agent counts as whole.
function progressOf(row: AgentRow): number {
  const ratio = (row.runSteps ?? row.steps) / row.expectedSteps
  return Math.min(0.95, 1 - Math.exp(-1.6 * ratio))
}

// The model answering now and, until the switch lands, the one picked to follow.
function modelLabel(row: AgentRow): string {
  const picked = row.modelOverride
  if (!picked || row.model.includes(picked)) return modelName(row.model)
  return row.model ? `${modelName(row.model)} → ${modelName(picked)}` : modelName(picked)
}

// A report's opening words, its headings and Markdown marks taken off.
function preview(text: string): string {
  const body = text.replace(/^#+\s.*$/gm, '').trim() || text.replace(/^#+\s*/gm, '')
  return clip(body.replace(/[*`]+/g, ''), 160)
}

function trimmed(text: string): string {
  return text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}…` : text
}

export async function drawPane($: EngineInterface, e: RenderInput<'Pane'>): Promise<RenderElement> {
  const table = $.ui.resolve(e)
  const { Box, Text, Button, Markdown, Progress } = table
  // The terminal has no Svg: there the crab and bar are drawn in text.
  const Svg = e.surface !== 'terminal' && 'Svg' in table ? table.Svg : undefined
  // The mobile app may draw no picker or text field, and can't say so: there an
  // agent is steered by buttons alone.
  const Select = e.surface === 'mobile' ? undefined : table.Select
  const Input = e.surface === 'mobile' ? undefined : table.Input
  const isTerminal = Svg === undefined
  const state = await readAll($)
  const { list, gone, tick } = state
  const viewing = list.find(row => row.id === state.viewed)

  const crab = (row: AgentRow, width: number) => {
    const mood = row.needs !== undefined ? 'needs' : row.status
    const color = colorOf(row.colorIndex, row.status)
    return Svg ? (
      <Svg
        source={crabSvg(color, mood, row.colorIndex ?? 0)}
        alt={`Crab for ${row.description}`}
        width={width}
        isInteractive
      />
    ) : (
      crabText(mood, Math.floor(tick / 1000) + (row.colorIndex ?? 0)).map(line => (
        <Text color={color}>{line}</Text>
      ))
    )
  }

  const metaOf = (row: AgentRow) => {
    const cost = costOf(row)
    return [
      row.type,
      modelLabel(row),
      formatTime(elapsedOf(row, tick)),
      `${formatTokens(tokensOf(row))} tokens`,
      cost >= 0.01 ? formatCost(cost) : '',
    ]
      .filter(Boolean)
      .join(' · ')
  }

  // What a working agent is doing, with how long once that is worth knowing.
  const activityOf = (row: AgentRow) => {
    if (row.needs !== undefined) return { text: row.needs, isQuiet: false }
    const helpers = list.filter(one => one.parentId === row.id && one.status === 'running').length
    const silentMs = tick - (row.activeAt ?? tick)
    if (row.isStopping) return { text: 'Stopping…', isQuiet: false }
    if (helpers > 0) return { text: `Waiting on ${plural(helpers, 'agent')}`, isQuiet: false }
    return {
      text: silentMs >= 30_000 ? `${row.activity} · ${formatTime(silentMs)}` : row.activity,
      isQuiet: silentMs >= QUIET_MS,
    }
  }

  const progress = (row: AgentRow) => {
    const fraction = progressOf(row)
    const figure = fraction > 0 ? `about ${Math.round(fraction * 100)}%` : 'just started'
    const color = colorOf(row.colorIndex, row.status)
    const { text } = activityOf(row)
    return isTerminal ? (
      <Box flexDirection="column">
        <Text italic dimColor wrap="truncate-end">
          {text}
        </Text>
        <Text>
          <Text color={color}>{barText(fraction)}</Text>
          <Text dimColor> {figure}</Text>
        </Text>
      </Box>
    ) : (
      <Progress label={text || 'Working'} value={fraction} valueText={figure} color={color} />
    )
  }

  // Why a working agent may want the person, if it does.
  const alertOf = (row: AgentRow) => {
    if (row.status !== 'running') return undefined
    if (row.needs !== undefined) return 'Needs your OK. Answer the prompt in the chat.'
    if (activityOf(row).isQuiet) return 'Nothing new for a while. It may be stuck.'
    return undefined
  }

  // The message box: grows a line at a time with what's typed, up to
  // MAX_BOX_ROWS, then scrolls inside. Enter sends, Shift+Enter breaks the line,
  // and the draft is kept in state so a redraw or a view change never loses it.
  const composer = (row: AgentRow, prefix: string, indent: number) => {
    if (!Input) return null
    const draft = state.drafts[row.id] ?? ''
    const perLine = Math.max(16, (e.props.bodyColumns ?? 40) - indent)
    const wrapped = draft
      .split('\n')
      .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / perLine)), 0)
    return (
      <Box flexDirection="column" gap="xs">
        <Input
          key={`${prefix}msg-${row.id}-${row.messagesSent ?? 0}`}
          placeholder={row.status === 'running' ? 'Message this agent' : 'Follow up: this wakes the agent'}
          submitLabel="send"
          rows={Math.min(MAX_BOX_ROWS, Math.max(1, wrapped))}
          value={draft}
          onInput={text => void keepDraft($, row.id, text)}
          onSubmit={text => void sendNote($, row.id, text)}
        />
        <Text size="caption" dimColor>
          Enter to send · Shift+Enter for a new line
        </Text>
      </Box>
    )
  }

  // Everything that steps in on an agent: the same on its card and under View.
  const controls = (row: AgentRow, prefix: string, indent: number) => (
    <Box flexDirection="column" gap="sm">
      {composer(row, prefix, indent)}
      {row.status === 'running' && Select && (
        <Select
          key={`${prefix}model-${row.id}`}
          label="Model"
          options={
            !row.model || MODEL_CHOICES.some(choice => row.model.includes(choice.value))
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
      )}
      {row.status === 'running' && !row.isStopping && (
        <Box flexDirection="row" flexWrap="wrap" gap="sm" alignItems="center">
          {state.stopping === row.id ? (
            [
              <Text>Stop this agent?</Text>,
              <Button
                key={`${prefix}stop-yes-${row.id}`}
                label="Stop it"
                variant="primary"
                onPress={() => stopAgent($, row)}
              />,
              <Button
                key={`${prefix}stop-no-${row.id}`}
                label="Keep going"
                onPress={() => askToStop($, '')}
              />,
            ]
          ) : (
            [
              <Button
                key={`${prefix}wrap-${row.id}`}
                label="Ask it to wrap up"
                onPress={() => sendNote($, row.id, WRAP_UP)}
              />,
              <Button
                key={`${prefix}stop-${row.id}`}
                label="Stop"
                onPress={() => askToStop($, row.id)}
              />,
            ]
          )}
        </Box>
      )}
    </Box>
  )

  if (viewing) return drawView(viewing)

  const running = list.filter(row => row.status === 'running')
  const finished = list.filter(row => row.status !== 'running')

  if (list.length === 0 && gone.count === 0) {
    return (
      <Box flexDirection="column" alignItems="center" padding="md" gap="sm">
        {Svg ? (
          <Svg source={crabSvg(RESTING, 'stopped', 0)} alt="A sleeping crab" width={48} />
        ) : (
          crabText('stopped', 0).map(line => <Text dimColor>{line}</Text>)
        )}
        <Text>No subagents yet</Text>
        <Text size="caption" dimColor>
          When Claude hands work to a subagent, it shows up here with its own crab.
        </Text>
      </Box>
    )
  }

  const totalCost = gone.cost + list.reduce((sum, row) => sum + costOf(row), 0)
  const totalTime = gone.ms + list.reduce((sum, row) => sum + elapsedOf(row, tick), 0)
  const totalTokens = gone.tokens + list.reduce((sum, row) => sum + tokensOf(row), 0)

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
      <Text bold>{formatCost(totalCost)}</Text>
      <Text dimColor> · </Text>
      <Text bold>{formatTime(totalTime)}</Text>
      <Text dimColor> · </Text>
      <Text bold>{formatTokens(totalTokens)}</Text>
      <Text dimColor> tokens</Text>
    </Text>
  ) : (
    <Box flexDirection="row" gap="md">
      {stat('cost', formatCost(totalCost), 'cost')}
      {stat('time', formatTime(totalTime), 'agent time')}
      {stat('tokens', formatTokens(totalTokens), 'tokens')}
    </Box>
  )

  const countOf = (status: AgentRunStatus) => list.filter(row => row.status === status).length
  const needy = running.filter(row => row.needs !== undefined).length
  const counts = [
    { n: needy, text: `${needy} ${needy === 1 ? 'needs' : 'need'} you`, color: 'warning' },
    { n: running.length - needy, text: `${running.length - needy} working`, color: undefined },
    { n: countOf('failed'), text: `${countOf('failed')} failed`, color: 'error' },
    { n: countOf('stopped'), text: `${countOf('stopped')} stopped`, color: undefined },
    { n: countOf('done'), text: `${countOf('done')} done`, color: undefined },
  ].filter(count => count.n > 0)

  const viewButton = (row: AgentRow) => (
    <Button key={`view-${row.id}`} label="View" onPress={() => openView($, row)} />
  )
  const controlsButton = (row: AgentRow, label: string) => (
    <Button
      key={`manage-${row.id}`}
      label={state.expanded === row.id ? 'Close' : label}
      onPress={() => toggleControls($, row.id)}
    />
  )

  const workingCard = (row: AgentRow) => {
    const alert = alertOf(row)
    const parent = list.find(one => one.id === row.parentId)
    return (
      <Box
        key={row.id}
        flexDirection="row"
        gap="sm"
        alignItems="flex-start"
        borderStyle={alert ? 'round' : undefined}
        borderColor={alert ? 'warning' : undefined}
        padding={alert && !isTerminal ? 'sm' : undefined}
      >
        <Box flexDirection="column" flexShrink={0}>
          {crab(row, 48)}
        </Box>
        <Box flexDirection="column" flexGrow={1} flexShrink={1} gap={isTerminal ? 0 : 'xs'}>
          <Text weight="semibold" bold maxLines={2}>
            {row.description}
          </Text>
          {alert && <Text color="warning">{alert}</Text>}
          {progress(row)}
          <Text size="caption" dimColor tabular>
            {metaOf(row)}
          </Text>
          {parent && (
            <Text size="caption" dimColor>
              Helping {clip(parent.description, 40)}
            </Text>
          )}
          <Box flexDirection="row" gap="sm">
            {viewButton(row)}
            {controlsButton(row, 'Step in')}
          </Box>
          {state.expanded === row.id && controls(row, '', 16)}
        </Box>
      </Box>
    )
  }

  // A finished agent takes less room: a small grey crab, how it ended and what it said.
  const finishedCard = (row: AgentRow) => (
    <Box key={row.id} flexDirection="row" gap="sm" alignItems="flex-start">
      <Box flexDirection="column" flexShrink={0}>
        {crab(row, 32)}
      </Box>
      <Box flexDirection="column" flexGrow={1} flexShrink={1} gap={isTerminal ? 0 : 'xs'}>
        <Box flexDirection="row" justifyContent="space-between" gap="sm">
          <Text weight="semibold" bold dimColor maxLines={2}>
            {row.description}
          </Text>
          <Text color={row.status === 'failed' ? 'error' : undefined} dimColor={row.status !== 'failed'}>
            {STATUS_WORD[row.status]}
          </Text>
        </Box>
        {row.result && (
          <Text size="footnote" maxLines={2}>
            {preview(row.result)}
          </Text>
        )}
        <Text size="caption" dimColor tabular>
          {metaOf(row)}
        </Text>
        <Box flexDirection="row" gap="sm">
          {viewButton(row)}
          {Input && controlsButton(row, 'Follow up')}
        </Box>
        {state.expanded === row.id && controls(row, '', 14)}
      </Box>
    </Box>
  )

  // Whoever waits on the person comes first, then the newest.
  const orderedRunning = [...running]
    .reverse()
    .sort((a, b) => Number(alertOf(b) !== undefined) - Number(alertOf(a) !== undefined))
  const newestFinished = [...finished].reverse().sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
  const isAll = state.isShowingAll
  const shownFinished = isAll ? newestFinished : newestFinished.slice(0, FINISHED_SHOWN)

  return (
    <Box flexDirection="column" gap="md" padding={isTerminal ? 0 : 'sm'}>
      {summary}
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm">
        <Text size="caption">
          {counts.length === 0 && <Text dimColor>{plural(gone.count, 'agent')} cleared</Text>}
          {counts.map((count, at) => (
            <Text color={count.color} dimColor={count.color === undefined}>
              {at > 0 ? ' · ' : ''}
              {count.text}
            </Text>
          ))}
        </Text>
        {finished.length > 0 && (
          <Button key="clear" label="Clear finished" onPress={() => clearFinished($)} />
        )}
      </Box>
      {orderedRunning.map(workingCard)}
      {shownFinished.map(finishedCard)}
      {newestFinished.length > FINISHED_SHOWN && (
        <Button
          key="show-all"
          label={isAll ? 'Show fewer' : `Show ${newestFinished.length - FINISHED_SHOWN} more`}
          onPress={() => toggleAll($)}
        />
      )}
    </Box>
  )

  // One agent's conversation, in place of the list.
  async function drawView(row: AgentRow): Promise<RenderElement> {
    const color = colorOf(row.colorIndex, row.status)
    const isRunning = row.status === 'running'
    const found = await $.session.messages({ agentId: row.id })
    const messages = 'deny' in found ? [] : found
    const start = Math.max(0, messages.length - state.viewCount)
    const task = messages.find(message => message.role === 'user' && message.text.trim())
    const report = row.status === 'done' ? row.result?.trim() : undefined
    const alert = alertOf(row)

    type Line = { key: string; who: 'agent' | 'tool' | 'you'; text: string; isError?: boolean; note?: SentNote }
    // The person's notes that came after the message at `at`, in order.
    const notesAt = (at: number): Line[] =>
      (row.notes ?? []).flatMap((note, n) =>
        (at === messages.length ? note.afterCount >= at : note.afterCount === at)
          ? [{ key: `note-${n}`, who: 'you' as const, text: note.text, note }]
          : [],
      )
    const lines: Line[] = messages.slice(start).flatMap((message, offset) => {
      const at = start + offset
      const out: Line[] = []
      const text = message.text.trim()
      // The closing answer is drawn once, as the report.
      if (text && message.role === 'assistant' && text !== report) {
        out.push({ key: `${at}-t`, who: 'agent', text: trimmed(text) })
      }
      message.toolUses.forEach((use, n) => {
        if (use.tool === 'SubagentHandback') return
        out.push({ key: `${at}-u${n}`, who: 'tool', text: describeTool(use.tool, use.input), isError: use.isError })
      })
      return [...out, ...notesAt(at + 1)]
    })
    if (start === 0) lines.unshift(...notesAt(0))

    const noteStatus = (note: SentNote) =>
      note.isSeen ? 'Seen' : isRunning ? 'Sent' : 'Not seen · agent finished'

    const drawLine = (line: Line) => {
      if (line.note) {
        // The person's own message: a bubble on the right in the agent's color.
        const bubble = ownColor(row.colorIndex)
        return (
          <Box key={line.key} flexDirection="column" alignItems="flex-end" marginY={isTerminal ? 0 : 'xs'}>
            <Box
              flexDirection="column"
              paddingX={1}
              backgroundColor={isTerminal ? undefined : bubble}
              borderStyle={isTerminal ? 'round' : undefined}
              borderColor={isTerminal ? bubble : undefined}
            >
              <Text color={isTerminal ? undefined : '#1B1B1F'}>{line.text}</Text>
            </Box>
            <Text size="caption" dimColor>
              You · {noteStatus(line.note)}
            </Text>
          </Box>
        )
      }
      if (line.who === 'agent') return <Markdown key={line.key} text={line.text} />
      return (
        <Text size="footnote" dimColor>
          <Text color={color}>→ </Text>
          {line.text}
          {line.isError && <Text color="error"> · didn't work</Text>}
        </Text>
      )
    }

    return (
      <Box flexDirection="column" gap="sm" padding={isTerminal ? 0 : 'sm'}>
        <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm">
          <Button key="back" label="← All agents" onPress={() => closeView($)} />
          {!state.isFollowing && <Button key="jump-latest" label="↓ Jump to latest" onPress={() => jumpToLatest($)} />}
        </Box>
        <Box flexDirection="row" gap="sm" alignItems="flex-start">
          {!isTerminal && <Box flexShrink={0}>{crab(row, 40)}</Box>}
          <Box flexDirection="column" flexGrow={1} flexShrink={1}>
            <Text weight="semibold" bold color={isRunning ? color : undefined}>
              {row.description}
            </Text>
            <Text size="caption" dimColor tabular>
              {[STATUS_WORD[row.status], metaOf(row), plural(row.toolCalls, 'tool call')].join(' · ')}
            </Text>
          </Box>
        </Box>
        <Box flexDirection="column" gap="sm" overflowY="scroll">
          {'deny' in found && <Text dimColor>Can't read this agent's conversation: {found.deny}</Text>}
          {task && (
            <Box flexDirection="column">
              <Text size="caption" weight="semibold" bold dimColor>
                Task
              </Text>
              <Text dimColor maxLines={6}>
                {trimmed(task.text.trim())}
              </Text>
            </Box>
          )}
          {start > 0 && (
            <Button key="show-earlier" label={`Show earlier (${start})`} onPress={() => showEarlier($)} />
          )}
          {!('deny' in found) && lines.length === 0 && !report && <Text dimColor>Nothing yet.</Text>}
          {lines.map(drawLine)}
          {report && (
            <Box flexDirection="column" borderStyle="round" borderColor="subtle" padding={isTerminal ? 0 : 'sm'}>
              <Text size="caption" weight="semibold" bold dimColor>
                Report
              </Text>
              <Markdown key="report" text={trimmed(report)} />
            </Box>
          )}
          {row.status === 'failed' && row.result && <Text color="error">{row.result}</Text>}
        </Box>
        {alert && <Text color="warning">{alert}</Text>}
        {isRunning && progress(row)}
        {controls(row, 'view-', 4)}
      </Box>
    )
  }
}
