/**
 * Vercel AI Gateway (`gateway`) provider, wrapped so Gemini chat-image models
 * generate images through the language API instead of the gateway's
 * `/image-model` route (which rejects them — see gatewayImageModel.ts), and
 * reasoning options reach the upstream provider (see gatewayReasoning.ts).
 */
import { createGateway, type GatewayProvider, type GatewayProviderSettings } from '@ai-sdk/gateway'
import { wrapImageModel, wrapLanguageModel } from 'ai'
import { isPlainObject } from 'es-toolkit'

import { withoutTrailingSlash } from '@shared/utils/api'

import { createGatewayGeminiImageModel, isGatewayGeminiImageModel } from './gatewayImageModel'
import { routeGatewayReasoningOptions } from './gatewayReasoning'

export type { GatewayProviderSettings }

export function createGatewayWithImageModel(settings: GatewayProviderSettings = {}): GatewayProvider {
  // Saved copies of the former preset override the registry. Let the SDK pick its native endpoint.
  const provider = createGateway(
    withoutTrailingSlash(settings.baseURL ?? '') === 'https://ai-gateway.vercel.sh/v1/ai'
      ? { ...settings, baseURL: undefined }
      : settings
  )
  const baseImageModel = provider.imageModel.bind(provider)
  const baseLanguageModel = provider.languageModel.bind(provider)

  const languageModel: GatewayProvider['languageModel'] = (modelId) =>
    wrapLanguageModel({
      model: baseLanguageModel(modelId),
      middleware: {
        specificationVersion: 'v3',
        transformParams: async ({ params }) => ({
          ...params,
          providerOptions: routeGatewayReasoningOptions(modelId, params.providerOptions)
        })
      }
    })

  const imageModel = (modelId: string) =>
    isGatewayGeminiImageModel(modelId)
      ? createGatewayGeminiImageModel(baseLanguageModel(modelId), modelId)
      : wrapImageModel({
          model: baseImageModel(modelId),
          middleware: {
            specificationVersion: 'v3',
            transformParams: async ({ params }) => {
              const { providerOptions } = params
              if (
                !modelId.startsWith('openai/') ||
                !isPlainObject(providerOptions) ||
                !isPlainObject(providerOptions.gateway) ||
                ('openai' in providerOptions && !isPlainObject(providerOptions.openai))
              ) {
                return params
              }

              const gateway = { ...providerOptions.gateway }
              const migrated: typeof gateway = {}
              for (const key of ['quality', 'background', 'moderation', 'style', 'outputFormat', 'outputCompression']) {
                if (Object.hasOwn(providerOptions.gateway, key)) {
                  migrated[key] = providerOptions.gateway[key]
                  delete gateway[key]
                }
              }
              if (Object.keys(migrated).length === 0) return params

              const normalized: typeof providerOptions = {
                ...providerOptions,
                openai: { ...migrated, ...providerOptions.openai }
              }
              delete normalized.gateway
              if (Object.keys(gateway).length > 0) normalized.gateway = gateway
              return { ...params, providerOptions: normalized }
            }
          }
        })

  // `provider.chat` is an alias too, so both entry points must be overridden.
  provider.languageModel = languageModel
  provider.chat = languageModel

  // `@ai-sdk/gateway` aliases `provider.image = provider.imageModel` at
  // creation, so both must be overridden or `.image()` keeps hitting the
  // original `/image-model` route and reproduces the failure.
  provider.imageModel = imageModel
  provider.image = imageModel

  return provider
}
