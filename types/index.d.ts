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
  model: string
  startedAt: number
  endedAt?: number
  status: AgentRunStatus
  steps: number
  toolCalls: number
  // Uncached input, cache reads and cache writes are kept apart: each is priced differently.
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  activity: string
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
}

declare module 'claude-code' {
  interface PluginState {
    'subagent-monitor': {
      agents: AgentRow[]
      now: number
      isPaneOpen: boolean
      isPaneDismissed: boolean
      // The card whose controls are showing, if any.
      expandedId: string
      // The agent whose conversation the pane shows in place of the list, if any.
      viewingId: string
      // Unsent message text per agent, kept across redraws and view changes.
      drafts: Record<string, string>
      // True while View stays pinned to the newest messages; false once the person scrolls up.
      isFollowing: boolean
    }
  }
}
