import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
assert.equal(pkg.name, '@rsrsai/omp')
assert.deepEqual(pkg.omp.extensions, ['./lib/index.js'])
const [packed] = JSON.parse(execSync('npm pack --dry-run --ignore-scripts --json', { encoding: 'utf8' }))
const files = packed.files.map(file => file.path)
assert.deepEqual(files.sort(), ['LICENSE', 'README.md', 'README.zh-CN.md', 'lib/index.js', 'lib/memory.js', 'lib/runtime.js', 'lib/respire-runtime-client.mjs', 'lib/wrap-up.js', 'package.json'].sort())
const { loadExtensions } = await import('@oh-my-pi/pi-coding-agent/extensibility/extensions/loader')
const loaded = await loadExtensions([resolve(pkg.omp.extensions[0])], process.cwd())
assert.deepEqual(loaded.errors, [])
assert.equal(loaded.extensions.length, 1)
const { handlers } = loaded.extensions[0]
for (const name of ['input', 'context', 'before_agent_start', 'agent_end', 'tool_call', 'session_switch', 'session_branch', 'session_shutdown']) {
  assert.equal(handlers.get(name)?.length, 1, `Missing OMP handler: ${name}`)
}
assert.deepEqual([...loaded.extensions[0].tools.keys()].sort(), ['respire_memory', 'respire_memory_remember', 'respire_memory_update', 'respire_memory_merge'].sort())
console.log(`Verified ${packed.filename}: package contents and OMP loader`)
