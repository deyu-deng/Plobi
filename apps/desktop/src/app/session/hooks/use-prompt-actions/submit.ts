import { type MutableRefObject, useCallback } from 'react'

import type { SubmitOutcome } from '@/app/chat/composer/types'
import type { Translations } from '@/i18n'
import { type ChatMessage, textPart } from '@/lib/chat-messages'
import { optimisticAttachmentRef } from '@/lib/chat-runtime'
import { setMutableRef } from '@/lib/mutable-ref'
import { isSessionBusy } from '@/lib/session-busy'
import { PROMPT_SUBMIT_REQUEST_TIMEOUT_MS } from '@/plobi'
import { getBusyInputMode } from '@/store/busy-input-mode'
import {
  $composerAttachments,
  clearComposerAttachments,
  type ComposerAttachment,
  terminalContextBlocksFromDraft
} from '@/store/composer'
import { clearNotifications, notify, notifyError } from '@/store/notifications'
import { requestDesktopOnboarding } from '@/store/onboarding'
import { seedPromptQueueFromInfo, setQueueSelfPosition } from '@/store/prompt-queue'
import { quoteTextFor } from '@/store/quote'
import { noteQueueFull, noteQueueHasRoom } from '@/store/server-queue-full'
import { $sessionLeaseHolder, setAwaitingResponse, setBusy, setMessages } from '@/store/session'

import type { ClientSessionState, LeaseConflict } from '../../../types'

import {
  _submitInFlight,
  type GatewayRequest,
  inlineErrorMessage,
  isGatewayTimeoutError,
  isProviderSetupError,
  isSessionBusyError,
  isSessionNotFoundError,
  type SubmitTextOptions,
  withSessionBusyRetry
} from './utils'

/**
 * 当前屏对应哪个 Agent（`#/agent/<name>`）。带着它发这一轮，会话就有了硬身份；
 * 不带时后端仍按目录归属认人（兜底，不是主路）。
 */
function currentAgentName(): string | null {
  const match = /#\/agent\/([^/?#]+)/.exec(window.location.hash)

  return match ? decodeURIComponent(match[1]) : null
}

/** `prompt.submit` 的回执：`lease.held` 为真表示本机不再持有该会话的写租约。 */
interface PromptSubmitAck {
  status?: string
  /** `rejected` 的理由：目前只有底座排队到顶时的 `queue_full`。 */
  reason?: string
  /** 排队上限；`rejected/queue_full` 时一并带回，用来把「满到几条」说清楚。 */
  max?: number
  queue_depth?: number
  /** `queued` 时一并带回的上限，让回执自己就能把队列状态补齐（事件可能晚到）。 */
  queue_max?: number
  /** `queued` 时这条消息在底座队列里的位次（1 = 下一轮就跑），用来显示「你是第 N 条」。 */
  position?: number
  lease?: Partial<LeaseConflict>
}

interface SubmitPromptDeps {
  activeSessionId: string | null
  activeSessionIdRef: MutableRefObject<string | null>
  busyRef: MutableRefObject<boolean>
  copy: Translations['desktop']
  createBackendSessionForSend: (preview?: string | null) => Promise<string | null>
  getRouteToken: () => string
  requestGateway: GatewayRequest
  selectedStoredSessionIdRef: MutableRefObject<string | null>
  syncAttachmentsForSubmit: (
    sessionId: string,
    attachments: ComposerAttachment[],
    options?: { updateComposerAttachments?: boolean }
  ) => Promise<ComposerAttachment[]>
  updateSessionState: (
    sessionId: string,
    updater: (state: ClientSessionState) => ClientSessionState,
    storedSessionId?: string | null
  ) => ClientSessionState
}

