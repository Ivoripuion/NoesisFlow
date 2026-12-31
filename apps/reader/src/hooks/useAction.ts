import { atom, useRecoilState, useSetRecoilState } from 'recoil'

import type { PresetDictionaryId } from '../utils/presetDicts'

export type Action =
  | 'toc'
  | 'search'
  | 'annotation'
  | 'typography'
  | 'image'
  | 'timeline'
  | 'theme'
  | 'ai'
  | 'kb'
  | 'dictionary'
export const actionState = atom<Action | undefined>({
  key: 'action',
  default: undefined,
})

export interface DictionaryJumpTarget {
  dictId?: PresetDictionaryId | 'all'
  entryId?: string
}

export const dictionaryJumpState = atom<DictionaryJumpTarget | null>({
  key: 'dictionaryJump',
  default: null,
})

export function useSetAction() {
  return useSetRecoilState(actionState)
}

export function useAction() {
  return useRecoilState(actionState)
}

export function useDictionaryJump() {
  return useRecoilState(dictionaryJumpState)
}
