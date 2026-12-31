/**
 * Join an API base URL and a path without producing `//` (e.g. when the user
 * pastes `https://api.openai.com/v1/` into the configuration).
 */
export function joinApiUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`
}
