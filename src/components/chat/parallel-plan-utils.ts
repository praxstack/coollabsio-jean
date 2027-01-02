import {
  modelOptions,
  type CliBackend,
  type ParallelReviewMode,
} from '@/types/preferences'
import type { InlineQuestion } from './inline-question-utils'
import { parseParallelStart } from './session-update'

/** The recap's `parallel` block: one task of the open work per line. */
const BLOCK_RE = /^```parallel[ \t]*\n([\s\S]*?)\n```[ \t]*$/m
const FILES_RE = /\s+\(?Files?: .*$/
const MARKER_RE = /^\s*(?:[-*]|\d{1,2}[.)])\s+/
const CHECKBOX_RE = /^\s*\[([ xX]?)\]\s*/
const OWN_RE = /^\(this session\)\s*:?\s*/i

export interface PlanTask {
  text: string
  /** False for a task that the model does not select for the user */
  picked: boolean
  /** The main session does it, also when the other tasks run in parallel */
  own: boolean
}

export interface ParallelPlan {
  tasks: PlanTask[]
  /** The text without the block */
  rest: string
}

/** "- [ ] (this session) T1: test it" → an own task that is not picked. */
function parseTask(line: string): PlanTask {
  const item = line.replace(MARKER_RE, '')
  const text = item.replace(CHECKBOX_RE, '').trim()
  return {
    text: text.replace(OWN_RE, ''),
    picked: !CHECKBOX_RE.test(item) || /^\s*\[x\]/i.test(item),
    own: OWN_RE.test(text),
  }
}

/** The proposed tasks in `text`. Null without a block of tasks. */
export function splitParallelPlan(text: string): ParallelPlan | null {
  const match = BLOCK_RE.exec(text)
  if (!match) return null
  const tasks = (match[1] ?? '')
    .split('\n')
    .map(parseTask)
    .filter(({ text }) => text)
  if (tasks.length === 0) return null
  const before = text.slice(0, match.index).trimEnd()
  const after = text.slice(match.index + match[0].length).trimStart()
  return { tasks, rest: [before, after].filter(Boolean).join('\n\n') }
}

/**
 * What the card shows of a part: "F1: fix the lease. Files: a.go" → title
 * "F1", detail "fix the lease." The files are only for the sub-session.
 */
export function splitPart(part: string): { title: string; detail: string } {
  const shown = part.replace(FILES_RE, '') || part
  const separator = shown.indexOf(': ')
  return separator > 0
    ? { title: shown.slice(0, separator), detail: shown.slice(separator + 2) }
    : { title: shown, detail: '' }
}

const TASK_ID = String.raw`(?:[A-Z]{1,4}\d{1,4}|\d{1,3})`
const TASK_IDS_RE = new RegExp(
  String.raw`^(${TASK_ID}(?:(?:, | and | & )${TASK_ID})*)\s+(?=\S)`
)

/** "MG3 and MG2 New changes" → ids "MG3, MG2", name "New changes" */
export function splitTaskIds(title: string): { ids: string; name: string } {
  const match = TASK_IDS_RE.exec(title)
  if (!match?.[1]) return { ids: '', name: title }
  return {
    ids: match[1].replace(/ and | & /g, ', '),
    name: title.slice(match[0].length),
  }
}

const FILES_LIST_RE = /\s\(?Files?: (.*?)\)?\.?\s*$/
const NO_FILES_RE = /^(?:none|nothing|no files?|no changes?|read[- ]only)\b/i

/**
 * The files of a part: "Files: src/a.go, `b.ts` (new)" → both paths, "Files:
 * none" → no paths. Null when Jean cannot read them: no list, or words or
 * patterns in place of paths.
 */
