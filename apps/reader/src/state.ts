import { IS_SERVER } from '@literal-ui/hooks'
import { atom, AtomEffect, useRecoilState } from 'recoil'

import { RenditionSpread } from '@flow/epubjs/types/rendition'

import { defaultAIConfig, migrateAIConfig } from './aiConfig'
import type { AIConfig } from './aiConfig'

export type { AIConfig, AIProvider } from './aiConfig'
export { defaultAIConfig }

function localStorageEffect<T>(
  key: string,
  defaultValue: T,
  migrate?: (value: T) => T,
): AtomEffect<T> {
  return ({ setSelf, onSet }) => {
    if (IS_SERVER) return

    const savedValue = localStorage.getItem(key)
    if (savedValue === null) {
      localStorage.setItem(key, JSON.stringify(defaultValue))
      setSelf(migrate ? migrate(defaultValue) : defaultValue)
    } else {
      // Merge defaults to fill in any newly added fields
      const merged = { ...defaultValue, ...JSON.parse(savedValue) } as T
      setSelf(migrate ? migrate(merged) : merged)
    }

    onSet((newValue, _, isReset) => {
      isReset
        ? localStorage.removeItem(key)
        : localStorage.setItem(key, JSON.stringify(newValue))
    })
  }
}

export const navbarState = atom<boolean>({
  key: 'navbar',
  default: false,
})

export interface Settings extends TypographyConfiguration {
  theme?: ThemeConfiguration
  enableTextSelectionMenu?: boolean
  eink?: boolean
}

const aiConfigState = atom<AIConfig>({
  key: 'aiConfig',
  default: defaultAIConfig,
  effects: [localStorageEffect('aiConfig', defaultAIConfig, migrateAIConfig)],
})

export { aiConfigState }

export interface TypographyConfiguration {
  fontSize?: string
  fontWeight?: number
  fontFamily?: string
  lineHeight?: number
  spread?: RenditionSpread
  zoom?: number
}

interface ThemeConfiguration {
  source?: string
  background?: number
}

export const defaultSettings: Settings = {}

const settingsState = atom<Settings>({
  key: 'settings',
  default: defaultSettings,
  effects: [localStorageEffect('settings', defaultSettings)],
})

export function useSettings() {
  return useRecoilState(settingsState)
}