/** The prompt submit pipeline, extracted from usePromptActions. */
export function useSubmitPrompt(deps: SubmitPromptDeps) {
  const {
    activeSessionId,
    activeSessionIdRef,
    busyRef,
    copy,
    createBackendSessionForSend,
    getRouteToken,
    requestGateway,
    selectedStoredSessionIdRef,
    syncAttachmentsForSubmit,
    updateSessionState
  } = deps

  return useCallback(
    async (rawText: string, options?: SubmitTextOptions): Promise<SubmitOutcome> => {
      const visibleText = rawText.trim()
      const usingComposerAttachments = !options?.attachments

      // Drop undefined/null holes a session switch or draft restore can leave in
      // the attachments array (same bug class as the composer chip lookup #49624). Without
      // this, the sibling iterations below (a.kind / a.label / a.refText, and the
      // sync step) throw "Cannot read properties of undefined (reading 'refText')"
      // and break the chat surface.
      const attachments = (options?.attachments ?? $composerAttachments.get()).filter((a): a is ComposerAttachment =>
        Boolean(a)
      )

      const terminalContextBlocks = terminalContextBlocksFromDraft(rawText).join('\n\n')
      const hasImage = attachments.some(a => a.kind === 'image')

      // Refs are recomputed after sync (file.attach rewrites @file: refs to
      // workspace-relative paths the remote gateway can resolve). Seed the
      // optimistic message with the pre-sync refs, then rewrite once synced.
      // Images use their base64 preview so the thumbnail renders inline without
      // a (remote-mode 403-prone) /api/media fetch — see optimisticAttachmentRef.
      let attachmentRefs = attachments.map(optimisticAttachmentRef).filter((r): r is string => Boolean(r))

      const buildContextText = (atts: ComposerAttachment[]): string => {
        // atts may be the post-sync array, which can reintroduce holes; filter
        // before touching a.refText / a.kind.
        const present = atts.filter((a): a is ComposerAttachment => Boolean(a))

        const contextRefs = present
          .map(a => a.refText)
          .filter(Boolean)
          .join('\n')

        return (
          [contextRefs, terminalContextBlocks, visibleText].filter(Boolean).join('\n\n') ||
          (present.some(a => a.kind === 'image') ? 'What do you see in this image?' : '')
        )
      }

      // Queue drains fire on the busy→false settle edge, where busyRef (synced
      // from $busy by a separate effect) may still read true — honoring it would
      // bounce the drained send. The drain lock serializes them; the user path
      // keeps the guard so a stray Enter mid-turn can't double-submit.
      const hasSendable = Boolean(visibleText || terminalContextBlocks || attachments.length || hasImage)

      if (!hasSendable) {
        return false
      }

      // LOCAL refusal — the session is running a turn. This is NOT the gateway
      // saying no, and it must not look like it: the composer used to read
      // every `false` as "rejected" and put the words back in the box, so a
      // message refused here vanished with no sound (user 11-13:
      // 「输入后，发送不了了」). The composer queues the words instead, where the
      // user can see them and they go out when the session frees up.
      //
      // **只有 `queue` 模式在这里拦**：`queue` 的队列是桌面端自己的（面板上看得见
      // 那一条、这一场一闲就发出去）。`interrupt`／`steer` 两种模式**交给底座判**
      // （`tui_gateway/server.py::_handle_busy_submit` 按 `display.busy_input_mode`
      // 打断／转向／排队）——桌面端自己再发明一道闸，就又变成「同一台机器两套脾气」，
      // 而且消息会在半路被拦下，底座压根没见到它。
      // **两处都读**：`busyRef` 由 `$busy` 经一个单独的 effect 同步，会慢一拍；
      // 忙一开始就按 Enter 的那一下正好落在这拍里——只认 ref 就会漏判成「空闲」，
      // 于是这句话真的发出去、把当前这一轮顶掉（用户 12-03：「不是说了会话正忙
      // 的时候点击 Enter 应该是排队呀，怎么变成发送了」）。`isSessionBusy` 同时读
      // `$busy` 的即时值，别在这里退回裸 `busyRef.current`。
      if (!options?.fromQueue && isSessionBusy(busyRef) && getBusyInputMode() === 'queue') {
        return 'local'
      }

      // Pin the session context for the whole async submit pipeline. Without
      // this, a fast session switch during session.resume / file.attach can
      // redirect the user's text into a different chat (#54527).
      const startingActiveSessionId = activeSessionIdRef.current
      // Re-baselined after a successful session.create below (the minted session
      // IS this submit's target), so it cannot be const.
      let startingStoredSessionId = selectedStoredSessionIdRef.current
      const startingRouteToken = getRouteToken()

      const sessionContextDrifted = (): boolean =>
        selectedStoredSessionIdRef.current !== startingStoredSessionId ||
        getRouteToken() !== startingRouteToken

      // One submit in flight per **Agent** —— 这个产品没有会话概念，一 Agent 一张嘴
      // （裁定 37／R-015）⇒ 锁的桶＝**Agent 的作用域键**（composer 随提交带上来，
      // `scopeKey`）。以前这里是会话 id，新对话没有会话 id ⇒ 一把**全局**的
      // `__pending_new__` 锁 ⇒ 两个 Agent 的新对话互相顶掉。
      const submitLockKey =
        options?.scopeKey?.trim() || startingStoredSessionId || startingActiveSessionId || '__pending_new__'

      if (_submitInFlight.has(submitLockKey)) {
        // LOCAL refusal — the previous submit for this session still holds the
        // lock. Same deal as the busy gate: the composer must not mistake it
        // for a gateway rejection.
        return 'local'
      }

      _submitInFlight.add(submitLockKey)
      let submitLockReleased = false

      const releaseSubmitLock = () => {
        if (!submitLockReleased) {
          submitLockReleased = true
          _submitInFlight.delete(submitLockKey)
        }
      }

      const optimisticId = `user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

      // 乐观气泡也带上「引用块的原文」和「带 chip 的那版正文」。少了这两格，
      // 发送那一刻自己这一条就是**剥干净的纯文字**——引用块整条消失，要等底座
      // 回读到这一行才回来（用户 12-03：「引用的文字发出去之后不见了」）。
      // 引用原文取自本地 store（`quoteTextFor`），与回读路径的 `quotedPreviews`
      // 同一个形状 `{ id, text }`，所以渲染端不用分辨这是乐观还是回读。
      const optimisticQuotes = (options?.replyTo ?? [])
        .map(id => ({ id, text: quoteTextFor(id) ?? '' }))
        .filter(quote => quote.text)

      const optimisticRichBody = options?.richBody ?? null

      const optimisticMeta =
        optimisticQuotes.length > 0 || optimisticRichBody
          ? { metadata: { custom: { quotes: optimisticQuotes, richBody: optimisticRichBody } } }
          : {}

      const buildUserMessage = (): ChatMessage => ({
        id: optimisticId,
        role: 'user',
        parts: [textPart(visibleText || (attachmentRefs.length ? '' : attachments.map(a => a.label).join(', ')))],
        attachmentRefs,
        ...optimisticMeta
      })

      const releaseBusy = () => {
        releaseSubmitLock()
        setMutableRef(busyRef, false)
        setBusy(false)
        setAwaitingResponse(false)
      }

      // Idempotent optimistic insert — re-running with the resolved sessionId
      // after createBackendSessionForSend just overwrites with the same id.
      const seedOptimistic = (sid: string) =>
        updateSessionState(
          sid,
          state => ({
            ...state,
            messages: state.messages.some(m => m.id === optimisticId)
              ? state.messages
              : [...state.messages, buildUserMessage()],
            busy: true,
            awaitingResponse: true,
            pendingBranchGroup: null,
            sawAssistantPayload: false,
            // Fresh submit = new turn — clear any leftover interrupt flag, else
            // mutateStream/completeAssistantMessage drop every delta of this turn
            // (what made drained-after-interrupt sends go silent).
            interrupted: false
          }),
          startingStoredSessionId
        )

      // After sync rewrites refs, refresh the optimistic message in place so the
      // transcript shows the resolved @file: ref rather than the local path.
      const rewriteOptimistic = (sid: string) =>
        updateSessionState(
          sid,
          state => ({
            ...state,
            messages: state.messages.map(message => (message.id === optimisticId ? buildUserMessage() : message))
          }),
          startingStoredSessionId
        )

      const dropOptimistic = (sid: null | string) => {
        if (!sid) {
          setMessages(current => current.filter(m => m.id !== optimisticId))

          return
        }

        updateSessionState(
          sid,
          state => ({
            ...state,
            messages: state.messages.filter(m => m.id !== optimisticId),
            busy: false,
            awaitingResponse: false,
            pendingBranchGroup: null
          }),
          startingStoredSessionId
        )
      }

      const abortForSessionSwitch = (optimisticSessionId: null | string): 'local' => {
        dropOptimistic(optimisticSessionId)
        releaseBusy()

        // LOCAL refusal — the user switched session/route while this submit was
        // in flight. The words belong to the session they were typed in, so the
        // composer queues them under THAT conversation (never the one now on
        // screen).
        return 'local'
      }

      setMutableRef(busyRef, true)
      setBusy(true)
      setAwaitingResponse(true)
      clearNotifications()

      let sessionId: null | string = activeSessionId

      if (sessionId) {
        seedOptimistic(sessionId)
      } else {
        setMessages(current => [...current, buildUserMessage()])
      }

      if (!sessionId && startingStoredSessionId) {
        // A stored session is SELECTED but its runtime binding is gone (the
        // live session was orphan-reaped, or a timeout/reconnect cleared
        // activeSessionId). Continuing the selected conversation must mean
        // resuming it — minting a brand-new backend session here silently
        // splits the user's chat in two (#55578 symptom b). Only fall through
        // to session creation when NO stored session is selected (a genuine
        // new-chat draft).
        try {
          const resumed = await requestGateway<{ session_id: string }>('session.resume', {
            session_id: startingStoredSessionId
          })

          if (sessionContextDrifted()) {
            return abortForSessionSwitch(sessionId)
          }

          if (resumed?.session_id) {
            sessionId = resumed.session_id
            activeSessionIdRef.current = sessionId
          }
        } catch {
          // Resume failed (session gone from state.db, gateway hiccup) —
          // fall through to creating a fresh session rather than dead-ending
          // the user's message.
        }

        if (sessionContextDrifted()) {
          return abortForSessionSwitch(sessionId)
        }

        if (sessionId) {
          seedOptimistic(sessionId)
        }
      }

      if (!sessionId) {
        try {
          sessionId = await createBackendSessionForSend(visibleText)
        } catch (err) {
          dropOptimistic(null)
          releaseBusy()
          notifyError(err, copy.sessionUnavailable)

          return false
        }

        if (!sessionId) {
          dropOptimistic(null)
          releaseBusy()
          notify({ kind: 'error', title: copy.sessionUnavailable, message: copy.createSessionFailed })

          return false
        }

        // The session just minted above IS this submit's target, so re-baseline
        // the drift guard on it instead of aborting on the very session we
        // created. `createBackendSessionForSend` already closes the session and
        // returns null when the context really drifted (user switched away), so
        // a non-null id means it is ours. Without this the ref moving from the
        // fresh-draft value to the new stored id read as "drift" and the turn
        // was dropped silently — no prompt.submit, and because the backend
        // writes the session row lazily on first prompt, no session anywhere
        // (首席 /agent/:id first-message bug).
        startingStoredSessionId = selectedStoredSessionIdRef.current

        seedOptimistic(sessionId)
      }

      // The gateway resolves the *live* session id on every RPC this pipeline
      // makes — the attachment staging calls (`image.attach`, `image.attach_bytes`
      // and `file.attach`, all of them through `_sess()`) exactly like
      // `prompt.submit`. Quitting and relaunching the app drops the websocket, and
      // once the grace window passes the orphan reaper
      // (tui_gateway/server.py:_schedule_ws_orphan_reap -> _close_session_by_id)
      // tears the session down for real: it is popped from `_sessions`, its agent
      // and slash worker are closed, its active-session slot is released and the
      // stored row is marked `end_reason=ws_orphan_reap` — while this renderer is
      // still showing the conversation and still holding the dead live id. Every
      // one of those calls then answers "session not found".
      //
      // Do NOT relax the reap to fix this: what it protects is the agent process,
      // its worker and its session-slot lease for conversations nobody is
      // connected to. The sanctioned way back in is `session.resume`, which calls
      // `db.reopen_session` and clears `ended_at`/`end_reason` — so a reap is a
      // liveness marker, not a tombstone, and the backend stays strict.
      //
      // The retry below used to cover `prompt.submit` only, so an attached
      // screenshot killed the send one RPC earlier and the recovery never ran.
      const resumeLostSession = async (): Promise<null | string> => {
        if (!startingStoredSessionId) {
          return null
        }

        try {
          const resumed = await requestGateway<{ session_id: string }>('session.resume', {
            session_id: startingStoredSessionId,
            source: 'desktop'
          })

          const recoveredId = resumed?.session_id

          if (!recoveredId || sessionContextDrifted()) {
            return null
          }

          activeSessionIdRef.current = recoveredId

          return recoveredId
        } catch {
          return null
        }
      }

      try {
        // Attachments stage against the live session, so a dead binding surfaces
        // HERE — recover the binding and stage again, otherwise the message ships
        // without the attachment or (previously) not at all.
        let liveSessionId = sessionId
        let syncedAttachments: ComposerAttachment[]

        try {
          syncedAttachments = await syncAttachmentsForSubmit(liveSessionId, attachments, {
            updateComposerAttachments: usingComposerAttachments
          })
        } catch (attachErr) {
          if (sessionContextDrifted()) {
            return abortForSessionSwitch(sessionId)
          }

          const recoveredId = await resumeLostSession()

          if (!recoveredId) {
            throw attachErr
          }

          liveSessionId = recoveredId
          syncedAttachments = await syncAttachmentsForSubmit(liveSessionId, attachments, {
            updateComposerAttachments: usingComposerAttachments
          })
        }

        if (sessionContextDrifted()) {
          return abortForSessionSwitch(sessionId)
        }

        // Rewrite the optimistic message + prompt text with the synced refs so
        // the gateway receives @file: paths that resolve in its workspace.
        // (Images keep their inline base64 preview — see optimisticAttachmentRef.)
        attachmentRefs = syncedAttachments.map(optimisticAttachmentRef).filter((r): r is string => Boolean(r))
        rewriteOptimistic(sessionId)
        const text = buildContextText(syncedAttachments)

        // On sleep/wake the gateway's in-memory session may have been cleared
        // while the desktop app still holds the old session ID. Detect this,
        // resume the stored session to re-register it, and retry once.
        let submitErr: unknown = null

        // 租约冲突一旦出现，这一端就不该继续收字：后端 fence 会拒掉写入，
        // 提前说出来比让用户打完一整段再丢掉好。
        const applyLease = (ack: PromptSubmitAck | null) => {
          const lease = ack?.lease

          if (!lease) {return}
          const owner = (lease.owner_name || lease.owner || '').trim()
          const holder = lease.held ? { sessionId: liveSessionId, name: owner } : null
          $sessionLeaseHolder.set(holder)

          if (holder) {
            const device = owner || copy.sessionLeasedUnknownDevice

            notify({
              kind: 'warning',
              title: copy.sessionLeasedTitle,
              message: copy.sessionLeasedMessage.replace('{device}', device),
            })
          }
        }

        let ack: PromptSubmitAck | null = null

        try {
          ack = await withSessionBusyRetry(() =>
            requestGateway<PromptSubmitAck>(
              'prompt.submit',
              {
                session_id: liveSessionId,
                text,
                ...(currentAgentName() ? { agent: currentAgentName() as string } : {}),
                ...(options?.replyTo ? { reply_to: options.replyTo } : {}),
                ...(options?.richBody ? { rich_body: options.richBody } : {}),
              },
              PROMPT_SUBMIT_REQUEST_TIMEOUT_MS,
            )
          )
        } catch (firstErr) {
          // Timeouts recover the same way as "session not found": a starved
          // backend loop (#55578 symptom d) rejects the submit even though the
          // stored session is fine — resume + retry instead of erroring out and
          // losing the session binding.
          if (isSessionNotFoundError(firstErr) || isGatewayTimeoutError(firstErr)) {
            const recoveredId = await resumeLostSession()

            if (recoveredId) {
              liveSessionId = recoveredId
              ack = await withSessionBusyRetry(() =>
                requestGateway<PromptSubmitAck>(
                  'prompt.submit',
                  {
                    session_id: recoveredId,
                    text,
                    ...(currentAgentName() ? { agent: currentAgentName() as string } : {}),
                    ...(options?.replyTo ? { reply_to: options.replyTo } : {}),
                    ...(options?.richBody ? { rich_body: options.richBody } : {}),
                  },
                  PROMPT_SUBMIT_REQUEST_TIMEOUT_MS,
                )
              )
            } else if (sessionContextDrifted()) {
              return abortForSessionSwitch(sessionId)
            } else {
              submitErr = firstErr
            }
          } else {
            submitErr = firstErr
          }
        }

        if (submitErr !== null) {
          throw submitErr
        }

        // 底座排队满了（`_QUEUE_MAX_DEPTH`）时它明确回 `rejected/queue_full`：
        // 这句话既没开跑也不在队里。以前这里把任何回执都当成功——输入框清了、
        // 气泡在、然后什么也不发生，是「排队加上限」之后新长出来的一处静默丢失。
        // 当成发送失败处理：气泡撤掉、字还给输入框、并且说出来。
        if (ack?.reason === 'queue_full') {
          if (options?.fromQueue) {
            // 本地队列自己再投递时被顶回来：条目还留在本地队列，等这一轮结束
            // 重试即可，不必把同一句「队列满了」重复提示第二遍。
            releaseBusy()

            return false
          }

          dropOptimistic(liveSessionId)
          releaseBusy()

          // 只在「刚排满」那一次说。同一条会话继续满着时，每按一次 Enter 都弹同一
          // 条警告，用户就会学会无视它；恢复可发时 gateway-event 会补一句（见
          // `noteQueueHasRoom`），两头都交代过，中间不必重复。
          if (noteQueueFull(liveSessionId, ack.max ?? 0)) {
            notify({
              id: 'composer-server-queue-full',
              kind: 'warning',
              title: copy.promptQueueFullTitle,
              message: copy.promptQueueFullBody(ack.max ?? 0),
              detail: copy.promptQueueFullDetail
            })
          }

          return false
        }

        applyLease(ack)

        // 排进去了：这条自己落在队列第几位由底座给（它才知道前面还有几条）；没排队
        // 就是直接开跑，把上一句留下的位次清掉。顺手解除「满了」的通知状态。
        // 先按回执把队列本身补上：`session.queue` 事件理论上先到，但两条消息抢同一
        // 条连接时顺序不归我们管，没有队列状态时位次会被静默丢掉。
        if (ack?.status === 'queued') {
          seedPromptQueueFromInfo(liveSessionId, ack.queue_depth, ack.queue_max)
        }

        setQueueSelfPosition(liveSessionId, ack?.status === 'queued' ? (ack.position ?? null) : null)
        noteQueueHasRoom(liveSessionId)

        if (usingComposerAttachments) {
          clearComposerAttachments()
        }

        // Submit landed — the turn now runs (busy stays true), but the submit
        // window is closed, so release the lock for the next (sequential) send.
        releaseSubmitLock()

        return true
      } catch (err) {
        releaseBusy()

        // A queued drain that raced a not-yet-settled turn gets a transient
        // "session busy" (4009). Don't surface an error bubble/toast — the entry
        // stays queued and the composer's bounded auto-drain retries when idle.
        if (options?.fromQueue && isSessionBusyError(err)) {
          return false
        }

        // A "session not found" the recovery above could not heal must still not
        // surface the backend's raw internal English string: the user can neither
        // read it nor act on it. Same treatment the expired clarify card got
        // (d58d2d9, error 4028) — recognise the rejection by message text (the
        // JSON-RPC code never reaches the renderer), replace it with localised
        // copy and put the reopen action next to it instead of a second error
        // surface.
        const conversationEnded = isSessionNotFoundError(err)
        const message = conversationEnded ? copy.conversationEnded : inlineErrorMessage(err, copy.promptFailed)

        updateSessionState(sessionId, state => ({
          ...state,
          messages: [
            ...state.messages,
            {
              id: `assistant-error-${Date.now()}`,
              role: 'assistant',
              parts: [],
              error: message || copy.promptFailed,
              branchGroupId: state.pendingBranchGroup ?? undefined
            }
          ],
          busy: false,
          awaitingResponse: false,
          pendingBranchGroup: null,
          sawAssistantPayload: true
        }))

        if (isProviderSetupError(err)) {
          requestDesktopOnboarding(copy.providerCredentialRequired)

          return false
        }

        if (conversationEnded) {
          notify({
            action: { label: copy.conversationEndedAction, onClick: () => void resumeLostSession() },
            kind: 'error',
            message: copy.conversationEnded,
            title: copy.promptFailed
          })

          return false
        }

        notifyError(err, copy.promptFailed)

        return false
      }
    },
    [
      activeSessionId,
      activeSessionIdRef,
      busyRef,
      copy,
      createBackendSessionForSend,
      getRouteToken,
      requestGateway,
      selectedStoredSessionIdRef,
      syncAttachmentsForSubmit,
      updateSessionState
    ]
  )
}
