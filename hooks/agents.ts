import { atom, read, update } from 'claude-code'
import type { AgentInfo, EngineInterface, Timer } from 'claude-code'

import type { AgentRow, AgentRunStatus, SentNote } from '../types'
import { costOf, modelName } from './pricing'
import { clip } from './words'

const PANE = 'subagent-monitor'
const TITLE = 'Subagents'
const HISTORY = 'history'
const DEFAULT_STEPS = 15
const MAX_ROWS = 50
// An agent this long without starting or finishing anything is called quiet.
export const QUIET_MS = 180_000
const VIEW_PAGE = 40

const agents = atom({ plugin: 'subagent-monitor', key: 'agents' } as const, [])
const cleared = atom({ plugin: 'subagent-monitor', key: 'cleared' } as const, {
  count: 0,
  cost: 0,
  ms: 0,
  tokens: 0,
})
const now = atom({ plugin: 'subagent-monitor', key: 'now' } as const, 0)
const isPaneOpen = atom({ plugin: 'subagent-monitor', key: 'isPaneOpen' } as const, false)
// Set once the person closes the pane, so new agents stop popping it back open.
const isPaneDismissed = atom({ plugin: 'subagent-monitor', key: 'isPaneDismissed' } as const, false)
const expandedId = atom({ plugin: 'subagent-monitor', key: 'expandedId' } as const, '')
const stoppingId = atom({ plugin: 'subagent-monitor', key: 'stoppingId' } as const, '')
const viewingId = atom({ plugin: 'subagent-monitor', key: 'viewingId' } as const, '')
const viewCount = atom({ plugin: 'subagent-monitor', key: 'viewCount' } as const, VIEW_PAGE)
const isShowingAll = atom({ plugin: 'subagent-monitor', key: 'isShowingAll' } as const, false)
const drafts = atom({ plugin: 'subagent-monitor', key: 'drafts' } as const, {})
const isFollowing = atom({ plugin: 'subagent-monitor', key: 'isFollowing' } as const, true)

// Per agent type: how many runs finished and how many model steps they took in all.
type History = Record<string, { runs: number; steps: number }>

type Change = (row: AgentRow) => AgentRow

let ticker: Timer | undefined
// Only ever counts up, so a cleared agent's color is not handed straight back out.
let nextColor = 0
// Changes to loops no card stands for yet: an agent whose spawn has not settled,
// or one of the engine's own (a compaction, say), which never gets a card.
const early = new Map<string, Change[]>()

// Everything the pane draws from. Read while drawing, it redraws on any change.
export async function readAll($: EngineInterface) {
  return {
    list: await read($, agents),
    gone: await read($, cleared),
    tick: await read($, now),
    expanded: await read($, expandedId),
    stopping: await read($, stoppingId),
    viewed: await read($, viewingId),
    viewCount: await read($, viewCount),
    isShowingAll: await read($, isShowingAll),
    drafts: await read($, drafts),
    isFollowing: await read($, isFollowing),
  }
}

export async function findAgent($: EngineInterface, id: string | undefined): Promise<AgentRow | undefined> {
  return id === undefined ? undefined : (await read($, agents)).find(row => row.id === id)
}

export async function expectedSteps($: EngineInterface, type: string): Promise<number> {
  const history = ((await $.store.get(HISTORY)) ?? {}) as History
  const seen = history[type]
  return seen && seen.runs > 0 ? Math.max(3, seen.steps / seen.runs) : DEFAULT_STEPS
}

export async function recordRun($: EngineInterface, type: string, steps: number) {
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
    activeAt: at,
    expectedSteps: DEFAULT_STEPS,
    colorIndex,
    cost: 0,
    messagesSent: 0,
  }
}

// How much of its context an agent has filled: the figure Claude Code itself reports.
export function tokensOf(row: AgentRow): number {
  return (
    row.contextTokens ??
    (row.inputTokens ?? 0) + (row.cacheReadTokens ?? 0) + (row.cacheWriteTokens ?? 0) + (row.outputTokens ?? 0)
  )
}

