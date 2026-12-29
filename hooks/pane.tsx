// The pane. In the desktop app a group shows as a diagram, and a node pressed
// there opens that session's details; a session in master agent shows its agents
// in the same way. Everywhere else, and in any other session outside a group, it
// is a list.
import { atom, read, update } from 'claude-code'
import type { Elements, EngineInterface, On } from 'claude-code'

import type { Group, LiveState, LiveStatus, Me, WorkView } from '../types'
import { MODE_NAMES, keyOf } from './crew-view'
import { GLIDE_MS, drawDiagram, sizeIn, type Placed, type Scene } from './diagram'
import { LOAD_MS, framesAt, type Drawing, type Frames } from './frames'
import { isAppId, stateText } from './live'
import {
  STATE_COLOR,
  STEP_MARK,
  agentText,
  byAttention,
  contextText,
  earlierText,
  fitPath,
  overview,
  queuedLabel,
  stateLabel,
  stateOf,
} from './look'
import { firstLine, foldersOf, progressOf, stepsOf } from './parse'
import { saveSetting, type Settings } from './settings'
import { DOT_MS, DOT_WAIT_MS, PANE, watchGroup } from './watch'

// Change a tag when that value's fields change: it declines what an
// earlier version stored, which outlives a reload. register.tsx writes the
// first three and declares them too, with the same tags.
const sessions = atom({ plugin: 'master-session', key: 'sessions' } as const, [], {
  shape: 'sessions-4',
})
const agents = atom({ plugin: 'master-session', key: 'agents' } as const, [], {
  shape: 'agents-4',
})
const me = atom({ plugin: 'master-session', key: 'me' } as const, { role: 'none', groups: [] }, {
  shape: 'me-1',
})
const group = atom({ plugin: 'master-session', key: 'group' } as const, null, { shape: 'group-1' })
const opened = atom({ plugin: 'master-session', key: 'opened' } as const, null, { shape: 'opened-1' })
const refused = atom({ plugin: 'master-session', key: 'refused' } as const, null, { shape: 'refused-1' })
const motion = atom({ plugin: 'master-session', key: 'motion' } as const, { isOn: true, isReduced: false }, {
  shape: 'motion-1',
})

/** Counts the swaps: a drawing that has loaded takes the other's place by a redraw. */
const swaps = atom({ plugin: 'master-session', key: 'swaps' } as const, 0, { shape: 'swaps-1' })

const OPEN_TOOL = 'mcp__ccd_window__open_session_in'
/** The app may ask the person first; silent for longer, it is taken not to answer. */
const ANSWER_MS = 30_000
/** The app draws a dot a little after it set off. */
const DOT_MARGIN_MS = 250

/** From here on the context bar warns, in percent. */
const NEARLY_FULL = 80

/** The Client that tells whether the system asks for less motion. */
const LESS_MOTION = 'less-motion'

// ---------- following the group ----------

let diagram: { stop: () => void } | undefined

const hasDiagram = ({ role, isCrew }: Me) => role !== 'none' || isCrew === true

/** Which of the two views the attached surfaces draw; null while the session is off screen, or that is not known. */
export async function drawnViews($: EngineInterface): Promise<{ isDiagram: boolean; isList: boolean } | null> {
  const surfaces: readonly string[] = await $.session.surfaces().catch(() => [])
  if (surfaces.length === 0) return null
  const isDiagram = surfaces.includes('desktop') && hasDiagram(await read($, me))

  return { isDiagram, isList: !isDiagram || surfaces.some(one => one !== 'desktop') }
}

export const isDiagramFollowed = () => diagram !== undefined

/** Follows the group for the diagram and the details, once, until the pane is closed or `leaveDiagram`. */
export function followDiagram($: EngineInterface, whenOpen: (isShown: boolean) => Promise<void>) {
  diagram ??= watchGroup(
    $,
    (now, settings) => void show($, now, settings).catch(() => undefined),
    () => {
      leaveDiagram($)
      forgetDetails($)
    },
    async isShown => {
      if (isShown) await endDots($)
      else keepDots()
      await whenOpen(isShown)
    },
  )
}

