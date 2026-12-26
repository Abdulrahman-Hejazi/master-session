import type { RenderSurface } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { liveFileName } from '../hooks/publish'
import type { LiveStatus } from '../types'
import { APP, BRIEF, GROUP, LIVE, PROJECT, RECORDS, REGISTRY, SUB, T0, ends, prompt, record, row, starts, status, world, type Engine, type On } from './world'

const PANE = 'sub-sessions'
const PROJECTS = 'list C:/cfg/projects'
const MINE = BRIEF.replaceAll(GROUP, APP)

const start = ($: Engine) => $.session.start({ cwd: 'D:/code/shop', surface: 'desktop', isInteractive: true })
const subs = ($: Engine, args = '') => $.command.run({ command: 'subs', args } as Parameters<typeof $.command.run>[0])
const setMaster = ($: Engine, args: '' | 'off') =>
  $.command.run({ command: 'master-session:master-session', args } as Parameters<typeof $.command.run>[0])
const mount = ($: Engine, surface: 'desktop' | 'terminal') =>
  $.ui.mount({
    plugin: 'master-session',
    component: 'Pane',
    requestId: PANE,
    surface,
    props: {
      title: 'Sub-sessions',
      isFocused: false,
      bodyColumns: 60,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 40 },
      view: {},
    },
  })

type At = ReturnType<typeof world>
const surfacesAre = (on: On, ...surfaces: RenderSurface[]) => on('session.surfaces', () => ({ value: surfaces }))
const publish = (at: At, over: Partial<LiveStatus>) => {
  const one = status({ groups: [APP], startedIn: APP, at: at.clock.now(), ...over })
  at.put(`${LIVE}/${liveFileName(one)}`, JSON.stringify(one))
}
const masterWorld = (on: On, options: { pane?: boolean } = {}) =>
  world(on, {
    ...options,
    files: {
      [`${PROJECT}/conversation-1.jsonl`]: prompt('Coordinate'),
      [`${RECORDS}/${APP}.json`]: record(['conversation-1'], 'platform'),
      [REGISTRY]: 'conversation-1\t2026-12-05\n',
    },
  })
/** What the session does in `ms`: calls to the disk, and looks at the panes. */
async function doneIn(at: At, ms: number) {
  at.fsCalls.length = 0
  at.paneChecks = 0
  await at.clock.advance(ms)
  return { fsCalls: [...at.fsCalls], looks: at.paneChecks }
}
const nothing = { fsCalls: [], looks: 0 }

for (const surface of ['desktop', 'terminal'] as const) {
  test(`/subs off closes the pane at once and leaves nothing running, on ${surface}`, async ($, on) => {
    surfacesAre(on, surface)
    const at = masterWorld(on)
    await start($)
    await at.clock.advance(2_000)
    expect(at.panes).toHaveLength(1)

    await subs($, 'off')
    expect(at.panes).toEqual([])
    const written = at.writes.length
    expect(await doneIn(at, 10 * 60_000)).toEqual(nothing)
    // What would be news with the pane on.
    await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
    await at.clock.advance(5_000)
    expect(at.writes).toHaveLength(written)
  })

  test(`with the pane turned off elsewhere it closes at the next check, on ${surface}`, async ($, on) => {
    surfacesAre(on, surface)
    const at = masterWorld(on)
    await start($)
    await at.clock.advance(2_000)
    at.store.pane = false
    // The setting is read again after 5 s.
    await at.clock.advance(5_500)
    expect(at.panes).toEqual([])
    expect(await doneIn(at, 10 * 60_000)).toEqual(nothing)
  })

  test(`a pane behind another tab closes when it is shown again, with nothing read, on ${surface}`, async ($, on) => {
    surfacesAre(on, surface)
    const at = masterWorld(on)
    await start($)
    await at.clock.advance(2_000)
    at.panes = at.panes.map(pane => ({ ...pane, isShown: false }))
    at.store.pane = false
    expect((await doneIn(at, 60_000)).fsCalls).toEqual([])
    at.panes = at.panes.map(pane => ({ ...pane, isShown: true }))
    expect((await doneIn(at, 500)).fsCalls).toEqual([])
    expect(at.panes).toEqual([])
    expect(await doneIn(at, 60_000)).toEqual(nothing)
  })
}

