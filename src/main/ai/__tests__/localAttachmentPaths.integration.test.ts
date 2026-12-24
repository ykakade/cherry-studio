import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { CallToolResult } from '@modelcontextprotocol/client'
import { MockMainPreferenceServiceUtils } from '@test-mocks/main/PreferenceService'
import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BaseService } from '@main/core/lifecycle/BaseService'
import { ENDPOINT_TYPE, MODEL_CAPABILITY } from '@shared/data/types/model'

import { makeModel, makeProvider } from './fixtures'

const listServers = vi.fn()
const callTool = vi.fn<(request: unknown) => Promise<CallToolResult>>()
const files = new Map<string, string>()
const TOOL_ID = 'mcp__mineru__parse_documents'

vi.mock('@application', async () => {
  const { mockApplicationFactory } = await import('@test-mocks/main/application')
  return mockApplicationFactory({
    McpCatalogService: {
      listTools: () => [
        {
          id: TOOL_ID,
          serverId: 'mineru',
          serverName: 'mineru',
          name: 'parse_documents',
          description: 'Parse documents',
          inputSchema: { type: 'object', properties: { file_sources: { type: 'array', items: { type: 'string' } } } }
        }
      ]
    },
    McpRuntimeService: { callTool, getConnectedServerInstructions: () => undefined },
    FileManager: {
      getById: async (id: string) => ({ id, ext: path.extname(files.get(id)!).slice(1) }),
      getPhysicalPath: (id: string) => files.get(id)
    }
  } as Record<string, unknown>)
})

vi.mock('@main/data/services/McpServerService', () => ({
  mcpServerService: { list: listServers, getById: () => listServers().items[0] }
}))

vi.mock('../provider/config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveProviderAiSdkConfig: async () => ({
    config: { providerId: 'openai-compatible', providerSettings: { baseURL: 'https://models.test/v1' } },
    credentialReceipt: { attribution: 'unknown' }
  })
}))

vi.mock('../messages/attachmentTextExtraction', () => ({
  extractDocumentText: async () => '',
  noExtractableTextNote: (name: string) => `No text in ${name}`
}))

const { AiService } = await import('../AiService')
const { Agent } = await import('../runtime/aiSdk/Agent')

const STDIO = { command: 'uvx', args: ['mineru-open-mcp'] }
const REMOTE = { type: 'streamableHttp', baseUrl: 'https://mcp.example.com' }

const filePart = (fileEntryId: string, filename: string): UIMessage['parts'][number] => ({
  type: 'file',
  url: `file:///managed/${fileEntryId}`,
  mediaType: 'application/pdf',
  filename,
  providerMetadata: { cherry: { fileEntryId } }
})