export function leaveDiagram($: EngineInterface) {
  if (diagram === undefined) return
  diagram.stop()
  diagram = undefined
  dropFrames()
  keepDots()
  dotsEndAt = null
  // What it showed is old by the time the pane opens again.
  void update($, group, () => null).catch(() => undefined)
}

/** A pane that was closed opens on the diagram again. */
export function forgetDetails($: EngineInterface) {
  void update($, opened, () => null).catch(() => undefined)
}

/** When the last dot on show is over, and the timer for that: only while the pane is shown. */
let dotsEndAt: number | null = null
let dotsEnd: { cancel: () => void } | undefined

/**
 * Has the group drawn once more without its dots when the last of them is over.
 * A dot left in the drawing would run again each time the pane is shown.
 */
async function endDots($: EngineInterface) {
  const now = await $.clock.now()
  if (dotsEndAt === null || dotsEnd !== undefined) return
  dotsEnd = $.clock.after(Math.max(0, dotsEndAt - now), () => {
    dotsEnd = undefined
    dotsEndAt = null
    void update($, group, was => was && { ...was, dots: [] }).catch(() => undefined)
  })
}

/** Leaves the dots as they are until the pane is shown again. */
function keepDots() {
  dotsEnd?.cancel()
  dotsEnd = undefined
}

/** Details stay open by keyOf(): a /clear changes a session's id, and names repeat. */
const sessionAt = ({ center, others }: Group, key: string | null): LiveStatus | undefined =>
  key === null ? undefined : [center, ...others].find(one => one?.appId === key || one?.id === key) ?? undefined

async function show($: EngineInterface, now: Group, settings: Settings) {
  if ((await read($, motion)).isOn !== settings.motion) {
    await update($, motion, was => ({ ...was, isOn: settings.motion }))
  }
  if (diagram === undefined) return
  keepDots()
  dotsEndAt = now.dots.length > 0 ? Math.max(...now.dots.map(dot => dot.at)) + DOT_MS + DOT_MARGIN_MS : null
  await update($, group, () => now)
  await endDots($)
  // One that is gone does not open again by itself; one whose app id is known by now goes by that.
  const follow = (key: string | null) => {
    const status = sessionAt(now, key)
    return status ? keyOf(status) : null
  }
  const key = await read($, opened)
  if (follow(key) !== key) await update($, opened, follow)
}

// ---------- what the buttons do ----------

async function showDetails($: EngineInterface, key: string | null) {
  await update($, refused, () => null)
  await update($, opened, () => key)
}

async function switchMotion($: EngineInterface, isOn: boolean) {
  await update($, motion, was => ({ ...was, isOn }))
  try {
    await saveSetting($, 'motion', isOn)
  } catch {
    await update($, motion, was => ({ ...was, isOn: !isOn }))
    $.ui.toast('The Motion setting could not be saved. Try again.')
  }
}

/** Whether this session started the other: its brief says so, or where that is not known, a start_session call's title. */
function isStartedHere({ ownId, center, others }: Group, status: LiveStatus): boolean {
  const own = [center, ...others].find(one => one?.id === ownId)
  if (!own) return false
  if (status.startedIn !== undefined) return own.appId !== '' && status.startedIn === own.appId

  return own.startedTitles.includes(status.title)
}

/** Has the app show the session. A missing tool, a refusal, an error and no answer all leave the same line. */
async function openSession($: EngineInterface, status: LiveStatus, target: 'focus' | 'split') {
  const key = keyOf(status)
  const setRefused = (isRefused: boolean) =>
    update($, refused, was => (isRefused ? key : was === key ? null : was)).catch(() => undefined)
  await setRefused(false)
  const limit = $.clock.after(ANSWER_MS, () => void setRefused(true))
  const isShown = await $.tool.call({ tool: OPEN_TOOL, session_id: status.appId, target }).then(
    got => got.deny === undefined && got.isError !== true,
    () => false,
  )
  limit.cancel()
  await setRefused(!isShown)
}

