import { expect, test } from 'claude-code/testing'

import { drawDiagram, place, sizeIn, shorten } from '../hooks/diagram'
import type { Placed, Scene } from '../hooks/diagram'
import type { LiveStatus, PlanStep } from '../types'

const NOW = 1_800_000_000_400

const status = (id: string, over: Partial<LiveStatus> = {}): LiveStatus => ({
  v: 1,
  id,
  appId: `local_${id}`,
  role: 'sub',
  groups: ['g1'],
  startedTitles: [],
  title: id,
  cwd: 'D:/code/shop',
  state: 'idle',
  why: null,
  steps: [],
  finished: [],
  files: [],
  agents: [],
  messages: [],
  context: null,
  tookMs: null,
  at: NOW,
  ...over,
})

const steps = (done: number, total: number): PlanStep[] =>
  Array.from({ length: total }, (_, index) => ({
    content: `step ${index}`,
    status: index < done ? 'completed' : 'pending',
  }))

const boss = status('boss', { role: 'master', title: 'platform', state: 'working' })
const api = status('api', { state: 'working' })
const web = status('web', { state: 'waiting', why: 'approval' })
const infra = status('infra')

const scene = (over: Partial<Scene> = {}): Scene => ({
  center: boss,
  others: [api, web, infra],
  ownId: 'boss',
  dots: [],
  motion: 'pulse',
  width: 360,
  now: NOW,
  ...over,
})

