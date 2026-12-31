import { v4 as uuidv4 } from 'uuid'

import type { SystemPromptPresetId } from './promptPresets'
import { ALL_PRESET_DICT_IDS } from './utils/presetDicts'
import type { PresetDictionaryId } from './utils/presetDicts'

export interface AIProvider {
  id: string
  name: string
  apiUrl: string
  apiKey: string
  /** Empty means this provider cannot serve the chat role. */
  chatModel?: string
  /** Empty means this provider cannot serve the embedding role. */
  embeddingModel?: string
}

export interface ChatProviderConfig {
  apiUrl: string
  apiKey: string
  modelName: string
}

export interface EmbeddingProviderConfig {
  apiUrl: string
  apiKey: string
  embeddingModelName: string
}

export interface AIConfig {
  providers?: AIProvider[]
  chatProviderId?: string
  embeddingProviderId?: string

  /** Legacy single-provider fields, used for migration and fallback. */
  apiKey?: string
  apiUrl?: string
  modelName?: string
  embeddingModelName?: string

  translatePrompt?: string
  summarizePrompt?: string
  systemPromptPreset?: SystemPromptPresetId
  customSystemPrompt?: string
  ragContextLength?: number
  enableKnowledgeBase?: boolean
  enableLacanDict?: boolean
  enabledPresetDicts?: PresetDictionaryId[]
}

export const defaultAIConfig: AIConfig = {
  apiKey: '',
  apiUrl: 'https://api.openai.com/v1',
  modelName: 'gpt-3.5-turbo',
  embeddingModelName: 'text-embedding-v3',
  translatePrompt: '请将以下文本翻译成中文，保持原文的格式和风格：',
  summarizePrompt: '请总结以下文本的主要内容，要求简洁明了：',
  systemPromptPreset: 'default',
  customSystemPrompt: '',
  ragContextLength: 1000,
  enableKnowledgeBase: true,
  enableLacanDict: true,
  enabledPresetDicts: [...ALL_PRESET_DICT_IDS],
}

export function getEnabledPresetDictIds(
  config: AIConfig,
): PresetDictionaryId[] {
  if (Array.isArray(config.enabledPresetDicts)) {
    return config.enabledPresetDicts.filter((id) =>
      ALL_PRESET_DICT_IDS.includes(id),
    )
  }
  return config.enableLacanDict === false
    ? ALL_PRESET_DICT_IDS.filter((id) => id !== 'lacan-evans')
    : [...ALL_PRESET_DICT_IDS]
}

export const LEGACY_PROVIDER_ID = 'legacy-default'

export function createProvider(
  init: Partial<Omit<AIProvider, 'id'>> = {},
): AIProvider {
  return {
    id: uuidv4(),
    name: init.name ?? '',
    apiUrl: init.apiUrl ?? '',
    apiKey: init.apiKey ?? '',
    chatModel: init.chatModel ?? '',
    embeddingModel: init.embeddingModel ?? '',
  }
}

export function isChatCapable(provider: AIProvider): boolean {
  return !!provider.chatModel?.trim()
}

export function isEmbeddingCapable(provider: AIProvider): boolean {
  return !!provider.embeddingModel?.trim()
}

/**
 * Convert a legacy single-provider config into provider cards.
 * Idempotent: configs that already have a providers array are returned as-is.
 */
export function migrateAIConfig(config: AIConfig): AIConfig {
  if (Array.isArray(config.providers)) return config

  const provider: AIProvider = {
    id: LEGACY_PROVIDER_ID,
    name: 'Default',
    apiUrl: config.apiUrl ?? '',
    apiKey: config.apiKey ?? '',
    chatModel: config.modelName ?? '',
    embeddingModel: config.embeddingModelName ?? '',
  }

  const hasData = Boolean(
    provider.apiUrl ||
      provider.apiKey ||
      provider.chatModel ||
      provider.embeddingModel,
  )
  const providers = hasData ? [provider] : []

  return {
    ...config,
    providers,
    chatProviderId: isChatCapable(provider) ? provider.id : undefined,
    embeddingProviderId: isEmbeddingCapable(provider) ? provider.id : undefined,
  }
}

export function getProviders(config: AIConfig): AIProvider[] {
  return Array.isArray(config.providers)
    ? config.providers
    : migrateAIConfig(config).providers ?? []
}

export function getChatProviders(config: AIConfig): AIProvider[] {
  return getProviders(config).filter(isChatCapable)
}

export function getEmbeddingProviders(config: AIConfig): AIProvider[] {
  return getProviders(config).filter(isEmbeddingCapable)
}

function resolveProvider(
  config: AIConfig,
  selectedId: string | undefined,
  capable: (provider: AIProvider) => boolean,
): AIProvider | null {
  const providers = getProviders(config)
  const selected = selectedId
    ? providers.find((provider) => provider.id === selectedId)
    : undefined
  if (selected && capable(selected)) return selected
  return providers.find(capable) ?? null
}

export function resolveChatProvider(config: AIConfig): AIProvider | null {
  return resolveProvider(config, config.chatProviderId, isChatCapable)
}

export function resolveEmbeddingProvider(config: AIConfig): AIProvider | null {
  return resolveProvider(config, config.embeddingProviderId, isEmbeddingCapable)
}

export function toChatProviderConfig(provider: AIProvider): ChatProviderConfig {
  return {
    apiUrl: provider.apiUrl,
    apiKey: provider.apiKey,
    modelName: provider.chatModel ?? '',
  }
}

export function toEmbeddingProviderConfig(
  provider: AIProvider,
): EmbeddingProviderConfig {
  return {
    apiUrl: provider.apiUrl,
    apiKey: provider.apiKey,
    embeddingModelName: provider.embeddingModel ?? '',
  }
}

export function resolveChatProviderConfig(
  config: AIConfig,
): ChatProviderConfig | null {
  const provider = resolveChatProvider(config)
  return provider ? toChatProviderConfig(provider) : null
}

export function resolveEmbeddingProviderConfig(
  config: AIConfig,
): EmbeddingProviderConfig | null {
  const provider = resolveEmbeddingProvider(config)
  return provider ? toEmbeddingProviderConfig(provider) : null
}

/**
 * Effective RAG config: master switch on and an embedding provider available.
 * Returns null when RAG must be skipped entirely.
 */
export function getRAGEmbeddingConfig(
  config: AIConfig,
): EmbeddingProviderConfig | null {
  if (config.enableKnowledgeBase === false) return null
  return resolveEmbeddingProviderConfig(config)
}
