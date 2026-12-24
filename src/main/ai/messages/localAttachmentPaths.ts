/**
 * Local paths of chat attachments, for MCP servers that run as a process on this computer.
 *
 * `read_file` resolves attachment handles inside Cherry Studio; an external process cannot, so it
 * needs the absolute path. Paths are disclosed only when a request carries such a tool.
 */
import { stat } from 'node:fs/promises'

import { application } from '@application'
import { loggerService } from '@logger'

import type { FileAttachmentRef } from './attachmentTypes'

const logger = loggerService.withContext('ai:localAttachmentPaths')

export async function resolveLocalAttachmentPath(fileEntryId: string): Promise<string | undefined> {
  try {
    const path = application.get('FileManager').getPhysicalPath(fileEntryId)
    return (await stat(path)).isFile() ? path : undefined
  } catch (error) {
    logger.warn('Attachment has no readable local path', { fileEntryId, error })
    return undefined
  }
}

const unavailable = (handle: string) =>
  `${JSON.stringify(handle)} is not available on this computer. Do not pass its name to a tool; ask the user to attach the file again.`

/** Model-visible list of one message's attachments with the paths local MCP tools can open. */
export async function localAttachmentPathsNote(attachments: ReadonlyArray<FileAttachmentRef>): Promise<string> {
  const lines = await Promise.all(
    attachments.map(async ({ fileEntryId, handle }) => {
      const path = await resolveLocalAttachmentPath(fileEntryId)
      return path ? `- ${JSON.stringify(handle)}: ${path}` : `- ${unavailable(handle)}`
    })
  )
  return `Attachment paths on this computer (when a local MCP tool needs a file, pass the absolute path, not the name):\n${lines.join('\n')}`
}

function collectStrings(value: unknown, strings: Set<string>): void {
  if (typeof value === 'string') {
    strings.add(value.trim())
  } else if (value && typeof value === 'object') {
    for (const child of Object.values(value)) collectStrings(child, strings)
  }
}

/**
 * Correction for a failed local MCP call whose arguments name an attachment instead of its path.
 * Also covers attachments whose message, and so whose path note, was folded away by compaction.
 */
export async function attachmentPathHint(
  args: unknown,
  attachments: ReadonlyArray<FileAttachmentRef>
): Promise<string | undefined> {
  if (attachments.length === 0) return undefined
  const strings = new Set<string>()
  collectStrings(args, strings)
  const names = new Set([...strings].map((value) => value.split(/[\\/]/).at(-1)))
  const misnamed: FileAttachmentRef[] = []
  for (const attachment of attachments) {
    if (!names.has(attachment.handle) && !names.has(attachment.displayName.trim())) continue
    // An external file keeps its own name, so a correct path also ends in the display name.
    const path = await resolveLocalAttachmentPath(attachment.fileEntryId)
    if (!path || !strings.has(path)) misnamed.push(attachment)
  }
  return misnamed.length > 0 ? localAttachmentPathsNote(misnamed) : undefined
}
