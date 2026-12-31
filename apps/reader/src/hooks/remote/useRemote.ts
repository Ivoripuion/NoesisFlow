import { parseCookies } from 'nookies'
import useSWR from 'swr/immutable'

import { DATA_FILENAME, mapToToken } from '@flow/reader/syncConstants'

/**
 * Skip remote requests entirely when Dropbox is not configured or connected.
 * Without a client id the SDK cannot refresh the token, so the request would
 * be sent unauthenticated and fail with a 400.
 */
function remoteKey(key: string): string | null {
  if (typeof document === 'undefined') return null
  if (!process.env.NEXT_PUBLIC_DROPBOX_CLIENT_ID) return null
  const cookies = parseCookies()
  return cookies[mapToToken['dropbox']] ? key : null
}

export function useRemoteFiles() {
  return useSWR(
    remoteKey('/files'),
    async (path: string) => {
      const { dropboxFilesFetcher } = await import('@flow/reader/sync')
      return dropboxFilesFetcher(path)
    },
    { shouldRetryOnError: false },
  )
}

export function useRemoteBooks() {
  return useSWR(
    remoteKey(`/${DATA_FILENAME}`),
    async (path: string) => {
      const { dropboxBooksFetcher } = await import('@flow/reader/sync')
      return dropboxBooksFetcher(path)
    },
    { shouldRetryOnError: false },
  )
}
