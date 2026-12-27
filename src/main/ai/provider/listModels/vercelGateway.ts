/**
 * Translate a Vercel AI Gateway `/v1/models` entry into v2 model metadata.
 *
 * The SDK-facing `/v3/ai/config` list carries no limits, modalities or reasoning controls;
 * the public OpenAI-compatible catalog declares all of them for the same model ids.
 */
import type * as z from 'zod'

import {
  deriveLegacyReasoningFields,
  REASONING_EFFORT,
  REASONING_FORMAT_PROFILES,
  type ReasoningControl,
  type ReasoningEffort
} from '@cherrystudio/provider-registry'
import { projectRuntimeReasoning } from '@main/data/services/ProviderRegistryService'
import {
  CURRENCY,
  type InputTokenPricingTier,
  MODALITY,
  type Model,
  MODEL_CAPABILITY,
  type PricingTier,
  type RuntimeModelPricing,
  type RuntimeReasoning
} from '@shared/data/types/model'

import type { VercelGatewayCatalogResponseSchema } from '../listModelsSchemas'

export type VercelGatewayCatalogEntry = z.infer<typeof VercelGatewayCatalogResponseSchema>['data'][number]
type CatalogPricing = NonNullable<VercelGatewayCatalogEntry['pricing']>
type CatalogPricingTiers = CatalogPricing['input_tiers']
type Capability = Model['capabilities'][number]

const KNOWN_EFFORTS: ReadonlySet<string> = new Set(Object.values(REASONING_EFFORT))
const KNOWN_MODALITIES: ReadonlySet<string> = new Set(Object.values(MODALITY))

const TYPE_CAPABILITY: Readonly<Record<string, Capability>> = {
  embedding: MODEL_CAPABILITY.EMBEDDING,
  reranking: MODEL_CAPABILITY.RERANK,
  image: MODEL_CAPABILITY.IMAGE_GENERATION,
  video: MODEL_CAPABILITY.VIDEO_GENERATION,
  speech: MODEL_CAPABILITY.AUDIO_GENERATION,
  transcription: MODEL_CAPABILITY.AUDIO_TRANSCRIPT
}

// `image-generation` is absent: on language models that tag marks a hosted tool, not image output.
const LANGUAGE_TAG_CAPABILITY: Readonly<Record<string, Capability>> = {
  reasoning: MODEL_CAPABILITY.REASONING,
  'tool-use': MODEL_CAPABILITY.FUNCTION_CALL,
  vision: MODEL_CAPABILITY.IMAGE_RECOGNITION,
  'audio-input': MODEL_CAPABILITY.AUDIO_RECOGNITION,
  'video-input': MODEL_CAPABILITY.VIDEO_RECOGNITION,
  'file-input': MODEL_CAPABILITY.FILE_INPUT,
  'structured-output': MODEL_CAPABILITY.STRUCTURED_OUTPUT
}

function toCapabilities(entry: VercelGatewayCatalogEntry): Capability[] {
  if (entry.type !== 'language') {
    const capability = entry.type && Object.hasOwn(TYPE_CAPABILITY, entry.type) ? TYPE_CAPABILITY[entry.type] : null
    return capability ? [capability] : []
  }

  const capabilities = new Set<Capability>()
  for (const tag of entry.tags ?? []) {
    if (Object.hasOwn(LANGUAGE_TAG_CAPABILITY, tag)) capabilities.add(LANGUAGE_TAG_CAPABILITY[tag])
  }
  if (entry.reasoning_options?.length) capabilities.add(MODEL_CAPABILITY.REASONING)
  if (entry.modalities?.output?.includes(MODALITY.IMAGE)) capabilities.add(MODEL_CAPABILITY.IMAGE_GENERATION)
  return [...capabilities]
}

/** `pdf` has no v2 modality; the `file-input` capability already represents it. */
function toModalities(values: string[] | undefined): Model['inputModalities'] {
  const known = (values ?? []).filter((value) => KNOWN_MODALITIES.has(value))
  return known.length > 0 ? ([...new Set(known)] as Model['inputModalities']) : undefined
}