export function elapsedOf(row: AgentRow, tick: number): number {
  return (row.earlierMs ?? 0) + (row.endedAt ?? Math.max(tick, row.startedAt)) - row.startedAt
}

async function addToCleared($: EngineInterface, rows: AgentRow[]) {
  if (rows.length === 0) return
  const at = await $.clock.now()
  await update($, cleared, sum => ({
    count: sum.count + rows.length,
    cost: sum.cost + rows.reduce((all, row) => all + costOf(row), 0),
    ms: sum.ms + rows.reduce((all, row) => all + elapsedOf(row, at), 0),
    tokens: sum.tokens + rows.reduce((all, row) => all + tokensOf(row), 0),
  }))
}

// Gives an agent its card, with whatever was heard of it before.
export async function addAgent($: EngineInterface, id: string, change: Change) {
  const at = await $.clock.now()
  const heard = early.get(id) ?? []
  early.delete(id)
  let dropped: AgentRow[] = []
  await update($, agents, rows => {
    dropped = []
    if (rows.some(row => row.id === id)) return rows.map(row => (row.id === id ? change(row) : row))
    // After a reload the counter starts over: never go below the colors on show.
    const colorIndex = Math.max(nextColor, ...rows.map(row => (row.colorIndex ?? -1) + 1))
    nextColor = colorIndex + 1
    const added = heard.reduce((row, one) => one(row), change(blankRow(id, at, colorIndex)))
    const over = rows.length + 1 - MAX_ROWS
    // Room is made by the oldest finished agents, never by one still working.
    dropped = over > 0 ? rows.filter(row => row.status !== 'running').slice(0, over) : []
    return [...rows.filter(row => !dropped.includes(row)), added]
  })
  await addToCleared($, dropped)
}

// Changes one agent's card. Heard of a loop with no card, it asks the engine
// whether that is an agent; if not (yet), the change waits for its spawn.
export async function patch($: EngineInterface, id: string, change: Change) {
  if ((await read($, agents)).some(row => row.id === id)) {
    await update($, agents, rows => rows.map(row => (row.id === id ? change(row) : row)))
    return
  }
  const listed = (await $.agent.list().catch((): AgentInfo[] => [])).find(one => one.id === id)
  if (listed) {
    await addAgent($, id, row =>
      change({
        ...row,
        description: listed.description || row.description,
        type: listed.type || row.type,
        parentId: listed.parentId,
      }),
    )
    return
  }
  early.set(id, [...(early.get(id) ?? []), change].slice(-200))
  // The engine's own loops never claim theirs: keep only the newest few.
  for (const old of [...early.keys()].slice(0, -20)) early.delete(old)
}

// An agent begins another run: its clock and progress start over, its totals stay.
export function woken(row: AgentRow, at: number): AgentRow {
  if (row.status === 'running') return row
  return {
    ...row,
    status: 'running',
    earlierMs: elapsedOf(row, at),
    startedAt: at,
    endedAt: undefined,
    runSteps: 0,
    activity: 'Getting back to work',
    activeAt: at,
    result: undefined,
    isStopping: false,
  }
}

export function ended(row: AgentRow, status: AgentRunStatus, at: number, result: string): AgentRow {
  return {
    ...row,
    status,
    endedAt: at,
    ends: (row.ends ?? 0) + 1,
    activity: '',
    needs: undefined,
    result,
    isStopping: false,
  }
}

// Brings the cards in line with the engine's own list: an end that went unheard
// (the mod was reloading, say) must not leave an agent working forever.
export async function reconcile($: EngineInterface) {
  if (!(await read($, agents)).some(row => row.status === 'running')) return
  const listed = await $.agent.list().catch(() => undefined)
  if (!listed) return
  const at = await $.clock.now()
  await update($, agents, rows =>
    rows.map(row => {
      if (row.status !== 'running') return row
      const status = listed.find(one => one.id === row.id)?.status
      if (status === 'completed' || status === 'idle') return ended(row, 'done', at, '')
      if (status === 'failed') return ended(row, 'failed', at, '')
      return status === undefined || status === 'killed' ? ended(row, 'stopped', at, '') : row
    }),
  )
}

