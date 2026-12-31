import clsx from 'clsx'
import { useState } from 'react'
import {
  MdAdd,
  MdAutoAwesome,
  MdCheck,
  MdDelete,
  MdExpandLess,
  MdExpandMore,
  MdPsychology,
  MdRestartAlt,
  MdVisibility,
  MdVisibilityOff,
} from 'react-icons/md'

import { useTranslation, useAIConfig } from '@flow/reader/hooks'

import {
  createProvider,
  defaultAIConfig,
  getChatProviders,
  getEmbeddingProviders,
  getProviders,
  isChatCapable,
  isEmbeddingCapable,
  resolveChatProvider,
  resolveEmbeddingProvider,
} from '../../aiConfig'
import type { AIProvider } from '../../aiConfig'
import {
  SYSTEM_PROMPT_PRESETS,
  getPresetById,
  resolveSystemPrompt,
} from '../../promptPresets'
import type { SystemPromptPresetId } from '../../promptPresets'
import { testProvider } from '../../utils/aiTest'
import type { EndpointTestResult, ProviderTestResult } from '../../utils/aiTest'
import { Button, IconButton } from '../Button'
import { Checkbox, Select, TextField } from '../Form'
import { PaneViewProps, PaneView, Pane } from '../base'

const PROVIDER_PRESETS: Array<Omit<AIProvider, 'id' | 'apiKey'>> = [
  {
    name: 'OpenAI',
    apiUrl: 'https://api.openai.com/v1',
    chatModel: 'gpt-4o-mini',
    embeddingModel: 'text-embedding-3-small',
  },
  {
    name: '阿里百炼',
    apiUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    chatModel: 'qwen-plus',
    embeddingModel: 'text-embedding-v3',
  },
  {
    name: 'DeepSeek',
    apiUrl: 'https://api.deepseek.com/v1',
    chatModel: 'deepseek-chat',
    embeddingModel: '',
  },
  {
    name: 'Ollama',
    apiUrl: 'http://localhost:11434/v1',
    chatModel: 'qwen2.5:7b',
    embeddingModel: 'nomic-embed-text',
  },
]

