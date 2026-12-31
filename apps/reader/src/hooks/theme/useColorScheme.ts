import { useCallback, useEffect, useState } from 'react'
import { atom, useRecoilState } from 'recoil'

export type ColorScheme = 'light' | 'dark' | 'system'

const STORAGE_KEY = 'literal-color-scheme'

function readStoredScheme(): ColorScheme {
  if (typeof window === 'undefined') return 'system'
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return 'system'
    const parsed = raw.startsWith('"') ? JSON.parse(raw) : raw
    if (parsed === 'light' || parsed === 'dark' || parsed === 'system') {
      return parsed
    }
  } catch {
    // ignore malformed localStorage
  }
  return 'system'
}

function getSystemPrefersDark(): boolean {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return false
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

function applyDarkClass(isDark: boolean): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.classList.toggle('dark', isDark)
  if (!root.classList.contains('eink')) {
    document
      .querySelector('#theme-color')
      ?.setAttribute('content', isDark ? '#24292e' : 'white')
  }
}

const colorSchemeState = atom<ColorScheme>({
  key: 'colorScheme',
  default: 'system',
  effects: [
    ({ setSelf, onSet }) => {
      if (typeof window === 'undefined') return
      const initial = readStoredScheme()
      setSelf(initial)
      applyDarkClass(
        initial === 'dark' || (initial === 'system' && getSystemPrefersDark()),
      )

      onSet((next) => {
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
        } catch {
          // ignore quota errors
        }
        applyDarkClass(
          next === 'dark' || (next === 'system' && getSystemPrefersDark()),
        )
      })
    },
  ],
})

export function useColorScheme() {
  const [scheme, setSchemeState] = useRecoilState(colorSchemeState)
  const [prefersDark, setPrefersDark] = useState<boolean>(getSystemPrefersDark)

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    )
      return
    const mql = window.matchMedia('(prefers-color-scheme: dark)')
    setPrefersDark(mql.matches)
    const onChange = (e: MediaQueryListEvent) => setPrefersDark(e.matches)
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange)
      return () => mql.removeEventListener('change', onChange)
    }
    mql.addListener(onChange)
    return () => mql.removeListener(onChange)
  }, [])

  const dark = scheme === 'dark' || (scheme === 'system' && prefersDark)

  useEffect(() => {
    applyDarkClass(dark)
  }, [dark])

  const setScheme = useCallback(
    (next: ColorScheme) => {
      setSchemeState(next)
      applyDarkClass(
        next === 'dark' || (next === 'system' && getSystemPrefersDark()),
      )
    },
    [setSchemeState],
  )

  return { scheme, dark, setScheme }
}
