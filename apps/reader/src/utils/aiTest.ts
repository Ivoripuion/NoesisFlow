import type {
  AIProvider,
  ChatProviderConfig,
  EmbeddingProviderConfig,
} from '../aiConfig'
import {
  isChatCapable,
  isEmbeddingCapable,
  toChatProviderConfig,
  toEmbeddingProviderConfig,
} from '../aiConfig'

import { joinApiUrl } from './apiUrl'
import { getEmbedding } from './embedding'
import { fetchWithRetry } from './http'

export interface EndpointTestResult {
  ok: boolean
  error?: string
  /** Populated by `testEmbedding` */
  dimensions?: number
  /** Populated by `testChat` */
  model?: string
}

export interface ProviderTestResult {
  chat?: EndpointTestResult
  embedding?: EndpointTestResult
}

function missingBaseConfig(config: {
  apiUrl: string
  apiKey: string
}): string | null {
  if (!config.apiUrl) return 'API URL is not configured'
  if (!config.apiKey) return 'API key is not configured'
  return null
}

/**
 * Verify that the configured embedding endpoint works.
 * Reuses `getEmbedding` so the request matches production exactly.
 */
export async function testEmbedding(
  config: EmbeddingProviderConfig,
): Promise<EndpointTestResult> {
  const missing = missingBaseConfig(config)
  if (missing) return { ok: false, error: missing }
  if (!config.embeddingModelName) {
    return { ok: false, error: 'Embedding model is not configured' }
  }

  const { embedding, error } = await getEmbedding('ping', config)
  if (error) return { ok: false, error }
  if (embedding.length === 0) {
    return { ok: false, error: 'No embedding returned' }
  }

  return { ok: true, dimensions: embedding.length }
}

/**
 * Verify that the configured chat endpoint works.
 * Uses a non-streaming request with a single token to stay cheap.
 */
export async function testChat(
  config: ChatProviderConfig,
): Promise<EndpointTestResult> {
  const missing = missingBaseConfig(config)
  if (missing) return { ok: false, error: missing }
  if (!config.modelName) {
    return { ok: false, error: 'Chat model is not configured' }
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
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 1,
          stream: false,
        }),
      },
      { timeoutMs: 20000, retries: 1 },
    )

    if (!response.ok) {
      const errorData = await response.json().catch(() => null)
      return {
        ok: false,
        error:
          errorData?.error?.message ||
          `HTTP ${response.status} ${response.statusText}`,
      }
    }

    const data = await response.json().catch(() => null)
    if (!data) return { ok: false, error: 'Invalid JSON response' }
    if (!Array.isArray(data.choices) || data.choices.length === 0) {
      return { ok: false, error: 'No completion returned' }
    }

    return { ok: true, model: data.model || config.modelName }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    }
  }
}

/**
 * Test every endpoint a provider is configured for. Skips empty models.
 */
export async function testProvider(
  provider: AIProvider,
): Promise<ProviderTestResult> {
  const result: ProviderTestResult = {}
  const tasks: Promise<void>[] = []

  if (isChatCapable(provider)) {
    tasks.push(
      testChat(toChatProviderConfig(provider)).then((r) => {
        result.chat = r
      }),
    )
  }

  if (isEmbeddingCapable(provider)) {
    tasks.push(
      testEmbedding(toEmbeddingProviderConfig(provider)).then((r) => {
        result.embedding = r
      }),
    )
  }

  await Promise.all(tasks)
  return result
}
