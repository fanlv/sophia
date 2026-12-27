import { AUTH_EXPIRED_EVENT, getCSRFToken, setAuthPrincipal } from '../auth'

function mergeHeaders(base?: HeadersInit, extra?: HeadersInit): Headers {
  const headers = new Headers(base)
  if (extra) {
    new Headers(extra).forEach((value, key) => {
      headers.set(key, value)
    })
  }
  return headers
}

function isSameOrigin(url: string): boolean {
  try {
    return new URL(url, window.location.href).origin === window.location.origin
  } catch {
    return false
  }
}

export function installAuthFetch() {
  const originalFetch = window.fetch.bind(window)

  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (input instanceof Request) {
      // Request.url is already absolute, resolved against the document.
      if (!isSameOrigin(input.url)) return originalFetch(input, init)
      const headers = mergeHeaders(input.headers, init?.headers)
      const method = (init?.method || input.method || 'GET').toUpperCase()
      const csrf = getCSRFToken()
      if (csrf && !['GET', 'HEAD', 'OPTIONS'].includes(method)) headers.set('X-CSRF-Token', csrf)
      const req = new Request(input, { ...init, headers, credentials: init?.credentials ?? 'include' })
      return originalFetch(req).then(handleAuthResponse)
    }

    if (!isSameOrigin(String(input))) return originalFetch(input, init)

    const headers = mergeHeaders(init?.headers)
    const method = (init?.method || 'GET').toUpperCase()
    const csrf = getCSRFToken()
    if (csrf && !['GET', 'HEAD', 'OPTIONS'].includes(method)) headers.set('X-CSRF-Token', csrf)
    return originalFetch(input, { ...init, headers, credentials: init?.credentials ?? 'include' }).then(handleAuthResponse)
  }) as typeof window.fetch
}

function handleAuthResponse(response: Response): Response {
  if (response.status === 401) {
    setAuthPrincipal(null)
    window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT))
  }
  return response
}
