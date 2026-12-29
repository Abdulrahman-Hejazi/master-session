// The diagram of a session group: where each node goes, and the SVG that
// draws it. Pure, so the tests can hold it.
import type { Dot, LiveStatus } from '../types'
import { isAgent, stateText } from './live'
import { progressOf } from './parse'

type Box = { x: number; y: number; width: number; height: number }

/** A node's circle and the box its texts stay in, in the drawing's own units. */
export type Placed = { id: string; x: number; y: number; r: number; label: Box }

/** The whole drawing: `center.id` is '' while there is no master. */
type Layout = { width: number; height: number; center: Placed; nodes: Placed[] }

export type Scene = {
  center: LiveStatus | null
  others: LiveStatus[]
  ownId: string
  dots: Dot[]
  /** `still` keeps the dots; `reduced` is the system's wish for less motion. */
  motion: 'pulse' | 'still' | 'reduced'
  width: number
  /** How many pixels one of the drawing's own units takes, 1 when absent. */
  zoom?: number
  /** The clock, in ms: a new source starts animations over, so each is told how far it was. */
  now: number
}

const PULSE_MS = 1500
/** How long a dot is on its way. */
export const GLIDE_MS = 1000

const MASTER_R = 31
const NODE_R = 20
/** How far the glow reaches past a circle. */
const HALO = 7
const EDGE = 4

const NAME_SIZE = 12.5
const TEXT_SIZE = 11.5
const LINE = 13
/** Three lines: the name, the state, and a mark such as "this session", or for an agent its type, its task and the state. */
const LABEL_HEIGHT = 3 * LINE + 1

/** From one row of nodes to the next: a node, its label and the next one's glow never touch. */
const ROW = 2 * (NODE_R + HALO) + LABEL_HEIGHT + 2
/** The ellipse's half height up to 8 sessions; from 9 on the rows need more. */
const REACH = 170
/** No pair of nodes goes nearer the ellipse's top or bottom, or their labels would meet. */
const STEEPEST = 0.85

const labelOf = (x: number, y: number, r: number, width: number, isAbove: boolean): Box => ({
  x: x - width / 2,
  y: isAbove ? y - r - HALO - LABEL_HEIGHT : y + r + HALO,
  width,
  height: LABEL_HEIGHT,
})

/**
 * Places the sessions in rows of two on an ellipse around the middle, an odd
 * one alone at the top. Sorted by what names them, so a new order moves nothing.
 */
export function place(ids: string[], width: number): Layout {
  const middle = Math.round(width / 2)
  const reachX = Math.min(width * 0.35, width / 2 - 54)
  // What the widest nodes leave to the drawing's edge, which limits every label.
  const side = width / 2 - reachX
  // 1 when the first session has the top to itself.
  const alone = ids.length % 2
  const rows = Math.ceil(ids.length / 2)
  // Where an even ring would put the lowest pair, unless that is too steep.
  const bottom = Math.min(STEEPEST, Math.cos(Math.PI / Math.max(2, ids.length)))
  const top = alone ? 1 : bottom
  const reachY = Math.max(REACH, (ROW * (rows - 1)) / (top + bottom))

  const around = [...ids].sort().map((id, index): Placed => {
    const row = Math.floor((index + alone) / 2)
    const isLeft = (index + alone) % 2 === 0
    const height = rows > 1 ? ((top + bottom) * row) / (rows - 1) - top : -top
    const away = Math.round(reachX * Math.sqrt(1 - height * height))
    const x = middle + (isLeft ? -away : away)
    const y = Math.round(reachY * height)
    const room = Math.floor(2 * (away > 0 ? Math.min(away, side) : side)) - EDGE

    return { id, x, y, r: NODE_R, label: labelOf(x, y, NODE_R, room, y <= 0) }
  })
  const center: Placed = {
    id: '',
    x: middle,
    y: 0,
    r: MASTER_R,
    label: labelOf(middle, 0, MASTER_R, Math.floor(2 * side) - 2 * EDGE, false),
  }

  const all = [center, ...around]
  const highest = Math.min(...all.map(one => Math.min(one.y - one.r - HALO, one.label.y))) - EDGE
  const lowest = Math.max(...all.map(one => Math.max(one.y + one.r + HALO, one.label.y + LABEL_HEIGHT))) + EDGE
  const down = (one: Placed): Placed => ({
    ...one,
    y: one.y - highest,
    label: { ...one.label, y: one.label.y - highest },
  })

  return { width, height: lowest - highest, center: down(center), nodes: around.map(down) }
}

