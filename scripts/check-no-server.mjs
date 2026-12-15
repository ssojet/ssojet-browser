// The browser bundles must contain no server code and no unsafe patterns:
// they talk to the backend over HTTP only and never touch tokens.
import { readFileSync } from 'node:fs'

const FORBIDDEN = [
  [/@ssojet\/server-js/, 'imports @ssojet/server-js (server code in the browser)'],
  [/@ssojet\/(hono|node|express|nestjs|fastify)\b/, 'imports a server adapter'],
  [/from ['"]node:|require\(['"]node:/, 'imports a Node built-in'],
  [/\b(innerHTML|outerHTML|insertAdjacentHTML)\b|document\.write/, 'writes HTML from strings'],
  [/\beval\s*\(|new Function\s*\(/, 'evaluates strings as code'],
  [/localStorage/, 'touches localStorage'],
  [/document\.cookie/, 'reads or writes cookies'],
  [/client_secret|clientSecret/, 'mentions a client secret'],
  [/console\.(log|warn|error|info|debug)/, 'logs to the console'],
]

let failed = false
for (const file of ['dist/index.js', 'dist/index.cjs', 'dist/index.global.js']) {
  const src = readFileSync(file, 'utf8')
  for (const [re, why] of FORBIDDEN) {
    if (re.test(src)) {
      console.log(`FAIL ${file}: ${why}`)
      failed = true
    }
  }
}
const deps = Object.keys(JSON.parse(readFileSync('package.json', 'utf8')).dependencies ?? {})
if (deps.length) {
  console.log(`FAIL package.json has runtime dependencies: ${deps.join(', ')}`)
  failed = true
}
if (!failed) console.log('OK: bundles have no server code, secrets, HTML strings or console output')
process.exit(failed ? 1 : 0)