export function partFiles(part: string): string[] | null {
  const list = FILES_LIST_RE.exec(part)?.[1]?.trim()
  if (!list) return null
  if (NO_FILES_RE.test(list)) return []
  const files = list
    .split(',')
    .map(file =>
      file
        .replace(/\s\([^)]*\)?$/, '')
        .replace(/`/g, '')
        .trim()
    )
    .filter(Boolean)
  return files.length > 0 && files.every(file => /^[^\s*?]+$/.test(file))
    ? files
    : null
}

export const PARALLEL_REVIEW_MODES: readonly {
  value: ParallelReviewMode
  label: string
  description: string
}[] = [
  {
    value: 'off',
    label: 'Off',
    description: 'Only run the checks',
  },
  {
    value: 'parent',
    label: 'Parent session',
    description: 'Reviews all parts together',
  },
  {
    value: 'sub_sessions',
    label: 'Separate reviewers',
    description: 'One reviewer per part',
  },
]

export type ParallelReview =
  | { mode: 'off' | 'parent' }
  | {
      mode: 'sub_sessions'
      reviewer: DelegateAgent
      /** Set when the reviewers can be subagents of this session */
      subAgent?: SubAgentOverrides | null
    }

/** What a `delegate_task` target runs on. */
export interface DelegateAgent {
  model: string
  reasoning: { type: 'effort' | 'thinking'; value: string } | null
}

/** A model with its resolved level */
export interface ModelRun {
  backend: CliBackend
  model: string
  reasoning: DelegateAgent['reasoning']
}

/** What a subagent does not take over from its session. */
export interface SubAgentOverrides {
  model?: string
  effort?: string
}

/** Backends whose CLI has subagents that Jean shows in the Subagents panel. */
const SUB_AGENT_BACKENDS: ReadonlySet<CliBackend> = new Set(['claude', 'codex'])

const CLAUDE_FAMILY_RE = /^(?:claude-)?(opus|sonnet|haiku|fable)(?:-|$)/

/**
 * The Claude subagent tool takes a family ("opus"), which is the newest model
 * of that family. Null for a model that the family name does not select.
 */
function claudeFamily(model: string): string | null {
  const family = CLAUDE_FAMILY_RE.exec(model)?.[1]
  if (!family) return null
  const newest = modelOptions.find(
    ({ value }) => CLAUDE_FAMILY_RE.exec(value)?.[1] === family
  )?.value
  return model === family || model === newest ? family : null
}

/**
 * How a subagent of `session` runs `task`. Null when it must be a subsession:
 * another backend, a CLI without subagents, or a model or level that the
 * subagent would not get. Codex subagents only take over the model and level
 * of the session, because not every Codex version accepts others.
 */
export function subAgentFor(
  session: ModelRun & { provider?: string | null },
  task: ModelRun
): SubAgentOverrides | null {
  if (
    task.backend !== session.backend ||
    !SUB_AGENT_BACKENDS.has(task.backend)
  ) {
    return null
  }
  const sameLevel =
    task.reasoning?.type === session.reasoning?.type &&
    task.reasoning?.value === session.reasoning?.value
  const sameModel = task.model === session.model
  if (sameModel && sameLevel) return {}
  // A custom provider maps the families to its own models
  if (task.backend !== 'claude' || session.provider) return null
  if (task.reasoning?.type === 'thinking') return null
  const family = sameModel ? undefined : claudeFamily(task.model)
  if (family === null) return null
  return {
    ...(family && { model: family }),
    ...(task.reasoning && { effort: task.reasoning.value }),
  }
}

function describeOverrides({ model, effort }: SubAgentOverrides): string {
  const values = [
    model && `model \`${model}\``,
    effort && `effort \`${effort}\``,
  ].filter(Boolean)
  return (
    values.join(' and ') ||
    'the model and effort of this session (do not set them)'
  )
}

/** "Use x for each one.", or one entry per item when they differ. */
function modelsText(
  descriptions: string[],
  item: string,
  each: string
): string {
  return new Set(descriptions).size === 1
    ? `Use ${descriptions[0]} for every ${each}.`
    : `Use these models: ${descriptions.map((text, index) => `${item} ${index + 1}: ${text}`).join('; ')}.`
}

function describeAgent({ model, reasoning }: DelegateAgent): string {
  const level = reasoning
    ? ` and ${reasoning.type === 'thinking' ? 'thinkingLevel' : 'effortLevel'} \`${reasoning.value}\``
    : ''
  return `model \`${model}\`${level}`
}

function reviewSteps(
  review: ParallelReview,
  helper: 'subsession' | 'subagent' = 'subsession'
): string[] {
  switch (review.mode) {
    case 'off':
      return [
        'When the results arrive, run the checks. Do not review the changes.',
      ]
    case 'parent':
      return [
        'When the results arrive, review the changes together and run the checks. Do not start subagents or subsessions for the review.',
      ]
    case 'sub_sessions': {
      const start = review.subAgent
        ? `Start one more built-in subagent of your CLI per part that changed files, all in one message. Use ${describeOverrides(review.subAgent)} for every reviewer. Tell each reviewer not to change files.`
        : `Start one more \`delegate_task\` call with \`executionMode\` \`plan\`, one target per part that changed files. Use ${describeAgent(review.reviewer)} for every target.`
      const fix =
        helper === 'subagent'
          ? 'fix each confirmed problem'
          : 'send each confirmed problem to the subsession that made the change with `send_chat_message`, one time only'
      return [
        `When the results arrive, do not review the parts yourself. ${start} Give each reviewer the goal of the part, its files, and what must be true when it is done.`,
        `When the reviews arrive, ${fix}. Then check that the parts work together and run the checks.`,
      ]
    }
  }
}

