/**
 * Hand reasoning options to the upstream provider that serves a gateway model.
 *
 * The gateway forwards `providerOptions.<provider>` to that provider and reads
 * `providerOptions.gateway` for routing only, so reasoning left there is silently ignored.
 * It may fail over between providers, so every eligible one needs its own native entry.
 */
import type { JSONObject, SharedV3ProviderOptions } from '@ai-sdk/provider'
import { isPlainObject, omit, pick } from 'es-toolkit'

import { getVercelGatewayCreator, resolveVercelGatewayReasoningFormat } from '@shared/data/presets/gatewayChatRouting'

const REASONING_KEYS = ['reasoningEffort', 'thinking', 'effort', 'sendReasoning', 'thinkingConfig'] as const

/** Creators whose serving-provider slug differs from the prefix in the model id. */
const CREATOR_NAMESPACE: Readonly<Record<string, string>> = { spacexai: 'xai' }

/** Hosts of third-party models whose AI SDK provider reads `reasoningEffort` from its own namespace. */
const SHARED_HOST_NAMESPACES = ['baseten', 'cerebras', 'deepinfra', 'fireworks', 'groq', 'togetherai']

const BEDROCK_EFFORTS: ReadonlySet<unknown> = new Set(['low', 'medium', 'high', 'xhigh', 'max'])

function toBedrockReasoningConfig({ thinking, effort }: JSONObject): JSONObject | undefined {
  if (!isPlainObject(thinking)) return undefined
  const { type, budgetTokens, display } = thinking as JSONObject
  if (type === 'enabled') return { type, ...(budgetTokens !== undefined && { budgetTokens }) }
  if (type === 'disabled') return { type }
  if (type !== 'adaptive') return undefined
  return {
    type,
    ...(display !== undefined && { display }),
    ...(BEDROCK_EFFORTS.has(effort) && { maxReasoningEffort: effort })
  }
}

function toNativeNamespaces(modelId: string, reasoning: JSONObject): Record<string, JSONObject> {
  const format = resolveVercelGatewayReasoningFormat(modelId)
  if (format === 'anthropic') {
    const native = pick(reasoning, ['thinking', 'effort', 'sendReasoning'])
    const reasoningConfig = toBedrockReasoningConfig(reasoning)
    // Vertex serves Claude through the Anthropic adapter, which reads the `anthropic` namespace.
    return { anthropic: native, ...(reasoningConfig && { bedrock: { reasoningConfig } }) }
  }
  if (format === 'gemini') {
    const native = pick(reasoning, ['thinkingConfig'])
    return { google: native, vertex: native }
  }

  const creator = getVercelGatewayCreator(modelId)
  const { reasoningEffort } = reasoning
  if (!creator || reasoningEffort === undefined) return {}

  const native = { reasoningEffort }
  const namespaces: Record<string, JSONObject> = {
    [CREATOR_NAMESPACE[creator] ?? creator]: native
  }
  for (const host of SHARED_HOST_NAMESPACES) namespaces[host] = native
  // Azure falls back to the `openai` namespace; Bedrock has its own shape.
  if (creator === 'openai' && BEDROCK_EFFORTS.has(reasoningEffort)) {
    namespaces.bedrock = { reasoningConfig: { maxReasoningEffort: reasoningEffort } }
  }
  return namespaces
}

/** Move reasoning out of `gateway`; values already set in a native namespace win. */
export function routeGatewayReasoningOptions(
  modelId: string,
  providerOptions: SharedV3ProviderOptions | undefined
): SharedV3ProviderOptions | undefined {
  const gateway = providerOptions?.gateway
  if (!providerOptions || !isPlainObject(gateway)) return providerOptions

  const reasoning = pick(
    gateway,
    REASONING_KEYS.filter((key) => Object.hasOwn(gateway, key))
  )
  if (Object.keys(reasoning).length === 0) return providerOptions

  const routed: SharedV3ProviderOptions = omit(providerOptions, ['gateway'])
  const routing = omit(gateway, [...REASONING_KEYS])
  if (Object.keys(routing).length > 0) routed.gateway = routing

  for (const [namespace, options] of Object.entries(toNativeNamespaces(modelId, reasoning))) {
    if (Object.keys(options).length > 0) routed[namespace] = { ...options, ...routed[namespace] }
  }
  return routed
}
