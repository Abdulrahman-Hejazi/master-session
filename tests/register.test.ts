import { expect, test } from 'claude-code/testing'

type On = Parameters<Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>>[1]

const ID = 'abcdefgh-1'
const TAB = String.fromCharCode(9)
const NL = String.fromCharCode(10)
const line = (id: string, day: string) => id + TAB + day + NL

/** Mocks the session and a registry file; returns what the plugin wrote to it. */
function setup(on: On, registry: string, failWrite = false) {
  const writes: string[] = []
  on('session.id', () => ({ value: ID }))
  on('session.cwd', () => ({ value: 'D:/code/master' }))
  on('clock.now', () => ({ value: Date.parse('2026-12-05T12:00:00Z') }))
  on('env.get', () => ({ value: undefined }))
  on('fs.read', (_, e, next) => (e.path.endsWith('master-sessions.txt') ? { value: registry } : next(e)))
  on('fs.write', (_, e, next) => {
    if (!e.path.endsWith('master-sessions.txt')) return next(e)
    if (failWrite) throw new Error('read-only')
    writes.push(e.text)
    return { value: undefined }
  })

  return writes
}

test('the register echo records this session as the master', async ($, on) => {
  const writes = setup(on, '')
  await $.tool.call({ tool: 'Bash', command: 'echo master-session-register' } as Parameters<typeof $.tool.call>[0]).catch(
    () => undefined,
  )

  expect(writes).toEqual([line(ID, '2026-12-05')])
})

test("the user's off command takes the session off the registry", async ($, on) => {
  const writes = setup(on, line(ID, '2026-12-05') + line('other-session-1', '2026-12-04'))
  const ran = await $.command.run({ command: 'master-session:master-session', args: 'off' } as Parameters<
    typeof $.command.run
  >[0])

  expect(writes).toEqual([line('other-session-1', '2026-12-04')])
  expect(ran.text).toBe('This session is no longer the master: the master-session guard is off here.')
})

test('off says so when the registry cannot be written', async ($, on) => {
  setup(on, line(ID, '2026-12-05'), true)
  const ran = await $.command.run({ command: 'master-session:master-session', args: 'off' } as Parameters<
    typeof $.command.run
  >[0])

  expect(ran.text).toBe('Could not update ~/.claude/master-sessions.txt, so this session is still the master.')
})

test("a master in use has its date renewed, and is reminded of the skill", async ($, on) => {
  const writes = setup(on, line(ID, '2026-11-20'))
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'base', scope: 'shared' }] }))
  const composed = await $.prompt.compose({
    model: 'claude-opus-5-5',
    promptModel: 'claude-opus-5-5',
    surfaces: ['desktop'],
    tools: [],
    outputStyle: null,
    traits: [],
  })

  expect(writes).toEqual([line(ID, '2026-12-05')])
  expect(composed.sections.some(section => section.id === 'master-session:master')).toBe(true)
})