export async function clearFinished($: EngineInterface) {
  const finished = (await read($, agents)).filter(row => row.status !== 'running')
  const ids = finished.map(row => row.id)
  await addToCleared($, finished)
  await update($, agents, rows => rows.filter(row => !ids.includes(row.id)))
  await update($, isShowingAll, () => false)
}

// While View follows, bring the pane to its end once the new content is drawn.
export async function followView($: EngineInterface, agentId: string) {
  if ((await read($, viewingId)) !== agentId || !(await read($, isFollowing))) return
  $.clock.after(120, () => {
    void $.ui.scroll({ to: 'end', in: PANE }).catch(() => undefined)
  })
}

// The person moved the window: only at its end does View go on following.
export async function noteScroll($: EngineInterface, isAtEnd: boolean) {
  if (!(await read($, viewingId)) || isAtEnd === (await read($, isFollowing))) return
  await update($, isFollowing, () => isAtEnd)
}

// Reading back holds the window still instead of returning it to the end.
export async function showEarlier($: EngineInterface) {
  await update($, isFollowing, () => false)
  await update($, viewCount, count => count + VIEW_PAGE)
}

export async function toggleAll($: EngineInterface) {
  await update($, isShowingAll, is => !is)
}

export async function toggleControls($: EngineInterface, id: string) {
  await update($, stoppingId, () => '')
  await update($, expandedId, open => (open === id ? '' : id))
}

// Stop takes two presses: this is the first, or with '' its taking back.
export async function askToStop($: EngineInterface, id: string) {
  await update($, stoppingId, () => id)
}

export async function keepDraft($: EngineInterface, id: string, text: string) {
  await update($, drafts, all => ({ ...all, [id]: text }))
}

export async function jumpToLatest($: EngineInterface) {
  await update($, isFollowing, () => true)
  await $.ui.scroll({ to: 'end', in: PANE }).catch(() => undefined)
}

export async function openView($: EngineInterface, row: AgentRow) {
  // Where the main view can't switch to an agent, show it in the pane.
  const shown = await $.ui.view({ agentId: row.id })
  if (!shown.deny) return
  await update($, viewCount, () => VIEW_PAGE)
  await update($, isFollowing, () => true)
  await update($, viewingId, () => row.id)
  await followView($, row.id)
}

export async function closeView($: EngineInterface) {
  await update($, viewingId, () => '')
  await update($, stoppingId, () => '')
  // View left the window at its end; the list is read from the top.
  $.clock.after(120, () => {
    void $.ui.scroll({ to: 'start', in: PANE }).catch(() => undefined)
  })
}