test('/subs on opens the pane and publishes at once, though nothing changed meanwhile', async ($, on) => {
  surfacesAre(on, 'desktop')
  const at = masterWorld(on)
  await start($)
  await at.clock.advance(2_000)
  await subs($, 'off')
  await at.clock.advance(60_000)
  const written = at.writes.length
  await subs($, 'on')
  await at.clock.settle()
  expect(at.panes).toHaveLength(1)
  expect(at.writes).toHaveLength(written + 1)
  expect(at.last().at).toBe(at.clock.now())
  await at.clock.advance(500)
  const ui = await mount($, 'desktop')
  expect(await ui.find({ type: 'Svg' })).toBeDefined()
  await ui.unmount()
})

test('turning the pane on when it is on keeps what the others published', async ($, on) => {
  const at = masterWorld(on)
  publish(at, { id: 'web', title: 'web-app', state: 'waiting', why: 'approval' })
  await start($)
  await at.clock.advance(60_000)
  await subs($, 'on')
  expect((await subs($)).text).toContain('! web-app: needs your OK')
})

test('after off and on, a session that did not write since is told from its transcript', async ($, on) => {
  const at = masterWorld(on)
  at.put(`${PROJECT}/web.jsonl`, `${MINE}${row({ type: 'custom-title', customTitle: 'web-app' })}${ends}`)
  at.put(`${PROJECT}/conversation-1.jsonl`, prompt(`Shared notes: side-session-notes/${APP}`))
  publish(at, { id: 'web', title: 'web-app', state: 'waiting', why: 'approval' })
  await start($)
  await at.clock.advance(2_000)
  expect((await subs($)).text).toContain('needs your OK')
  await subs($, 'off')
  await at.clock.advance(60_000)
  await subs($, 'on')
  expect((await subs($)).text).toBe('1 session: 1 idle\n\nIdle: web-app')
  await at.clock.advance(1_000)
  publish(at, { id: 'web', title: 'web-app', state: 'waiting', why: 'approval' })
  expect((await subs($)).text).toContain('! web-app: needs your OK')
})

test('a session that starts while the pane is off opens none and lists nothing, but knows its role', async ($, on) => {
  const at = world(on, { pane: false, files: SUB })
  on('prompt.compose', () => ({ sections: [] }))
  await start($)
  await $.turn.start({ text: 'Go on', turnId: 't1' })
  await at.clock.advance(5_000)
  // The role check, and no list.
  const looks = at.fsCalls.filter(one => one === PROJECTS).length
  expect(at.opens).toBe(0)
  const { sections } = await $.prompt.compose({
    model: 'claude-opus-5-5',
    promptModel: 'claude-opus-5-5',
    surfaces: ['desktop'],
    tools: [],
    outputStyle: null,
    traits: [],
  })
  expect(sections.map(section => section.id)).toEqual(['master-session:sub-session'])
  expect(at.writes).toEqual([])
  // One at the start, one for the first prompt.
  expect(looks).toBe(2)
  expect((await doneIn(at, 10 * 60_000)).looks).toBe(0)
})

test('registering a master while the pane is off guards it and opens no pane', async ($, on) => {
  on('command.run', () => ({ text: '' }))
  const at = world(on, { pane: false, files: { [`${PROJECT}/conversation-1.jsonl`]: prompt('Coordinate') } })
  await start($)
  await at.clock.advance(1_000)
  await setMaster($, '')
  await at.clock.advance(1_000)
  expect(at.opens).toBe(0)
  const ran = await $.tool.call({ tool: 'Edit', file_path: 'D:/code/shop/a.ts', old_string: 'a', new_string: 'b' } as Parameters<
    typeof $.tool.call
  >[0])
  expect(ran.deny).toBeDefined()
})

test('a pane turned off while the list that opens it is being read does not open', async ($, on) => {
  const at = world(on, { files: SUB })
  at.listTakesMs = 1_000
  await start($)
  while (at.fsCalls.filter(one => one === PROJECTS).length < 2) await at.clock.advance(100)
  at.listTakesMs = 0
  await subs($, 'off')
  await at.clock.advance(30_000)
  expect(at.opens).toBe(0)
})

test('a pane that /subs was to open does not open when it is turned off meanwhile', async ($, on) => {
  const at = masterWorld(on)
  await start($)
  await at.clock.advance(1_000)
  at.panes = []
  await at.clock.advance(1_000)
  at.listTakesMs = 1_000
  const asked = subs($)
  await at.clock.advance(100)
  at.listTakesMs = 0
  await subs($, 'off')
  await at.clock.advance(30_000)
  await asked
  expect(at.opens).toBe(1)
})
