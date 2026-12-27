import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { type AssistantMessage, normalizeContext } from '@earendil-works/pi-ai'
import { setupTestDatabase } from '@test-helpers/db'
import { tempDir } from '@test-helpers/piGateway'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { application } from '@application'
import { agentSessionTable } from '@data/db/schemas/agentSession'
import { agentSessionMessageTable } from '@data/db/schemas/agentSessionMessage'
import { agentWorkspaceTable } from '@data/db/schemas/agentWorkspace'
import { userModelTable } from '@data/db/schemas/userModel'
import { userProviderTable } from '@data/db/schemas/userProvider'
import { agentSessionMessageService } from '@data/services/AgentSessionMessageService'
import { modelService } from '@data/services/ModelService'
import '@data/services/ProviderRegistryService'
import { providerService } from '@data/services/ProviderService'
import { AiService } from '@main/ai/AiService'
import { buildAgentUserContent } from '@main/ai/runtime/agentUserContent'
import { createPiGatewayModelBinding } from '@main/ai/runtime/piDurable/gatewayModelBinding'
import { AiStreamManager } from '@main/ai/streamManager/AiStreamManager'
import type * as CustomFetch from '@main/ai/utils/customFetch'
import { BaseService } from '@main/core/lifecycle'
import type { FileUIPart } from '@shared/data/types/message'
import { ENDPOINT_TYPE, type EndpointType, MODEL_CAPABILITY } from '@shared/data/types/model'

import type { ApiGatewayService } from '../ApiGatewayService'
import { createGatewayObjectTransports } from '../objectStream'

const SESSION_ID = 'agent-session'
const MANAGED_ID = '019606a0-0000-7000-8000-000000000001'

const mocks = vi.hoisted(() => ({
  transport: vi.fn<typeof fetch>(),
  manager: undefined as AiStreamManager | undefined,
  ai: undefined as AiService | undefined,
  managed: { path: '', content: '' }
}))
vi.mock('@application', async () => {
  const { mockApplicationFactory, defaultServiceInstances } = await import('@test-mocks/main/application')
  const overrides = {
    ...defaultServiceInstances,
    AiStreamManager: {
      streamPrompt: (input: Parameters<AiStreamManager['streamPrompt']>[0]) => mocks.manager!.streamPrompt(input),
      abort: (id: string) => mocks.manager!.abort(id, 'client disconnected')
    },
    AiService: { streamText: (input: Parameters<AiService['streamText']>[0]) => mocks.ai!.streamText(input) },
    FileManager: {
      getPhysicalPath: () => mocks.managed.path,
      read: async () => ({ content: mocks.managed.content, mime: 'audio/mpeg' })
    },
    ApiGatewayService: {
      isInternalRequest: () => true,
      getAgentSessionId: () => 'agent-session',
      getCredentialScope: () => undefined,
      createAgentObjectTransports: (input: Parameters<ApiGatewayService['createAgentObjectTransports']>[0]) =>
        createGatewayObjectTransports({
          requestHeaders: new Headers(),
          agentContext: {
            agentSessionId: input.sessionId,
            replayRouteId: input.replayRouteId,
            reasoningEffort: 'default',
            fastMode: false,
            resolveUsage: () => undefined
          }
        })
    }
  }
  return mockApplicationFactory(overrides)
})
vi.mock('@main/ai/utils/customFetch', async (original) => ({
  ...(await original<typeof CustomFetch>()),
  customFetch: mocks.transport
}))

