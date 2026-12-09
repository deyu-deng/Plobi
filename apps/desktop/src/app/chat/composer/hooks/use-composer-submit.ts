import { type RefObject, useEffect, useRef } from 'react'

import { useI18n } from '@/i18n'
import { SLASH_COMMAND_RE } from '@/lib/chat-runtime'
import { triggerHaptic } from '@/lib/haptics'
import type { BusyInputMode } from '@/store/busy-input-mode'
import { clearSessionDraft, type ComposerAttachment } from '@/store/composer'
import { resetBrowseState } from '@/store/composer-input-history'
import { enqueueQueuedPrompt, type QueuedPromptEntry } from '@/store/composer-queue'
import { notify } from '@/store/notifications'
import { removeQuoteTargets } from '@/store/quote'

import { useChatContext } from '../../context'
import { attachmentsForChips, messageBodyFromText, quoteIdsInText } from '../composer-chips'
import { cloneAttachments, type QueueEditState } from '../composer-utils'
import { onComposerSubmitRequest } from '../focus'
import { composerPlainText } from '../rich-editor'
import type { ChatBarProps } from '../types'

interface UseComposerSubmitArgs {
  activeQueueSessionKey: string | null
  activeQueueSessionKeyRef: RefObject<string | null>
  busy: boolean
  /** 忙时怎么办＝**底座那一个键**（`display.busy_input_mode`）。 */
  busyInputMode: BusyInputMode
  canSteer: boolean
  clearDraft: () => void
  disabled: boolean
  draftRef: RefObject<string>
  drainNextQueued: () => Promise<boolean>
  editorRef: RefObject<HTMLDivElement | null>
  exitQueuedEdit: (action: 'cancel' | 'save') => boolean
  focusInput: () => void
  inputDisabled: boolean
  loadIntoComposer: (text: string, attachments: ComposerAttachment[]) => void
  onCancel: ChatBarProps['onCancel']
  onSteer: ChatBarProps['onSteer']
  onSubmit: ChatBarProps['onSubmit']
  queueCurrentDraft: () => boolean
  queueEdit: QueueEditState | null
  queueText: (text: string, attachments: ComposerAttachment[], key?: string | null) => boolean
  queuedPrompts: QueuedPromptEntry[]
  sessionId: string | null | undefined
  setComposerText: (value: string) => void
  stashAt: (scope: string | null, text?: string, attachments?: ComposerAttachment[]) => void
}

/**
 * The composer's submit engine — the orchestration seam where the draft and
 * queue meet. `submitDraft` is the one decision tree (queue-edit save · slash-
 * now-while-busy · queue · drain · send · stop); `dispatchSubmit` is the shared
 * send primitive: it sends, and it decides what happens to the words when the
 * send does NOT go out — a local refusal (busy / locked / the user switched
 * session mid-flight) QUEUES them under the conversation they were typed in,
 * a gateway rejection restores them in the box (the error surface already
 * spoke). Nothing is ever dropped in silence.
 */
