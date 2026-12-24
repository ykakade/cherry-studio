import { estimateTokenCount } from 'tokenx'
import { describe, expect, it } from 'vitest'

import type { CherryMessagePart } from '@shared/data/types/message'
import { createClearContextPart } from '@shared/data/types/uiParts'

import {
  estimateContextBeforeReply,
  estimateLiveContextTokens,
  estimatePartsTokens,
  type LiveContextPathRow
} from '../liveContextUsage'

const PROMPT = 'Summarize the release notes for the next version.'
const REPLY = 'The next version adds a live context meter.'
const text = (value: string): CherryMessagePart => ({ type: 'text', text: value })
const user = (value: string): LiveContextPathRow => ({ role: 'user', data: { parts: [text(value)] } })
const assistant = (contextTokens?: number): LiveContextPathRow => ({
  role: 'assistant',
  data: { parts: [text(REPLY)] },
  stats: contextTokens === undefined ? null : { contextTokens }
})
const fold = (status: 'compacting' | 'done', postTokens?: number): CherryMessagePart => ({
  type: 'data-compaction-anchor',
  data: { status, phase: 'in-loop', postTokens }
})

describe('estimatePartsTokens', () => {
  it('counts text, reasoning and tool payloads but not parts the model never receives', () => {
    const input = { query: 'context usage' }
    const output = { results: ['first', 'second'] }
    const tool = {
      type: 'tool-search',
      toolCallId: 'call-1',
      state: 'output-available',
      input,
      output
    } as CherryMessagePart
    const file = {
      type: 'file',
      mediaType: 'image/png',
      url: `data:image/png;base64,${'A'.repeat(10_000)}`
    } as CherryMessagePart

    expect(
      estimatePartsTokens([text(PROMPT), { type: 'reasoning', text: REPLY }, tool, file, createClearContextPart()])
    ).toBe(
      estimateTokenCount(PROMPT) +
        estimateTokenCount(REPLY) +
        estimateTokenCount(JSON.stringify(input)) +
        estimateTokenCount(JSON.stringify(output))
    )
  })
})

describe('estimateContextBeforeReply', () => {
  it('adds only the rows after the latest reported count, even when older pages are not loaded', () => {
    const path = [user(PROMPT.repeat(50)), assistant(4_000), user(PROMPT), assistant(9_000), user(PROMPT)]
    expect(estimateContextBeforeReply(path, true)).toBe(9_000 + estimateTokenCount(PROMPT))
  })

  it('estimates the first exchange, which has no earlier reply to start from', () => {
    expect(estimateContextBeforeReply([user(PROMPT)], false)).toBe(estimateTokenCount(PROMPT))
  })

  it('does not guess a history whose earlier replies carry no count', () => {
    expect(estimateContextBeforeReply([user(PROMPT), assistant(), user(PROMPT)], false)).toBeNull()
    expect(estimateContextBeforeReply([user(PROMPT)], true)).toBeNull()
  })

  it('ignores counts from before a cleared context', () => {
    const cleared: LiveContextPathRow = { role: 'user', data: { parts: [createClearContextPart()] } }
    expect(estimateContextBeforeReply([user(PROMPT), assistant(9_000), cleared, user(PROMPT)], true)).toBe(
      estimateTokenCount(PROMPT)
    )
  })
})

describe('estimateLiveContextTokens', () => {
  it('grows with the streamed reply', () => {
    expect(estimateLiveContextTokens(9_000, [])).toBe(9_000)
    expect(estimateLiveContextTokens(9_000, [text(REPLY)])).toBe(9_000 + estimateTokenCount(REPLY))
    expect(estimateLiveContextTokens(null, [text(REPLY)])).toBeNull()
  })

  it('restarts from the compacted size once a fold finishes', () => {
    const before = text(PROMPT.repeat(50))
    expect(estimateLiveContextTokens(90_000, [before, fold('done', 12_000), text(REPLY)])).toBe(
      12_000 + estimateTokenCount(REPLY)
    )
    expect(estimateLiveContextTokens(90_000, [fold('compacting')])).toBe(90_000)
    expect(estimateLiveContextTokens(90_000, [fold('done'), text(REPLY)])).toBeNull()
  })
})
