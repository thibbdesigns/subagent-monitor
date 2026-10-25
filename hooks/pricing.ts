import type { AgentRow } from '../types'

// Anthropic API list prices in dollars per million tokens (as of 2026-10).
// Cache writes are priced at 1.25x input (the 5-minute cache). Matched by
// substring of the model id, most specific first.
const PRICES: { match: string; input: number; output: number; cacheRead: number }[] = [
  { match: 'fable-5-1', input: 10, output: 50, cacheRead: 0.25 },
  { match: 'mythos-5-1', input: 10, output: 50, cacheRead: 0.25 },
  { match: 'fable-5', input: 10, output: 50, cacheRead: 1 },
  { match: 'opus-5-5', input: 4, output: 20, cacheRead: 0.2 },
  { match: 'opus-5', input: 5, output: 25, cacheRead: 0.5 },
  { match: 'opus-4', input: 5, output: 25, cacheRead: 0.5 },
  { match: 'sonnet-5', input: 2, output: 10, cacheRead: 0.2 },
  { match: 'sonnet-4', input: 3, output: 15, cacheRead: 0.3 },
  { match: 'haiku-5-5', input: 0.1, output: 0.5, cacheRead: 0.01 },
  { match: 'haiku-4', input: 1, output: 5, cacheRead: 0.1 },
]
// An unknown model is priced as the default model, Opus 5.5.
const FALLBACK = PRICES[3]

type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

// What one model request cost, at the model that answered it.
export function costOfUsage(model: string, usage: Usage): number {
  const price = PRICES.find(p => model.includes(p.match)) ?? FALLBACK
  return (
    (usage.input_tokens * price.input +
      usage.cache_creation_input_tokens * price.input * 1.25 +
      usage.cache_read_input_tokens * price.cacheRead +
      usage.output_tokens * price.output) /
    1_000_000
  )
}

export function costOf(row: AgentRow): number {
  if (row.cost !== undefined) return row.cost
  // Rows recorded before per-request costs: price them all at their last model.
  return costOfUsage(row.model, {
    input_tokens: row.inputTokens ?? 0,
    output_tokens: row.outputTokens ?? 0,
    cache_read_input_tokens: row.cacheReadTokens ?? 0,
    cache_creation_input_tokens: row.cacheWriteTokens ?? 0,
  })
}

// What the pane's model picker offers.
export const MODEL_CHOICES = [
  { value: 'claude-opus-5-5', label: 'Opus 5.5' },
  { value: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { value: 'claude-haiku-5-5', label: 'Haiku 5.5' },
  { value: 'claude-fable-5-1', label: 'Fable 5.1' },
]

export function formatCost(dollars: number): string {
  if (dollars === 0) return '$0'
  if (dollars < 0.01) return '<$0.01'
  return `$${dollars < 10 ? dollars.toFixed(2) : dollars.toFixed(1)}`
}

// "claude-haiku-5-5" -> "Haiku 5.5"
export function modelName(model: string): string {
  const found = /(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(model)
  if (!found) return model
  const family = found[1][0].toUpperCase() + found[1].slice(1)
  return found[3] ? `${family} ${found[2]}.${found[3]}` : `${family} ${found[2]}`
}
