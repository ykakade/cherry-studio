import { isToolUIPart } from 'ai'
import { estimateTokenCount } from 'tokenx'

import type { CherryMessagePart, MessageStats } from '@shared/data/types/message'
import { hasClearContextPart } from '@shared/data/types/uiParts'

export interface LiveContextPathRow {
  role: string
  data: { parts?: readonly CherryMessagePart[] }
  stats?: Pick<MessageStats, 'contextTokens'> | null
}

/** The composer re-renders when its reading changes, so estimates advance in coarse steps. */
const ESTIMATE_STEP_TOKENS = 100

export const roundContextEstimate = (tokens: number): number =>
  Math.ceil(tokens / ESTIMATE_STEP_TOKENS) * ESTIMATE_STEP_TOKENS

/** Count the text and tool payloads that reach the model. Media and `data-*` parts are left out. */
export function estimatePartsTokens(parts: readonly CherryMessagePart[]): number {
  let tokens = 0
  for (const part of parts) {
    if (part.type === 'text' || part.type === 'reasoning') tokens += estimateTokenCount(part.text)
    else if (isToolUIPart(part)) {
      if (part.input !== undefined) tokens += estimateTokenCount(JSON.stringify(part.input))
      if (part.output !== undefined) tokens += estimateTokenCount(JSON.stringify(part.output))
    }
  }
  return tokens
}

/**
 * Context already occupied when a reply starts, given the path above that reply.
 *
 * Starts from the latest provider-reported count and estimates only the rows after it. Returns null
 * when earlier replies carry no count: estimating a whole history locally drifts too far to show.
 */
export function estimateContextBeforeReply(
  path: readonly LiveContextPathRow[],
  hasEarlierRows: boolean
): number | null {
  const lastClearIndex = path.findLastIndex((row) => hasClearContextPart(row.data.parts))
  const rows = path.slice(lastClearIndex + 1)
  const reportedIndex = rows.findLastIndex(
    (row) => row.role === 'assistant' && typeof row.stats?.contextTokens === 'number'
  )
  if (reportedIndex < 0 && ((hasEarlierRows && lastClearIndex < 0) || rows.some((row) => row.role === 'assistant'))) {
    return null
  }
  return rows
    .slice(reportedIndex + 1)
    .reduce(
      (sum, row) => sum + estimatePartsTokens(row.data.parts ?? []),
      rows[reportedIndex]?.stats?.contextTokens ?? 0
    )
}

/** Add the streamed reply to the context it started from. A finished fold replaces that starting point. */
export function estimateLiveContextTokens(
  contextBeforeReply: number | null,
  replyParts: readonly CherryMessagePart[]
): number | null {
  const foldIndex = replyParts.findLastIndex(
    (part) => part.type === 'data-compaction-anchor' && part.data.status === 'done'
  )
  const fold = replyParts[foldIndex]
  const base = fold?.type === 'data-compaction-anchor' ? (fold.data.postTokens ?? null) : contextBeforeReply
  return base === null ? null : base + estimatePartsTokens(replyParts.slice(foldIndex + 1))
}
