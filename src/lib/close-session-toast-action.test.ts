import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useChatStore } from '@/store/chat-store'
import { queryClient } from '@/lib/query-client'
import { chatQueryKeys } from '@/services/chat'
import {
  afterSuccessCloseOptions,
  CLOSE_SESSION_TOAST_DURATION_MS,
  closeSessionToastOptions,
} from './close-session-toast-action'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

const target = {
  worktreeId: 'wt-1',
  worktreePath: '/repo/wt-1',
  sessionId: 's-1',
}

function cacheSessions(ids: string[], subSessions: object[] = []) {
  queryClient.setQueryData(chatQueryKeys.sessions(target.worktreeId), {
    worktree_id: target.worktreeId,
    sessions: [...ids.map(id => ({ id })), ...subSessions],
    active_session_id: ids[0] ?? null,
    version: 1,
  })
}

function tapAction(options: { action?: unknown } | undefined) {
  const action = options?.action as { onClick: () => void }
  action.onClick()
}

function makeActions() {
  return {
    close: vi.fn(
      async (_target: typeof target & { subSessionIds?: string[] }) => undefined
    ),
    restore: vi.fn(
      async (_target: typeof target & { keepActive?: boolean }) => undefined
    ),
  }
}

describe('closeSessionToastOptions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      sendingSessionIds: {},
      waitingForInputSessionIds: {},
    })
    queryClient.clear()
    cacheSessions([target.sessionId])
  })

  it('closes the captured session, then Undo restores it', async () => {
    const actions = makeActions()
    const options = closeSessionToastOptions(target, actions)

    expect(options.duration).toBe(CLOSE_SESSION_TOAST_DURATION_MS)
    tapAction(options)
    expect(actions.close).toHaveBeenCalledWith({
      ...target,
      subSessionIds: [],
    })

    await vi.waitFor(() => expect(toast.success).toHaveBeenCalled())
    const [message, undoToast] = vi.mocked(toast.success).mock.calls[0] ?? []
    expect(message).toBe('Session closed')
    tapAction(undoToast)
    expect(actions.restore).toHaveBeenCalledWith(target)
  })

  it('offers nothing without a session', () => {
    expect(closeSessionToastOptions(null, makeActions())).toEqual({})
    expect(
      closeSessionToastOptions(
        { ...target, sessionId: undefined },
        makeActions()
      )
    ).toEqual({})
  })

  it('offers nothing for a stale session ID the worktree no longer has', () => {
    cacheSessions([])
    expect(closeSessionToastOptions(target, makeActions())).toEqual({})

    const actions = makeActions()
    expect(afterSuccessCloseOptions(target, actions, true)).toEqual({})
    expect(actions.close).not.toHaveBeenCalled()
  })

  it('offers nothing while the session runs or waits for input', () => {
    useChatStore.setState({ sendingSessionIds: { 's-1': true } })
    expect(closeSessionToastOptions(target, makeActions())).toEqual({})

    useChatStore.setState({
      sendingSessionIds: {},
      waitingForInputSessionIds: { 's-1': true },
    })
    expect(closeSessionToastOptions(target, makeActions())).toEqual({})
  })

  it('keeps the session open when it became busy before the tap', () => {
    const actions = makeActions()
    const options = closeSessionToastOptions(target, actions)

    useChatStore.setState({ sendingSessionIds: { 's-1': true } })
    tapAction(options)

    expect(actions.close).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalled()
  })
})

describe('afterSuccessCloseOptions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      sendingSessionIds: {},
      waitingForInputSessionIds: {},
    })
    queryClient.clear()
    cacheSessions([target.sessionId])
  })

  it('closes at once when asked, with Undo and no toast action', async () => {
    const actions = makeActions()
    expect(afterSuccessCloseOptions(target, actions, true)).toEqual({})
    expect(actions.close).toHaveBeenCalledWith({
      ...target,
      subSessionIds: [],
    })
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalled())
    expect(vi.mocked(toast.success).mock.calls[0]?.[0]).toBe('Session closed')
  })

  describe('with sub-sessions', () => {
    const sub = (id: string, leadId: string, extra: object = {}) => ({
      id,
      delegated_by: { origin_session_id: leadId, origin_worktree_id: 'wt-1' },
      last_run_status: 'completed',
      ...extra,
    })

    it.each([
      { trigger: 'immediate close', closeNow: true },
      { trigger: 'success notification', closeNow: false },
    ])(
      'stops and closes the group via $trigger and restores the lead first on Undo',
      async ({ closeNow }) => {
        cacheSessions(
          ['s-1', 'other'],
          [
            sub('child', 's-1'),
            sub('grandchild', 'child'),
            sub('running', 's-1', { last_run_status: 'running' }),
            sub('waiting', 'running', { waiting_for_input: true }),
            sub('foreign', 'other'),
          ]
        )
        const actions = makeActions()
        const options = afterSuccessCloseOptions(target, actions, closeNow)
        if (!closeNow) tapAction(options)
        await vi.waitFor(() => expect(toast.success).toHaveBeenCalled())

        const subSessionIds = ['child', 'running', 'grandchild', 'waiting']
        expect(actions.close.mock.calls).toEqual([
          [{ ...target, subSessionIds, stopSubSessions: true }],
        ])
        const [message, undoToast] =
          vi.mocked(toast.success).mock.calls[0] ?? []
        expect(message).toBe('Session and 4 subsessions closed')
        expect(undoToast?.description).toBeDefined()

        tapAction(undoToast)
        await vi.waitFor(() =>
          expect(actions.restore.mock.calls).toEqual([
            [target],
            ...subSessionIds.map(sessionId => [
              { ...target, sessionId, keepActive: true },
            ]),
          ])
        )
      }
    )

    it('offers no Undo when the close fails', async () => {
      cacheSessions(['s-1'], [sub('child', 's-1')])
      const actions = makeActions()
      actions.close.mockRejectedValueOnce(new Error('failed'))
      afterSuccessCloseOptions(target, actions, true)
      await new Promise(resolve => setTimeout(resolve))

      expect(toast.success).not.toHaveBeenCalled()
    })
  })

  it('only offers the toast action when not asked to close', () => {
    const actions = makeActions()
    const options = afterSuccessCloseOptions(target, actions, false)
    expect(actions.close).not.toHaveBeenCalled()
    expect(options.action).toBeDefined()
  })

  it('reports a busy session and keeps it open', () => {
    useChatStore.setState({ sendingSessionIds: { 's-1': true } })
    const actions = makeActions()
    afterSuccessCloseOptions(target, actions, true)
    expect(actions.close).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalled()
  })
})