/** The narrowest drawing: its labels still fit. */
const NARROWEST = 320
/**
 * A cell of the pane in pixels. Hooks cannot learn it, so both are on the small
 * side: the app makes a drawing that is too wide narrower, and its buttons miss it.
 */
const COLUMN = 7
const ROW_HEIGHT = 16
/** The pane's rows above and below the drawing. */
const ROWS_AROUND = 6
/** Below this a low pane scrolls instead: small texts are harder to live with. */
const READABLE = 1.25
const LARGEST = 2

/** The size a drawing of `count` sessions has in a pane: its width in its own units, and its zoom. */
export function sizeIn(pane: { count: number; columns: number; rows: number }): { width: number; zoom: number } {
  const room = pane.columns * COLUMN
  const ids = Array.from({ length: pane.count }, (_, index) => `${index}`)
  const { height } = place(ids, NARROWEST)
  const byHeight = Math.max(READABLE, ((pane.rows - ROWS_AROUND) * ROW_HEIGHT) / height)
  // In a pane narrower than the narrowest drawing, all of it is made smaller.
  const zoom = Math.min(LARGEST, room / NARROWEST, byHeight)

  return { width: Math.max(NARROWEST, Math.floor(room / zoom)), zoom }
}

const letters = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
/** The characters as a person counts them: an emoji of several code points is one. */
const charactersOf = (text: string) => [...letters.segment(text)].map(one => one.segment)

/** The name in at most `max` characters, the last one … where it was cut. */
export function shorten(name: string, max: number): string {
  const characters = charactersOf(name)
  if (characters.length <= max) return name

  return `${characters.slice(0, Math.max(0, max - 1)).join('').trimEnd()}…`
}

