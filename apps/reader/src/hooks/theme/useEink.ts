import { useCallback, useEffect } from 'react'

import { useSettings } from '@flow/reader/state'

export function useEink() {
  const [settings, setSettings] = useSettings()
  const eink = Boolean(settings.eink)

  useEffect(() => {
    if (typeof document === 'undefined') return
    const root = document.documentElement
    root.classList.toggle('eink', eink)
    const themeColor = eink
      ? '#f1eee8'
      : root.classList.contains('dark')
      ? '#24292e'
      : 'white'
    document.querySelector('#theme-color')?.setAttribute('content', themeColor)
  }, [eink])

  const setEink = useCallback(
    (enabled: boolean) => {
      if (typeof document !== 'undefined') {
        document.documentElement.classList.toggle('eink', enabled)
      }
      setSettings((prev) => ({ ...prev, eink: enabled }))
    },
    [setSettings],
  )

  const toggleEink = useCallback(() => {
    setSettings((prev) => {
      const next = !prev.eink
      if (typeof document !== 'undefined') {
        document.documentElement.classList.toggle('eink', next)
      }
      return { ...prev, eink: next }
    })
  }, [setSettings])

  return { eink, setEink, toggleEink }
}
