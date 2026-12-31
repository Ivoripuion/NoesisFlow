import type { ChatProviderConfig } from '../aiConfig'

import { joinApiUrl } from './apiUrl'
import { fetchWithRetry } from './http'
import { streamChatCompletion, StreamOptions, StreamResult } from './stream'

export interface SummarizeResult {
  text: string
  error?: string
}

export interface SummarizeOptions {
  context?: string
  prompt?: string
  systemPrompt?: string
}

export interface SummarizeStreamOptions
  extends StreamOptions,
    SummarizeOptions {}

const DEFAULT_SUMMARIZE_PROMPT = '请总结以下文本的主要内容，要求简洁明了：'

function buildSummarizePrompt(
  text: string,
  prompt: string | undefined,
  context?: string,
): string {
  const resolved = prompt || DEFAULT_SUMMARIZE_PROMPT

  if (context) {
    return `参考以下资料：\n${context}\n\n${resolved}\n\n${text}`
  }
  return `${resolved}\n\n${text}`
}

/**
 * Streaming summarization — tokens are delivered incrementally via onChunk.
 */
export async function summarizeTextStream(
  text: string,
  config: ChatProviderConfig,
  context: string | undefined,
  opts: SummarizeStreamOptions,
): Promise<StreamResult> {
  const fullPrompt = buildSummarizePrompt(text, opts.prompt, context)

  if (process.env.NODE_ENV === 'development') {
    console.log(
      `[Summarize] Stream prompt length: ${fullPrompt.length} chars` +
        (context
          ? ` (context: ${context.length} chars, text: ${text.length} chars)`
          : ''),
    )
  }

  return streamChatCompletion(fullPrompt, config, opts)
}

export async function summarizeText(
  text: string,
  config: ChatProviderConfig,
  context?: string,
  prompt?: string,
  signal?: AbortSignal,
): Promise<SummarizeResult> {
  if (!config.apiKey || !config.apiUrl || !config.modelName) {
    return {
      text: '',
      error: 'AI configuration is incomplete',
    }
  }

  const fullPrompt = buildSummarizePrompt(text, prompt, context)

  if (process.env.NODE_ENV === 'development') {
    console.log(
      `[Summarize] Prompt length: ${fullPrompt.length} chars` +
        (context
          ? ` (context: ${context.length} chars, text: ${text.length} chars)`
          : ''),
    )
  }

  try {
    const response = await fetchWithRetry(
      joinApiUrl(config.apiUrl, 'chat/completions'),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: config.modelName,
          messages: [
            {
              role: 'user',
              content: fullPrompt,
            },
          ],
          temperature: 0.3,
        }),
      },
      { timeoutMs: 120000, retries: 2, signal },
    )

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}))
      return {
        text: '',
        error: errorData.error?.message || `API error: ${response.statusText}`,
      }
    }

    const data = await response.json()
    const summarizedText = data.choices?.[0]?.message?.content?.trim() || ''

    if (!summarizedText) {
      return {
        text: '',
        error: 'No summary result',
      }
    }

    return {
      text: summarizedText,
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return { text: '', error: 'Aborted' }
    }
    return {
      text: '',
      error: error instanceof Error ? error.message : 'Unknown error',
    }
  }
}
