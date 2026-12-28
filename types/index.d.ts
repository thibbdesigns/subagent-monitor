export type AgentRunStatus = 'running' | 'done' | 'failed' | 'stopped'

// A message the person sent from the pane. The engine keeps it as a hidden row
// that reading the conversation back leaves out, so the pane keeps its own copy.
export type SentNote = {
  text: string
  sentAt: number
  // How many conversation messages came before it: where View draws it.
  afterCount: number
  // True once a model request of the agent's has carried it.
  isSeen: boolean
}

export type AgentRow = {
  id: string
  description: string
  type: string
  // The model that answered last.
  model: string
  // The agent that started this one, when it was not the main conversation.
  parentId?: string
  // When its current run began; an agent woken later starts a new run.
  startedAt: number
  endedAt?: number
  // Working time of its earlier runs.
  earlierMs?: number
  status: AgentRunStatus
  steps: number
  // Steps taken in the current run alone: what progress is judged by.
  runSteps?: number
  // How many of its runs have ended.
  ends?: number
  toolCalls: number
  // Uncached input, cache reads and cache writes are kept apart: each is priced differently.
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  // The size of its latest request and answer: the figure Claude Code reports for an agent.
  contextTokens?: number
  activity: string
  // When it last started or finished something, so a silent agent can be told apart.
  activeAt?: number
  // The permission it is waiting on, in words, while a prompt for it is open.
  needs?: string
  // What it handed back, or why it ended.
  result?: string
  expectedSteps: number
  // Which palette color this agent's crab and bar wear.
  colorIndex: number
  // Dollars so far, added up request by request at each request's own model.
  cost: number
  // The model the person picked in the pane; its next requests go there.
  modelOverride?: string
  // Counts the person's messages, so the message box starts empty after each.
  messagesSent: number
  notes?: SentNote[]
  isStopping?: boolean
}

// What agents no longer on show used, so the summary covers the whole session.
export type ClearedTotals = { count: number; cost: number; ms: number; tokens: number }

declare module 'claude-code' {
  interface PluginState {
    'subagent-monitor': {
      agents: AgentRow[]
      cleared: ClearedTotals
      now: number
      // Rewritten when the pane opens or closes, to redraw the row above the prompt.
      isPaneOpen: boolean
      isPaneDismissed: boolean
      // The card whose controls are showing, if any.
      expandedId: string
      // The agent whose Stop button waits for a second press, if any.
      stoppingId: string
      // The agent whose conversation the pane shows in place of the list, if any.
      viewingId: string
      // How many of the newest messages View shows.
      viewCount: number
      // True while the list shows every finished agent rather than the newest few.
      isShowingAll: boolean
      // Unsent message text per agent, kept across redraws and view changes.
      drafts: Record<string, string>
      // True while View stays pinned to the newest messages; false once the person scrolls up.
      isFollowing: boolean
    }
  }
}
