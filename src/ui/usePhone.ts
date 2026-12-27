import { useSyncExternalStore } from 'react'

/** Matches the two phone layouts in styles.css. */
const PHONE = '(max-width: 720px), (max-width: 960px) and (max-height: 500px) and (orientation: landscape)'

const subscribe = (onChange: () => void) => {
  const media = window.matchMedia(PHONE)
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}

export const isPhone = () => window.matchMedia(PHONE).matches
export const usePhone = () => useSyncExternalStore(subscribe, isPhone)