describe('normal-chat attachments for local MCP tools', () => {
  let dir: string

  beforeEach(async () => {
    MockMainPreferenceServiceUtils.resetMocks()
    BaseService.resetInstances()
    dir = await mkdtemp(path.join(tmpdir(), 'cherry-attachment-paths-'))
    files.set('scan', path.join(dir, '0195-scan.pdf'))
    files.set('other', path.join(dir, '0195-other.pdf'))
    await writeFile(files.get('scan')!, 'scan')
    await writeFile(files.get('other')!, 'other')
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    callTool.mockReset()
    files.clear()
    await rm(dir, { recursive: true, force: true })
  })

  async function send(server: object, messages: UIMessage[], retainedFrom = messages) {
    listServers.mockReturnValue({ items: [{ id: 'mineru', name: 'mineru', isActive: true, ...server }] })
    const service = new (AiService as unknown as new () => InstanceType<typeof AiService>)()
    const provider = makeProvider({ id: 'test-provider' })
    const model = makeModel({
      id: 'test-provider::m',
      providerId: 'test-provider',
      apiModelId: 'm',
      capabilities: [MODEL_CAPABILITY.FUNCTION_CALL],
      endpointTypes: [ENDPOINT_TYPE.OPENAI_CHAT_COMPLETIONS]
    })
    const { collectRetainedContext } = await import('../messages/retainedContext')
    const { buildAgentParams } = await import('../runtime/aiSdk/params/buildAgentParams')
    vi.spyOn(service as any, 'buildAgentParamsFor').mockImplementation(async (request: any, signal: any) => ({
      ...(await buildAgentParams({ request, signal, provider, model })),
      provider,
      model
    }))
    const stream = vi.spyOn(Agent.prototype, 'stream').mockReturnValue(new ReadableStream())
    await service.streamText({
      conversation: { id: 'topic-1', topicId: 'topic-1' },
      trigger: 'submit-message',
      messageId: 'reply',
      messages,
      system: 'You are helpful.',
      mcpToolIds: [TOOL_ID],
      retainedContext: collectRetainedContext(retainedFrom),
      requestOptions: { signal: new AbortController().signal }
    } as never)
    const { params } = stream.mock.instances[0] as any
    const sent = stream.mock.calls[0][0]
    return {
      sent,
      text: sent.flatMap((m) => m.parts.flatMap((p) => (p.type === 'text' ? [p.text] : []))).join('\n'),
      call: (args: unknown) =>
        params.tools[TOOL_ID].execute(args, {
          toolCallId: 'call-1',
          messages: [],
          experimental_context: params.options.context
        })
    }
  }

  const scan: UIMessage = {
    id: 'u1',
    role: 'user',
    parts: [{ type: 'text', text: 'Parse this file' }, filePart('scan', 'D2-US3824984A.pdf')]
  }

  it('gives the model the absolute path of each file when a stdio MCP tool is active', async () => {
    const second: UIMessage = { id: 'u2', role: 'user', parts: [filePart('other', 'D2-US3824984A.pdf')] }
    const { sent } = await send(STDIO, [scan, second])
    expect(sent[0].parts.at(-1)).toEqual({
      type: 'text',
      text: expect.stringContaining(`- "D2-US3824984A.pdf": ${files.get('scan')}`)
    })
    expect(sent[1].parts.at(-1)).toEqual({
      type: 'text',
      text: expect.stringContaining(`- "D2-US3824984A.pdf (2)": ${files.get('other')}`)
    })
  })

  it('does not disclose local paths when only a remote MCP tool is active', async () => {
    const { text } = await send(REMOTE, [scan])
    expect(text).toContain('D2-US3824984A.pdf')
    expect(text).not.toContain(dir)
  })

  it('does not write a path note into an assistant turn', async () => {
    const reply: UIMessage = { id: 'a1', role: 'assistant', parts: [filePart('other', 'chart.pdf')] }
    const { sent } = await send(STDIO, [scan, reply, { ...scan, id: 'u2' }])
    expect(JSON.stringify(sent[1])).not.toContain(files.get('other'))
  })

  it('tells the model to ask for the file again when it is gone from disk', async () => {
    await rm(files.get('scan')!)
    const { text } = await send(STDIO, [scan])
    expect(text).toContain('"D2-US3824984A.pdf" is not available on this computer')
    expect(text).toContain('ask the user to attach the file again')
    expect(text).not.toContain(dir)
  })

  it('returns the path when a tool call fails on a bare name, even after the message was compacted', async () => {
    const summary: UIMessage = { id: 's', role: 'user', parts: [{ type: 'text', text: 'Summary' }] }
    const { text, call } = await send(STDIO, [summary], [scan])
    expect(text).not.toContain(dir)
    callTool.mockResolvedValue({ isError: true, content: [{ type: 'text', text: 'File not found' }] })

    const failure = await call({ file_sources: ['./D2-US3824984A.pdf'] }).catch((error: Error) => error.message)
    expect(failure).toMatch(/^File not found/)
    expect(failure).toContain(files.get('scan'))
    await expect(call({ file_sources: [files.get('scan')] })).rejects.toThrow(/^File not found$/)
  })

  it('leaves the error alone when the call already used the path of a file that keeps its own name', async () => {
    const message: UIMessage = { id: 'u1', role: 'user', parts: [filePart('other', '0195-other.pdf')] }
    const { call } = await send(STDIO, [message])
    callTool.mockResolvedValue({ isError: true, content: [{ type: 'text', text: 'Bad PDF' }] })
    await expect(call({ file_sources: [files.get('other')] })).rejects.toThrow(/^Bad PDF$/)
  })

  it('does not return a local path to a remote MCP tool failure', async () => {
    const { call } = await send(REMOTE, [scan])
    callTool.mockResolvedValue({ isError: true, content: [{ type: 'text', text: 'File not found' }] })
    await expect(call({ file_sources: ['D2-US3824984A.pdf'] })).rejects.toThrow(/^File not found$/)
  })
})
