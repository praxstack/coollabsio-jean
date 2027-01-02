import { Markdown } from '@/components/ui/markdown'
import { InlineQuestionOptions } from './InlineQuestionOptions'
import { ParallelPlanCard } from './ParallelPlanCard'
import { MessageThreadContextMenu } from './message-thread-context-menu'
import { RECAP_HEADING_RE } from './recap-utils'
import type { InlineQuestions } from './inline-question-utils'
import type { PlanTask } from './parallel-plan-utils'

export function CompactReply({
  shownText,
  inlineQuestion,
  planTasks,
  messageId,
  sessionId,
  worktreeId,
  isSending,
  onSendAnswer,
}: {
  shownText: string
  inlineQuestion: InlineQuestions | null
  planTasks: PlanTask[] | null
  messageId?: string
  sessionId: string
  worktreeId?: string | null
  isSending: boolean
  onSendAnswer?: (text: string) => void
}) {
  const latestTextIsRecap = RECAP_HEADING_RE.test(shownText)
  const latestText = latestTextIsRecap
    ? shownText.replace(RECAP_HEADING_RE, '').trim()
    : shownText
  const latestTextMarkdown = (
    <MessageThreadContextMenu
      messageText={latestText}
      copyMessageLabel="Copy response"
    >
      <div>
        <Markdown
          streaming={false}
          recapBody={latestTextIsRecap}
          messageId={messageId}
          sessionId={sessionId}
        >
          {latestText}
        </Markdown>
      </div>
    </MessageThreadContextMenu>
  )
  return (
    <div className="pb-4">
      {latestTextMarkdown}
      {inlineQuestion && !planTasks && onSendAnswer && (
        <InlineQuestionOptions
          questions={inlineQuestion.questions}
          sessionId={sessionId}
          disabled={isSending}
          onSend={onSendAnswer}
        />
      )}
      {planTasks && onSendAnswer && (
        <ParallelPlanCard
          tasks={planTasks}
          questions={inlineQuestion?.questions}
          worktreeId={worktreeId}
          sessionId={sessionId}
          disabled={isSending}
          onSend={onSendAnswer}
        />
      )}
    </div>
  )
}
