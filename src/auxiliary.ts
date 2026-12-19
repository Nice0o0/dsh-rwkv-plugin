// Host-owned, text-only requests. Keep this path independent of Agent state,
// retries and tool execution even when compaction replays the tool catalog.
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { BackendError, type Generator, type Sampling } from './backend/generator.ts'
import { stripLeadingThinkBlocks } from './core/parse.ts'
import { renderPrompt, toolResponse, type Entry } from './core/prompt.ts'
import { systemText } from './history.ts'
import { countTokens } from './tokenizer.ts'
import type { TraceRecord } from './trace-stats.ts'

function auxiliaryPrompt(options: GenerateOptions<string>): string {
  const head = [options.system, systemText(options.messages)].filter(Boolean).join('\n\n')
  const entries: Entry[] = [{ role: 'system', text: head }]
  const names = new Map<string, string>()
  for (const message of options.messages) {
    if (message.role === 'system') continue
    const parts: string[] = []
    for (const block of message.content) {
      switch (block.type) {
        case 'text': parts.push(block.text); break
        case 'image': parts.push('[image]'); break
        case 'file': parts.push('[file]'); break
        case 'tool-call':
          names.set(block.id, block.name)
          parts.push(`<tool_call>${JSON.stringify({ id: block.id, name: block.name, arguments: block.arguments })}</tool_call>`)
          break
      }
    }
    const text = parts.join('\n')
    if (message.role === 'tool') {
      entries.push({ role: 'user', text: toolResponse(names.get(message.toolCallId) ?? 'tool', !message.isError, text) })
    } else {
      entries.push({ role: message.role === 'developer' ? 'system' : message.role, text })
    }
  }
  // No forced thinking prefix: short titles and structured responses share the
  // same hard cap as any reasoning the model chooses to emit.
  return renderPrompt(entries, { thinking: 'off' })
}

interface AuxiliarySettings {
  generator: Generator
  sampling: Sampling
  answerMaxTokens: number
  trace: (record: TraceRecord) => void
}

export async function* streamAuxiliary(
  options: GenerateOptions<string>, settings: AuxiliarySettings,
): AsyncIterable<StreamChunk> {
  options.signal?.throwIfAborted()
  const maxTokens = Math.min(options.maxTokens ?? settings.answerMaxTokens, settings.answerMaxTokens)
  if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0) {
    throw new BackendError('maxTokens must be a positive integer', 'UNSUPPORTED_OPTION')
  }
  const prompt = auxiliaryPrompt(options)
  const result = await settings.generator.generate({
    prompt, maxTokens,
    stops: ['\nUser:', '\nSystem:', '\nTool:', ...(options.stop ?? [])],
    sampling: { ...settings.sampling, temperature: options.temperature ?? settings.sampling.temperature },
    signal: options.signal,
    sessionId: options.sessionId,
  })
  options.signal?.throwIfAborted()
  if (result.finish === 'cancelled') throw new DOMException('aborted', 'AbortError')
  if (result.finish === 'unknown') throw new BackendError('missing completion finish reason', 'PROVIDER_PROTOCOL_ERROR')
  const inputTokens = result.promptTokens ?? countTokens(prompt)
  const outputTokens = result.completionTokens ?? countTokens(result.text)
  // Review policy and the pending operation must not enter session traces.
  if (options.purpose !== 'auto-review') {
    settings.trace({ stage: 'answer', prompt, promptTokens: inputTokens, output: result.text, finish: result.finish, stop: result.stop })
  }
  const body = stripLeadingThinkBlocks(result.text)
  const text = body.trimStart().startsWith('<think>') ? '' : body
  if (text !== '') {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  }
  yield { type: 'usage', usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens } }
  yield { type: 'finish', reason: result.finish === 'length' ? { kind: 'max-tokens' } : { kind: 'stop' } }
}
