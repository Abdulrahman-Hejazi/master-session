// What the engine does with `$.state` as a conversation ends: it empties it.
// The test kit's own keeps every value, so this stands between.
import type { On } from './world'

/**
 * Every value of `$.state` reads as never written once `empty` was called, until it is written again.
 * Only its version goes on from where it stood: a write names the version it read, and a hook can't change that.
 */
export function forgetfulState(on: On) {
  let ends = 0
  const writtenIn = new Map<string, number>()
  const keyOf = (e: { plugin: string; key: string; id?: string }) => `${e.plugin}/${e.key}/${e.id ?? ''}`
  on('state.get', async (_, e, next) => {
    const got = (await next(e)) as { value: { version: number } }
    if ((writtenIn.get(keyOf(e)) ?? 0) >= ends) return got as never
    return { value: { value: undefined, version: got.value.version } } as never
  })
  on('state.set', async (_, e, next) => {
    const now = ends
    const set = (await next(e)) as { value: { isSet: boolean } }
    if (set.value.isSet) writtenIn.set(keyOf(e), now)
    return set as never
  })

  return { empty: () => void (ends += 1) }
}
