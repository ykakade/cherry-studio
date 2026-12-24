# Agent Note：向本地 MCP 工具提供聊天附件的绝对路径

Status: implemented

[English](2026-12-24-chat-attachment-paths-local-mcp.md) | 中文

## 问题

在普通聊天中，模型只能看到以显示名称标识的原生媒体或提取文本。stdio MCP 服务器无法解析该名称，因此 MinerU `parse_documents` 等工具会报“找不到文件”，直到用户手动粘贴路径（#28695）。Agent 会话已经会告知路径，参见[本地 Agent 附件路径](../bug-fix/2026-12-08-local-agent-attachment-paths.md)。

## 决策

当请求提供来自 stdio MCP 服务器的工具时，`prepareChatMessages` 会在每条带附件的用户消息末尾列出面向模型的句柄和绝对路径。磁盘上已不存在的文件会标记为不可用，并提示模型请用户重新添加附件。当 stdio 工具返回错误，且某个参数只写了附件名称而非路径时，Cherry 会在错误中补充正确路径。

## 考虑过的替代方案

- 在调用前替换工具参数中的附件名称：不采用，因为同一字符串可能是标题或搜索词，而且审批卡片显示的参数会与实际发送的不同。
- 在系统提示词中列出路径：不采用，因为每次新增附件都会改变提示词开头，使提供商的前缀缓存失效。
- 始终告知路径：不采用，因为路径可能包含用户名，而没有本地工具的请求用不到它。
- 新增返回路径的工具：不采用，因为这依赖模型主动调用，并且每次使用都多一步。

## 影响

启用 stdio MCP 工具时，模型提供商会收到本地路径，这与 Agent 会话的现有行为一致。启动方式是唯一的判断依据：连接远程服务的 stdio 代理会收到路径，而使用 localhost URL 的服务器不会。消息被压缩折叠后，其路径只能通过错误修正重新提供。工具若未设置 `isError` 就报告失败，则不会得到修正。

## 验证

- Regression — `pnpm test:main src/main/ai/__tests__/localAttachmentPaths.integration.test.ts`：覆盖经由 `AiService.streamText` 的路径传递、重名附件、文件缺失、仅远程工具的请求、助手消息，以及压缩后的错误修正。
