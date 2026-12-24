import { isDeepStrictEqual } from 'node:util'

import { getAgentConfigToolKind } from '@shared/ai/agentConfigToolKind'

/**
 * Whether `updated` is the approved input of an Agent configuration tool plus the host's execution token.
 * Every other field must be unchanged. The tool itself checks that the token names a live approved plan.
 */
export function isConfigExecutionInput(
  server: string,
  tool: string,
  original: Readonly<Record<string, unknown>>,
  updated: Readonly<Record<string, unknown>>
): boolean {
  if (!getAgentConfigToolKind(server, tool)) return false
  const { cherryApprovalExecution: token, ...rest } = updated
  return typeof token === 'string' && isDeepStrictEqual(rest, original)
}
