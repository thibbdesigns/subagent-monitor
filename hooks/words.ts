export function clip(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? one.slice(0, max - 1) + '…' : one
}

// "mcp__github__list_issues" -> "list issues"
function plainToolName(tool: string): string {
  return (tool.startsWith('mcp__') ? (tool.split('__').pop() ?? tool) : tool).replace(/[_-]+/g, ' ')
}

// What a tool call is doing, in words someone new to Claude Code can follow.
export function describeTool(tool: string, input: Record<string, unknown>): string {
  const pick = (key: string) => {
    const value = input[key]
    return typeof value === 'string' && value.trim() ? value : undefined
  }
  const file = (pick('file_path') ?? pick('notebook_path') ?? pick('path'))?.split('/').filter(Boolean).pop()
  const say = (verb: string, what: string | undefined, bare: string) =>
    what ? clip(`${verb} ${what}`, 60) : bare

  switch (tool) {
    case 'Read':
      return say('Reading', file, 'Reading a file')
    case 'Edit':
    case 'NotebookEdit':
      return say('Editing', file, 'Editing a file')
    case 'Write':
      return say('Writing', file, 'Writing a file')
    case 'Grep':
      return say('Searching for', pick('pattern'), 'Searching the code')
    case 'Glob':
      return say('Finding files like', pick('pattern'), 'Finding files')
    case 'Bash':
      return say('Running:', pick('description') ?? pick('command'), 'Running a command')
    case 'WebFetch':
      return say('Opening', pick('url')?.replace(/^https?:\/\/(www\.)?/, ''), 'Opening a page')
    case 'WebSearch':
      return say('Searching the web for', pick('query'), 'Searching the web')
    case 'Agent':
      return say('Starting an agent:', pick('description'), 'Starting an agent')
    case 'SubagentHandback':
      return 'Handing in its report'
  }
  const detail = pick('description') ?? pick('query') ?? pick('pattern') ?? file ?? pick('command') ?? pick('url')
  return clip(detail ? `${plainToolName(tool)}: ${detail}` : `Using ${plainToolName(tool)}`, 60)
}

export function formatTokens(n: number): string {
  // 999,500 and up would round to "1000k".
  if (n >= 999_500) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1000) return `${Math.round(n / 1000)}k`
  return String(n)
}

export function formatTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

export function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? '' : 's'}`
}