// ---------- the diagram ----------

type Table = Elements['desktop']

/** The drawings in each size of the pane: two windows can show it at once. */
const framesIn = new Map<string, Frames>()
/** Sizes kept: dragging the pane's edge passes through many. */
const MAX_SIZES = 4
let swap: { cancel: () => void } | undefined

function dropFrames() {
  framesIn.clear()
  swap?.cancel()
  swap = undefined
}

/**
 * The drawings to show, and where the nodes are on the one on show. It stays
 * as it is until something in it changes or its last dot is over: a new source
 * starts its animations over.
 */
function drawingsOf($: EngineInterface, scene: Scene): { frames: Frames; layout: Drawing['layout'] } {
  // The layout is always this one: it holds the ids, which a /clear changes while the drawing stays.
  const { source, alt, layout } = drawDiagram({ ...scene, dots: [], now: 0 })
  const still = source + alt
  const running = scene.dots.filter(dot => scene.now - dot.at < GLIDE_MS)
  const dots = running.map(dot => JSON.stringify(dot))
  const isCurrent = (drawing: Drawing) =>
    drawing.still === still &&
    dots.every(dot => drawing.dots.includes(dot)) &&
    (dots.length > 0 || drawing.dots.length === 0)
  const draw = (): Drawing => ({
    source: drawDiagram(scene).source,
    alt,
    layout,
    still,
    dots,
    endsAt: running.length > 0 ? Math.max(...running.map(dot => dot.at)) + GLIDE_MS : null,
  })

  const size = `${scene.width}/${scene.zoom ?? 1}`
  const frames = framesAt(scene.now, framesIn.get(size), isCurrent, draw)
  framesIn.delete(size)
  framesIn.set(size, frames)
  for (const old of [...framesIn.keys()].slice(0, -MAX_SIZES)) framesIn.delete(old)
  if (frames.next !== null) {
    swap ??= $.clock.after(Math.max(0, frames.next.since + LOAD_MS - scene.now), () => {
      swap = undefined
      void update($, swaps, count => count + 1).catch(() => undefined)
    })
  }

  return { frames, layout: isCurrent(frames.shown) ? layout : frames.shown.layout }
}

const COUNTED: LiveState[] = ['working', 'waiting', 'idle']
const countLine = (others: LiveStatus[]) =>
  COUNTED.map(state => `${others.filter(one => one.state === state).length} ${state}`).join(', ')

const headingOf = ({ crew }: Group) => {
  if (crew === undefined) return 'Session group'

  return crew === 'ask' ? 'Master agent' : `Master agent: ${MODE_NAMES[crew]}`
}

const nameOf = (status: LiveStatus) => status.title || 'Untitled'

/** What a node's button holds: a picture of nothing. */
const CLEAR = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>'

const LIVE_COLOR = { working: 'success', waiting: 'warning', idle: 'subtle' } as const