function toReasoning(entry: VercelGatewayCatalogEntry): RuntimeReasoning | undefined {
  const controls: ReasoningControl[] = []
  for (const option of entry.reasoning_options ?? []) {
    if (option.type === 'toggle') {
      controls.push({ kind: 'toggle' })
    } else if (option.type === 'effort') {
      const values = [...new Set(option.values ?? [])].filter((value): value is ReasoningEffort =>
        KNOWN_EFFORTS.has(value)
      )
      if (values.length > 0) controls.push({ kind: 'effort', values })
    } else if (option.type === 'budget_tokens' && option.min !== undefined && option.max) {
      // An open-ended budget cannot be scaled into tiers, so only a complete range is a control.
      controls.push({ kind: 'budget', min: option.min, max: option.max })
    }
  }
  if (controls.length === 0) return undefined
  return projectRuntimeReasoning(
    { controls, ...deriveLegacyReasoningFields(controls) },
    REASONING_FORMAT_PROFILES['openai-chat'].wire
  )
}

/** The catalog quotes USD per token as a decimal string. */
function toPrice(perToken: string | undefined): PricingTier | undefined {
  if (!perToken?.trim()) return undefined
  const value = Number(perToken)
  if (!Number.isFinite(value) || value < 0) return undefined
  // Rounding removes the binary noise of `0.0000003 * 1e6`.
  return { perMillionTokens: Number((value * 1_000_000).toPrecision(12)), currency: CURRENCY.USD }
}

/** The rate in force at `minTokens`; dimensions the catalog does not tier keep their flat rate. */
function priceAt(tiers: CatalogPricingTiers, minTokens: number, flat: PricingTier | undefined) {
  const tier = (tiers ?? []).filter((candidate) => (candidate.min ?? 0) <= minTokens).at(-1)
  return toPrice(tier?.cost) ?? flat
}

function toPricing(pricing: VercelGatewayCatalogEntry['pricing']): RuntimeModelPricing | undefined {
  const input = toPrice(pricing?.input)
  const output = toPrice(pricing?.output)
  if (!pricing || !input || !output) return undefined
  const cacheRead = toPrice(pricing.input_cache_read)
  const cacheWrite = toPrice(pricing.input_cache_write)

  const thresholds = [...(pricing.input_tiers ?? []), ...(pricing.output_tiers ?? [])].flatMap(({ min }) =>
    min && Number.isSafeInteger(min) && min > 0 ? [min] : []
  )
  const inputTokenTiers = [...new Set(thresholds)]
    .sort((a, b) => a - b)
    .map((minInputTokens): InputTokenPricingTier => {
      const tierCacheRead = priceAt(pricing.input_cache_read_tiers, minInputTokens, cacheRead)
      const tierCacheWrite = priceAt(pricing.input_cache_write_tiers, minInputTokens, cacheWrite)
      return {
        minInputTokens,
        input: priceAt(pricing.input_tiers, minInputTokens, input) ?? input,
        output: priceAt(pricing.output_tiers, minInputTokens, output) ?? output,
        ...(tierCacheRead ? { cacheRead: tierCacheRead } : {}),
        ...(tierCacheWrite ? { cacheWrite: tierCacheWrite } : {})
      }
    })

  return {
    input,
    output,
    ...(cacheRead ? { cacheRead } : {}),
    ...(cacheWrite ? { cacheWrite } : {}),
    ...(inputTokenTiers.length > 0 ? { inputTokenTiers } : {})
  }
}

/** Metadata the gateway declares for a model; fields it leaves out are omitted, never defaulted. */
export function parseVercelGatewayMetadata(entry: VercelGatewayCatalogEntry): Partial<Model> {
  const inputModalities = toModalities(entry.modalities?.input)
  const outputModalities = toModalities(entry.modalities?.output)
  const reasoning = toReasoning(entry)
  const pricing = toPricing(entry.pricing)
  return {
    capabilities: toCapabilities(entry),
    // The catalog reports 0 for models without a token limit.
    ...(entry.context_window ? { contextWindow: entry.context_window } : {}),
    ...(entry.max_tokens ? { maxOutputTokens: entry.max_tokens } : {}),
    ...(inputModalities ? { inputModalities } : {}),
    ...(outputModalities ? { outputModalities } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(pricing ? { pricing } : {})
  }
}