export function useComposerSubmit({
  activeQueueSessionKey,
  activeQueueSessionKeyRef,
  busy,
  busyInputMode,
  canSteer,
  clearDraft,
  disabled,
  draftRef,
  drainNextQueued,
  editorRef,
  exitQueuedEdit,
  focusInput,
  inputDisabled,
  loadIntoComposer,
  onCancel,
  onSteer,
  onSubmit,
  queueCurrentDraft,
  queueEdit,
  queueText,
  queuedPrompts,
  sessionId,
  setComposerText,
  stashAt
}: UseComposerSubmitArgs) {
  const { attachments: attachmentsAtom } = useChatContext()
  const { t } = useI18n()

  // Shared send primitive: fire onSubmit, and if the gateway rejects (accepted
  // === false) or throws, re-load + re-stash the draft so the words survive.
  const dispatchSubmit = (text: string, attachments?: ComposerAttachment[]) => {
    const submittedScope = activeQueueSessionKeyRef.current
    // 待发清单就是正文（11-19 起附件也是正文里的 chip）⇒ 发出去的附件**从正文里
    // 的 chip 反推**：用户删掉一枚 chip，那份附件自然不发。
    const submittedAttachments = attachments ?? attachmentsForChips(text)

    const restore = () => {
      loadIntoComposer(text, submittedAttachments)
      // Use the scope captured at dispatch, not whatever session is focused
      // now — the gateway can reject well after the user has switched away,
      // and re-stashing into the currently-focused session would overwrite
      // its draft with the rejected text from a different session (#54527).
      stashAt(submittedScope, text, submittedAttachments)
    }

    // 引用（裁定 196 ④；11-19 起是正文里那几枚 chip）：发出去时把「在回哪几条」
    // 一起带上（按正文顺序）；发成功才清掉那几枚的原文，被网关拒了（restore）
    // 就留着，用户改完再发还是引着那几条。
    //
    // 正文里那几枚 `@quote:` 的线上形态**不发给 agent**（它不认识这个 kind，
    // 留着就是一句机器词）⇒ 发出去的是剥掉它的正文。
    const replyTo = quoteIdsInText(text)
    const body = messageBodyFromText(text)

    const options = {
      ...(attachments ? { attachments } : {}),
      ...(replyTo.length ? { replyTo } : {}),
      // 引用块原位（裁定 2026-12-03）：正文里还剩着 chip 的时候，把**原文**也带上
      // 一格 `rich_body`——底座只拿它渲染，喂模型的仍是剥干净的那份 `body`。
      // 没 chip 就不传，老消息 / 老客户端维持原样。
      ...(body !== text ? { richBody: text } : {}),
      // 发送锁的桶＝**Agent 的作用域键**（不是会话 id）：一个 Agent 一张嘴，
      // 两个 Agent 各自一把锁——以前新对话共用一把全局锁，互相顶掉。
      ...(submittedScope ? { scopeKey: submittedScope } : {}),
    }

    void Promise.resolve(Object.keys(options).length ? onSubmit(body, options) : onSubmit(body))
      .then(outcome => {
        // 本地被拒（会话在跑／上一笔还占着锁／提交途中换了会话）：这句话**不丢**
        // ——排进**它所属的那一场**的队列（队列面板上看得见它，那一场一闲就发出去）。
        // 原来这里把它当成「网关拒了」，把草稿恢复回输入框：既没发出去、也没排队、
        // 还没有任何提示（用户 11-13：「输入后。发送不了了」）。
        if (outcome === 'local') {
          if (!queueText(text, submittedAttachments, submittedScope)) {
            // 这一场连队列键都没有（理论上不会了：桶＝Agent 的作用域键，永远在）
            // ⇒ 只能放回输入框。放回这件事必须**说出来**：用户看到字回来了却
            // 不知道它既没发出去也没排队，只会再按一次发送、再被静默吞一次。
            // `detail` 承接「正文已回填到输入框」这句，悬停/展开可见。
            notify({
              id: 'composer-queue-unavailable',
              kind: 'warning',
              title: t.composer.queueUnavailableTitle,
              message: t.composer.queueUnavailableBody,
              detail: t.composer.queueUnavailableDetail,
            })
            restore()
          }

          return
        }

        // 网关拒了：错误面（转录里的错误气泡 + 提示）已经说过话，这里只把字放回
        // 输入框，用户改完再发。
        if (outcome === false) {
          restore()

          return
        }

        clearSessionDraft(submittedScope)
        removeQuoteTargets(replyTo)
      })
      .catch(restore)
  }

  // External "submit this prompt" requests (e.g. the review pane's agent-ship
  // button) route through the same send path. A ref keeps the listener stable
  // while always calling the latest dispatchSubmit closure.
  const dispatchSubmitRef = useRef(dispatchSubmit)
  dispatchSubmitRef.current = dispatchSubmit

  useEffect(
    () =>
      onComposerSubmitRequest(({ target, text }) => {
        if (target === 'main' && !inputDisabled) {
          dispatchSubmitRef.current(text)
        }
      }),
    [inputDisabled]
  )

  /**
   * `origin` 决定忙时这一下算「追加」还是「抢跑」（裁定 2026-12-03）：
   * - `enter`（键盘回车）：**永远排队**（`steer` 模式除外，那是显式选的语义）。
   *   用户的规范句：「会话正忙的时候点击 Enter 应该是排队呀，怎么变成发送了」——
   *   回车是追加动作，它不该替用户按下打断。
   * - `button`（点那枚按钮 / 外部请求）：按 `display.busy_input_mode` 走，
   *   `interrupt` 模式在这里才真打断。想抢跑的人有一个显式入口。
   */
  const submitDraft = (origin: 'button' | 'enter' = 'button') => {
    if (disabled) {
      return
    }

    // Source the text from the DOM editor, not React state. The AUI composer
    // state (`draft`) and the derived `hasComposerPayload` lag the DOM by a
    // render, so on fast typing or IME composition the final keystroke(s) may
    // not have synced yet — reading state here drops the message (Enter looks
    // like it does nothing; typing a trailing space only "fixes" it because the
    // extra input event forces a state sync). draftRef is updated on every
    // input event; refresh it from the editor once more to also cover an
    // in-flight keystroke that hasn't fired its input event yet.
    const editor = editorRef.current

    if (editor) {
      const domText = composerPlainText(editor)

      if (domText !== draftRef.current) {
        draftRef.current = domText
        setComposerText(domText)
      }
    }

    const text = draftRef.current
    // 正文里那几枚 chip 认出来的附件（按正文顺序）——**不是**附件表里全部：
    // 用户删掉一枚 chip，那份附件就没了。
    const pendingAttachments = attachmentsForChips(text)
    const payloadPresent = text.trim().length > 0 || pendingAttachments.length > 0

    if (queueEdit) {
      exitQueuedEdit('save')
    } else if (busy) {
      // Slash commands should execute immediately even while the agent is
      // busy — they're client-side operations (/yolo, /skin, /new, /help,
      // etc.) or self-contained gateway RPCs (/status, /compress).  onSubmit
      // routes them to executeSlashCommand, which has its own per-command
      // busy guard for commands that genuinely need an idle session (skill
      // /send directives).  Queuing them would make every slash command wait
      // for the current turn to finish, which is how the TUI never behaves.
      if (!pendingAttachments.length && SLASH_COMMAND_RE.test(text.trim())) {
        triggerHaptic('submit')
        clearDraft()
        dispatchSubmit(text)
      } else if (payloadPresent) {
        // 忙时怎么办＝**底座那一个键**（`display.busy_input_mode`，缺省 queue）：
        // - `queue`：排进桌面端自己的队列——面板上看得见那一条，这一场一闲就发出去；
        // - `interrupt`：**交给底座**——它打断当前这一轮，这句话作为下一轮发出去
        //   （底座的 `tui_gateway/server.py::_handle_busy_submit` 同款口径）；
        // - `steer`：转向当前这一轮；底座不接（没活工具窗口／带图）时落回队列。
        if (busyInputMode === 'queue') {
          queueCurrentDraft()
        } else if (busyInputMode === 'steer' && canSteer) {
          steerDraft()
        } else if (busyInputMode === 'steer') {
          queueCurrentDraft()
        } else if (origin === 'enter') {
          // `interrupt` 模式 + 回车：**不打断**，排队。打断只给显式的那枚按钮。
          if (!queueCurrentDraft()) {
            // 连队列都塞不进去（理论上不会）⇒ 至少别把字吞了。
            focusInput()
          }
        } else {
          const submittedAttachments = cloneAttachments(pendingAttachments)

          triggerHaptic('submit')
          resetBrowseState(sessionId)
          clearDraft()
          attachmentsAtom.set([])
          dispatchSubmit(text, submittedAttachments)
        }
      } else {
        // Stop button (the only way to reach here while busy with an empty
        // composer — empty Enter is short-circuited in the keydown handler).
        triggerHaptic('cancel')
        void Promise.resolve(onCancel())
      }
    } else if (!payloadPresent && queuedPrompts.length > 0) {
      void drainNextQueued()
    } else if (payloadPresent) {
      const submittedAttachments = cloneAttachments(pendingAttachments)
      triggerHaptic('submit')
      resetBrowseState(sessionId)
      clearDraft()
      attachmentsAtom.set([])
      dispatchSubmit(text, submittedAttachments)
    }

    focusInput()
  }

  // Steer the live turn (nudge without interrupting). Clears the draft up front
  // for snappy feedback; if the gateway rejects (no live tool window) the words
  // are re-queued so nothing is lost — same safety net as a plain queue.
  const steerDraft = () => {
    if (!onSteer || !canSteer) {
      return
    }

    const text = draftRef.current.trim()
    // 引用（正文里那几枚 chip）：转过去的那句话同样要剥掉 `@quote:` 的线上形态，
    // 锚点单独带走（被网关拒了再排进队列时也是同一份）。
    const replyTo = quoteIdsInText(text)
    const body = messageBodyFromText(text)

    triggerHaptic('submit')
    clearDraft()

    void Promise.resolve(onSteer(body)).then(accepted => {
      if (!accepted && activeQueueSessionKey) {
        enqueueQueuedPrompt(activeQueueSessionKey, {
          text: body,
          attachments: [],
          ...(replyTo.length ? { replyTo } : {}),
        })
        removeQuoteTargets(replyTo)
      }
    })
  }

  return { dispatchSubmit, steerDraft, submitDraft }
}