export const AIView: React.FC<PaneViewProps> = (props) => {
  const [config, setConfig] = useAIConfig()
  const t = useTranslation('ai')

  const [visibleKeys, setVisibleKeys] = useState<Record<string, boolean>>({})
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})
  const [testingIds, setTestingIds] = useState<Record<string, boolean>>({})
  const [appliedPrompts, setAppliedPrompts] = useState(false)
  const [testResults, setTestResults] = useState<
    Record<string, ProviderTestResult | undefined>
  >({})

  const activePresetId: SystemPromptPresetId =
    config.systemPromptPreset ?? 'default'
  const activePreset = getPresetById(activePresetId)
  const effectiveSystemPrompt = resolveSystemPrompt(config)

  const providers = getProviders(config)
  const chatProviders = getChatProviders(config)
  const embeddingProviders = getEmbeddingProviders(config)
  const chatProvider = resolveChatProvider(config)
  const embeddingProvider = resolveEmbeddingProvider(config)

  const updateProvider = (
    id: string,
    patch: Partial<Omit<AIProvider, 'id'>>,
  ) => {
    setConfig((prev) => ({
      ...prev,
      providers: getProviders(prev).map((provider) =>
        provider.id === id ? { ...provider, ...patch } : provider,
      ),
    }))
    setTestResults((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  const addProvider = (preset?: Omit<AIProvider, 'id' | 'apiKey'>) => {
    const created = createProvider(
      preset ?? {
        name: t('provider.default_name').replace(
          '{n}',
          String(providers.length + 1),
        ),
      },
    )
    setConfig((prev) => ({
      ...prev,
      providers: [...getProviders(prev), created],
    }))
    setExpandedIds((prev) => ({ ...prev, [created.id]: true }))
  }

  const deleteProvider = (id: string) => {
    setConfig((prev) => ({
      ...prev,
      providers: getProviders(prev).filter((provider) => provider.id !== id),
      chatProviderId:
        prev.chatProviderId === id ? undefined : prev.chatProviderId,
      embeddingProviderId:
        prev.embeddingProviderId === id ? undefined : prev.embeddingProviderId,
    }))
    setTestResults((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
    setVisibleKeys((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
    setExpandedIds((prev) => {
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  const handleTest = async (provider: AIProvider) => {
    setTestingIds((prev) => ({ ...prev, [provider.id]: true }))
    setTestResults((prev) => {
      const next = { ...prev }
      delete next[provider.id]
      return next
    })
    try {
      const result = await testProvider(provider)
      setTestResults((prev) => ({ ...prev, [provider.id]: result }))
    } finally {
      setTestingIds((prev) => ({ ...prev, [provider.id]: false }))
    }
  }

  const providerLabel = (provider: AIProvider, index: number) => {
    const base = provider.name.trim() || t('provider.unnamed')
    const duplicates = providers.filter(
      (p) => p.name.trim() === provider.name.trim(),
    )
    return duplicates.length > 1 ? `${base} (${index + 1})` : base
  }

  return (
    <PaneView {...props}>
      <Pane headline={t('title')} className="space-y-4 px-4 pt-2 pb-6">
        {/* Providers Header + Quick Presets */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="typescale-label-medium text-on-surface font-semibold">
              {t('providers')}
            </span>
            <button
              type="button"
              onClick={() => addProvider()}
              className="text-primary hover:bg-primary/10 typescale-label-medium inline-flex items-center gap-1 rounded-md px-2 py-0.5 transition-colors"
            >
              <MdAdd size={16} />
              {t('provider.add')}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="typescale-body-small text-outline mr-0.5">
              {t('presets')}:
            </span>
            {PROVIDER_PRESETS.map((preset) => (
              <button
                key={preset.name}
                type="button"
                onClick={() => addProvider(preset)}
                className="bg-surface1 border-outline-variant/60 hover:border-primary/50 hover:text-primary text-on-surface-variant rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors"
              >
                + {preset.name}
              </button>
            ))}
          </div>
        </div>

        {providers.length === 0 && (
          <div className="border-outline-variant/80 bg-surface1 text-on-surface-variant typescale-body-small rounded-xl border border-dashed px-3 py-4 text-center">
            <div className="text-on-surface font-medium">
              {t('providers.empty')}
            </div>
            <div className="mt-1 opacity-80">{t('providers.empty_hint')}</div>
          </div>
        )}

        {/* Provider Cards */}
        <div className="space-y-2.5">
          {providers.map((provider, idx) => {
            const testing = !!testingIds[provider.id]
            const result = testResults[provider.id]
            const chatCapable = isChatCapable(provider)
            const embeddingCapable = isEmbeddingCapable(provider)
            const isExpanded =
              expandedIds[provider.id] ?? (providers.length === 1 && idx === 0)
            const isChatActive = chatProvider?.id === provider.id
            const isEmbedActive = embeddingProvider?.id === provider.id

            return (
              <div
                key={provider.id}
                className={clsx(
                  'bg-surface1 overflow-hidden rounded-xl border transition-colors',
                  isChatActive || isEmbedActive
                    ? 'border-primary/40'
                    : 'border-outline-variant/50',
                )}
              >
                {/* Card Header */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() =>
                    setExpandedIds((prev) => ({
                      ...prev,
                      [provider.id]: !isExpanded,
                    }))
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setExpandedIds((prev) => ({
                        ...prev,
                        [provider.id]: !isExpanded,
                      }))
                    }
                  }}
                  className="hover:bg-on-surface/5 flex cursor-pointer items-center gap-1.5 px-3 py-2"
                >
                  {isExpanded ? (
                    <MdExpandLess size={18} className="text-outline shrink-0" />
                  ) : (
                    <MdExpandMore size={18} className="text-outline shrink-0" />
                  )}
                  <span className="typescale-label-medium text-on-surface min-w-0 flex-1 truncate font-medium">
                    {provider.name.trim() || t('provider.unnamed')}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    {chatCapable && (
                      <span
                        className={clsx(
                          'rounded px-1.5 py-0.5 text-[10px] font-medium',
                          isChatActive
                            ? 'bg-primary text-on-primary'
                            : 'bg-surface-variant text-on-surface-variant',
                        )}
                      >
                        Chat
                      </span>
                    )}
                    {embeddingCapable && (
                      <span
                        className={clsx(
                          'rounded px-1.5 py-0.5 text-[10px] font-medium',
                          isEmbedActive
                            ? 'bg-tertiary-container text-on-tertiary-container'
                            : 'bg-surface-variant text-on-surface-variant',
                        )}
                      >
                        Embed
                      </span>
                    )}
                  </div>
                  <IconButton
                    title={t('provider.delete')}
                    Icon={MdDelete}
                    size={16}
                    className="text-outline hover:text-error"
                    onClick={(e) => {
                      e.stopPropagation()
                      deleteProvider(provider.id)
                    }}
                  />
                </div>

                {/* Card Body */}
                {isExpanded && (
                  <div className="border-outline-variant/40 space-y-2.5 border-t px-3 py-3">
                    <TextField
                      id={`${provider.id}-name`}
                      name={t('provider.name')}
                      value={provider.name}
                      placeholder={t('provider.name.placeholder')}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        updateProvider(provider.id, { name: e.target.value })
                      }
                    />

                    <TextField
                      id={`${provider.id}-url`}
                      name={t('api_url')}
                      type="url"
                      value={provider.apiUrl}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        updateProvider(provider.id, { apiUrl: e.target.value })
                      }
                      placeholder={t('api_url.placeholder')}
                    />

                    <TextField
                      id={`${provider.id}-key`}
                      name={t('api_key')}
                      type={visibleKeys[provider.id] ? 'text' : 'password'}
                      value={provider.apiKey}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        updateProvider(provider.id, { apiKey: e.target.value })
                      }
                      placeholder={t('api_key.placeholder')}
                      actions={[
                        {
                          title: visibleKeys[provider.id]
                            ? t('api_key.hide')
                            : t('api_key.show'),
                          Icon: visibleKeys[provider.id]
                            ? MdVisibilityOff
                            : MdVisibility,
                          onClick: () => {
                            setVisibleKeys((prev) => ({
                              ...prev,
                              [provider.id]: !prev[provider.id],
                            }))
                          },
                        },
                      ]}
                    />

                    <TextField
                      id={`${provider.id}-chat`}
                      name={t('model_name')}
                      value={provider.chatModel || ''}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        updateProvider(provider.id, {
                          chatModel: e.target.value,
                        })
                      }
                      placeholder={t('model_name.placeholder')}
                    />

                    <TextField
                      id={`${provider.id}-embedding`}
                      name={t('embedding_model')}
                      value={provider.embeddingModel || ''}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        updateProvider(provider.id, {
                          embeddingModel: e.target.value,
                        })
                      }
                      placeholder={t('embedding_model.placeholder')}
                    />

                    <div className="typescale-body-small text-outline">
                      {t('provider.models_hint')}
                    </div>

                    <div className="space-y-1.5 pt-1">
                      {chatCapable || embeddingCapable ? (
                        <Button
                          compact
                          className="w-full"
                          onClick={() => handleTest(provider)}
                          disabled={testing}
                        >
                          {testing ? t('testing') : t('test')}
                        </Button>
                      ) : (
                        <div className="typescale-body-small text-outline">
                          {t('provider.no_models')}
                        </div>
                      )}

                      {(testing || result) && (
                        <div className="bg-surface space-y-1 rounded-lg p-2 text-xs">
                          {chatCapable && (
                            <TestStatus
                              label={t('test.chat')}
                              result={result?.chat ?? null}
                              success={(r) =>
                                t('test.chat_success').replace(
                                  '{model}',
                                  r.model ?? '',
                                )
                              }
                            />
                          )}
                          {embeddingCapable && (
                            <TestStatus
                              label={t('test.embedding')}
                              result={result?.embedding ?? null}
                              success={(r) =>
                                t('test.embedding_success').replace(
                                  '{dimensions}',
                                  String(r.dimensions ?? '?'),
                                )
                              }
                            />
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>

        {/* Role Routing & RAG Switch Card */}
        <div className="bg-surface1 border-outline-variant/50 space-y-3 rounded-xl border p-3">
          <Select
            name={t('role.chat')}
            value={chatProvider?.id ?? ''}
            disabled={chatProviders.length === 0}
            onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
              setConfig((prev) => ({
                ...prev,
                chatProviderId: e.target.value || undefined,
              }))
            }
          >
            {chatProviders.length === 0 ? (
              <option value="">{t('role.none')}</option>
            ) : (
              chatProviders.map((provider, index) => (
                <option key={provider.id} value={provider.id}>
                  {providerLabel(provider, index)}
                </option>
              ))
            )}
          </Select>
          {chatProviders.length === 0 && (
            <div className="typescale-body-small text-outline">
              {t('role.chat_hint')}
            </div>
          )}

          <Select
            name={t('role.embedding')}
            value={embeddingProvider?.id ?? ''}
            disabled={embeddingProviders.length === 0}
            onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
              setConfig((prev) => ({
                ...prev,
                embeddingProviderId: e.target.value || undefined,
              }))
            }
          >
            {embeddingProviders.length === 0 ? (
              <option value="">{t('role.none')}</option>
            ) : (
              embeddingProviders.map((provider, index) => (
                <option key={provider.id} value={provider.id}>
                  {providerLabel(provider, index)}
                </option>
              ))
            )}
          </Select>
          {embeddingProviders.length === 0 && (
            <div className="typescale-body-small text-outline">
              {t('role.embedding_hint')}
            </div>
          )}

          <div className="border-outline-variant/40 border-t pt-2.5">
            <Checkbox
              name={t('enable_knowledge_base')}
              checked={config.enableKnowledgeBase !== false}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                setConfig((prev) => ({
                  ...prev,
                  enableKnowledgeBase: e.target.checked,
                }))
              }
            />
            {config.enableKnowledgeBase !== false &&
              embeddingProviders.length === 0 && (
                <div className="typescale-body-small text-error mt-1">
                  {t('knowledge_base.no_embedding')}
                </div>
              )}
          </div>
        </div>

        {/* Academic Lens / System Prompt Presets */}
        <div className="bg-surface1 border-outline-variant/50 space-y-2.5 rounded-xl border p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <MdPsychology size={17} className="text-primary shrink-0" />
              <span className="typescale-label-medium text-on-surface font-semibold">
                {t('system_prompt.title')}
              </span>
            </div>
            {config.customSystemPrompt?.trim() && activePresetId !== 'custom' && (
              <button
                type="button"
                onClick={() =>
                  setConfig((prev) => ({
                    ...prev,
                    customSystemPrompt: '',
                  }))
                }
                className="text-outline hover:text-primary inline-flex items-center gap-0.5 text-[11px]"
              >
                <MdRestartAlt size={13} />
                {t('reset_default')}
              </button>
            )}
          </div>

          <div className="typescale-body-small text-outline leading-snug">
            {t('system_prompt.hint')}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {SYSTEM_PROMPT_PRESETS.map((preset) => {
              const selected = activePresetId === preset.id
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setConfig((prev) => ({
                      ...prev,
                      systemPromptPreset: preset.id,
                      customSystemPrompt: '',
                    }))
                    setAppliedPrompts(false)
                  }}
                  className={clsx(
                    'rounded-full border px-2.5 py-1 text-[11px] font-medium transition-all',
                    selected
                      ? 'bg-primary text-on-primary border-primary shadow-sm'
                      : 'bg-surface border-outline-variant/60 text-on-surface-variant hover:border-primary/50 hover:text-primary',
                  )}
                >
                  {t(`persona.${preset.id}`)}
                </button>
              )
            })}
            <button
              type="button"
              onClick={() => {
                setConfig((prev) => ({
                  ...prev,
                  systemPromptPreset: 'custom',
                }))
                setAppliedPrompts(false)
              }}
              className={clsx(
                'rounded-full border px-2.5 py-1 text-[11px] font-medium transition-all',
                activePresetId === 'custom'
                  ? 'bg-primary text-on-primary border-primary shadow-sm'
                  : 'bg-surface border-outline-variant/60 text-on-surface-variant hover:border-primary/50 hover:text-primary',
              )}
            >
              {t('persona.custom')}
            </button>
          </div>

          <TextField
            name="system-prompt"
            hideLabel
            as="textarea"
            value={
              config.customSystemPrompt?.trim()
                ? config.customSystemPrompt
                : effectiveSystemPrompt
            }
            onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
              setConfig((prev) => ({
                ...prev,
                customSystemPrompt: e.target.value,
              }))
            }
            placeholder={t('system_prompt.custom_placeholder')}
            className="min-h-[120px]"
          />

          {activePreset && activePreset.id !== 'default' && (
            <button
              type="button"
              onClick={() => {
                setConfig((prev) => ({
                  ...prev,
                  translatePrompt:
                    activePreset.translatePrompt ?? prev.translatePrompt,
                  summarizePrompt:
                    activePreset.summarizePrompt ?? prev.summarizePrompt,
                }))
                setAppliedPrompts(true)
                window.setTimeout(() => setAppliedPrompts(false), 1800)
              }}
              className={clsx(
                'typescale-label-small inline-flex w-full items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 transition-colors',
                appliedPrompts
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : 'border-primary/40 bg-primary-container/40 text-primary hover:bg-primary-container/70',
              )}
            >
              {appliedPrompts ? (
                <MdCheck size={14} />
              ) : (
                <MdAutoAwesome size={14} />
              )}
              <span>
                {appliedPrompts
                  ? t('system_prompt.applied')
                  : t('system_prompt.apply_prompts')}
              </span>
            </button>
          )}
        </div>

        {/* Prompt Templates */}
        <div className="space-y-3">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="typescale-label-medium text-on-surface-variant !text-[13px]">
                {t('translate_prompt')}
              </span>
              <button
                type="button"
                onClick={() =>
                  setConfig((prev) => ({
                    ...prev,
                    translatePrompt: defaultAIConfig.translatePrompt,
                  }))
                }
                className="text-outline hover:text-primary inline-flex items-center gap-0.5 text-[11px]"
              >
                <MdRestartAlt size={13} />
                {t('reset_default')}
              </button>
            </div>
            <TextField
              name={t('translate_prompt')}
              hideLabel
              as="textarea"
              value={config.translatePrompt || ''}
              onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                setConfig((prev) => ({
                  ...prev,
                  translatePrompt: e.target.value,
                }))
              }
              placeholder={t('translate_prompt.placeholder')}
              className="min-h-[84px]"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="typescale-label-medium text-on-surface-variant !text-[13px]">
                {t('summarize_prompt')}
              </span>
              <button
                type="button"
                onClick={() =>
                  setConfig((prev) => ({
                    ...prev,
                    summarizePrompt: defaultAIConfig.summarizePrompt,
                  }))
                }
                className="text-outline hover:text-primary inline-flex items-center gap-0.5 text-[11px]"
              >
                <MdRestartAlt size={13} />
                {t('reset_default')}
              </button>
            </div>
            <TextField
              name={t('summarize_prompt')}
              hideLabel
              as="textarea"
              value={config.summarizePrompt || ''}
              onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) =>
                setConfig((prev) => ({
                  ...prev,
                  summarizePrompt: e.target.value,
                }))
              }
              placeholder={t('summarize_prompt.placeholder')}
              className="min-h-[84px]"
            />
          </div>
        </div>
      </Pane>
    </PaneView>
  )
}

interface TestStatusProps {
  label: string
  result: EndpointTestResult | null
  success: (result: EndpointTestResult) => string
}

const TestStatus: React.FC<TestStatusProps> = ({ label, result, success }) => (
  <div className="flex items-start gap-2">
    <span className="text-outline w-20 shrink-0">{label}</span>
    <span
      className={clsx(
        'min-w-0 break-words',
        !result
          ? 'text-outline'
          : result.ok
          ? 'text-emerald-600 dark:text-emerald-400'
          : 'text-error',
      )}
    >
      {!result ? '...' : result.ok ? success(result) : result.error || 'Error'}
    </span>
  </div>
)

export default AIView
