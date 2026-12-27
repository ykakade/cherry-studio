import { realpath, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

import type { UIMessage } from 'ai'

import { agentSessionMessageService } from '@data/services/AgentSessionMessageService'
import { agentSessionService } from '@data/services/AgentSessionService'
import { loggerService } from '@logger'
import { isSameOrInside } from '@main/utils/file'
import { getSessionWorkingDirectory } from '@shared/data/api/schemas/agentSessions'
import type { FileUIPart } from '@shared/data/types/message'
import type { Model } from '@shared/data/types/model'
import type { Provider } from '@shared/data/types/provider'
import { readCherryMeta } from '@shared/data/types/uiParts'
import { isAudioModel } from '@shared/utils/model'

import { materializeNativeFilePart } from '../messages/fileProcessor'
import {
  hardOutboundPayloadCapFor,
  inlineMediaWireBytes,
  outboundMediaBudgetFor,
  resolveProtectedMessageIndex,
  upstreamBodyLimit
} from '../messages/outboundMediaBudget'
import { type ResolvedEndpoint, resolveAiSdkProviderId } from '../provider/endpoint'
import { resolveRuntimeProviderId } from '../provider/sdkConfig'
import { formatAgentAttachmentLine } from './agentUserContent'
import { resolveNativeFileSupport } from './aiSdk'
import { localFilePath } from './localContent'

const logger = loggerService.withContext('AgentAudioInput')

// WAV and MP3 are the formats every audio-capable converter accepts; others would fail the request.
const NATIVE_AUDIO_MEDIA_TYPES: Record<string, string> = {
  'audio/wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/x-wav': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
  'audio/mpeg': 'audio/mpeg',
  'audio/mp3': 'audio/mpeg'
}

/** Pi's summary request quotes the whole conversation in one user message, attachment lines included. */
const COMPACTION_PROMPT_PREFIX = '<conversation>\n'

interface AgentAudioTarget {
  sessionId: string
  provider: Provider
  model: Model
  endpoint: ResolvedEndpoint
}

/**
 * Add native audio input to an in-process Agent request. Pi transcripts hold only text and images, so an
 * attached recording reaches the gateway as an attachment line. When the resolved endpoint accepts audio, the
 * file named by that line is added beside the text, which keeps the path available to the Agent's tools.
 *
 * Only files the user attached in this session are eligible; a path in message text alone never causes a read.
 */
export async function attachAgentAudio<T extends UIMessage>(messages: T[], target: AgentAudioTarget): Promise<T[]> {
  const { provider, model, endpoint, sessionId } = target
  if (!isAudioModel(model)) return messages
  const recordings = new Map<string, FileUIPart>()
  for (const part of agentSessionMessageService.listUserAudioParts(sessionId)) {
    if (!NATIVE_AUDIO_MEDIA_TYPES[part.mediaType] || !part.url.startsWith('file://')) continue
    recordings.set(formatAgentAttachmentLine({ filename: part.filename, path: fileURLToPath(part.url) }), part)
  }
  if (recordings.size === 0) return messages

  const support = resolveNativeFileSupport(provider, model, {
    endpointType: endpoint.endpointType,
    aiSdkProviderId: resolveAiSdkProviderId(provider, endpoint.endpointType),
    runtimeProviderId: await resolveRuntimeProviderId(provider, model, endpoint)
  })
  if (!support.audio) return messages

  const bodyLimit = upstreamBodyLimit(provider)
  const currentTurnLimit = hardOutboundPayloadCapFor(bodyLimit)
  const historyLimit = outboundMediaBudgetFor(bodyLimit, model).highBytes
  const currentTurnStart = resolveProtectedMessageIndex(messages)
  let usedBytes = messages.reduce(
    (total, message) => total + message.parts.reduce((bytes, part) => bytes + inlineMediaWireBytes(part), 0),
    0
  )

  const next = [...messages]
  // Newest first, so an over-budget session keeps the recordings nearest to the current question.
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.role !== 'user') continue
    const added: FileUIPart[] = []
    for (const [line, part] of recordings) {
      if (!message.parts.some((candidate) => candidate.type === 'text' && namesAttachment(candidate.text, line))) {
        continue
      }
      const limit = index >= currentTurnStart ? currentTurnLimit : historyLimit
      const audio = await readRecording(part, sessionId, limit - usedBytes)
      if (!audio) continue
      usedBytes += audio.url.length
      added.push(audio)
    }
    if (added.length > 0) next[index] = { ...message, parts: [...message.parts, ...added] }
  }
  return next
}

function namesAttachment(text: string, line: string): boolean {
  return !text.startsWith(COMPACTION_PROMPT_PREFIX) && text.split('\n').includes(line)
}

async function readRecording(
  part: FileUIPart,
  sessionId: string,
  availableBytes: number
): Promise<FileUIPart | undefined> {
  try {
    const filePath = localFilePath(part)
    if (!filePath) return undefined
    // Managed attachments resolve through FileManager; any other path must stay inside the Agent's workspace.
    if (!readCherryMeta(part)?.fileEntryId) {
      const workspace = getSessionWorkingDirectory(agentSessionService.getById(sessionId))
      if (!isSameOrInside(await realpath(filePath), await realpath(workspace))) return undefined
    }
    const { size } = await stat(filePath)
    if (Math.ceil(size / 3) * 4 > availableBytes) {
      logger.info('Agent audio attachment stays path-only over the request budget', { sessionId, size })
      return undefined
    }
    const audio = await materializeNativeFilePart(part)
    const mediaType = audio && NATIVE_AUDIO_MEDIA_TYPES[audio.mediaType]
    if (!audio || !mediaType) return undefined
    const data = audio.url.slice(audio.url.indexOf(',') + 1)
    return { type: 'file', mediaType, filename: part.filename, url: `data:${mediaType};base64,${data}` }
  } catch (error) {
    logger.warn('Agent audio attachment is unavailable; keeping its path only', { sessionId, error })
    return undefined
  }
}
