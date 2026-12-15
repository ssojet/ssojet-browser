import { afterEach, vi } from 'vitest'

afterEach(() => {
  vi.useRealTimers()
  if (typeof window !== 'undefined') {
    window.sessionStorage.clear()
    document.body.textContent = ''
  }
})
