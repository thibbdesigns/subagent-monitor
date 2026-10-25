import type { AgentRunStatus } from '../types'

// One color per agent, picked in turn, so neighbouring agents never match.
export const PALETTE = [
  '#E8765A', // coral
  '#4FA3E0', // sky
  '#5CC48A', // mint
  '#B07CE8', // violet
  '#F2B53B', // amber
  '#E85C9C', // pink
  '#3FC1C9', // teal
  '#8C9EFF', // periwinkle
]

const RESTING = '#9A9A9A'

// Only working agents wear their color: a finished one turns grey, whatever its end.
export function colorOf(colorIndex: number, status: AgentRunStatus): string {
  if (status !== 'running') return RESTING
  return PALETTE[colorIndex % PALETTE.length]
}

// A pixel crab on a 16x12 grid. It animates itself (SMIL), so the surface
// needs no redraws to keep it moving: bobbing and snapping while it works,
// still once it ends, smiling if it finished and eyes closed if it failed or stopped.
export function crabSvg(color: string, status: AgentRunStatus, seed: number): string {
  const isRunning = status === 'running'
  const isDone = status === 'done'
  const isResting = !isRunning && !isDone
  // Each crab moves a little out of step with the others.
  const lag = `${((seed * 0.37) % 1).toFixed(2)}s`
  const eye = '#1B1B1F'

  const claw = (side: 'left' | 'right') => {
    const x = side === 'left' ? 0 : 13
    const pivotX = side === 'left' ? 1.5 : 14.5
    const swing = side === 'left' ? -18 : 18
    const motion = isRunning
      ? `<animateTransform attributeName="transform" type="rotate" values="0 ${pivotX} 5;${swing} ${pivotX} 5;0 ${pivotX} 5" dur="0.45s" begin="${lag}" repeatCount="indefinite"/>`
      : ''
    return (
      `<g>${motion}` +
      `<rect x="${x}" y="0" width="1" height="2"/><rect x="${x + 2}" y="0" width="1" height="2"/>` +
      `<rect x="${x}" y="2" width="3" height="1"/><rect x="${x + 1}" y="3" width="1" height="2"/>` +
      `</g>`
    )
  }

  const legs = (xs: number[], phase: string) =>
    `<g>${
      isRunning
        ? `<animateTransform attributeName="transform" type="translate" values="0 0;0 -0.7;0 0" dur="0.3s" begin="${phase}" repeatCount="indefinite"/>`
        : ''
    }${xs.map(x => `<rect x="${x}" y="10" width="1" height="2"/>`).join('')}</g>`

  const eyes = isResting
    ? // Closed eyes: flat lines.
      `<rect x="4.5" y="7" width="2" height="0.6" fill="${eye}"/><rect x="9.5" y="7" width="2" height="0.6" fill="${eye}"/>`
    : `<g fill="${eye}"><rect x="5" y="6" width="1" height="2">` +
      `<animate attributeName="height" values="2;2;0.3;2" keyTimes="0;0.92;0.96;1" dur="3.2s" begin="${lag}" repeatCount="indefinite"/></rect>` +
      `<rect x="10" y="6" width="1" height="2">` +
      `<animate attributeName="height" values="2;2;0.3;2" keyTimes="0;0.92;0.96;1" dur="3.2s" begin="${lag}" repeatCount="indefinite"/></rect></g>`

  const smile = isDone ? `<rect x="7" y="8" width="2" height="0.6" fill="${eye}"/>` : ''

  const bob = isRunning
    ? `<animateTransform attributeName="transform" type="translate" values="0 0;0 -0.5;0 0" dur="0.6s" begin="${lag}" repeatCount="indefinite"/>`
    : ''

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -1.5 16 13.5" shape-rendering="crispEdges">` +
    `<g fill="${color}">${bob}` +
    claw('left') +
    claw('right') +
    `<rect x="3" y="4" width="10" height="1"/><rect x="2" y="5" width="12" height="4"/><rect x="3" y="9" width="10" height="1"/>` +
    legs([3, 10], '0s') +
    legs([5, 12], '0.15s') +
    eyes +
    smile +
    `</g></svg>`
  )
}

// A rounded bar in the agent's color; while the agent works the fill gently pulses.
export function barSvg(color: string, fraction: number, isRunning: boolean): string {
  const width = 200
  const fill = Math.max(fraction > 0 ? 8 : 0, Math.round(fraction * width))
  const pulse = isRunning
    ? `<animate attributeName="opacity" values="1;0.7;1" dur="1.4s" repeatCount="indefinite"/>`
    : ''
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} 8">` +
    `<rect x="0" y="0" width="${width}" height="8" rx="4" fill="${color}" fill-opacity="0.18"/>` +
    `<rect x="0" y="0" width="${fill}" height="8" rx="4" fill="${color}">${pulse}</rect>` +
    `</svg>`
  )
}

// The terminal's crab: three lines of text, stepped one frame per redraw.
const WALK = [
  ['(\\/) (\\/)', '  (°▽°)  ', ' /|/ \\|\\ '],
  ['(\\|) (|/)', '  (°▽°)  ', ' \\|\\ /|/ '],
  ['(\\/) (\\/)', '  (-▽-)  ', ' /|/ \\|\\ '],
  ['(|/) (\\|)', '  (°▽°)  ', ' \\|\\ /|/ '],
]
const SCUTTLE = [0, 1, 2, 1]

const STILL: Record<Exclude<AgentRunStatus, 'running'>, string[]> = {
  done: [' (\\/)(\\/)', '  (^▽^)  ', '  /| |\\  '],
  failed: ['  _   _  ', '  (;_;)  ', '  /| |\\  '],
  stopped: ['       z ', '  (-_-)  ', '  /| |\\  '],
}

export function crabText(status: AgentRunStatus, frame: number): string[] {
  if (status !== 'running') return STILL[status].map(line => ` ${line} `)
  const step = frame % WALK.length
  const shift = ' '.repeat(SCUTTLE[step])
  return WALK[step].map(line => (shift + line).padEnd(11))
}

export function barText(fraction: number, width = 18): string {
  const filled = Math.round(fraction * width)
  return '━'.repeat(filled) + '╌'.repeat(width - filled)
}
