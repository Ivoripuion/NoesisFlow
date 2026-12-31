import type { ChatProviderConfig } from '../aiConfig'

import { joinApiUrl } from './apiUrl'
import { fetchWithRetry } from './http'
import { streamChatCompletion, StreamOptions, StreamResult } from './stream'

export interface TranslateResult {
  text: string
  error?: string
  aborted?: boolean
}

export interface TranslateOptions {
  context?: string
  prompt?: string
  systemPrompt?: string
  bookTitle?: string
}

export interface TranslateStreamOptions
  extends StreamOptions,
    TranslateOptions {}

const DEFAULT_TRANSLATE_PROMPT =
  '请将以下文本翻译成中文，保持原文的格式和风格：'

const DEFAULT_EXPLAIN_PROMPT = [
  '请深入浅出地解释以下选中的阅读片段：',
  '1. 用清晰简洁的语言概括核心含义；',
  '2. 如有关键术语、概念、典故或隐含逻辑，请逐点说明；',
  '3. 若提供了参考资料，请结合参考资料补充背景。',
  '请使用与要求一致的语言并用清晰的 Markdown 排版输出：',
].join('\n')

function buildTranslatePrompt(
  text: string,
  prompt: string | undefined,
  context?: string,
  bookTitle?: string,
): string {
  const resolved = prompt || DEFAULT_TRANSLATE_PROMPT
  const parts: string[] = []

  if (bookTitle) {
    parts.push(`当前阅读文献：《${bookTitle}》`)
  }

  if (context) {
    parts.push(
      '请严格参考以下权威辞典与参考资料中的专业术语译法与概念区分进行翻译（如同一术语在精神分析辞典与哲学辞典中存在不同释义，请根据当前文献学科与段落上下文精准消歧，优先保持该学科的学术界通译，切勿混淆相近概念）：',
    )
    parts.push(context)
  }

  parts.push(resolved)
  parts.push(text)
  return parts.join('\n\n')
}

function buildExplainPrompt(
  text: string,
  bookTitle?: string,
  context?: string,
): string {
  const parts: string[] = []
  if (bookTitle) {
    parts.push(`当前阅读书籍：《${bookTitle}》`)
  }
  if (context) {
    parts.push(`参考以下资料：\n${context}`)
  }
  parts.push(DEFAULT_EXPLAIN_PROMPT)
  parts.push(`「${text}」`)
  return parts.join('\n\n')
}

/**
 * Streaming translation — tokens are delivered incrementally via onChunk.
 */
export async function translateTextStream(
  text: string,
  config: ChatProviderConfig,
  context: string | undefined,
  opts: TranslateStreamOptions,
): Promise<StreamResult> {
  const fullPrompt = buildTranslatePrompt(
    text,
    opts.prompt,
    context,
    opts.bookTitle,
  )

  if (process.env.NODE_ENV === 'development') {
    console.log(
      `[Translate] Stream prompt length: ${fullPrompt.length} chars` +
        (context
          ? ` (context: ${context.length} chars, text: ${text.length} chars)`
          : ''),
    )
  }

  return streamChatCompletion(fullPrompt, config, opts)
}

/**
 * Streaming AI explanation for a highlighted passage.
 */
export async function explainTextStream(
  text: string,
  config: ChatProviderConfig,
  context: string | undefined,
  opts: StreamOptions & { bookTitle?: string },
): Promise<StreamResult> {
  const fullPrompt = buildExplainPrompt(text, opts.bookTitle, context)
  return streamChatCompletion(fullPrompt, config, opts)
}

export async function translateText(
  text: string,
  config: ChatProviderConfig,
  context?: string,
  prompt?: string,
  signal?: AbortSignal,
  systemPrompt?: string,
  bookTitle?: string,
): Promise<TranslateResult> {
  if (!config.apiKey || !config.apiUrl || !config.modelName) {
    return {
      text: '',
      error: 'AI configuration is incomplete',
    }
  }

  const fullPrompt = buildTranslatePrompt(text, prompt, context, bookTitle)
  const messages: Array<{ role: 'system' | 'user'; content: string }> = []
  if (systemPrompt?.trim()) {
    messages.push({ role: 'system', content: systemPrompt.trim() })
  }
  messages.push({ role: 'user', content: fullPrompt })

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
          messages,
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
    const translatedText = data.choices?.[0]?.message?.content?.trim() || ''

    if (!translatedText) {
      return {
        text: '',
        error: 'No translation result',
      }
    }

    return {
      text: translatedText,
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return { text: '', error: 'Aborted', aborted: true }
    }
    return {
      text: '',
      error: error instanceof Error ? error.message : 'Unknown error',
    }
  }
}
