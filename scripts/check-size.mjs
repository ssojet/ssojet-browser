// What a browser app ships must stay small. Limits are gzipped bytes.
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

const LIMITS = {
  'dist/index.js': 5 * 1024,
  'dist/index.cjs': 5 * 1024,
  // The <script> build is minified and loaded as is, so it gets a tighter budget.
  'dist/index.global.js': 4 * 1024,
}
let failed = false
for (const [file, limit] of Object.entries(LIMITS)) {
  const raw = readFileSync(file)
  const size = gzipSync(raw, { level: 9 }).length
  const ok = size <= limit
  failed ||= !ok
  console.log(
    `${ok ? 'OK  ' : 'FAIL'} ${file}: ${size} bytes gzipped, ${raw.length} raw (limit ${limit})`,
  )
}
process.exit(failed ? 1 : 0)
