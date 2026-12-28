import type { RenderSurface } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { APP, PROJECT, RECORDS, REGISTRY, prompt, record, world, type Engine, type On } from './world'

const start = ($: Engine) => $.session.start({ cwd: 'D:/code/shop', surface: 'terminal', isInteractive: true })
const subs = async ($: Engine, args = '') =>
  (await $.command.run({ command: 'subs', args } as Parameters<typeof $.command.run>[0])).text
/** A registered master on these surfaces: the terminal is one of them in every session of the CLI. */
const masterOn = (on: On, surfaces: RenderSurface[], pane?: boolean) => {
  on('session.surfaces', () => ({ value: surfaces }))
  return world(on, {
    pane,
    files: {
      [`${PROJECT}/conversation-1.jsonl`]: prompt('Coordinate'),
      [`${RECORDS}/${APP}.json`]: record(['conversation-1'], 'platform'),
      [REGISTRY]: 'conversation-1\t2026-12-05\n',
    },
  })
}

for (const surfaces of [['terminal'], ['terminal', 'desktop']] as RenderSurface[][]) {
  test(`no pane in the CLI, by itself or asked for, on ${surfaces.join(' and ')}`, async ($, on) => {
    const at = masterOn(on, surfaces)
    await start($)
    await at.clock.advance(60_000)
    expect(await subs($)).toBe('No sub-sessions yet.')
    expect(await subs($, 'on')).toBe(
      'The pane is on, but never in a terminal: it opens in the desktop app and VS Code. /subs answers here as text.',
    )
    await at.clock.advance(60_000)
    expect(at.opens).toBe(0)
    expect(at.panes).toEqual([])
    // Nothing looks for a pane that cannot be there.
    at.paneChecks = 0
    await at.clock.advance(60_000)
    expect(at.paneChecks).toBe(0)
  })
}

test('with the pane off, /subs in the CLI does not offer to turn it on', async ($, on) => {
  const at = masterOn(on, ['terminal'])
  await start($)
  await at.clock.advance(1_000)
  expect(await subs($, 'off')).toBe('The pane is off in every session. Turn it back on with /subs on.')
  expect(await subs($)).toBe('No sub-sessions yet.')
})

test('a pane that an older version left open in the CLI closes after the reload', async ($, on) => {
  const at = masterOn(on, ['terminal'])
  at.panes = [{ id: 'sub-sessions', title: 'Sub-sessions', isShown: true, isFocused: false, isPlaced: true }]
  await start($)
  await at.clock.advance(1_000)
  expect(at.panes).toEqual([])
  expect(at.opens).toBe(0)
})