const sourceOf = (over: Partial<Scene> = {}) => drawDiagram(scene(over)).source
/** The drawing without its style sheet, which names every class. */
const markupOf = (over: Partial<Scene> = {}) => sourceOf(over).replace(/<style>.*?<\/style>/s, '')
/** The text lines of the drawing, as a person reads them. */
const textsOf = (markup: string) => [...markup.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(one => one[1])
const count = (text: string, part: string) => text.split(part).length - 1
const idsOf = (length: number) => Array.from({ length }, (_, index) => `s${String(index).padStart(2, '0')}`)

/** Throws where a tag is not closed in order, or a raw `<` or `&` is in a text. */
function expectBalanced(source: string) {
  const open: string[] = []
  const rest = source.replace(/<(\/?)([a-zA-Z]+)((?:\s[\w:-]+="[^"<]*")*)\s*(\/?)>/g, (_, end, name, _attrs, alone) => {
    if (end) expect(open.pop()).toBe(name)
    else if (!alone) open.push(name)
    return ''
  })
  expect(open).toEqual([])
  expect(rest).not.toContain('<')
  expect(source.replace(/&(amp|lt|gt|quot|#39);/g, '')).not.toContain('&')
}

const gap = (circle: Placed, box: Placed['label']) => {
  const x = Math.max(box.x, Math.min(circle.x, box.x + box.width))
  const y = Math.max(box.y, Math.min(circle.y, box.y + box.height))
  return Math.hypot(circle.x - x, circle.y - y) - circle.r
}

test('1 to 12 sessions fit at 320 and 420 wide without touching', () => {
  for (const width of [320, 420]) {
    for (let length = 0; length <= 12; length += 1) {
      const layout = place(idsOf(length), width)
      const all = [layout.center, ...layout.nodes]
      expect(layout.width).toBe(width)
      expect(layout.nodes.map(node => node.id)).toEqual(idsOf(length))
      for (const [index, one] of all.entries()) {
        expect(one.x - one.r).toBeGreaterThanOrEqual(0)
        expect(one.x + one.r).toBeLessThanOrEqual(width)
        expect(one.y - one.r).toBeGreaterThanOrEqual(0)
        expect(one.y + one.r).toBeLessThanOrEqual(layout.height)
        expect(one.label.x).toBeGreaterThanOrEqual(0)
        expect(one.label.x + one.label.width).toBeLessThanOrEqual(width)
        expect(one.label.y).toBeGreaterThanOrEqual(0)
        expect(one.label.y + one.label.height).toBeLessThanOrEqual(layout.height)
        expect(one.label.width).toBeGreaterThanOrEqual(96)
        if (one !== layout.center) expect(one.r).toBeLessThan(layout.center.r)
        expect(gap(one, one.label)).toBeGreaterThanOrEqual(0)
        for (const other of all.slice(index + 1)) {
          expect(Math.hypot(one.x - other.x, one.y - other.y)).toBeGreaterThan(one.r + other.r)
          expect(gap(one, other.label)).toBeGreaterThan(0)
          expect(gap(other, one.label)).toBeGreaterThan(0)
          const [a, b] = [one.label, other.label]
          const isApart =
            a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y
          expect(isApart).toBe(true)
        }
      }
    }
  }
})

test('the same sessions in another order keep their places', () => {
  expect(place(['c', 'a', 'b'], 360)).toEqual(place(['a', 'b', 'c'], 360))
})

test('each session keeps its place over a /clear, which changes its id', () => {
  const others = [api, web, infra]
  /** Where each app session's node is. */
  const spots = (now: LiveStatus[]) =>
    new Map(drawDiagram(scene({ others: now })).layout.nodes.map(({ id, x, y }) => [now.find(one => one.id === id)?.appId, [x, y]]))
  const before = spots(others)
  expect(before.size).toBe(3)
  for (const cleared of others) {
    for (const id of ['0-first', 'zz-last']) {
      expect(spots(others.map(one => (one === cleared ? { ...one, id } : one)))).toEqual(before)
    }
  }
})

test('without an app id a session is placed by its id', () => {
  const others = ['c', 'a', 'b'].map(id => status(id, { appId: '' }))
  expect(drawDiagram(scene({ others })).layout.nodes.map(node => node.id)).toEqual(['a', 'b', 'c'])
})

test('up to 8 sessions share one height, and it grows from 9 on', () => {
  const reach = (length: number) => {
    const layout = place(idsOf(length), 360)
    return layout.center.y - Math.min(...layout.nodes.map(node => node.y))
  }
  expect(reach(7)).toBe(reach(1))
  expect(reach(9)).toBeGreaterThan(reach(7))
  expect(reach(11)).toBeGreaterThan(reach(9))
})

test('the source and the layout have one size', () => {
  const { source, layout } = drawDiagram(scene())
  const { width, height } = layout
  expect(source).toContain(`viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"`)
  expect(layout.center.id).toBe('boss')
  expect(layout.nodes.map(node => node.id)).toEqual(['api', 'infra', 'web'])
})

test('a bigger drawing keeps its layout and its corner to corner size', () => {
  const plain = drawDiagram(scene())
  const { source, layout } = drawDiagram({ ...scene(), zoom: 1.5 })
  const { width, height } = layout
  expect(layout).toEqual(plain.layout)
  expect(source).toContain(
    `viewBox="0 0 ${width} ${height}" width="${Math.round(width * 1.5)}" height="${Math.round(height * 1.5)}"`,
  )
})

test('the drawing fills the pane it is in, as far as its height lets it', () => {
  // The pane of the first real try: it used 420 of its 546 pixels.
  const real = sizeIn({ count: 6, columns: 78, rows: 46 })
  expect(real.zoom).toBeGreaterThan(1.4)
  expect(real.width * real.zoom).toBeGreaterThan(540)

  for (const count of [0, 1, 6, 8, 9, 12])
    for (const columns of [20, 46, 60, 78, 100, 200])
      for (const rows of [10, 30, 46, 80]) {
        const { width, zoom } = sizeIn({ count, columns, rows })
        expect(Number.isInteger(width)).toBe(true)
        expect(width).toBeGreaterThanOrEqual(320)
        expect(zoom).toBeGreaterThan(0)
        expect(zoom).toBeLessThanOrEqual(2)
        // Never wider than the pane: the app would make it narrower and leave the buttons where they are.
        expect(width * zoom).toBeLessThanOrEqual(columns * 7 + 0.01)
      }
})

test('a low pane scrolls before its texts get small, and a narrow one goes first', () => {
  expect(sizeIn({ count: 12, columns: 78, rows: 20 }).zoom).toBe(1.25)
  expect(sizeIn({ count: 6, columns: 78, rows: 30 }).zoom).toBeLessThan(sizeIn({ count: 6, columns: 78, rows: 46 }).zoom)
  expect(sizeIn({ count: 6, columns: 40, rows: 80 })).toEqual({ width: 320, zoom: 0.875 })
})

test('each state has its class and its words', () => {
  const markup = markupOf()
  expect(count(markup, 'class="node master"')).toBe(1)
  expect(count(markup, 'class="node working"')).toBe(1)
  expect(count(markup, 'class="node waiting"')).toBe(1)
  expect(count(markup, 'class="node idle"')).toBe(1)
  for (const text of ['Master', 'platform', 'Working', 'Needs your OK', 'Idle']) {
    expect(textsOf(markup)).toContain(text)
  }
  // The middle is the master's colour whatever it is doing.
  expect(markupOf({ center: { ...boss, state: 'waiting', why: 'error' } })).toContain('class="node master"')
})

test('steps done show only with a task list', () => {
  expect(textsOf(markupOf()).some(text => /\d\/\d/.test(text ?? ''))).toBe(false)
  expect(textsOf(markupOf({ others: [{ ...api, steps: steps(3, 6) }] }))).toContain('3/6')
  expect(textsOf(markupOf({ center: { ...boss, steps: steps(2, 4) } }))).toContain('2/4')
  // The app checks the running step off once the turn is over, not before.
  const last: PlanStep[] = [{ content: 'a', status: 'in_progress' }]
  expect(textsOf(markupOf({ others: [{ ...api, steps: last }] }))).toContain('0/1')
  expect(textsOf(markupOf({ others: [{ ...infra, steps: last }] }))).toContain('1/1')
})

test('without a master the middle is an empty outline and no line leads to it', () => {
  const drawn = drawDiagram(scene({ center: null, ownId: 'api' }))
  const markup = markupOf({ center: null, ownId: 'api' })
  expect(textsOf(markup)).toContain('No master')
  expect(markup).toContain('class="node none"')
  expect(markup).not.toContain('class="node master"')
  expect(markup).not.toContain('<line')
  expect(drawn.layout.center.id).toBe('')
  expect(drawn.alt).toContain('No master')
})

test('this session is marked once, and a master around the middle says so', () => {
  expect(count(markupOf(), 'this session')).toBe(1)
  expect(count(markupOf({ ownId: 'api' }), 'this session')).toBe(1)
  expect(count(markupOf({ ownId: 'gone' }), 'this session')).toBe(0)
  const outer = markupOf({ others: [{ ...web, role: 'master' }] })
  expect(count(outer, '>Master<')).toBe(2)
  expect(outer).toContain('class="node waiting"')
})

test('only working sessions around the middle pulse, and only when asked to', () => {
  expect(count(markupOf(), 'class="pulse"')).toBe(1)
  expect(markupOf({ others: [web, infra] })).not.toContain('class="pulse"')
  expect(markupOf({ motion: 'still' })).not.toContain('class="pulse"')
  expect(markupOf({ motion: 'reduced' })).not.toContain('class="pulse"')
  expect(sourceOf()).toContain('steps(10)')
})

test('a redraw carries animations on from the clock', () => {
  const dots = [{ from: 'boss', to: 'api', count: 1, at: NOW - 250 }]
  const markup = markupOf({ dots })
  expect(markup).toContain(`class="pulse" style="animation-delay:-${NOW % 1500}ms"`)
  expect(/class="dot" style="[^"]*animation-delay:-250ms/.test(markup)).toBe(true)
  // One that starts a moment after the redraw's clock was read sets off now.
  // One that has yet to set off waits.
  expect(markupOf({ dots: [{ ...dots[0]!, at: NOW + 40 }] })).toContain('animation-delay:40ms')
})

test('a dot runs from the sender to the receiver, with a count above one', () => {
  const dots = [{ from: 'boss', to: 'api', count: 4, at: NOW }]
  const { layout } = drawDiagram(scene({ dots }))
  const markup = markupOf({ dots, motion: 'still' })
  const [, x1, y1, x2, y2] =
    /--from:translate\(([\d.]+)px,([\d.]+)px\);--to:translate\(([\d.]+)px,([\d.]+)px\)/.exec(markup)!.map(Number)
  const node = layout.nodes[0]!
  expect(Math.abs(Math.hypot(x1! - layout.center.x, y1! - layout.center.y) - layout.center.r)).toBeLessThan(0.1)
  expect(Math.abs(Math.hypot(x2! - node.x, y2! - node.y) - node.r)).toBeLessThan(0.1)
  expect(textsOf(markup)).toContain('4')
  expect(textsOf(markupOf({ dots: [{ ...dots[0]!, count: 1 }] }))).not.toContain('1')
  expect(markup).not.toContain('class="link side')
})

test('a message between two sub-sessions adds a dashed line', () => {
  const markup = markupOf({ dots: [{ from: 'api', to: 'web', count: 1, at: NOW }] })
  expect(count(markup, 'class="link side busy"')).toBe(1)
  expect(count(markup, 'class="dot"')).toBe(1)
  expect(count(markup, '<line')).toBe(4)
})

test('a dot that is over, or whose session is not shown, is not drawn', () => {
  const still = markupOf()
  const over = { count: 1, at: NOW - 1000 }
  for (const dot of [
    { from: 'boss', to: 'api', ...over },
    { from: 'api', to: 'web', ...over },
    { from: 'boss', to: 'gone', count: 1, at: NOW },
    { from: 'api', to: 'api', count: 1, at: NOW },
  ]) {
    expect(markupOf({ dots: [dot] })).toBe(still)
  }
})

test('less motion lights the line and moves nothing', () => {
  const dots = [
    { from: 'api', to: 'boss', count: 1, at: NOW },
    { from: 'api', to: 'web', count: 2, at: NOW },
  ]
  const markup = markupOf({ dots, motion: 'reduced' })
  expect(markup).not.toContain('class="dot"')
  expect(count(markup, 'class="link busy"')).toBe(1)
  expect(count(markup, 'class="link side busy"')).toBe(1)
  const calm = '.pulse,.dot{display:none}.busy{animation-name:lit}'
  expect(sourceOf({ motion: 'reduced' })).toContain(`\n${calm}</style>`)
  // The system's setting wins inside the drawing too, whatever `motion` says.
  expect(sourceOf({ motion: 'pulse' })).toContain(`@media (prefers-reduced-motion:reduce){${calm}`)
})

test('any name draws as itself, shortened, in sound markup', () => {
  const names = ['a<b>&"c"', '🚀 rocket', 'n'.repeat(80), "it's\u0000 \ud800odd\ufffe\nname", '']
  const others = Array.from({ length: 12 }, (_, index) =>
    status(`s${index}`, { title: names[index % names.length]!, state: 'working', steps: steps(1, 3) }),
  )
  const dots = others.map(one => ({ from: one.id, to: 's0', count: 12, at: NOW }))
  const { source, alt } = drawDiagram(scene({ others, dots, center: { ...boss, title: names[0]! } }))
  expectBalanced(source)
  expect(source).not.toContain('<b>')
  expect(source.length).toBeLessThan(131_072)
  const texts = textsOf(source)
  expect(texts).toContain('a&lt;b&gt;&amp;&quot;c&quot;')
  expect(texts).toContain('🚀 rocket')
  expect(texts).toContain('it&#39;s odd name')
  expect(texts).toContain('Untitled')
  expect(texts.some(text => /^n{6,}…$/.test(text ?? ''))).toBe(true)
  expect(alt).toContain('a<b>&"c"')
  expect(alt.isWellFormed()).toBe(true)
  expect(source.isWellFormed()).toBe(true)
})

test('two sessions with one name are two nodes', () => {
  const others = [status('id-1', { title: 'api' }), status('id-2', { title: 'api' })]
  const { source, layout } = drawDiagram(scene({ others }))
  expect(textsOf(source).filter(text => text === 'api').length).toBe(2)
  expect(layout.nodes.map(node => node.id)).toEqual(['id-1', 'id-2'])
})

test('the description says each session and its state', () => {
  const { alt } = drawDiagram(scene({ others: [{ ...api, steps: steps(3, 6) }, { ...web, role: 'master' }] }))
  expect(alt).toBe(
    'Session group. Master platform, this session: Working. api: Working, 3 of 6 steps done. Master web: Needs your OK.',
  )
})

test('names are cut by whole characters', () => {
  expect(shorten('billing-api', 11)).toBe('billing-api')
  expect(shorten('billing-api', 8)).toBe('billing…')
  expect(shorten('web app two', 5)).toBe('web…')
  expect(shorten('👩‍👩‍👧👩‍👩‍👧👩‍👩‍👧', 2)).toBe('👩‍👩‍👧…')
  expect(shorten('e\u0301e\u0301e\u0301', 2)).toBe('e\u0301…')
  expect(shorten('abc', 1)).toBe('…')
})