interface PickedWork {
  /** The user's answer to the questions of the same message */
  answer?: string
  /** The user's own text, for the session and its tasks */
  note?: string
  /** The message has questions and the user picked no option */
  unanswered?: boolean
  /** For subsessions */
  parallel: { task: string; agent: DelegateAgent }[]
  /** For subagents of this session */
  subAgents?: { task: string; overrides: SubAgentOverrides }[]
  own: string[]
  /** Tasks that the user did not pick */
  cleared: string[]
  review: ParallelReview
}

const numbered = (tasks: string[]) =>
  tasks.map((task, index) => `${index + 1}. ${task}`).join('\n')

/** The tasks for the subagents of this session. Empty without such tasks. */
function subAgentSteps({ subAgents = [], review }: PickedWork): string[] {
  if (subAgents.length === 0) return []
  const models = subAgents.map(({ overrides }) => describeOverrides(overrides))
  return [
    'Run each of these tasks in its own built-in subagent of your CLI, not in a Jean subsession. I ask for these subagents explicitly:',
    numbered(subAgents.map(({ task }) => task)),
    `Start them together in one message. ${modelsText(models, 'task', 'subagent')} A subagent does not see this conversation: give it the goal, the known facts, its files and the result to report. If a task has "Files: none", tell its subagent not to change files. If two tasks change the same file, run them one after the other. If you cannot start all of them at once, start the others when one ends. Do not end your turn before all subagents are done.`,
    ...reviewSteps(review, 'subagent'),
  ]
}

/** What the user left out, so that the session does not start it. */
function leftOut({ answer, note, unanswered, cleared }: PickedWork): string[] {
  const blocks: string[] = []
  if (unanswered) {
    blocks.push(
      note
        ? 'I picked no option of the questions. Do not do work that is only in their options, unless my instructions ask for it.'
        : 'I did not answer the questions. Do not do work that is only in their options.'
    )
  }
  const unless = [answer && 'answer', note && 'instructions'].filter(Boolean)
  if (cleared.length > 0) {
    blocks.push(
      `Do not do these tasks now${unless.length > 0 ? `, unless my ${unless.join(' or ')} ${unless.length === 1 && answer ? 'asks' : 'ask'} for them` : ''}:`,
      cleared.map(task => `- ${splitPart(task).title}`).join('\n')
    )
  }
  return blocks
}

/** One target of the `start_parallel_tasks` command. */
export interface ParallelTarget {
  name: string
  task: string
  model: string
  effortLevel?: string
  thinkingLevel?: string
  files?: string[]
  /** The task changes no files */
  readOnly?: boolean
}

export interface ParallelStart {
  targets: ParallelTarget[]
  /** For the main session, together with the results */
  note: string
}

/**
 * The arguments to start the parts at once, without a turn of the main session.
 * Null when that session must think first: an answer or the user's own text can
 * change the tasks, or a part has no clear list of files. The tasks of this session are not in it: see
 * `ownTasksMessage`.
 */
export function directStart(work: PickedWork): ParallelStart | null {
  if (work.answer || work.note || work.parallel.length === 0) return null
  const hasMessage = ownTasksMessage(work) !== null
  const targets: ParallelTarget[] = []
  for (const { task, agent } of work.parallel) {
    const files = partFiles(task)
    if (!files) return null
    const { title, detail } = splitPart(task)
    targets.push({
      name: title,
      task: detail ? `${title}: ${detail}` : title,
      model: agent.model,
      ...(agent.reasoning && {
        [agent.reasoning.type === 'thinking' ? 'thinkingLevel' : 'effortLevel']:
          agent.reasoning.value,
      }),
      ...(files.length > 0 ? { files } : { readOnly: true }),
    })
  }
  return {
    targets,
    note: [
      `I started these subsessions from your next steps${hasMessage ? '' : ', and Jean did not tell you then'}. All their results have arrived now.`,
      ...reviewSteps(work.review),
      ...(work.own.length > 0
        ? ['Then do the tasks of this session that waited for these results.']
        : []),
      ...(hasMessage ? [] : leftOut(work)),
    ].join('\n\n'),
  }
}

