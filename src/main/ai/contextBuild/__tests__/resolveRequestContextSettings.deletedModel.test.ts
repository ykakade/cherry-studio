import { setupTestDatabase } from '@test-helpers/db'
import { MockMainPreferenceServiceUtils } from '@test-mocks/main/PreferenceService'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { application } from '@application'
import { userModelTable } from '@data/db/schemas/userModel'
import { userProviderTable } from '@data/db/schemas/userProvider'
import { modelService } from '@data/services/ModelService'
import { providerService } from '@data/services/ProviderService'
import { generateOrderKeySequence } from '@data/services/utils/orderKey'
import { createUniqueModelId } from '@shared/data/types/model'

import { resolveRequestContextSettings } from '../resolveRequestContextSettings'

vi.mock('@main/ai/provider/config', () => ({
  resolveProviderAiSdkConfig: async () => ({
    config: {
      providerId: 'openai-compatible',
      providerSettings: { name: 'custom', baseURL: 'https://provider.test/v1' }
    },
    credentialReceipt: { attribution: 'unknown' }
  })
}))

const CONVERSATION = { id: 'conversation-1' }
const COMPRESS_MODEL_KEY = 'chat.context_settings.compress.model_id'
const summarizerId = createUniqueModelId('summary-provider', 'summarizer')

describe('resolveRequestContextSettings with a deleted compression model', () => {
  const dbh = setupTestDatabase()

  beforeEach(() => {
    const [chatKey, summaryKey] = generateOrderKeySequence(2)
    dbh.db
      .insert(userProviderTable)
      .values([
        { providerId: 'chat-provider', name: 'Chat', orderKey: chatKey },
        { providerId: 'summary-provider', name: 'Summary', orderKey: summaryKey }
      ])
      .run()
    dbh.db
      .insert(userModelTable)
      .values(
        [
          { providerId: 'chat-provider', modelId: 'chat', contextWindow: 128_000, orderKey: chatKey },
          { providerId: 'summary-provider', modelId: 'summarizer', contextWindow: 8_000, orderKey: summaryKey }
        ].map((row) => ({
          ...row,
          id: createUniqueModelId(row.providerId, row.modelId),
          name: row.modelId,
          capabilities: [],
          supportsStreaming: true
        }))
      )
      .run()

    MockMainPreferenceServiceUtils.setPreferenceValue('chat.context_settings.enabled', true)
    MockMainPreferenceServiceUtils.setPreferenceValue('chat.context_settings.compress.enabled', true)
    MockMainPreferenceServiceUtils.setPreferenceValue(COMPRESS_MODEL_KEY, summarizerId)
    return () => MockMainPreferenceServiceUtils.resetMocks()
  })

  const resolveCompressor = async () => {
    const requestModel = modelService.getByKey('chat-provider', 'chat')
    const { compressionModel } = await resolveRequestContextSettings(requestModel, CONVERSATION)
    return compressionModel && { id: compressionModel.languageModel.modelId, window: compressionModel.contextWindow }
  }

  it.each([
    ['model', () => modelService.delete('summary-provider', 'summarizer')],
    ['provider', () => providerService.delete('summary-provider')]
  ])('keeps compressing with the request model after the saved %s is deleted', async (_label, deletePick) => {
    expect(await resolveCompressor()).toEqual({ id: 'summarizer', window: 8_000 })

    deletePick()

    // The budget must follow the fallback model, not the deleted one.
    expect(await resolveCompressor()).toEqual({ id: 'chat', window: 128_000 })
    expect(application.get('PreferenceService').get(COMPRESS_MODEL_KEY)).toBe(summarizerId)
  })
})
