import * as nodeModule from 'node:module'
import assert from 'node:assert/strict'

const { resolve } = await import('./behavior-hooks.mjs')
nodeModule.registerHooks({ resolve })
const { default: respire } = await import('../lib/index.js')
const { Runtime, calls, completions, control, resetCalls, writes, healthy, id, storedId, text, close } = await import('./behavior-runtime-fixture.mjs')
const { RuntimeError } = await import('../lib/respire-runtime-client.mjs')

function harness({ hasUI = true } = {}) {
  const handlers = new Map(), notices = [], tools = new Map()
  let authCalls = 0
  const ctx = { cwd: '/proj/work', hasUI, sessionManager: { getSessionId: () => 'session' },
    ui: { notify: (message, level) => notices.push({ message, level }) },
    model: { id: 'fixture' }, modelRegistry: { getApiKeyAndHeaders: async model => {
      assert.equal(model, ctx.model); authCalls++; return { fixtureAuth: true }
    } } }
  const pi = { on: (name, fn) => handlers.set(name, fn), registerTool: tool => tools.set(tool.name, tool),
    sendMessage: message => notices.push({ message: message.content }) }
  respire(pi)
  return { handlers, ctx, notices, tools, authCalls: () => authCalls,
    emit: async (name, event = {}) => handlers.get(name)?.({ type: name, ...event }, ctx),
    tool: async (name, args) => tools.get(name).execute('fixture-call', args, undefined, undefined, ctx) }
}
const user = (value, timestamp = Date.now()) => ({ role: 'user', content: value, timestamp })
const answer = content => ({ role: 'assistant', content, stopReason: 'stop', timestamp: Date.now() })
const done = value => ({ messages: [user(value), answer([{ type: 'text', text: 'Done' }])] })
const fact = { text, title: text, status: 'confirmed', sources: [{ index: 0, quote: text }] }
const extract = value => answer([{ type: 'text', text: JSON.stringify(value) }])
const call = (command, extra = {}) => ({ type: 'toolCall', id: `tool-${command}`, name: 'respire_memory', arguments: { command, ...extra } })
let tests = 0
try {
  {
    const h = harness(); resetCalls()
    const prompt = 'What was the release policy?'
    await h.emit('session_start'); await h.emit('input', { source: 'interactive', text: prompt })
    const projected = await h.emit('context', { messages: [user(prompt)] })
    assert.equal(projected.messages[0].content, prompt)
    assert.match(projected.messages[1].content, /Known fact/)
    assert.equal(projected.messages[1].display, false)
    assert.deepEqual(calls.find(c => c.path === '/v1/memories/recall').body, { query: prompt, top_k: 5 })
    const before = calls.length
    await h.emit('input', { source: 'interactive', text: '/nomem next' }); assert.equal(calls.length, before)
    await h.emit('session_shutdown'); tests++
  }
  for (const value of ['/nomem query', '#nomem query', 'password=not-a-real-secret']) {
    const h = harness(); resetCalls()
    await h.emit('session_start'); await h.emit('input', { source: 'interactive', text: value })
    assert.equal(calls.length, 0, value); await h.emit('session_shutdown'); tests++
  }
  {
    const h = harness(); resetCalls()
    await h.emit('session_start'); await h.emit('input', { source: 'interactive', text: 'remember: A confirmed fact' })
    assert.equal(writes().length, 0)
    const projected = await h.emit('context', { messages: [user('remember: A confirmed fact')] })
    assert.match(projected.messages[1].content, /Nothing was written/)
    await h.emit('agent_end', done('remember: A confirmed fact')); await h.emit('session_shutdown')
    assert.equal(completions.length, 0); tests++
  }
  {
    const h = harness(); resetCalls()
    const event = { systemPrompt: ['existing prompt'] }
    assert.deepEqual(await h.emit('before_agent_start', event), { systemPrompt: ['existing prompt', (await import('../lib/memory.js')).RULES] })
    assert.equal(h.tools.size, 4)
    for (const operation of ['remember', 'update', 'attach', 'extract', 'forget', 'restore', 'merge']) {
      for (const prefix of ['memory_', 'respire_memory_', 'mcp__server__memory_', 'mcp__server__respire_memory_',
        'mcp__respire_memsrv_memory_', 'mcp__respire_memsrv_respire_memory_',
        'mcp__respire_memsrv__memory_', 'mcp__respire_memsrv__respire_memory_', 'mcp__respire_memory_respire_memory_']) {
        const name = prefix + operation
        const result = await h.emit('tool_call', { toolName: name, input: {} })
        assert.equal(result?.block, !h.tools.has(name) ? true : undefined, name)
      }
    }
    assert.equal(calls.length, 0); await h.emit('session_shutdown'); tests++
  }
  {
    const h = harness(); resetCalls()
    for (const command of [
      ...['rsrs', 'respire', 'rsrs.exe', 'respire.cmd', 'rsrs.ps1'].flatMap(executable =>
        ['remember', 'update', 'attach', 'extract', 'forget', 'restore', 'merge'].flatMap(operation =>
          [`${executable} ${operation} fact`, `& "C:\\tools\\${executable}" --client-only ${operation} fact`])),
      'curl -K config.txt', 'curl -Kconfig.txt', 'curl -sKconfig.txt', 'curl --config config.txt', 'curl --config=config.txt',
      'curl.exe --config config.txt https://example.test', 'wget -i urls.txt', 'wget -iurls.txt',
      'wget --input-file=urls.txt', 'wget --post-file body.json https://example.test',
      'wget.exe --post-file=body.json https://example.test', 'wget --body-file body.json https://example.test',
      'wget --post-data=content https://example.test', 'wget --body-data=content https://example.test',
      'curl -XPOST http://localhost/v1/memories', 'curl -XDELETE http://localhost/v1/memories/id',
      'curl -sd@body.json http://127.0.0.1:15169/v1/memories',
      'curl -sXPOST http://127.0.0.1:15169/v1/memories',
      'curl -sd@body.json http://127.0.0.1:15169/v1/mem%6fries',
      'curl -sXPOST http://127.0.0.1:15169/v1/mem%6Fries',
      'curl -sd@body.json http://localhost/other', 'curl -sXPOST http://localhost/other',
      'curl http://127.0.0.1:15169/v1/mem%6fries',
      'curl http://127.0.0.1:15169/%761%2Fmemories',
      String.raw`curl http://127.0.0.1:15169/v1\memories`,
      'curl http://127.0.0.1:15169/v1%5Cmemories',
      'curl http://127.0.0.1:15169/v1/mem%6fries?bad=%zz',
      'curl -d@body.json "$url"', 'curl --json @body.json "$url"', 'curl -X$method $url',
      'Invoke-RestMethod -Uri $url -Method $method -Body $body',
      'node -e "fetch(url, options)"', 'node -e "fetch (url, options)"',
      ...['requests', 'httpx'].flatMap(client =>
        ['post', 'put', 'patch', 'delete', 'request'].map(method => `python -c "${client}.${method}(url, **options)"`)),
      'curl -X PATCH "$base/v1/"\'memories/id\' -d @body.json',
      'Invoke-RestMethod -Uri $url -Method Post -Body $body',
      'python -c "requests.post(url, json=body)"', 'node -e "fetch(url,{method: \'POST\',body})"',
      'python -c "urllib.request.urlopen(url, data=payload)"',
      'python -c "from requests import post; post(url, json=body)"',
    ]) {
      for (const tool of ['bash', 'powershell', 'Shell', 'exec', 'exec_command', 'terminal']) {
        for (const prefix of ['', 'mcp__host__', 'mcp__host_', 'mcp__host_server_']) {
          const toolName = prefix + tool
          for (const key of ['command', 'cmd', 'script']) {
            assert.equal((await h.emit('tool_call', { toolName, input: { [key]: command } }))?.block, true, `${toolName}: ${command}`)
          }
          assert.equal(await h.emit('tool_call', { toolName, input: { command: 'git status --short' } }), undefined, toolName)
        }
      }
    }
    for (const command of ['git status --short', 'git fetch origin', 'git fetch --all', 'pip install requests', 'rg requests lib',
      'pip install httpx', 'rg httpx lib', 'rsrs --client-only show abcdef12 --json',
      'respire --client-only recall remember --json', 'curl https://example.test', 'curl -k https://example.test',
      'curl -I https://example.test', 'wget -O result.txt https://example.test', 'other --config settings.json']) {
      assert.equal(await h.emit('tool_call', { toolName: 'bash', input: { command } }), undefined, command)
    }
    assert.equal(calls.length, 0); await h.emit('session_shutdown'); tests++
  }
  {
    const h = harness(); resetCalls()
    for (const [language, code] of [
      ['js', 'fetch("http://localhost/v1/memories", { method: "POST", body: JSON.stringify(payload) })'],
      ['js', 'http.request("http://localhost/v1/memories/id", { method: "PATCH" })'],
      ['js', 'https.request("https://localhost/v1/memories/id", { method: "DELETE" })'],
      ['py', 'requests.post("http://localhost/v1/memories", json=payload)'],
      ['py', 'requests.patch("http://localhost/v1/memories/id", json=payload)'],
      ['py', 'import http.client; conn = http.client.HTTPConnection("localhost"); conn.request("DELETE", "/v1/memories/id")'],
      ['js', 'fetch(url, options)'],
      ['py', 'requests.post(url, json=payload)'],
    ]) {
      assert.equal((await h.emit('tool_call', { toolName: 'eval', input: { language, code } }))?.block, true, code)
    }
    for (const [language, code] of [['js', '1 + 1'], ['py', 'print(1 + 1)']]) {
      assert.equal(await h.emit('tool_call', { toolName: 'eval', input: { language, code } }), undefined, code)
    }
    assert.equal(calls.length, 0); await h.emit('session_shutdown'); tests++
  }
  // Foreground writes use actual HTTP, parent validation and the client's pinned scope.
  {
    const h = harness(); resetCalls()
    const result = await h.tool('respire_memory_remember', { content: '-5°C is the freezer limit.', importance: 'important', parent_id: id })
    assert.equal(result.details.id, storedId)
    assert.equal(writes().length, 1)
    assert.deepEqual(writes()[0].body.expected_scope, { account_id: healthy.account_id, instance_id: healthy.instance_id, generation: 1 })
    assert.ok(writes()[0].body.operation_id)
    assert.equal((await h.tool('respire_memory', { command: 'show', id: storedId })).details.content, '-5°C is the freezer limit.')
    await h.emit('session_shutdown'); tests++
  }
  for (const params of [{ content: text, importance: 'important' }, { content: 'token=not-a-real-test-secret' }]) {
    const h = harness(); resetCalls()
    await assert.rejects(h.tool('respire_memory_remember', params))
    assert.equal(writes().length, 0); await h.emit('session_shutdown'); tests++
  }
  // Exercise the full budget, including a parent outside the five candidates.
  for (const candidateCount of [0, 1, 2, 3, 4, 5]) {
    const h = harness(); resetCalls()
    const candidateIds = Array.from({ length: candidateCount }, (_, n) => id.replace('abcdef12', `fedcba0${n}`))
    control.impl = c => {
      if (c.path === '/v1/memories/recall') return { body: { hits: candidateIds.map(id => ({ memory: { id } })) } }
      const prefix = c.path.split('resolve?prefix=')[1]
      if (candidateIds.includes(prefix)) return { body: { id: prefix } }
      const candidate = candidateIds.find(id => c.path === `/v1/memories/${id}`)
      if (candidate) return { body: { id: candidate, content: 'Different known fact', title: 'Known fact' } }
    }
    const reads = candidateIds.map(id => call('show', { id })).concat(call('show', { id }))
    const responses = [extract({ facts: [fact] }),
      ...(candidateCount === 5
        ? [call('prompt'), call('recall', { text: 'release' }), ...reads].map(c => answer([c]))
        : [answer([call('prompt'), call('recall', { text: 'release' })]), answer(reads)]),
      answer([call('remember', { text, title: text, parent: id })])]
    const expectedCompletions = responses.length
    control.complete = async (_model, _context, options) => {
      assert.equal(options.fixtureAuth, true); assert.equal(options.registry, h.ctx.modelRegistry)
      assert.equal(options.maxRetries, 0); assert.ok(responses.length)
      return responses.shift()
    }
    await h.emit('session_start'); await h.emit('input', { source: 'interactive', text })
    await h.emit('agent_end', done(text))
    // Wait on the same request task through the host's switch lifecycle, without cancelling it.
    const deadline = Date.now() + 5000
    while (responses.length || !calls.some(c => c.method === 'GET' && c.path === `/v1/memories/${storedId}` && c.completed)) {
      assert.ok(Date.now() < deadline, 'agent_end did not complete extraction, write and readback')
      await new Promise(resolve => setImmediate(resolve))
    }
    await new Promise(resolve => setTimeout(resolve, 25))
    await h.emit('agent_end', done(text)); await h.emit('session_before_switch'); await h.emit('session_shutdown')
    assert.equal(writes().length, 1); assert.equal(h.authCalls(), expectedCompletions); assert.equal(h.notices.length, 0)
    for (const candidate of candidateIds) assert.ok(calls.some(c => c.path === `/v1/memories/${candidate}`))
    assert.ok(calls.some(c => c.path === '/v1/prompt')); assert.ok(calls.some(c => c.path === '/v1/agent-config')); tests++
  }
  for (const transition of ['input', 'session_switch', 'session_branch']) {
    const h = harness(); resetCalls()
    let release
    control.complete = () => new Promise(resolve => { release = resolve })
    await h.emit('session_start'); await h.emit('input', { source: 'interactive', text })
    await h.emit('agent_end', done(text))
    const deadline = Date.now() + 5000
    while (!release) {
      assert.ok(Date.now() < deadline, 'agent_end did not reach the model')
      await new Promise(resolve => setImmediate(resolve))
    }
    await h.emit(transition, transition === 'input' ? { source: 'interactive', text: '/nomem next' } : {})
    const before = calls.length
    release(extract({ facts: [fact] })); await new Promise(resolve => setImmediate(resolve))
    await h.emit('session_shutdown')
    assert.equal(calls.length, before); assert.equal(completions.length, 1); assert.equal(writes().length, 0); tests++
  }
  for (const stop of ['aborted', 'error', 'continued']) {
    const h = harness(); resetCalls()
    await h.emit('session_start'); await h.emit('input', { source: 'interactive', text })
    const event = done(text)
    if (stop === 'continued') event.willContinue = true
    else event.messages.at(-1).stopReason = stop
    await h.emit('agent_end', event); await h.emit('session_shutdown')
    assert.equal(completions.length, 0); assert.equal(writes().length, 0); tests++
  }
  {
    const h = harness(); resetCalls()
    await h.tool('respire_memory_remember', { content: text, importance: 'important', parent_id: id })
    const updated = await h.tool('respire_memory_update', { id: storedId, content: '-5°C is the freezer limit.' })
    assert.equal(updated.details.content, '-5°C is the freezer limit.')
    assert.equal(writes()[1].method, 'PATCH'); assert.equal(writes()[1].path, `/v1/memories/${storedId}`)
    const merged = await h.tool('respire_memory_merge', { content: text, parent_id: id, ids: [storedId] })
    assert.equal(merged.details.id, storedId); assert.equal(writes()[2].path, '/v1/memories/merge')
    await assert.rejects(h.tool('respire_memory_update', { id, importance: 'important' }), /real parent/)
    await assert.rejects(h.tool('respire_memory_update', { id, parent_id: id }), /parent itself/)
    await assert.rejects(h.tool('respire_memory_merge', { content: text, parent_id: id, ids: [id] }), /distinct/)
    assert.equal(writes().length, 3); await h.emit('session_shutdown'); tests++
  }
  for (const status of [401, 403]) {
    const h = harness(); resetCalls()
    control.impl = c => c.path === '/v1/health' ? { status, body: { message: 'private server detail' } } : undefined
    await h.emit('session_start'); await h.emit('input', { source: 'interactive', text })
    const projected = await h.emit('context', { messages: [user(text)] })
    assert.match(projected.messages[1].content, new RegExp(`http_error: Runtime returned HTTP ${status}`))
    assert.doesNotMatch(projected.messages[1].content, /private server detail/)
    await h.emit('agent_end', done(text)); await h.emit('session_shutdown')
    assert.equal(completions.length, 0); assert.equal(writes().length, 0); tests++
  }
  for (const error of [new RuntimeError('scope_mismatch', 'Runtime scope changed; no write was submitted'),
    new RuntimeError('endpoint_mismatch', 'Runtime endpoint identity does not match health'),
    new RuntimeError('invalid_endpoint', 'password=private-test-value'), new Error('private unexpected detail')]) {
    const h = harness(); resetCalls()
    const original = Runtime.prototype.call
    Runtime.prototype.call = async () => { throw error }
    try {
      await h.emit('session_start'); await h.emit('input', { source: 'interactive', text })
      const projected = await h.emit('context', { messages: [user(text)] })
      const note = projected.messages[1].content
      if (['scope_mismatch', 'endpoint_mismatch'].includes(error.code)) {
        assert.ok(note.includes(`${error.code}: ${error.message}`))
      } else assert.equal(note.includes(error.message), false)
      await h.emit('agent_end', done(text)); await h.emit('session_shutdown')
      assert.equal(calls.length, 0); assert.equal(completions.length, 0); assert.equal(writes().length, 0); tests++
    } finally { Runtime.prototype.call = original }
  }
  for (const mode of ['readonly', 'off']) {
    const h = harness(); resetCalls()
    control.impl = c => c.path === '/v1/health' ? { body: { ...healthy, workspace_mode: mode } } : undefined
    await h.emit('session_start'); await h.emit('input', { source: 'interactive', text })
    assert.equal(calls.some(c => c.path === '/v1/memories/recall'), mode === 'readonly')
    await h.emit('agent_end', done(text)); await h.emit('session_shutdown')
    assert.equal(completions.length, 0); assert.equal(writes().length, 0); tests++
  }
  {
    const h = harness(); resetCalls()
    control.impl = c => c.method === 'DELETE' ? { status: 204 } : undefined
    const client = new Runtime()
    await client.request('DELETE', `/v1/memories/${id}`)
    const delCall = calls.find(c => c.method === 'DELETE' && c.path === `/v1/memories/${id}`)
    assert.ok(delCall, 'DELETE request should be sent')
    assert.equal(delCall.body, undefined)
    assert.ok(calls.some(c => c.path === '/v1/health'), 'DELETE should verify Runtime health scope')
    await h.emit('session_shutdown'); tests++
  }
  {
    const reqId = '66666666-6666-4666-8666-666666666666'
    const h = harness(); resetCalls()
    control.impl = c => {
      if (c.path === '/v1/memories/recall') return { body: { request_id: reqId, hits: [{ memory: { id, title: 'OMP hit' }, score: 0.9 }] } }
      if (c.path.startsWith('/v1/diary/search')) return { body: { fragments: [] } }
      if (c.path.startsWith('/v1/diary/fragment')) return { body: { fragment: { id: 'f1' } } }
      if (c.path.startsWith('/v1/diary')) return { body: { date: '2026-12-18', entries: [] } }
      if (c.path === '/v1/query-log/mark') return { body: { ok: true } }
      if (c.path === '/v1/memories' && c.method === 'POST' && !c.body.exact_revision) {
        return { status: 422, body: { code: 'candidate_review_required', detail: 'review candidates' } }
      }
      if (c.path === `/v1/memories/${id}` && c.method === 'PATCH') return { body: { id, content: 'updated', revision: 'rev-2' } }
      if (c.path === '/v1/memories' && c.method === 'POST' && c.body.exact_revision === 'rev-1') {
        return { status: 201, body: { id, content: 'created', parent_id: storedId } }
      }
      return undefined
    }
    await h.emit('session_start')
    await h.emit('input', { source: 'interactive', text: 'check diary and recall' })
    const readTool = h.tools.get('respire_memory')
    const writeRemember = h.tools.get('respire_memory_remember')
    const writeUpdate = h.tools.get('respire_memory_update')
    await readTool.execute('1', { command: 'diary', date: '2026-12-18' })
    await readTool.execute('2', { command: 'diary-search', query: 'omp' })
    await readTool.execute('3', { command: 'diary-fragment', source_id: 's1', fragment_id: 'f1' })
    await readTool.execute('4', { command: 'query-log-mark', request_id: 'last', ids: [id.slice(0, 8)], good: true })
    const markCall = calls.find(c => c.path === '/v1/query-log/mark')
    assert.equal(markCall.body.request_id, reqId)
    assert.deepEqual(markCall.body.ids, [id])
    assert.equal(markCall.body.source, 'model')
    await assert.rejects(writeRemember.execute('5', { content: 'fact', importance: 'trivial' }), e => e.code === 'candidate_review_required' && e.status === 422)
    await writeRemember.execute('6', { content: 'fact', importance: 'trivial', exact_revision: 'rev-1' })
    await writeUpdate.execute('7', { id, content: 'updated', expected_revision: 'rev-1' })
    const patchCall = calls.find(c => c.path === `/v1/memories/${id}` && c.method === 'PATCH')
    assert.equal(patchCall.body.expected_revision, 'rev-1')
    await h.emit('session_shutdown'); tests++
  }
  console.log(`OMP behavior: ${tests} scenarios passed (Runtime HTTP, direct tools, guards, agent_end and auth)`)
} finally { await close() }
