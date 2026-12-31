import type { ChatProviderConfig } from '../aiConfig'

import { joinApiUrl } from './apiUrl'

export type ChatMessageRole = 'system' | 'user' | 'assistant'

export interface ChatMessageInput {
  role: ChatMessageRole
  content: string
}

export interface StreamOptions {
  onChunk: (chunk: string) => void
  signal?: AbortSignal
  systemPrompt?: string
}

export interface StreamMessagesOptions extends StreamOptions {
  temperature?: number
}

export interface StreamResult {
  text: string
  error?: string
  aborted?: boolean
}

/**
 * Call an OpenAI-compatible chat completion API with streaming enabled.
 * Parses SSE `data:` lines and invokes `onChunk` for each token.
 */
export async function streamChatMessages(
  messages: ChatMessageInput[],
  config: ChatProviderConfig,
  opts: StreamMessagesOptions,
): Promise<StreamResult> {
  if (!config.apiKey || !config.apiUrl || !config.modelName) {
    return { text: '', error: 'AI configuration is incomplete' }
  }

  let fullText = ''
  let finished = false

  try {
    const response = await fetch(
      joinApiUrl(config.apiUrl, 'chat/completions'),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: config.modelName,
          messages,
          temperature: opts.temperature ?? 0.3,
          stream: true,
        }),
        signal: opts.signal,
      },
    )

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}))
      return {
        text: '',
        error: errorData.error?.message || `API error: ${response.statusText}`,
      }
    }

    if (!response.body) {
      return { text: '', error: 'No response body' }
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    const processLine = (line: string) => {
      const trimmed = line.trim()
      if (!trimmed || !trimmed.startsWith('data:')) return

      const data = trimmed.slice(5).trim()
      if (data === '[DONE]') {
        finished = true
        return
      }

      try {
        const parsed = JSON.parse(data)
        const content = parsed.choices?.[0]?.delta?.content
        if (content) {
          fullText += content
          opts.onChunk(content)
        }
      } catch {
        // Skip malformed JSON lines
      }
    }

    while (!finished) {
      const { done, value } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })

      const lines = buffer.split('\n')
      buffer = lines.pop() || '' // keep incomplete line in buffer

      for (const line of lines) {
        processLine(line)
        if (finished) break
      }
    }

    if (!finished && buffer.trim().startsWith('data:')) {
      processLine(buffer)
    }

    if (finished) {
      await reader.cancel().catch(() => undefined)
    }

    return { text: fullText.trim() }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return { text: fullText.trim(), error: 'Aborted', aborted: true }
    }
    return {
      text: fullText.trim(),
      error: error instanceof Error ? error.message : 'Unknown error',
    }
  }
}

/**
 * Single-prompt convenience wrapper.
 */
export async function streamChatCompletion(
  prompt: string,
  config: ChatProviderConfig,
  opts: StreamOptions,
): Promise<StreamResult> {
  const messages: ChatMessageInput[] = []
  const sys = opts.systemPrompt?.trim()
  if (sys) {
    messages.push({ role: 'system', content: sys })
  }
  messages.push({ role: 'user', content: prompt })
  return streamChatMessages(messages, config, opts)
}
