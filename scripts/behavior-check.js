import * as nodeModule from 'node:module'
import assert from 'node:assert/strict'

const { resolve } = await import('./behavior-hooks.mjs')
if (typeof nodeModule.registerHooks === 'function') nodeModule.registerHooks({ resolve })
else nodeModule.register(new URL('./behavior-hooks.mjs', import.meta.url).href)
const { default: respire } = await import('../lib/index.js')
const { calls, control, resetCalls, statusCalls } = await import('./behavior-rsrs-stub.mjs')

function harness({ hasUI = true } = {}) {
  const handlers = new Map(), notices = [], flags = { 'respire-rsrs': '/bin/rsrs' }
  const ctx = { cwd: '/proj/work', hasUI, sessionManager: { getSessionId: () => 'session' },
    ui: { notify: (message, level) => notices.push({ message, level }) },
    model: { id: 'fixture' }, modelRegistry: { complete: async () => { throw new Error('unused') } } }
  const pi = { on: (name, fn) => handlers.set(name, fn), registerFlag() {}, getFlag: name => flags[name],
    sendMessage: message => notices.push({ message: message.content }) }
  respire(pi)
  return { handlers, ctx, notices,
    emit: async (name, event = {}) => handlers.get(name)?.({ type: name, ...event }, ctx) }
}

const healthy = { status: 'ok', summary: { session: { has_session: true }, local_alive: 30, unlocked: true } }
const recall = { status: 'ok', details: [{ id: 'a1b2c3d4-1111-2222-3333-444455556666', title: 'Known fact', score: 0.5 }] }
const user = (text, timestamp = Date.now()) => ({ role: 'user', content: text, timestamp })
const done = text => ({ type: 'agent_end', messages: [user(text), { role: 'assistant', content: [{ type: 'text', text: 'Done' }], stopReason: 'stop' }] })

{
  const h = harness()
  resetCalls(); control.impl = async args => args[0] === 'status' ? healthy : recall
  const prompt = 'What was the release policy?'
  await h.emit('session_start')
  await h.emit('input', { source: 'interactive', text: prompt })
  const projected = await h.emit('context', { messages: [user(prompt)] })
  assert.equal(projected.messages[0].content, prompt)
  assert.match(projected.messages[1].content, /Known fact/)
  assert.equal(projected.messages[1].display, false)
  assert.equal(statusCalls().length, 1)
  await h.emit('input', { source: 'interactive', text: '/nomem next' })
  assert.equal(statusCalls().length, 1)
  await h.emit('session_shutdown')
}

for (const text of ['/nomem query', '#nomem query', 'password=not-a-real-secret']) {
  const h = harness()
  resetCalls(); await h.emit('session_start'); await h.emit('input', { source: 'interactive', text })
  assert.equal(calls.length, 0, text)
  await h.emit('session_shutdown')
}

{
  const h = harness()
  resetCalls(); control.impl = async () => healthy
  await h.emit('session_start'); await h.emit('input', { source: 'interactive', text: 'remember: A confirmed fact' })
  assert.equal(calls.length, 1)
  const projected = await h.emit('context', { messages: [user('remember: A confirmed fact')] })
  assert.match(projected.messages[1].content, /Nothing was written/)
  await h.emit('agent_end', done('remember: A confirmed fact'))
  await h.emit('session_shutdown')
}

{
  const h = harness()
  const event = { systemPrompt: ['existing prompt'] }
  assert.deepEqual(await h.emit('before_agent_start', event), { systemPrompt: ['existing prompt', await (await import('../lib/memory.js')).RULES] })
  await h.emit('session_shutdown')
}

{
  resetCalls()
  const h = harness()
  const result = await h.emit('tool_call', { toolName: 'bash', input: { command: 'rsrs remember fact --importance important' } })
  assert.match(result.reason, /require an explicit real parent/)
  assert.equal(calls.length, 0)
  await h.emit('session_shutdown')
}

console.log('OMP behavior: recall isolation, skip prefixes, explicit store, prompt rules and write guard passed')
