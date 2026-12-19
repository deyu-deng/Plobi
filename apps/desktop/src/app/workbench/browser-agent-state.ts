import { atom } from 'nanostores'

export interface BrowserAgentState {
  /** True while the Agent is actively operating the browser. */
  active: boolean
  /** Short human-readable description shown in the floating action bubble. */
  actionLabel: string
  /** Normalized horizontal cursor position (0..100%). */
  cursorX: number
  /** Normalized vertical cursor position (0..100%). */
  cursorY: number
  /** Optional URL the Agent is currently visiting. */
  url?: string
}

export const INITIAL_BROWSER_AGENT_STATE: BrowserAgentState = {
  actionLabel: '',
  active: false,
  cursorX: 50,
  cursorY: 42
}

export const $browserAgentState = atom<BrowserAgentState>(INITIAL_BROWSER_AGENT_STATE)

export function setBrowserAgentState(patch: Partial<BrowserAgentState>) {
  $browserAgentState.set({
    ...$browserAgentState.get(),
    ...patch
  })
}

export function stopBrowserAgent() {
  $browserAgentState.set({
    ...INITIAL_BROWSER_AGENT_STATE,
    active: false
  })
}

if (typeof window !== 'undefined') {
  window.addEventListener('plobi:browser-agent-state', event => {
    const detail = (event as CustomEvent<Partial<BrowserAgentState>>).detail

    if (detail && typeof detail === 'object') {
      setBrowserAgentState(detail)
    }
  })
}