async function groupView($: EngineInterface, table: Table, now: Group, pane: { columns: number; rows: number }) {
  const { Box, Text, Button, Svg, Client } = table
  const { isOn, isReduced } = await read($, motion)
  await read($, swaps)
  const { width, zoom } = sizeIn({ count: now.others.length, ...pane })
  const { frames, layout } = drawingsOf($, {
    center: now.center,
    others: now.others,
    ownId: now.ownId ?? '',
    dots: now.dots.map(dot => ({ ...dot, at: dot.at + DOT_WAIT_MS })),
    motion: isReduced ? 'reduced' : isOn ? 'pulse' : 'still',
    width,
    zoom,
    now: await $.clock.now(),
  })
  const percent = (reach: number, whole: number) => `${Math.min(100, Math.round((reach / whole) * 100))}%`

  // Each Box starts at the drawing's corner and ends at its node, so a nearer
  // one has to lie over a farther one.
  const nodes = [layout.center, ...layout.nodes].sort((a, b) => b.x + b.y - (a.x + a.y))
  const spot = ({ id, x, y, r }: Placed) => {
    const status = sessionAt(now, id)
    if (id === '' || !status) return null

    return (
      <Box
        key={`spot:${id}`}
        position="absolute"
        top={0}
        left={0}
        width={percent(x + r, layout.width)}
        height={percent(y + r, layout.height)}
        flexDirection="row"
        justifyContent="flex-end"
        alignItems="flex-end"
      >
        <Button
          key={`node:${id}`}
          plain
          label={`${nameOf(status)}: ${stateText(status)}`}
          onPress={() => showDetails($, keyOf(status))}
        >
          {/* Nothing to see, in pixels as its circle is: the app counts a Box in cells, and
              draws a transparent Text in plain ink. */}
          <Svg source={CLEAR} alt="" width={Math.round(2 * r * zoom)} height={Math.round(2 * r * zoom)} />
        </Button>
      </Box>
    )
  }

  // Its Svg may not change while it is there, or the app loads it anew. Without a
  // height the app gives it 150 pixels.
  const hold = (drawing: Drawing, height: '100%' | number) => (
    <Box position="absolute" top={0} left={0} width="100%" height={height} overflow="hidden">
      <Svg
        source={drawing.source}
        alt={drawing.alt}
        width={Math.round(drawing.layout.width * zoom)}
        height={Math.round(drawing.layout.height * zoom)}
        isInteractive
      />
    </Box>
  )

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
        <Text bold>{headingOf(now)}</Text>
        <Button
          key="motion"
          label={isReduced ? 'Motion: off (system setting)' : `Motion: ${isOn ? 'on' : 'off'}`}
          onPress={() => (isReduced ? undefined : switchMotion($, !isOn))}
        />
      </Box>
      <Box flexDirection="row" gap={1}>
        <Text dimColor>{countLine(now.others)}</Text>
        <Client key={LESS_MOTION} module="./motion.tsx" width={1} height={1} />
      </Box>
      {/* An empty picture gives it the drawing's size: the drawings lie in it, and the spots
          are measured against it. */}
      <Box mono flexDirection="column" alignSelf="center">
        <Svg source={CLEAR} alt="" width={Math.round(layout.width * zoom)} height={Math.round(layout.height * zoom)} />
        {hold(frames.shown, '100%')}
        {/* The app loads only what is in sight: a sliver of it, where the drawing is empty. */}
        {frames.next && hold(frames.next.drawing, 0.1)}
        {nodes.map(spot)}
      </Box>
      <Text dimColor wrap="wrap">{`Click a ${now.crew ? 'circle' : 'session'} to see its details.`}</Text>
    </Box>
  )
}

// ---------- one session's details ----------

