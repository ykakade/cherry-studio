# Agent Note: Fall back when a saved compression model is unusable

Status: implemented

English | [中文](2026-12-26-compression-model-fallback.zh.md)

## Problem

Compression model picks are plain strings in a preference and in assistant settings, so deleting a model or provider leaves them behind. The request path resolved only the winning pick. Once that pick was gone, compression stopped for every conversation that used it, and long chats lost old turns to the sliding window instead.

## Decision

For each request, try the assistant pick, the global pick, then the request model. Use the first that resolves and budget the summary against that model's own window. Compression is off only when none resolves.

Keep the saved picks unchanged. Settings and the assistant editor continue to warn about a pick that is missing or cannot chat.

## Alternatives considered

Blocking deletion, as for the default chat model, would not repair picks that are already stale and would let an optional setting hold a provider in place. Clearing picks on deletion would miss existing stale picks and models that cannot chat, and would discard a choice that becomes valid again when the model is added back.

## Consequences

Summaries can run on the request model, which may cost more than the saved pick. That model already receives the same conversation. A pick whose provider cannot be configured also falls back, with only a log entry to show it.

## Verification

- Regression — `resolveRequestContextSettings.deletedModel.test.ts` deletes a saved model and its provider in SQLite, then checks that the request model and its window are used and the preference is unchanged.
- Regression — `resolveRequestContextSettings.test.ts` checks the candidate order and that no compressor is reported when every candidate fails.
