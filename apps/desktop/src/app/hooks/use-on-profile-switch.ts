import { useStore } from '@nanostores/react'
import { useEffect, useRef } from 'react'

import { $scopeAgent } from '@/store/scope'

/** Run `onSwitch` when the active gateway profile changes — never on first
 *  mount. For dropping per-profile view state (probes, cached usage, drafts)
 *  when the backend the app talks to swaps underneath a still-mounted view. */
export function useOnProfileSwitch(onSwitch: () => void): void {
  const profile = useStore($scopeAgent)
  const prevProfileRef = useRef(profile)

  useEffect(() => {
    // Compare against the previous profile value instead of a `first` boolean:
    // React StrictMode re-runs mount effects without resetting refs, which made
    // the boolean guard treat the second mount as a real profile switch and
    // wipe seeded state (leaving ConfigSettings stuck on LoadingState forever).
    if (Object.is(prevProfileRef.current, profile)) {
      return
    }

    prevProfileRef.current = profile
    onSwitch()
    // Fire on profile change only; onSwitch identity is intentionally ignored.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile])
}
