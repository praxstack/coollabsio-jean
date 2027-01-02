import { useEffect, useMemo, useState, type ComponentProps } from 'react'
import { holdUnfinishedText } from '@/lib/streaming-paragraphs'
import { useChatStore } from '@/store/chat-store'
import { isPlanToolCall } from '@/types/chat'
import { streamingChoices } from './compact-reply'
import { CompactReply } from './CompactReply'
import { CompactStreamingTicker } from './CompactStreamingTicker'

/** Show unfinished text when no new text came for this time. */
export const STREAM_IDLE_RELEASE_MS = 1500

/**
 * Shows the streamed reply by finished paragraph, for every backend. The chat
 * store always has the full text.
 */
export function PacedStreamingTicker({
  worktreeId,
  onSendAnswer,
  ...props
}: ComponentProps<typeof CompactStreamingTicker> & {
  worktreeId?: string | null
  onSendAnswer?: (text: string) => void
}) {
  const { contentBlocks, streamingContent, sessionId, toolCalls } = props
  // The reply is complete and only a Monitor keeps the run open.
  const isComplete = useChatStore(state => !!state.monitorWaits[sessionId])
  const last = contentBlocks.at(-1)
  const text = last ? (last.type === 'text' ? last.text : '') : streamingContent
  // The backend can still be saving the turn after the final text arrives.
  const preview = useMemo(
    () =>
      onSendAnswer && !toolCalls.some(isPlanToolCall)
        ? streamingChoices(text)
        : null,
    [onSendAnswer, toolCalls, text]
  )
  const [idleText, setIdleText] = useState<string | null>(null)

  useEffect(() => {
    if (!text || preview) return
    const timer = setTimeout(() => setIdleText(text), STREAM_IDLE_RELEASE_MS)
    return () => clearTimeout(timer)
  }, [text, preview])

  const shownText = isComplete ? text : idleText
  const released = useMemo(
    () => holdUnfinishedText(contentBlocks, streamingContent, shownText),
    [contentBlocks, streamingContent, shownText]
  )
  if (preview) {
    // Keep earlier activity in the ticker. The panel owns the trailing text.
    const activity = contentBlocks.slice(0, -1)
    return (
      <>
        {(activity.length > 0 || toolCalls.length > 0) && (
          <CompactStreamingTicker
            {...props}
            contentBlocks={activity}
            streamingContent=""
          />
        )}
        <CompactReply
          shownText={preview.latestText}
          inlineQuestion={preview.inlineQuestion}
          planTasks={preview.planTasks}
          sessionId={sessionId}
          worktreeId={worktreeId}
          isSending
          onSendAnswer={onSendAnswer}
        />
      </>
    )
  }
  if (
    released.blocks.length === 0 &&
    toolCalls.length === 0 &&
    !released.streamingContent.trim()
  ) {
    return null
  }
  return (
    <CompactStreamingTicker
      {...props}
      contentBlocks={released.blocks}
      streamingContent={released.streamingContent}
    />
  )
}
