// Tells the plugin whether the person asked their system for less motion, which
// only a Client can see. It draws nothing and has no timer: it is called again,
// and posts, only when the answer changes.
import type { ClientSurface } from 'claude-code'

export default function Motion(_props: unknown, surface: ClientSurface<boolean>) {
  const { Box } = surface.elements
  if (surface.state !== surface.isMotionReduced) {
    surface.post(surface.isMotionReduced)
    surface.setState(surface.isMotionReduced)
  }

  return <Box />
}
