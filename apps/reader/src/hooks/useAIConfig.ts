import { SetterOrUpdater, useRecoilState } from 'recoil'

import { aiConfigState } from '../state'
import type { AIConfig } from '../state'

export function useAIConfig(): [AIConfig, SetterOrUpdater<AIConfig>] {
  const [config, setConfig] = useRecoilState(aiConfigState)
  return [config, setConfig]
}
