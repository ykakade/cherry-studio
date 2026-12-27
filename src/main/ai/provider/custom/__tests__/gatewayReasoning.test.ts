import type { LanguageModelV3CallOptions } from '@ai-sdk/provider'
import { describe, expect, it } from 'vitest'

import { projectRuntimeReasoning, providerRegistryService } from '@data/services/ProviderRegistryService'
import { buildResolvedReasoningProviderOptions } from '@main/ai/utils/options'
import { resolveReasoningInvocation } from '@main/ai/utils/reasoningSerializers'
import { ENDPOINT_TYPE, type Model, MODEL_CAPABILITY, type RuntimeReasoning } from '@shared/data/types/model'
import type { ReasoningEffortOption } from '@shared/types/aiSdk'

import { createGatewayWithImageModel } from '../gateway/gatewayProvider'

type ProviderOptions = LanguageModelV3CallOptions['providerOptions']

const endpointType = ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS
const EFFORTS: RuntimeReasoning['controls'] = [
  { kind: 'toggle' },
  { kind: 'effort', values: ['none', 'low', 'medium', 'high', 'max'] }
]

/** Send one call through the real gateway SDK and return the `providerOptions` on the wire. */
async function sendProviderOptions(modelId: string, providerOptions: ProviderOptions, entryPoint = 'languageModel') {
  const bodies: Record<string, any>[] = []
  const provider = createGatewayWithImageModel({
    apiKey: 'test-key',
    baseURL: 'https://gateway.test/v3/ai',
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(init!.body as string))
      return Response.json({ content: [], finishReason: { unified: 'stop' }, usage: {}, warnings: [] })
    }
  })
  await provider[entryPoint as 'languageModel' | 'chat'](modelId).doGenerate({
    prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    providerOptions
  })
  return bodies[0].providerOptions
}

/** The options Cherry emits for a user's selection, resolved against the shipped registry. */
function emitReasoning(apiModelId: string, selection: ReasoningEffortOption, controls = EFFORTS) {
  const model: Model = {
    id: `gateway::${apiModelId}`,
    providerId: 'gateway',
    apiModelId,
    name: apiModelId,
    capabilities: [MODEL_CAPABILITY.REASONING],
    reasoning: { controls, selectableEfforts: [] },
    maxOutputTokens: 32_000,
    supportsStreaming: true,
    isEnabled: true,
    isHidden: false
  }
  const profile = providerRegistryService.resolveReasoningProfile(
    { id: 'gateway', defaultChatEndpoint: endpointType },
    model,
    endpointType
  )
  return buildResolvedReasoningProviderOptions({
    aiSdkProviderId: 'gateway',
    providerOptionsKey: 'gateway',
    endpointType,
    reasoning: resolveReasoningInvocation({
      selection,
      model: { ...model, reasoning: projectRuntimeReasoning(profile.support!, profile.wire) },
      profile: profile.wire,
      maxTokens: model.maxOutputTokens
    })
  }) as ProviderOptions
}

describe('Gateway reasoning from selection to request body', () => {
  it.each(['languageModel', 'chat'])('sends effort to the upstream provider via %s', async (entryPoint) => {
    const modelId = 'subquadratic/subq-savant-1.5'
    const sent = await sendProviderOptions(modelId, emitReasoning(modelId, 'max'), entryPoint)

    expect(sent.subquadratic).toEqual({ reasoningEffort: 'max' })
    expect(sent).not.toHaveProperty('gateway')
  })

  it('covers the shared hosts an open-weight model can be routed to', async () => {
    const modelId = 'deepseek/deepseek-v4.1-flash'
    const sent = await sendProviderOptions(modelId, emitReasoning(modelId, 'high'))

    expect(sent.deepseek).toEqual({ reasoningEffort: 'high' })
    expect(sent.baseten).toEqual({ reasoningEffort: 'high' })
    expect(sent.fireworks).toEqual({ reasoningEffort: 'high' })
  })

  it('names the serving provider when it differs from the creator', async () => {
    const sent = await sendProviderOptions('spacexai/grok-5', { gateway: { reasoningEffort: 'low' } })
    expect(sent.xai).toEqual({ reasoningEffort: 'low' })
    expect(sent).not.toHaveProperty('spacexai')
  })

  it('gives OpenAI models the OpenAI and Bedrock shapes', async () => {
    const sent = await sendProviderOptions('openai/gpt-5.6-terra', emitReasoning('openai/gpt-5.6-terra', 'high'))
    expect(sent.openai).toEqual({ reasoningEffort: 'high' })
    expect(sent.bedrock).toEqual({ reasoningConfig: { maxReasoningEffort: 'high' } })
  })

  it('uses adaptive thinking for current Claude models on Anthropic and Bedrock', async () => {
    const modelId = 'anthropic/claude-opus-4.8'
    const sent = await sendProviderOptions(modelId, emitReasoning(modelId, 'high'))

    expect(sent.anthropic).toMatchObject({ thinking: { type: 'adaptive' }, effort: 'high' })
    expect(sent.bedrock).toMatchObject({ reasoningConfig: { type: 'adaptive', maxReasoningEffort: 'high' } })
  })

  it('uses a token budget for Claude 4.5, which rejects adaptive thinking', async () => {
    const modelId = 'anthropic/claude-opus-4.5'
    const sent = await sendProviderOptions(modelId, emitReasoning(modelId, 'high'))

    expect(sent.anthropic.thinking).toEqual({ type: 'enabled', budgetTokens: expect.any(Number) })
    expect(sent.anthropic).not.toHaveProperty('effort')
    expect(sent.bedrock.reasoningConfig).toEqual(sent.anthropic.thinking)
  })

  it('turns Claude thinking off on both providers', async () => {
    const modelId = 'anthropic/claude-opus-4.5'
    const sent = await sendProviderOptions(modelId, emitReasoning(modelId, 'none'))

    expect(sent.anthropic.thinking).toEqual({ type: 'disabled' })
    expect(sent.bedrock.reasoningConfig).toEqual({ type: 'disabled' })
  })

  it.each([
    ['google/gemini-3.6-flash', { includeThoughts: true, thinkingLevel: 'high' }],
    ['google/gemini-2.5-flash', { includeThoughts: true, thinkingBudget: expect.any(Number) }]
  ])('uses the native thinking config of %s for Google and Vertex', async (modelId, thinkingConfig) => {
    const sent = await sendProviderOptions(modelId, emitReasoning(modelId, 'high'))
    expect(sent).toEqual({ google: { thinkingConfig }, vertex: { thinkingConfig } })
  })
})

describe('Gateway reasoning precedence', () => {
  it('keeps routing options under gateway', async () => {
    const sent = await sendProviderOptions('openai/gpt-5.6-terra', {
      gateway: { order: ['azure'], reasoningEffort: 'low' }
    })
    expect(sent.gateway).toEqual({ order: ['azure'] })
  })

  it('lets options the user set in a native namespace win', async () => {
    const sent = await sendProviderOptions('openai/gpt-5.6-terra', {
      gateway: { reasoningEffort: 'low' },
      openai: { reasoningEffort: 'high', reasoningSummary: 'detailed' }
    })
    expect(sent.openai).toEqual({ reasoningEffort: 'high', reasoningSummary: 'detailed' })
  })

  it('leaves requests without reasoning unchanged', async () => {
    const providerOptions = { gateway: { sort: 'cost' }, openai: { user: 'u1' } }
    expect(await sendProviderOptions('openai/gpt-5.6-terra', providerOptions)).toEqual(providerOptions)
    expect(await sendProviderOptions('openai/gpt-5.6-terra', undefined)).toBeUndefined()
  })
})
