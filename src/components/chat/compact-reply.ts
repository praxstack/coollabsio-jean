import { parseInlineQuestions } from './inline-question-utils'
import { splitParallelPlan } from './parallel-plan-utils'
import { extractRecapSection } from './recap-utils'

export function splitCompactReply(text: string) {
  const recap = extractRecapSection(text) ?? text
  const plan = splitParallelPlan(recap)
  const shown = plan?.rest ?? recap
  const asked = parseInlineQuestions(shown)
  const askedBefore =
    !asked && text !== recap ? parseInlineQuestions(text) : null
  return {
    latestText: asked?.rest ?? shown,
    inlineQuestion: asked ?? askedBefore,
    planTasks: plan?.tasks ?? null,
    openText: askedBefore ? text : recap,
  }
}

/** Only preview a recognizable choice. Never show an unfinished task as a checkbox. */
export function streamingChoices(text: string) {
  if (!text.includes('```parallel') && !/^ {0,3}2[.)]\s/m.test(text))
    return null
  const opening = text.indexOf('```parallel')
  const visible =
    opening >= 0 && !/^```[ \t]*$/m.test(text.slice(opening))
      ? text.slice(0, opening).trimEnd()
      : text
  const reply = splitCompactReply(visible)
  return reply.planTasks || reply.inlineQuestion ? reply : null
}