async function detailsView($: EngineInterface, table: Table, now: Group, status: LiveStatus, columns: number) {
  const { Box, Text, Button, Progress } = table
  // The diagram that comes back is a new one: no dot of this one may run again.
  dropFrames()
  const isRefused = sessionAt(now, await read($, refused)) === status
  const isOver = status.state === 'idle'
  const { done, total } = progressOf(status.steps, isOver)
  const folders = foldersOf(status.files, status.cwd)
  const { context } = status

  const head = (title: string, figure = '') => (
    <Box flexDirection="row" justifyContent="space-between" gap={1}>
      <Text bold>{title}</Text>
      {figure !== '' && <Text dimColor wrap="truncate-end">{figure}</Text>}
    </Box>
  )

  return (
    <Box flexDirection="column" gap={1} overflow="hidden">
      <Box flexDirection="row" justifyContent="space-between" gap={1}>
        <Button key="back" label="← Back" onPress={() => showDetails($, null)} />
        {isAppId(status.appId) && status.id !== now.ownId && (
          <Button
            key="open-session"
            label="Open session"
            variant="primary"
            // Not waited for: the app may ask the person first.
            onPress={() => void openSession($, status, isStartedHere(now, status) ? 'focus' : 'split')}
          />
        )}
      </Box>
      {isRefused && (
        <Text wrap="wrap">{`Couldn't open it from here. Pick "${nameOf(status)}" in the sidebar.`}</Text>
      )}
      <Box flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Text bold wrap="wrap" maxLines={2}>{nameOf(status)}</Text>
          <Box flexShrink={0}>
            <Text color={LIVE_COLOR[status.state]}>{stateText(status)}</Text>
          </Box>
        </Box>
        <Text dimColor wrap="wrap" maxLines={2}>{status.cwd}</Text>
      </Box>
      <Box flexDirection="column">
        {head('Tasks', total > 0 ? `${done} of ${total} done` : '')}
        {total === 0 && <Text dimColor>No task list yet</Text>}
        {stepsOf(status.steps, isOver).map((step, index) => (
          <Text
            key={`step-${index}`}
            bold={step.status === 'in_progress'}
            dimColor={step.status !== 'in_progress'}
            wrap="wrap"
            maxLines={3}
          >
            <Text color={step.status === 'completed' ? 'success' : undefined}>{STEP_MARK[step.status]}</Text>
            {` ${firstLine(step.content, 140)}`}
          </Text>
        ))}
        {status.finished.length > 0 && <Text dimColor wrap="wrap">{earlierText(status.finished)}</Text>}
      </Box>
      <Box flexDirection="column">
        {head('Files', folders.length > 0 ? `in ${folders.join(', ')}` : '')}
        {status.files.length === 0 && <Text dimColor>None touched yet</Text>}
        {status.files.map((one, index) => (
          <Text key={`file-${index}`} dimColor wrap="truncate-end">
            {`${one.action} ${fitPath(one.path, columns - one.action.length - 1)}`}
          </Text>
        ))}
      </Box>
      <Box flexDirection="column">
        {head(status.report === undefined ? 'Subagents' : 'Latest handover file')}
        {status.report !== undefined && <Text dimColor wrap="wrap">{status.report}</Text>}
        {status.report === undefined && status.agents.length === 0 && <Text dimColor>None running</Text>}
        {status.agents.map(agent => (
          <Box key={`agent-${agent.id}`} flexDirection="row" justifyContent="space-between" gap={1}>
            <Text wrap="truncate-end">{firstLine(agent.title, 140)}</Text>
            <Box flexShrink={0}>
              <Text dimColor>{agentText(agent)}</Text>
            </Box>
          </Box>
        ))}
      </Box>
      <Box flexDirection="column">
        {context === null && head('Context')}
        {context === null && <Text dimColor>Not measured yet</Text>}
        {context !== null && (
          <Progress
            label="Context"
            value={context.percent}
            max={100}
            valueText={contextText(context)}
            color={context.percent >= NEARLY_FULL ? 'warning' : undefined}
          />
        )}
      </Box>
    </Box>
  )
}

