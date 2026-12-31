export interface HttpRetryOptions {
  signal?: AbortSignal
  /** Timeout for receiving the response headers. 0 disables the timeout. */
  timeoutMs?: number
  retries?: number
  retryBaseMs?: number
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500
}

function retryDelay(
  response: Response,
  attempt: number,
  baseMs: number,
): number {
  const header = response.headers.get('retry-after')
  if (header) {
    const seconds = Number(header)
    if (Number.isFinite(seconds)) {
      return Math.min(seconds * 1000, 30000)
    }
    const date = Date.parse(header)
    if (Number.isFinite(date)) {
      return Math.min(Math.max(0, date - Date.now()), 30000)
    }
  }
  // Exponential backoff with a small amount of jitter.
  return baseMs * 2 ** attempt + Math.floor(Math.random() * 200)
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }

    const cleanup = () => {
      window.clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      cleanup()
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = window.setTimeout(() => {
      cleanup()
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort)
  })
}

/**
 * Fetch with a header timeout and retries for 429 / 5xx and network errors.
 * The timeout only covers the initial request (not a streaming response body).
 */
export async function fetchWithRetry(
  input: string,
  init: RequestInit = {},
  options: HttpRetryOptions = {},
): Promise<Response> {
  const { signal, timeoutMs = 60000, retries = 2, retryBaseMs = 800 } = options

  let attempt = 0

  while (attempt <= retries) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }

    const controller = new AbortController()
    let timedOut = false
    let timeout: number | undefined

    const onAbort = () => controller.abort()
    signal?.addEventListener('abort', onAbort)

    if (timeoutMs > 0) {
      timeout = window.setTimeout(() => {
        timedOut = true
        controller.abort()
      }, timeoutMs)
    }

    try {
      const response = await fetch(input, {
        ...init,
        signal: controller.signal,
      })

      // Headers arrived; the timeout no longer applies to a streamed body.
      if (timeout !== undefined) {
        window.clearTimeout(timeout)
        timeout = undefined
      }

      if (isRetryableStatus(response.status) && attempt < retries) {
        const delay = retryDelay(response, attempt, retryBaseMs)
        await response.body?.cancel().catch(() => undefined)
        attempt++
        if (process.env.NODE_ENV === 'development') {
          console.warn(
            `[HTTP] Retrying in ${delay}ms after status ${response.status} (attempt ${attempt}/${retries})`,
          )
        }
        await sleep(delay, signal)
        continue
      }

      return response
    } catch (error) {
      if (signal?.aborted) throw error

      const retryable = timedOut || error instanceof TypeError
      if (!retryable || attempt >= retries) {
        if (timedOut) throw new Error('Request timed out')
        throw error
      }

      attempt++
      const delay = retryBaseMs * 2 ** (attempt - 1)
      if (process.env.NODE_ENV === 'development') {
        console.warn(
          `[HTTP] Retrying in ${delay}ms after network error (attempt ${attempt}/${retries})`,
        )
      }
      if (timeout !== undefined) {
        window.clearTimeout(timeout)
        timeout = undefined
      }
      await sleep(delay, signal)
      continue
    } finally {
      if (timeout !== undefined) window.clearTimeout(timeout)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  throw new Error('Request failed after retries')
}