/**
 * The user message for the tasks and subagents of this session, after
 * `directStart` started the parts. Null without such work.
 */
export function ownTasksMessage(work: PickedWork): string | null {
  const subAgents = subAgentSteps(work)
  if (work.own.length + subAgents.length === 0) return null
  return [
    ...subAgents,
    ...(work.own.length > 0
      ? [
          'Do these tasks yourself in this session, one after the other. Do not start subsessions for them:',
          numbered(work.own),
        ]
      : []),
    'Jean already started these other tasks in subsessions. Do not do them or start them again, and do not change their files while they run:',
    work.parallel.map(({ task }) => `- ${task}`).join('\n'),
    'Jean sends you all their results in one message when the last one ends. Do not wait or poll for them. If a task above needs these results, changes the same files, or changes the branch (merge, commit, PR), do it after that message: say that it waits, and end your turn.',
    ...leftOut(work),
  ].join('\n\n')
}

/**
 * The user message for the picked tasks. `parallel` tasks go to one
 * subsession each, `subAgents` tasks to one subagent each, and `own` tasks stay
 * in this session. It also says what the user left out, so that the session
 * does not start it or do work twice.
 */
export function planMessage(work: PickedWork): string {
  const { answer, note, parallel, subAgents = [], own, review } = work
  const delegated = parallel.length + subAgents.length
  const blocks = answer ? [answer] : []
  if (note) {
    blocks.push(
      note,
      ...(delegated + own.length > 0
        ? [
            `The text above is my own instruction. Apply it to the tasks below${delegated > 0 ? ' and tell each subsession and subagent the parts of it that it needs' : ''}. If it asks for more work, do that too.`,
          ]
        : [])
    )
  }

  if (parallel.length > 0) {
    const models = parallel.map(({ agent }) => describeAgent(agent))
    blocks.push(
      'Run these parts in parallel:',
      numbered(parallel.map(({ task }) => task)),
      `Start them with one Jean MCP \`delegate_task\` call, one target per part. ${modelsText(models, 'part', 'target')} List the files of each part, so that all parts can edit. Use absolute paths for files outside this worktree.`,
      ...reviewSteps(review)
    )
  }
  if (subAgents.length > 0) {
    if (parallel.length > 0) {
      blocks.push(
        'In the same turn, after that call and before you end the turn, also start subagents.'
      )
    }
    blocks.push(...subAgentSteps(work))
  }
  if (own.length > 0) {
    blocks.push(
      delegated > 0
        ? 'Do these tasks yourself in this session, not in a subagent or subsession. Do a task before you start the parts if a part needs its result. Do the other tasks after the results arrive:'
        : 'Do these tasks yourself in this session, one after the other. Do not start subsessions for them:',
      numbered(own)
    )
  }
  if (answer && delegated + own.length > 0) {
    blocks.push(
      'Do each item only once, also when an answer and a task describe the same work. If an answer changes a task or makes it unnecessary, change or drop that task. If a task needs work from an answer, do that work first.'
    )
  }
  blocks.push(...leftOut(work))
  return blocks.join('\n\n')
}

/**
 * `text` with the tasks as a readable list. For messages without the card, where
 * the block would show as code.
 */
export function nextStepsAsText(text: string): string {
  const tasks = splitParallelPlan(text)?.tasks
  if (!tasks) return text
  const items = tasks.map(task => {
    const { title, detail } = splitPart(task.text)
    return `- ${title}${detail && `: ${detail}`}${task.own ? ' (this session)' : ''}`
  })
  return text.replace(BLOCK_RE, () =>
    ['**Next steps**', '', ...items].join('\n')
  )
}

/** A typed answer: "2", "1, 3", "1 and 2", "2. List", "option 1: but later" */
const TYPED_ANSWER_RE =
  /^\s*(?:option\s+)?\d{1,2}\s*(?:$|[.,):;&+]|(?:and\s+)?\d)/i

/**
 * True when `reply`, the next user message, answers the questions of a message
 * or starts its tasks.
 */
export function nextStepsUsed(
  questions: InlineQuestion[],
  tasks: PlanTask[],
  reply: string
): boolean {
  return (
    (questions.length > 0 && TYPED_ANSWER_RE.test(reply)) ||
    questions.some(q =>
      q.options.some((option, index) =>
        reply.includes(`${q.question}\n${index + 1}. ${option}`)
      )
    ) ||
    (tasks.length > 0 && parseParallelStart(reply) !== null) ||
    tasks.some(({ text }) => reply.includes(text))
  )
}
