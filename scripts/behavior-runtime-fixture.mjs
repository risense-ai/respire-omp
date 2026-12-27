import { createServer } from 'node:http'
import { Runtime as Client } from '../lib/runtime.js'
export { READ_TOOL, WRITE_TOOLS } from '../lib/runtime.js'

export const id = 'abcdef12-1111-2222-3333-444455556666'
export const storedId = '12345678-1111-2222-3333-444455556666'
export const text = 'The project release requires a smoke test.'
export const healthy = { status: 'ready', instance_id: 'fixture', account_id: 'fixture-account', generation: 1,
  capabilities: [], workspace_mode: 'normal', store_ready: true }
export const calls = [], completions = []
export const control = { impl: undefined, complete: undefined }
let stored
const server = createServer(async (req, res) => {
  try {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const call = { method: req.method, path: req.url, body: raw ? JSON.parse(raw) : undefined }
    calls.push(call)
    const override = await control.impl?.(call)
    let body = override?.body
    if (override === undefined) {
      if (req.url === '/v1/health') body = healthy
      else if (req.url === '/v1/prompt') body = { instructions: 'Read policy and candidates before writing. Never force.' }
      else if (req.url === '/v1/agent-config') body = { workspace_mode: 'normal' }
      else if (req.url === '/v1/memories/recall') body = { hits: [{ memory: { id, title: 'Known fact', content: text }, score: 0.5 }] }
      else if (req.url.startsWith('/v1/memories/resolve?prefix=')) body = { id: decodeURIComponent(req.url.split('=')[1]) === storedId ? storedId : id }
      else if (req.method === 'GET' && req.url === `/v1/memories/${id}`) body = { id, content: text, title: text, parent_id: null, importance: 'trivial' }
      else if (req.method === 'GET' && req.url === `/v1/memories/${storedId}`) body = stored
      else if (['POST', 'PATCH'].includes(req.method) && /^\/v1\/memories(?:$|\/merge$|\/[a-f\d-]+$)/.test(req.url)) {
        stored = { ...(req.method === 'PATCH' ? stored : {}), ...call.body, id: storedId }
        body = stored
      } else throw new Error(`Unexpected Runtime fixture request: ${req.method} ${req.url}`)
    }
    res.writeHead(override?.status ?? 200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
    call.completed = true
  } catch (error) {
    res.writeHead(500, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: error.message }))
  }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
export class Runtime extends Client {
  constructor() { super({ url: `http://127.0.0.1:${server.address().port}` }) }
}
export function resetCalls() {
  calls.length = 0; completions.length = 0
  control.impl = undefined; control.complete = undefined; stored = undefined
}
export const writes = () => calls.filter(c => c.method !== 'GET' && !['/v1/memories/recall', '/v1/memories/candidates'].includes(c.path))
export async function complete(model, context, options) {
  completions.push({ model, context, options })
  if (!control.complete) throw new Error('No synthetic model response configured')
  return control.complete(model, context, options)
}
export async function close() {
  server.closeAllConnections()
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
}
