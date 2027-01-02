import { expect, it } from 'vitest'
import { streamingChoices } from './compact-reply'

it('keeps the question while tasks stream and shows tasks at the closing fence', () => {
  const question = '## Recap\n\nReady.\n\nWhich view?\n1. Grid\n2. List'
  const tasks = '\n\n```parallel\n[x] F1: Fix layout. Files: a.ts\n'
  expect(streamingChoices(tasks)).toBeNull()
  const pending = streamingChoices(question + tasks)
  expect(pending?.inlineQuestion?.questions[0]?.options).toEqual([
    'Grid',
    'List',
  ])
  expect(pending?.planTasks).toBeNull()
  const ready = streamingChoices(question + tasks + '```')
  expect(ready?.planTasks?.[0]?.text).toBe('F1: Fix layout. Files: a.ts')
  expect(ready?.inlineQuestion).toEqual(pending?.inlineQuestion)
  expect(ready?.latestText).toBe('## Recap\n\nReady.')
  expect(streamingChoices(tasks + '```')?.planTasks).toEqual(ready?.planTasks)
})