export function hookPane(on: On): void {
  // What the Client in the diagram posts.
  on('ui.message', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const isReduced = e.data
    if (e.element === LESS_MOTION && typeof isReduced === 'boolean' && (await read($, motion)).isReduced !== isReduced) {
      await update($, motion, was => ({ ...was, isReduced }))
    }

    return next(e)
  })

  // The list: something to scan, not a wall of cards. One line on top says how the
  // group is doing; each row leads with its name and state, then its progress,
  // what it is doing now, and where. Colour marks state only.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const own = await read($, me)
    const { role } = own
    if (e.surface === 'desktop' && hasDiagram(own)) {
      const desktop = $.ui.resolve(e)
      const { Text } = desktop
      const now = await read($, group)
      if (now === null || now.me.role === 'none') return <Text dimColor>Reading the group…</Text>
      const status = sessionAt(now, await read($, opened))

      const { bodyColumns: columns, scroll } = e.props

      return status
        ? detailsView($, desktop, now, status, columns)
        : groupView($, desktop, now, { columns, rows: scroll.bodyRows })
    }

    const table = $.ui.resolve(e)
    const { Box, Text } = table
    // Not every host's table carries Progress yet: a text bar stands in.
    const Progress = (table as Partial<typeof table>).Progress
    const sessionList = await read($, sessions)
    const agentList = await read($, agents)
    const barWidth = Math.max(8, Math.min(24, (e.viewport?.columns ?? 40) - 20))

    const bar = (view: WorkView, percent: number) => {
      const steps = view.total > 0 ? `${view.done}/${view.total}` : `${Math.round(percent * 100)}%`
      if (Progress) return <Progress label={`${view.title} progress`} value={percent} valueText={steps} />
      const filled = Math.round(percent * barWidth)

      return (
        <Text>
          <Text color={STATE_COLOR[stateOf(view)] === 'subtle' ? 'subtle' : 'success'}>{'━'.repeat(filled)}</Text>
          <Text dimColor>{`${'─'.repeat(barWidth - filled)} ${steps}`}</Text>
        </Text>
      )
    }

    const row = (view: WorkView) => {
      const state = stateOf(view)
      const isSettled = state === 'done' || state === 'quiet'
      const latest = view.files[0]

      return (
        <Box key={view.id} flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between" gap={1}>
            <Text bold={!isSettled} dimColor={isSettled} wrap="truncate-end">{view.title}</Text>
            <Text>
              {view.queued > 0 && <Text color="warning">{`${queuedLabel(view.queued)} · `}</Text>}
              <Text color={STATE_COLOR[state]}>{stateLabel(view)}</Text>
            </Text>
          </Box>
          <Box flexDirection="column" paddingLeft={2}>
            {view.percent !== null && bar(view, view.percent)}
            {view.steps.map((step, i) => (
              <Text
                key={`step-${i}`}
                bold={step.status === 'in_progress' && !isSettled}
                dimColor={step.status === 'pending' || isSettled}
                wrap="truncate-end"
              >
                <Text color={step.status === 'completed' ? 'success' : undefined}>{STEP_MARK[step.status]}</Text>
                {` ${firstLine(step.content, 140)}`}
              </Text>
            ))}
            {view.steps.length === 0 && view.current !== '' && (
              <Text dimColor={isSettled} wrap="wrap">{firstLine(view.current, 140)}</Text>
            )}
            {view.finished.length > 0 && (
              <Text dimColor wrap="truncate-end">
                {`Done earlier · ${view.finished.length}: ${view.finished.slice(0, 2).map(one => firstLine(one, 60)).join(' · ')}`}
              </Text>
            )}
            {view.percent === null && view.current === '' && <Text dimColor>No task list yet</Text>}
            {view.folders.length > 0 && (
              <Text dimColor wrap="truncate-end">{`in ${view.folders.join(', ')}`}</Text>
            )}
            {!isSettled && latest !== undefined && (
              <Text dimColor wrap="truncate-start">{`${latest.action} ${latest.path}`}</Text>
            )}
          </Box>
        </Box>
      )
    }

    const section = (heading: string, views: WorkView[], empty?: string) => (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Text bold>{heading}</Text>
          {views.length > 1 && <Text dimColor wrap="truncate-start">{overview(views)}</Text>}
        </Box>
        {views.length === 0 && empty !== undefined && <Text dimColor wrap="wrap">{empty}</Text>}
        {byAttention(views).map(row)}
      </Box>
    )

    const masters = sessionList.filter(view => view.role === 'master')
    const rest = role === 'none' ? sessionList : sessionList.filter(view => view.role !== 'master')

    return (
      <Box flexDirection="column" gap={1}>
        {role === 'sub' &&
          section('Master', masters, 'Not found yet. It shows once the master writes to its transcript.')}
        {role === 'master' &&
          section(
            `Sub-sessions · ${rest.length}`,
            rest,
            'None yet. Sessions you start from here show up with their task-list progress.',
          )}
        {role === 'sub' && section(`Other sub-sessions · ${rest.length}`, rest, 'No other sub-sessions in this group.')}
        {role === 'none' &&
          section(
            `Active in the last 30 minutes · ${rest.length}`,
            rest,
            'No other session was active. Register a master with /master-session:master-session to follow a group here.',
          )}
        {agentList.length > 0 && section(`Subagents · ${agentList.length}`, agentList)}
      </Box>
    )
  })
}
