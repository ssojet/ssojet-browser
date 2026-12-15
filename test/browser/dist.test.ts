// The built ESM and CJS files, as a bundler or Node would load them.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

const EXPORTS = ['SSOJetBrowserError', 'bindDom', 'createSSOJet']

describe('built files', () => {
  it('ESM imports in Node (SSR) with no window', async () => {
    expect(typeof window).toBe('undefined')
    // A variable path keeps typecheck independent of the build (CI typechecks first).
    const built = '../../dist/index.js'
    const mod: typeof import('../../src/index') = await import(/* @vite-ignore */ built)
    expect(Object.keys(mod).sort()).toEqual(EXPORTS)
    expect(mod.createSSOJet().loginUrl()).toBe('/auth/login?returnTo=%2F')
  })

  it('CJS requires in Node', () => {
    const mod = createRequire(import.meta.url)('../../dist/index.cjs')
    expect(Object.keys(mod).sort()).toEqual(EXPORTS)
  })

  it('the IIFE defines only the SSOJet global, without touching window at load', () => {
    const sandbox: Record<string, unknown> = {}
    runInNewContext(readFileSync('dist/index.global.js', 'utf8'), sandbox)
    expect(Object.keys(sandbox)).toEqual(['SSOJet'])
    expect(Object.keys(sandbox.SSOJet as object).sort()).toEqual(EXPORTS)
  })
})
