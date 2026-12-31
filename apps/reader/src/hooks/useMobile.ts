import { useEffect } from 'react'
import { atom, useRecoilState } from 'recoil'

export const mobileState = atom<boolean | undefined>({
  key: 'mobile',
  default: undefined,
})

export function useMobile() {
  const [mobile, setMobile] = useRecoilState(mobileState)

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px)')
    const sync = () => setMobile(mq.matches)
    sync()

    const onChange = (e: MediaQueryListEvent) => setMobile(e.matches)
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange)
    } else {
      mq.addListener(onChange)
    }
    window.addEventListener('resize', sync, { passive: true })

    return () => {
      if (typeof mq.removeEventListener === 'function') {
        mq.removeEventListener('change', onChange)
      } else {
        mq.removeListener(onChange)
      }
      window.removeEventListener('resize', sync)
    }
  }, [setMobile])

  return mobile
}
