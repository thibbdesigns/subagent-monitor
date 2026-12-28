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

export const RESTING = '#9A9A9A'

// Only working agents wear their color: a finished one turns grey, whatever its end.
export function colorOf(colorIndex: number | undefined, status: AgentRunStatus): string {
  return status === 'running' ? ownColor(colorIndex) : RESTING
}

export function ownColor(colorIndex: number | undefined): string {
  return PALETTE[(colorIndex ?? 0) % PALETTE.length] ?? RESTING
}

// How a crab carries itself: working, waiting for the person, or one of the ends.
export type Mood = AgentRunStatus | 'needs'

// A pixel crab on a 16x12 grid. It animates itself (SMIL), so the surface
// needs no redraws to keep it moving: bobbing and snapping while it works,
// waving both claws under a "!" while it needs the person, and still once it
// ends, smiling if it finished and eyes closed if it failed or was stopped.
export function crabSvg(color: string, mood: Mood, seed: number): string {
  const isRunning = mood === 'running'
  const isNeedy = mood === 'needs'
  const isDone = mood === 'done'
  const isResting = !isRunning && !isNeedy && !isDone
  // Each crab moves a little out of step with the others.
  const lag = `${((seed * 0.37) % 1).toFixed(2)}s`
  const eye = '#1B1B1F'
  const turn = (values: string, dur: string) =>
    `<animateTransform attributeName="transform" type="rotate" values="${values}" dur="${dur}" begin="${lag}" repeatCount="indefinite"/>`
  const shift = (values: string, dur: string, begin = lag) =>
    `<animateTransform attributeName="transform" type="translate" values="${values}" dur="${dur}" begin="${begin}" repeatCount="indefinite"/>`

  const claw = (side: 'left' | 'right') => {
    const x = side === 'left' ? 0 : 13
    const pivot = side === 'left' ? '1.5 5' : '14.5 5'
    const swing = side === 'left' ? -18 : 18
    const motion = isRunning
      ? turn(`0 ${pivot};${swing} ${pivot};0 ${pivot}`, '0.45s')
      : isNeedy
        ? turn(`${-swing} ${pivot};${swing} ${pivot};${-swing} ${pivot}`, '0.9s')
        : ''
    return (
      `<g>${motion}` +
      `<rect x="${x}" y="0" width="1" height="2"/><rect x="${x + 2}" y="0" width="1" height="2"/>` +
      `<rect x="${x}" y="2" width="3" height="1"/><rect x="${x + 1}" y="3" width="1" height="2"/>` +
      `</g>`
    )
  }

  const legs = (xs: number[], phase: string) =>
    `<g>${isRunning ? shift('0 0;0 -0.7;0 0', '0.3s', phase) : ''}${xs
      .map(x => `<rect x="${x}" y="10" width="1" height="2"/>`)
      .join('')}</g>`

  const blink = isRunning
    ? `<animate attributeName="height" values="2;2;0.3;2" keyTimes="0;0.92;0.96;1" dur="3.2s" begin="${lag}" repeatCount="indefinite"/>`
    : ''
  const eyes = isResting
    ? // Closed eyes: flat lines.
      `<rect x="4.5" y="7" width="2" height="0.6" fill="${eye}"/><rect x="9.5" y="7" width="2" height="0.6" fill="${eye}"/>`
    : `<g fill="${eye}"><rect x="5" y="6" width="1" height="2">${blink}</rect>` +
      `<rect x="10" y="6" width="1" height="2">${blink}</rect></g>`
  const smile = isDone ? `<rect x="7" y="8" width="2" height="0.6" fill="${eye}"/>` : ''
  const mark = isNeedy ? `<rect x="7.5" y="-1" width="1" height="2.6"/><rect x="7.5" y="2.2" width="1" height="0.9"/>` : ''

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -1.5 16 13.5" shape-rendering="crispEdges">` +
    `<g fill="${color}">${isRunning ? shift('0 0;0 -0.5;0 0', '0.6s') : ''}` +
    claw('left') +
    claw('right') +
    mark +
    `<rect x="3" y="4" width="10" height="1"/><rect x="2" y="5" width="12" height="4"/><rect x="3" y="9" width="10" height="1"/>` +
    legs([3, 10], '0s') +
    legs([5, 12], '0.15s') +
    eyes +
    smile +
    `</g></svg>`
  )
}

// The terminal's crab: three lines of text, stepped one frame per redraw.
const WALK = [
  { claws: '(\\/) (\\/)', face: '  (°▽°)  ', legs: ' /|/ \\|\\ ', shift: 0 },
  { claws: '(\\|) (|/)', face: '  (°▽°)  ', legs: ' \\|\\ /|/ ', shift: 1 },
  { claws: '(\\/) (\\/)', face: '  (-▽-)  ', legs: ' /|/ \\|\\ ', shift: 2 },
  { claws: '(|/) (\\|)', face: '  (°▽°)  ', legs: ' \\|\\ /|/ ', shift: 1 },
]

const STILL: Record<Exclude<Mood, 'running'>, string[]> = {
  needs: ['\\(\\/)!(\\/)/', '  (°o°)  ', '  /| |\\  '],
  done: [' (\\/)(\\/)', '  (^▽^)  ', '  /| |\\  '],
  failed: ['  _   _  ', '  (;_;)  ', '  /| |\\  '],
  stopped: ['       z ', '  (-_-)  ', '  /| |\\  '],
}

export function crabText(mood: Mood, frame: number): string[] {
  if (mood !== 'running') return STILL[mood].map(line => (line.length > 9 ? line : ` ${line} `))
  const step = WALK[frame % WALK.length] ?? WALK[0]!
  return [step.claws, step.face, step.legs].map(line => (' '.repeat(step.shift) + line).padEnd(11))
}

export function barText(fraction: number, width = 18): string {
  const filled = Math.round(fraction * width)
  return '━'.repeat(filled) + '╌'.repeat(width - filled)
}
