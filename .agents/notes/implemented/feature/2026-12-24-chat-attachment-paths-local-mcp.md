# Agent Note: Give local MCP tools the absolute paths of chat attachments

Status: implemented

English | [中文](2026-12-24-chat-attachment-paths-local-mcp.zh.md)

## Problem

In a normal chat the model saw an attachment only as native media or extracted text under its display name. A stdio MCP server cannot resolve that name, so a tool such as MinerU `parse_documents` failed with "file not found" until the user pasted the path by hand (#28695). Agent sessions already announce paths; see [local agent attachment paths](../bug-fix/2026-12-08-local-agent-attachment-paths.md).

## Decision

When a request offers a tool from a stdio MCP server, `prepareChatMessages` ends each user message that has attachments with a list of model-facing handles and absolute paths. A file missing from disk is listed as unavailable, with an instruction to ask the user to attach it again. When a stdio tool returns an error and an argument names an attachment without its path, Cherry adds the correct path to the error.

## Alternatives considered

- Replace attachment names in tool arguments before the call: rejected because the same string can be a title or a search term, and the approval card would show arguments different from the ones sent.
- List the paths in the system prompt: rejected because each new attachment would change the start of the prompt and break the provider prefix cache.
- Always announce paths: rejected because a path can contain the user name, and a request without a local tool has no use for it.
- Add a tool that returns a path: rejected because it depends on the model deciding to call it and adds a step to each use.

## Consequences

The model provider receives local paths when a stdio MCP tool is active, as it already does in Agent sessions. Launch type is the only signal: a stdio proxy to a remote service receives paths, and a server on a localhost URL does not. After compaction folds a message, its paths return only through the error correction. A tool that reports failure without `isError` gets no correction.

## Verification

- Regression — `pnpm test:main src/main/ai/__tests__/localAttachmentPaths.integration.test.ts`: covers path delivery through `AiService.streamText`, duplicate names, missing files, remote-only requests, assistant turns, and error correction after compaction.