/** A character's width in ems, on the wide side: nothing here can measure a font. */
function emsOf(character: string): number {
  if (/^[ .,:;'|!ijlI]/.test(character)) return 0.32
  if (/^[-frt()[\]{}/\\"]/.test(character)) return 0.42
  if (/^[mwMW@%]/.test(character)) return 0.95
  if (/^[A-Z&#…]/.test(character)) return 0.72
  if (/^[\u0020-\u024f]/.test(character)) return 0.58

  return /^[\u0250-\u10ff]/.test(character) ? 0.75 : 1.35
}

/** The name, cut where it would leave its label's box. */
function fit(name: string, room: number, size = NAME_SIZE): string {
  let left = room / size
  const widths = charactersOf(name).map(emsOf)
  if (widths.reduce((sum, one) => sum + one, 0) <= left) return name
  left -= emsOf('…')
  const cut = widths.findIndex(one => (left -= one) < 0)

  return shorten(name, cut + 1)
}

/** One line of text without the characters XML 1.0 forbids. */
const clean = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .replace(/[\p{Cc}\p{Cs}\ufffe\uffff]/gu, '')
    .trim()

const nameOf = (status: LiveStatus) => clean(status.title) || 'Untitled'

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escape = (text: string) => text.replace(/[&<>"']/g, one => ESCAPES[one] ?? '')

const CALM = '.pulse,.dot{display:none}.busy{animation-name:lit}'

const styleOf = (motion: Scene['motion']) =>
  `svg{--ink:#1b2430;--soft:#5b6675;--line:#c3cad4;--node:#fff;--page:#fff;--master:#2f6fe4;--on-master:#fff;--working:#0f7a4a;--waiting:#96600a;font-family:system-ui,"Segoe UI",sans-serif}
@media (prefers-color-scheme:dark){svg{--ink:#e8eaed;--soft:#a3a9b3;--line:#4b4e54;--node:#2a2b2d;--page:#1f1f1e;--master:#6b9dff;--on-master:#12161c;--working:#3ccf8a;--waiting:#e0a33a}}
text{text-anchor:middle;font-size:${TEXT_SIZE}px;fill:var(--ink)}
.link{stroke:var(--line);stroke-width:1.5}
.busy{animation-duration:${GLIDE_MS}ms}
.side{stroke-dasharray:3 4;opacity:0;animation-name:shown}
.body{fill:var(--node);stroke:var(--line);stroke-width:1.5}
.halo{fill:none}
.count{font-variant-numeric:tabular-nums}
.name,.state,.mark,.none .count{paint-order:stroke;stroke:var(--page);stroke-width:3px;stroke-linejoin:round}
.name{font-size:${NAME_SIZE}px;font-weight:600}
.state,.mark{fill:var(--soft)}
.master .body{fill:var(--master);stroke:var(--master)}
.master .halo{fill:var(--master);opacity:.2}
.master .count{fill:var(--on-master);font-weight:600}
.working .body{stroke:var(--working);stroke-width:3}
.working .halo{fill:var(--working);opacity:.3}
.working .state{fill:var(--working)}
.waiting .body{stroke:var(--waiting);stroke-width:2;stroke-opacity:.7}
.waiting .halo{fill:var(--waiting);opacity:.14}
.waiting .state{fill:var(--waiting)}
.none .body{fill:none;stroke:var(--soft);stroke-dasharray:4 4}
.none .count{fill:var(--soft)}
.pulse{fill:none;stroke:var(--working);stroke-width:2;transform-box:fill-box;transform-origin:center;animation:beat ${PULSE_MS}ms steps(10) infinite}
.dot{opacity:0;animation:glide ${GLIDE_MS}ms cubic-bezier(.45,0,.25,1)}
.dot circle{fill:var(--ink)}
.dot text{font-size:10px;font-weight:700;fill:var(--page)}
@keyframes beat{from{transform:scale(1);opacity:.8}to{transform:scale(1.65);opacity:0}}
@keyframes glide{from{transform:var(--from);opacity:1}to{transform:var(--to);opacity:1}}
@keyframes shown{from,to{opacity:1}}
@keyframes lit{from,to{stroke:var(--ink);stroke-width:3;opacity:1}}
${motion === 'reduced' ? CALM : `@media (prefers-reduced-motion:reduce){${CALM}}`}`

/** The two ends of the way between two nodes, at their circles' edges. */
function wayOf(from: Placed, to: Placed) {
  const length = Math.hypot(to.x - from.x, to.y - from.y)
  const at = (node: Placed, r: number) => ({
    x: (node.x + ((to.x - from.x) / length) * r).toFixed(1),
    y: (node.y + ((to.y - from.y) / length) * r).toFixed(1),
  })

  return { start: at(from, from.r), end: at(to, -to.r) }
}

function lineOf(from: Placed, to: Placed, classes: string, style = ''): string {
  const { start, end } = wayOf(from, to)

  return `<line class="${classes}"${style} x1="${start.x}" y1="${start.y}" x2="${end.x}" y2="${end.y}"/>`
}

const textOf = (kind: string, x: number, y: number, text: string) =>
  `<text class="${kind}" x="${x}" y="${y}">${escape(text)}</text>`

/** A session's name. An agent's is its type, whole, with its task below: together they would hardly fit. */
function titleLines(status: LiveStatus, room: number): [string, string][] {
  if (!isAgent(status)) return [['name', fit(nameOf(status), room)]]
  const [type = '', ...rest] = status.title.split(': ')
  const task = clean(rest.join(': '))

  return [['name', clean(type)], ...(task ? [['mark', fit(task, room, TEXT_SIZE)] as [string, string]] : [])]
}

/** The words under or over a node, its lines next to the circle. */
function labelText(node: Placed, status: LiveStatus, mark: string): string {
  const { x, y, width } = node.label
  const lines: [string, string][] = [...titleLines(status, width), ['state', stateText(status)]]
  if (mark) lines.push(['mark', mark])
  const first = y < node.y ? y + LABEL_HEIGHT - lines.length * LINE : y

  return lines
    .map(([kind, text], index) => textOf(kind, x + width / 2, first + (index + 1) * LINE - 2, text))
    .join('')
}

const circleOf = (kind: string, node: Placed, r: number, style = '') =>
  `<circle class="${kind}"${style} cx="${node.x}" cy="${node.y}" r="${r}"/>`

/** An animation's place in its run, as an element's style. */
const styled = (gone: number, more = '') => ` style="${more}animation-delay:${-gone}ms"`

/** The lines and the dots on them; a dot that is over or leads nowhere is left out. */
function traffic(scene: Scene, layout: Layout): { lines: string[]; dots: string[] } {
  const { center: middle, nodes } = layout
  const nodeAt = new Map(nodes.map(node => [node.id, node]))
  if (scene.center) nodeAt.set(middle.id, middle)
  const lines: string[] = []
  const dots: string[] = []
  // How long ago the latest message on a node's line to the middle set off.
  const busy = new Map<Placed, number>()
  for (const dot of scene.dots) {
    const from = nodeAt.get(dot.from)
    const to = nodeAt.get(dot.to)
    // Below 0 for a dot that has yet to set off.
    const gone = scene.now - dot.at
    if (!from || !to || from === to || gone >= GLIDE_MS) continue
    if (from === middle || to === middle) {
      const node = from === middle ? to : from
      busy.set(node, Math.min(gone, busy.get(node) ?? GLIDE_MS))
    } else {
      lines.push(lineOf(from, to, 'link side busy', styled(gone)))
    }
    if (scene.motion === 'reduced') continue
    const { start, end } = wayOf(from, to)
    const way = `--from:translate(${start.x}px,${start.y}px);--to:translate(${end.x}px,${end.y}px);`
    const count = dot.count > 1 ? textOf('sum', 0, 3.5, String(dot.count)) : ''
    dots.push(`<g class="dot"${styled(gone, way)}><circle r="${count ? 9 : 5.5}"/>${count}</g>`)
  }
  if (scene.center) {
    for (const node of nodes) {
      const gone = busy.get(node)
      lines.push(gone === undefined ? lineOf(middle, node, 'link') : lineOf(middle, node, 'link busy', styled(gone)))
    }
  }

  return { lines, dots }
}

/** One session's node, and the sentence that says it in words. */
function nodeOf(scene: Scene, status: LiveStatus, node: Placed): { drawn: string; said: string } {
  const isMiddle = status === scene.center
  const isOwn = status.id === scene.ownId
  const isMaster = isMiddle || status.role === 'master'
  const state = stateText(status)
  const { done, total } = progressOf(status.steps, status.state === 'idle')

  const inside = [...(isMiddle ? ['Master'] : []), ...(total > 0 ? [`${done}/${total}`] : [])]
  const first = node.y + 4 - ((inside.length - 1) * LINE) / 2
  const isPulsing = scene.motion === 'pulse' && !isMiddle && status.state === 'working'
  // The middle says "Master" inside its circle.
  const mark = isOwn ? 'this session' : isMaster && !isMiddle ? 'Master' : ''
  const drawn = [
    `<g class="node ${isMiddle ? 'master' : status.state}">`,
    circleOf('halo', node, node.r + HALO),
    isPulsing ? circleOf('pulse', node, node.r + 2, styled(scene.now % PULSE_MS)) : '',
    circleOf('body', node, node.r),
    ...inside.map((text, index) => textOf('count', node.x, first + index * LINE, text)),
    labelText(node, status, mark),
    '</g>',
  ].join('')

  const who = `${isMaster ? 'Master ' : ''}${nameOf(status)}${isOwn ? ', this session' : ''}`
  const steps = total > 0 ? `, ${done} of ${total} steps done` : ''

  return { drawn, said: `${who}: ${state}${steps}.` }
}

const noMaster = (node: Placed) => ({
  drawn: `<g class="node none">${circleOf('body', node, node.r)}${textOf('count', node.x, node.y + 4, 'No master')}</g>`,
  said: 'No master.',
})

/** The group's drawing, the same in words, and where each session is in it. */
export function drawDiagram(scene: Scene): { source: string; alt: string; layout: Layout } {
  const { center, others } = scene
  // Placed by app id, which a /clear keeps, and named by the conversation's own.
  const idOf = new Map(others.map(one => [one.appId || one.id, one.id]))
  const placed = place([...idOf.keys()], scene.width)
  const layout: Layout = {
    ...placed,
    center: { ...placed.center, id: center?.id ?? '' },
    nodes: placed.nodes.map(node => ({ ...node, id: idOf.get(node.id) ?? node.id })),
  }
  const { width, height } = layout
  const { zoom = 1 } = scene

  const { lines, dots } = traffic(scene, layout)
  const nodes = [center ? nodeOf(scene, center, layout.center) : noMaster(layout.center)]
  for (const node of layout.nodes) {
    const status = others.find(one => one.id === node.id)
    if (status) nodes.push(nodeOf(scene, status, node))
  }

  const source = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${Math.round(width * zoom)}" height="${Math.round(height * zoom)}">`,
    `<style>${styleOf(scene.motion)}</style>`,
    ...lines,
    ...nodes.map(node => node.drawn),
    ...dots,
    '</svg>',
  ].join('')

  return { source, alt: `Session group. ${nodes.map(node => node.said).join(' ')}`, layout }
}
