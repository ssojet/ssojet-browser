import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/index.ts'],
  // esm + cjs for bundlers and Node; iife for a <script> tag (global `SSOJet`).
  format: ['esm', 'cjs', 'iife'],
  globalName: 'SSOJet',
  dts: true,
  clean: true,
  target: 'es2020',
  platform: 'browser',
  minify: false,
  esbuildOptions(options, { format }) {
    // Only the script-tag build is minified; the others stay readable.
    if (format === 'iife') options.minify = true
  },
})