function chatResponse(): Response {
  const chunk = (delta: object, finish: string | null) =>
    `data: ${JSON.stringify({
      id: 'answer',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'wire-model',
      choices: [{ index: 0, delta, finish_reason: finish }]
    })}\n\n`
  return new Response(`${chunk({ role: 'assistant', content: 'Done' }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' }
  })
}

describe('native audio input in Pi Agent sessions', () => {
  const dbh = setupTestDatabase()
  let workspace: string
  let outside: string

  beforeEach(async () => {
    BaseService.resetInstances()
    mocks.manager = new AiStreamManager()
    mocks.ai = new AiService()
    mocks.transport.mockReset().mockImplementation(async () => chatResponse())
    const root = tempDir('agent-audio-')
    workspace = join(root, 'workspace')
    outside = join(root, 'outside')
    await Promise.all([mkdir(workspace), mkdir(outside)])
    const getPath = vi.mocked(application.getPath).getMockImplementation()!
    vi.spyOn(application, 'getPath').mockImplementation((key, file) =>
      key === 'feature.provider_registry.data'
        ? resolve('packages/provider-registry/data', file ?? '')
        : getPath(key, file)
    )
    dbh.db
      .insert(agentWorkspaceTable)
      .values({ id: 'agent-workspace', name: 'Workspace', path: workspace, orderKey: 'a0' })
      .run()
    dbh.db
      .insert(agentSessionTable)
      .values({ id: SESSION_ID, name: 'Session', workspaceId: 'agent-workspace', orderKey: 'a0' })
      .run()
    dbh.db
      .insert(userProviderTable)
      .values({
        providerId: 'wire',
        name: 'Wire provider',
        isEnabled: true,
        orderKey: 'a0',
        apiKeys: [{ id: 'upstream-key', key: 'upstream-secret', isEnabled: true }],
        endpointConfigs: {
          [ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS]: { baseUrl: 'https://openai.test/v1' },
          [ENDPOINT_TYPE.OPENAI_RESPONSES]: { baseUrl: 'https://openai.test/v1' }
        },
        defaultChatEndpoint: ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS
      })
      .run()
    addModel('audio-model', [MODEL_CAPABILITY.AUDIO_RECOGNITION])
  })
  afterEach(() => vi.restoreAllMocks())

  type Capability = (typeof MODEL_CAPABILITY)[keyof typeof MODEL_CAPABILITY]
  function addModel(
    modelId: string,
    capabilities: Capability[],
    endpoint: EndpointType = ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS
  ) {
    dbh.db
      .insert(userModelTable)
      .values({
        id: `wire::${modelId}`,
        providerId: 'wire',
        modelId,
        name: modelId,
        capabilities: [MODEL_CAPABILITY.FUNCTION_CALL, ...capabilities],
        supportsStreaming: true,
        isEnabled: true,
        orderKey: 'a0',
        endpointTypes: [endpoint]
      })
      .run()
  }

  async function workspaceFile(name: string, bytes: string | Buffer, directory = workspace): Promise<FileUIPart> {
    const filePath = join(directory, name)
    await writeFile(filePath, bytes)
    return {
      type: 'file',
      url: pathToFileURL(filePath).href,
      mediaType: name.endsWith('.ogg') ? 'audio/ogg' : name.endsWith('.wav') ? 'audio/wav' : 'audio/mpeg',
      filename: name
    }
  }

  /** Saves the user turn as the composer does and returns the text the Pi runtime submits for it. */
  function saveTurn(text: string, parts: FileUIPart[]): string {
    const message = agentSessionMessageService.saveMessage({
      sessionId: SESSION_ID,
      message: { role: 'user', status: 'success', data: { parts: [{ type: 'text', text }, ...parts] } }
    })
    return buildAgentUserContent(message)
  }

  function answer(model: { api: string; provider: string; id: string }): AssistantMessage {
    return {
      role: 'assistant',
      content: [{ type: 'text', text: 'Done' }],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
      },
      stopReason: 'stop',
      timestamp: 1
    }
  }

  async function send(turns: string[], modelId = 'audio-model') {
    const binding = await createPiGatewayModelBinding(
      { sessionId: SESSION_ID },
      providerService.getByProviderId('wire'),
      modelService.getByKey('wire', modelId)
    )
    const context = normalizeContext({
      messages: turns.flatMap((content, index) => [
        ...(index > 0 ? [answer(binding.model)] : []),
        { role: 'user' as const, content, timestamp: index + 1 }
      ])
    })
    await binding.modelRuntime.streamSimple(binding.model, context, {}).result()
    expect(mocks.transport).toHaveBeenCalledTimes(1)
    return String(mocks.transport.mock.calls[0][1]?.body)
  }

  function audioInputs(body: string): Array<{ data: string; format: string }> {
    return (JSON.parse(body).messages as Array<{ content: unknown }>).flatMap(({ content }) =>
      Array.isArray(content) ? content.flatMap((part) => (part.type === 'input_audio' ? [part.input_audio] : [])) : []
    )
  }

  const base64 = (text: string) => Buffer.from(text).toString('base64')

  it('sends referenced workspace WAV and MP3 files as audio input and keeps their paths', async () => {
    const wav = await workspaceFile('call.wav', 'wav-bytes')
    const mp3 = await workspaceFile('memo.mp3', 'mp3-bytes')
    const body = await send([saveTurn('Transcribe these', [wav, mp3])])

    expect(audioInputs(body)).toEqual([
      { data: base64('wav-bytes'), format: 'wav' },
      { data: base64('mp3-bytes'), format: 'mp3' }
    ])
    expect(body).toContain(join(workspace, 'call.wav'))
    expect(body).toContain('Transcribe these')
  })

  it('sends a managed composer attachment as audio input', async () => {
    const stored = await workspaceFile('stored.mp3', 'managed-bytes', outside)
    mocks.managed = { path: join(outside, 'stored.mp3'), content: base64('managed-bytes') }
    const body = await send([
      saveTurn('Listen', [
        { ...stored, filename: 'voice.mp3', providerMetadata: { cherry: { fileEntryId: MANAGED_ID } } }
      ])
    ])
    expect(audioInputs(body)).toEqual([{ data: base64('managed-bytes'), format: 'mp3' }])
  })

  it('keeps earlier recordings audible in later turns', async () => {
    const first = saveTurn('Listen', [await workspaceFile('call.wav', 'wav-bytes')])
    const body = await send([first, saveTurn('Who spoke first?', [])])
    expect(audioInputs(body)).toEqual([{ data: base64('wav-bytes'), format: 'wav' }])
  })

  it.each([
    { name: 'the model has no audio input', modelId: 'text-model', capabilities: [], endpoint: undefined },
    {
      name: 'the endpoint cannot carry audio',
      modelId: 'responses-model',
      capabilities: [MODEL_CAPABILITY.AUDIO_RECOGNITION],
      endpoint: ENDPOINT_TYPE.OPENAI_RESPONSES
    }
  ])('sends only the path when $name', async ({ modelId, capabilities, endpoint }) => {
    addModel(modelId, capabilities, endpoint)
    const body = await send([saveTurn('Listen', [await workspaceFile('call.wav', 'wav-bytes')])], modelId)
    expect(body).toContain(join(workspace, 'call.wav'))
    expect(body).not.toContain(base64('wav-bytes'))
    expect(body).not.toContain('omitted')
  })

  it('sends only the path for audio formats that chat endpoints reject', async () => {
    const body = await send([saveTurn('Listen', [await workspaceFile('note.ogg', 'ogg-bytes')])])
    expect(body).toContain('note.ogg')
    expect(audioInputs(body)).toEqual([])
  })

  it('never reads a path that only appears in message text', async () => {
    const part = await workspaceFile('secret.wav', 'secret-bytes')
    const unsaved = buildAgentUserContent({
      data: { parts: [{ type: 'text', text: 'Listen' }, part] }
    } as Parameters<typeof buildAgentUserContent>[0])
    const body = await send([unsaved])
    expect(body).toContain('secret.wav')
    expect(audioInputs(body)).toEqual([])
  })

  it('ignores audio named by a delivery from another session', async () => {
    const text = saveTurn('Listen', [await workspaceFile('call.wav', 'wav-bytes')])
    dbh.db
      .update(agentSessionMessageTable)
      .set({ delivery: {} as never })
      .where(eq(agentSessionMessageTable.sessionId, SESSION_ID))
      .run()
    expect(audioInputs(await send([text]))).toEqual([])
  })

  it('does not read an unmanaged file outside the workspace', async () => {
    const body = await send([saveTurn('Listen', [await workspaceFile('call.wav', 'wav-bytes', outside)])])
    expect(body).toContain(join(outside, 'call.wav'))
    expect(audioInputs(body)).toEqual([])
  })

  it('continues with the path when the file is gone', async () => {
    const text = saveTurn('Listen', [
      {
        type: 'file',
        url: pathToFileURL(join(workspace, 'gone.wav')).href,
        mediaType: 'audio/wav',
        filename: 'gone.wav'
      }
    ])
    const body = await send([text])
    expect(body).toContain('gone.wav')
    expect(audioInputs(body)).toEqual([])
  })

  it('keeps the newest recording when the session exceeds the request budget', async () => {
    const older = Buffer.alloc(9 * 1024 * 1024, 1)
    const newer = Buffer.alloc(8 * 1024 * 1024, 2)
    const first = saveTurn('First', [await workspaceFile('older.wav', older)])
    const second = saveTurn('Second', [await workspaceFile('newer.wav', newer)])
    const inputs = audioInputs(await send([first, second]))
    expect(inputs).toHaveLength(1)
    expect(inputs[0].data === newer.toString('base64')).toBe(true)
  })

  it('does not attach audio to a compaction summary request', async () => {
    const text = saveTurn('Listen', [await workspaceFile('call.wav', 'wav-bytes')])
    const body = await send([`<conversation>\n[User]: ${text}\n</conversation>\n\nSummarize`])
    expect(body).toContain('call.wav')
    expect(audioInputs(body)).toEqual([])
  })
})