export async function syncTicker($: EngineInterface) {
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

// Where the pane stands now, by the engine's own record. Read while drawing, the
// value kept here brings the redraw; it is never the answer.
export async function isPaneShown($: EngineInterface): Promise<boolean> {
  await read($, isPaneOpen)
  const pane = (await $.ui.panes()).find(one => one.id === PANE)
  return pane !== undefined && pane.isShown && pane.isPlaced
}

export async function notePane($: EngineInterface, isOpen: boolean, isDismissed?: boolean) {
  await update($, isPaneOpen, () => isOpen)
  if (isDismissed) await update($, isPaneDismissed, () => true)
}

export async function openPane($: EngineInterface) {
  const opened = await $.ui.open({ id: PANE, title: TITLE })
  await update($, isPaneOpen, () => opened.isPlaced)
}

// For a new agent: opens the pane unless the person has closed it.
export async function offerPane($: EngineInterface) {
  if (!(await read($, isPaneDismissed))) await openPane($)
}

export async function reopenPane($: EngineInterface) {
  await update($, isPaneDismissed, () => false)
  await openPane($)
}

export async function pickModel($: EngineInterface, row: AgentRow, model: string) {
  await patch($, row.id, one => ({ ...one, modelOverride: model }))
  $.ui.toast(`${clip(row.description, 30)} switches to ${modelName(model)} from its next step`)
}

const NOTE_PREFIX = 'Message from the person, sent from the Subagents sidebar:\n\n'
export const WRAP_UP =
  "Please wrap up now: finish the step you're on, then hand in your report with what you have."

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// A working agent gets the note as a message in its conversation, read at its
// next step. Resolves to why it could not, if it could not.
async function addNote($: EngineInterface, id: string, text: string): Promise<string | undefined> {
  try {
    const added = await $.session.append({
      agentId: id,
      message: { type: 'user', content: [{ type: 'text', text: NOTE_PREFIX + text }] },
    })
    return added.deny
  } catch (error) {
    return reasonOf(error)
  }
}

// A finished agent is woken with the note, its whole conversation still in mind.
async function wake($: EngineInterface, id: string, text: string): Promise<string | undefined> {
  try {
    const sent = await $.tool.call({
      tool: 'SendMessage',
      to: id,
      summary: 'Follow-up from the person',
      message: NOTE_PREFIX + text,
    })
    if (sent.deny !== undefined) return sent.deny
    const result = sent.result as { success?: boolean; message?: string } | undefined
    if (sent.isError || result?.success === false) return result?.message ?? sent.text ?? 'it could not be reached'
    return undefined
  } catch (error) {
    return reasonOf(error)
  }
}

function withNote(row: AgentRow, note: SentNote): AgentRow {
  return { ...row, messagesSent: (row.messagesSent ?? 0) + 1, notes: [...(row.notes ?? []), note] }
}

export async function sendNote($: EngineInterface, id: string, text: string) {
  const row = await findAgent($, id)
  if (!row || !text.trim()) return
  const name = clip(row.description, 30)
  const before = await $.session.messages({ agentId: id }).catch(() => undefined)
  const note: SentNote = {
    text,
    sentAt: await $.clock.now(),
    afterCount: Array.isArray(before) ? before.length : Number.MAX_SAFE_INTEGER,
    isSeen: false,
  }
  const isWorking = row.status === 'running'
  // A woken agent's first request goes out before the call that woke it answers,
  // so its note is on the card first; a working one's only once it is accepted.
  if (!isWorking) await patch($, id, one => withNote(one, note))
  const problem = isWorking ? await addNote($, id, text) : await wake($, id, text)
  if (problem !== undefined) {
    if (!isWorking) {
      await patch($, id, one => ({
        ...one,
        notes: one.notes?.filter(other => other.sentAt !== note.sentAt || other.text !== text),
      }))
    }
    $.ui.toast(`Couldn't message ${name}: ${problem}`)
    return
  }
  if (isWorking) await patch($, id, one => withNote(one, note))
  // Only what was sent leaves the box: a draft typed since, or one a button never touched, stays.
  await update($, drafts, all => {
    if (all[id] !== text) return all
    const { [id]: _sent, ...rest } = all
    return rest
  })
  await followView($, id)
  $.ui.toast(isWorking ? `Sent to ${name}` : `${name} is back at work on your message`)
}

export async function stopAgent($: EngineInterface, row: AgentRow) {
  await update($, stoppingId, () => '')
  await patch($, row.id, one => ({ ...one, isStopping: true }))
  let problem: string | undefined
  try {
    const stopped = await $.tool.call({ tool: 'TaskStop', task_id: row.id })
    problem = stopped.deny ?? (stopped.isError ? (stopped.text ?? 'it is not running in the background') : undefined)
  } catch (error) {
    problem = reasonOf(error)
  }
  if (problem === undefined) return
  await patch($, row.id, one => ({ ...one, isStopping: false }))
  $.ui.toast(`Couldn't stop ${clip(row.description, 30)}: ${problem}`)
}
