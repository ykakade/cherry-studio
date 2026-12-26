import { application } from '@application'
import type { ContextSettingsOverride, EffectiveContextSettings } from '@shared/data/types/contextSettings'
import type { Model } from '@shared/data/types/model'
import { clampThresholdPercent } from '@shared/utils/contextSettings'

import type { ConversationRef } from '../types'
import { type CompressionModelDescriptor, resolveCompressionModel } from './resolveCompressionModel'
import { resolveContextSettings } from './resolveContextSettings'

/** The global layer: the `chat.context_settings.*` preferences. Shared
 *  with the persist-time trimmer so both lanes resolve identically. */
export function resolveGlobalContextSettings(): EffectiveContextSettings {
  const prefs = application.get('PreferenceService')
  return {
    enabled: prefs.get('chat.context_settings.enabled'),
    truncateThreshold: prefs.get('chat.context_settings.truncate_threshold'),
    maxMessages: prefs.get('chat.context_settings.max_messages'),
    compress: {
      enabled: prefs.get('chat.context_settings.compress.enabled'),
      modelId: prefs.get('chat.context_settings.compress.model_id'),
      // The generated preference schema carries no min/max, so a hand-edited
      // config could park the trigger at 0 and compact on every step.
      thresholdPercent: clampThresholdPercent(prefs.get('chat.context_settings.compress.threshold_percent'))
    }
  }
}

/**
 * Resolve effective context settings + compression model for a request.
 * Shared by the agent-params pipeline (in-flight middleware) and dispatch-time
 * durable compaction (PersistentChatContextProvider). Two layers: the globals
 * below, overridden per assistant.
 *
 * The compression model is the first that resolves of the assistant pick, the
 * global pick, and the request model. `contextSettings.compress.modelId` keeps
 * the saved pick even when a later candidate is used.
 */
export async function resolveRequestContextSettings(
  model: Model,
  conversation: ConversationRef,
  assistantOverride?: ContextSettingsOverride | null
): Promise<{ contextSettings: EffectiveContextSettings; compressionModel: CompressionModelDescriptor | null }> {
  const globals = resolveGlobalContextSettings()
  const contextSettings = resolveContextSettings({
    globals,
    assistant: assistantOverride
  })

  let compressionModel: CompressionModelDescriptor | null = null
  if (contextSettings.enabled && contextSettings.compress.enabled) {
    // Picks are plain strings without a foreign key, so they can be blank or outlive their model.
    // Resolving only the winning pick would turn compression off for a deleted model.
    const picks = [assistantOverride?.compress?.modelId, globals.compress.modelId, model.id]
    const candidateIds = new Set(picks.map((id) => id?.trim()).filter((id): id is string => Boolean(id)))
    for (const candidateId of candidateIds) {
      compressionModel = await resolveCompressionModel(candidateId, conversation)
      if (compressionModel) break
    }
  }

  return { contextSettings, compressionModel }
}
