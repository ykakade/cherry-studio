# Agent Note: 已保存的压缩模型不可用时自动回退

Status: implemented

[English](2026-12-26-compression-model-fallback.md) | 中文

## Problem

压缩模型的选择以普通字符串保存在偏好设置和助手设置中，删除模型或服务商后仍会保留。请求流程只解析最终生效的那个选择。该模型被删除后，所有使用它的对话都会停止压缩，长对话只能靠滑动窗口丢弃较早的轮次。

## Decision

每次请求依次尝试助手选择的模型、全局选择的模型和当前请求模型。使用第一个可以解析的模型，并按该模型自己的窗口计算摘要预算。只有全部无法解析时才关闭压缩。

已保存的选择保持不变。对于缺失或不支持对话的模型，设置页和助手编辑器仍会显示警告。

## Alternatives considered

像默认对话模型那样禁止删除，无法修复已经失效的选择，还会让一个可选设置阻止用户删除服务商。删除模型时清空选择，无法处理已有的失效选择和不支持对话的模型，也会丢掉重新添加模型后本可恢复的选择。

## Consequences

摘要可能由当前请求模型生成，费用可能高于已保存的模型。该模型本来就会收到同样的对话内容。如果所选模型的服务商无法完成配置，也会回退，此时只有日志记录。

## Verification

- Regression — `resolveRequestContextSettings.deletedModel.test.ts` 在 SQLite 中删除已保存的模型及其服务商，验证改用当前请求模型及其窗口，且偏好设置不变。
- Regression — `resolveRequestContextSettings.test.ts` 验证候选顺序，以及所有候选都失败时不返回压缩模型。
