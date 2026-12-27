import assert from 'node:assert/strict'
import { wrapUp, snapshot, LIMITS } from '../lib/wrap-up.js'
import { Runtime, calls as httpCalls, writes, resetCalls, control, healthy, id, storedId, text, close } from './behavior-runtime-fixture.mjs'

const fact = { text, title: text, status: 'confirmed', sources: [{ index: 0, quote: text }] }
const transcript = JSON.stringify([{ role: 'user', text }])
const answer = content => ({ role: 'assistant', content, stopReason: 'stop', timestamp: Date.now() })
const extract = value => answer([{ type: 'text', text: JSON.stringify(value) }])
const call = (command, extra = {}) => ({ type: 'toolCall', id: `tool-${command}`, name: 'respire_memory', arguments: { command, ...extra } })
const flow = (value = fact) => [extract({ facts: [value] }),
  answer([call('prompt'), call('recall', { text: 'release smoke test' })]), answer([call('show', { id })]),
  answer([call('remember', { text: value.text, title: value.title, parent: id })])]
const diary = 'The user requested a release smoke test; verification remains pending.'
const diaryCall = () => call('remember', { text: diary, importance: 'trivial' })
const review = () => answer([call('prompt'), call('recall', { text: 'release' })])
const candidateIds = Array.from({ length: 5 }, (_, n) => id.replace('abcdef12', `fedcba0${n}`))
const candidateHttp = c => {
  if (c.path === '/v1/memories/recall') return { body: { hits: candidateIds.map(id => ({ memory: { id } })) } }
  const prefix = c.path.split('resolve?prefix=')[1]
  if (candidateIds.includes(prefix)) return { body: { id: prefix } }
  const candidate = candidateIds.find(id => c.path === `/v1/memories/${id}`)
  if (candidate) return { body: { id: candidate, content: 'Different known fact', title: 'Known fact', importance: 'trivial' } }
}
let tests = 0
async function fixture({ responses = flow(), runImpl, completeImpl, httpImpl, timeoutMs = 3000, value = transcript } = {}) {
  resetCalls(); control.impl = httpImpl
  const reports = [], calls = [], completions = [], controller = new AbortController(), runtime = new Runtime()
  const run = async (command, params, options) => {
    calls.push({ command, params })
    if (runImpl) { const result = await runImpl(command, params, options); if (result !== undefined) return result }
    return runtime.call(command, params, options)
  }
  const model = { id: 'synthetic-model' }, modelRegistry = { fixture: 'host-auth-registry' }
  const registry = { async complete(selected, context, options) {
    assert.equal(selected, model); assert.equal(options.registry, modelRegistry)
    assert.equal(options.maxRetries, 0); assert.equal(options.signal, controller.signal)
    completions.push(structuredClone(context))
    if (completeImpl) return completeImpl(context, options)
    assert.ok(responses.length, 'unexpected extra model request')
    return responses.shift()
  } }
  await wrapUp({ model, registry, modelRegistry, transcript: value, controller, run, report: m => reports.push(m), timeoutMs })
  return { reports, calls, completions, controller }
}
try {
  {
    const r = await fixture()
    assert.deepEqual(r.reports, [])
    assert.deepEqual(r.calls.map(c => c.command), ['prompt', 'agent-config', 'recall', 'show', 'remember', 'show'])
    assert.equal(r.completions.length, 4); assert.equal(writes().length, 1)
    assert.equal(writes()[0].body.parent_id, id); assert.ok(writes()[0].body.expected_scope); tests++
  }
  // A leading minus is JSON content, never a CLI option.
  {
    const negative = '-5°C is the freezer limit.'
    const value = { ...fact, text: negative, title: negative, sources: [{ index: 0, quote: negative }] }
    const r = await fixture({ responses: flow(value), value: JSON.stringify([{ role: 'user', text: negative }]) })
    assert.deepEqual(r.reports, []); assert.equal(writes()[0].body.content, negative); tests++
  }
  {
    const r = await fixture({ responses: [extract({ facts: [fact] }),
      answer([call('prompt'), call('recall', { text: 'release' }), call('show', { id })]),
      extract({ result: 'already-stored', ids: [id] })] })
    assert.deepEqual(r.reports, []); assert.equal(writes().length, 0); tests++
  }
  {
    const r = await fixture({ responses: [extract({ facts: [] })] })
    assert.deepEqual(r.reports, []); assert.equal(r.calls.length, 0); assert.equal(r.completions.length, 1); tests++
  }
  // Prechecks that fail before submission must not be reported as uncertain writes.
  for (const phase of ['health', 'parent', 'secret', 'scope', 'readonly', 'off']) {
    let healthCalls = 0, parentReads = 0
    const r = await fixture({
      runImpl: phase === 'secret' ? (command, params, options) => command === 'remember'
        ? new Runtime().call(command, { ...params, content: 'password=synthetic-secret-value' }, options) : undefined : undefined,
      httpImpl: c => {
        if (c.path === '/v1/health' && ++healthCalls > 1) {
          if (phase === 'health') return { status: 503, body: {} }
          if (phase === 'scope') return { body: { ...healthy, generation: 2 } }
          if (phase === 'readonly' || phase === 'off') return { body: { ...healthy, workspace_mode: phase } }
        }
        if (c.path === `/v1/memories/${id}` && ++parentReads > 1 && phase === 'parent') return { status: 404, body: {} }
      },
    })
    assert.equal(writes().length, 0, phase); assert.equal(r.reports.length, 1)
    assert.match(r.reports[0], /no write was submitted/, phase); assert.doesNotMatch(r.reports[0], /unconfirmed/, phase); tests++
  }
  for (const phase of ['http-error', 'invalid-receipt', 'bad-readback', 'mismatch-content']) {
    const r = await fixture({ httpImpl: c => {
      if (c.method === 'POST' && c.path === '/v1/memories') {
        if (phase === 'http-error') return { status: 500, body: { secret: 'never relay server body' } }
        if (phase === 'invalid-receipt') return { body: { status: 'invalid' } }
      }
      if (c.path === `/v1/memories/${storedId}`) {
        if (phase === 'bad-readback') return { status: 404, body: {} }
        if (phase === 'mismatch-content') return { body: { id: storedId, content: 'different fact', title: text } }
      }
    } })
    assert.equal(writes().length, 1); assert.equal(r.reports.length, 1)
    assert.match(r.reports[0], /unconfirmed.*operation_id/); assert.doesNotMatch(r.reports[0], /never relay/); tests++
  }
  // Providers or HTTP calls ignoring abort cannot dispatch late actions.
  for (const phase of ['model', 'read', 'write']) {
    let late
    const opts = { timeoutMs: 80 }
    if (phase === 'model') opts.completeImpl = () => new Promise(resolve => { late = resolve })
    else opts.runImpl = (command, _params, options) => {
      if (command !== (phase === 'read' ? 'prompt' : 'remember')) return
      if (phase === 'write') options.onWrite()
      return new Promise(resolve => { late = resolve })
    }
    const r = await fixture(opts), before = r.calls.length
    assert.equal(r.controller.signal.aborted, true); assert.equal(r.reports.length, 1)
    assert.match(r.reports[0], phase === 'write' ? /unconfirmed/ : /no write was submitted/)
    late(answer([call('remember', { text, title: text, parent: id })]))
    await new Promise(resolve => setImmediate(resolve)); assert.equal(r.calls.length, before); tests++
  }
  for (const value of [
    { facts: [fact, fact] }, { facts: [{ ...fact, sources: [{ index: 0, quote: 'fabricated support' }] }] },
    { facts: [{ ...fact, sources: [{ index: -1, quote: text }] }] }, { facts: [{ ...fact, extra: true }] },
    { facts: [{ ...fact, text: 'x'.repeat(4001) }] }, { facts: [{ ...fact, text: 'password=synthetic-secret' }] }, { facts: [], unexpected: true },
  ]) {
    const r = await fixture({ responses: [extract(value)] })
    assert.equal(r.reports.length, 1); assert.equal(r.calls.length, 0); tests++
  }
  for (const bad of [call('forget', { id }), call('update', { id, text }), call('remember', { text, title: text, parent: id }),
    { ...call('prompt'), arguments: { command: 'prompt', args: ['force'] } }, call('remember', { text: 'invented fact', title: text, parent: id })]) {
    const r = await fixture({ responses: [extract({ facts: [fact] }), answer([bad])] })
    assert.equal(writes().length, 0); assert.equal(r.reports.length, 1); tests++
  }
  {
    const responses = flow(); responses[3].content.push(call('remember', { text, title: text, parent: id }))
    const r = await fixture({ responses }); assert.equal(writes().length, 1); assert.deepEqual(r.reports, []); tests++
  }
  for (const [observation, candidate, role] of [
    ['release not approved', 'release approved', 'user'], ['release not approved', 'release', 'user'],
    ['I propose approving the release', 'I propose approving the release', 'user'], ['release approved', 'release approved', 'assistant'],
  ]) {
    const candidateFact = { text: candidate, title: candidate, status: 'confirmed', sources: [{ index: 0, quote: candidate }] }
    const r = await fixture({ value: JSON.stringify([{ role, text: observation, confirmed: role === 'user' }]), responses: [extract({ facts: [candidateFact] })] })
    assert.equal(r.reports.length, 1); assert.equal(writes().length, 0); tests++
  }
  {
    const extraction = extract({ facts: [] }); extraction.content.unshift({ type: 'thinking', thinking: 'private reasoning' })
    const r = await fixture({ responses: [extraction] }); assert.deepEqual(r.reports, []); tests++
  }
  {
    const finish = extract({ result: 'nothing-to-store', ids: [] }); finish.content.unshift({ type: 'thinking', thinking: 'private reasoning' })
    const r = await fixture({ responses: [extract({ facts: [fact] }), finish] }); assert.deepEqual(r.reports, []); tests++
  }
  {
    const r = await fixture({ responses: [extract({ facts: [fact] }), answer([{ type: 'text', text: '无新增事实，无需存储' }])] })
    assert.equal(r.reports.length, 1); assert.doesNotMatch(r.reports[0], /无新增事实/); tests++
  }
  {
    let n = 0
    const r = await fixture({ completeImpl: () => n++ === 0 ? extract({ facts: [fact] }) : answer([call('recall', { text: 'release' })]) })
    assert.equal(r.completions.length, LIMITS.rounds); assert.equal(r.reports.length, 1); tests++
  }
  {
    const messages = [{ role: 'user', content: 'unrelated input' }, answer([{ type: 'text', text: 'older answer' }]),
      { role: 'user', content: text }, answer([{ type: 'thinking', thinking: 'private reasoning' }, { type: 'text', text: 'normal answer' }])]
    const before = structuredClone(messages), result = snapshot({ context: { llmMessages: messages } }, { prompt: text })
    assert.doesNotMatch(result, /unrelated|older|private reasoning/); assert.match(result, /normal answer/)
    assert.deepEqual(messages, before)
    assert.throws(() => snapshot({ context: { llmMessages: messages } }, { prompt: 'another request' })); tests++
  }
  // Diary-only extraction writes without taxonomy, a title, a parent, or candidate reads.
  for (const value of [transcript, JSON.stringify([{ role: 'toolResult', text: 'Smoke test completed.', confirmed: true }])]) {
    const r = await fixture({ value, responses: [extract({ facts: [], diary: `  ${diary}  ` }), review(), answer([diaryCall()])] })
    assert.deepEqual(r.reports, [])
    assert.deepEqual(r.calls.map(c => c.command), ['prompt', 'agent-config', 'recall', 'remember', 'show'])
    assert.equal(writes().length, 1); assert.equal(writes()[0].body.importance, 'trivial')
    assert.equal(writes()[0].body.content, diary)
    assert.equal(Object.hasOwn(writes()[0].body, 'title'), false)
    assert.equal(Object.hasOwn(writes()[0].body, 'parent_id'), false)
    assert.ok(httpCalls.some(c => c.method === 'GET' && c.path === `/v1/memories/${storedId}`)); tests++
  }
  // Five unread recall hits are exempt for diaries, but still gate important facts.
  for (const mode of ['diary-only', 'important-blocked', 'important-reviewed']) {
    const responses = [extract({ facts: mode === 'diary-only' ? [] : [fact], diary }), review(), answer([diaryCall()])]
    if (mode !== 'diary-only') {
      responses.push(answer((mode === 'important-reviewed' ? candidateIds : []).concat(id).map(id => call('show', { id }))))
      responses.push(answer([call('remember', { text, title: text, parent: id })]))
    }
    const r = await fixture({ responses, httpImpl: candidateHttp })
    assert.equal(writes().length, mode === 'important-reviewed' ? 2 : 1)
    assert.equal(writes()[0].body.importance, 'trivial')
    assert.equal(r.reports.length, mode === 'important-blocked' ? 1 : 0)
    if (mode === 'important-blocked') assert.doesNotMatch(r.reports[0], /unconfirmed|no write was submitted/)
    else assert.deepEqual(r.reports, [])
    if (mode === 'diary-only') assert.equal(r.calls.filter(c => c.command === 'show' && c.params.id !== storedId).length, 0)
    if (mode === 'important-reviewed') assert.notEqual(writes()[0].body.operation_id, writes()[1].body.operation_id)
    tests++
  }
  // Candidate review uses Runtime's entry wrappers, paging and review-session query.
  {
    const session = 'review / session?&=', revision = 'revision-7', content = `Existing confirmed context.\n${text}`
    let updated
    const r = await fixture({ responses: [extract({ facts: [fact] }), review(),
      answer([call('candidates', { text, limit: 10, cursor: 'page-2' })]),
      answer([call('show', { id, review_session: session })]),
      answer([call('update', { id, text: content, expected_revision: revision })])], httpImpl: c => {
      if (c.path === '/v1/memories/candidates') {
        assert.equal(c.body.limit, 10); assert.equal(c.body.cursor, 'page-2')
        return { body: { merge: [{ entry: { id, title: text, content: 'x'.repeat(20000) }, score: 0.9 }],
          review_session: session, review_token: 'review-proof', next_cursor: 'page-3' } }
      }
      if (c.method === 'GET' && c.path.startsWith(`/v1/memories/${id}`)) return { body: updated ?? { id, title: text,
        content: 'Existing confirmed context.', importance: 'important', parent_id: candidateIds[0], expected_revision: revision } }
      if (c.method === 'PATCH' && c.path === `/v1/memories/${id}`) {
        updated = { ...c.body, id }; return { body: updated }
      }
      return candidateHttp(c)
    } })
    assert.deepEqual(r.reports, []); assert.equal(writes().length, 1)
    assert.equal(writes()[0].method, 'PATCH'); assert.equal(writes()[0].path, `/v1/memories/${id}`)
    assert.equal(writes()[0].body.expected_revision, revision); assert.equal(writes()[0].body.content, content)
    assert.equal(writes()[0].body.title, fact.title)
    const show = httpCalls.find(c => c.path.includes('?review_session='))
    assert.equal(new URL(show.path, 'http://fixture').searchParams.get('review_session'), session)
    assert.equal(r.calls.at(-1).command, 'show')
    const preview = r.completions.flatMap(c => c.messages).find(m => m.toolCallId === 'tool-candidates')
    assert.equal(JSON.parse(preview.content[0].text).merge[0].preview.length, 240)
    assert.ok(Buffer.byteLength(preview.content[0].text) <= 16000); tests++
  }
  // A verified diary plus a pending important fact is a clean partial completion.
  {
    const r = await fixture({ responses: [extract({ facts: [fact], diary }), review(), answer([diaryCall()]),
      extract({ result: 'pending', ids: [storedId] })] })
    assert.deepEqual(r.reports, []); assert.equal(writes().length, 1)
    assert.equal(r.completions.length, 4); tests++
  }
  // Each write owns its uncertainty latch and operation ID.
  for (const phase of ['pre-dispatch', 'post-dispatch', 'bad-readback']) {
    const r = await fixture({ responses: [extract({ facts: [fact], diary }), review(), answer([diaryCall()]),
      answer([call('show', { id })]), answer([call('remember', { text, title: text, parent: id })])],
    runImpl: phase === 'pre-dispatch' ? (command, params) => {
      if (command === 'remember' && params.importance === 'important') throw new Error('write precheck failed')
    } : undefined,
    httpImpl: c => {
      if (phase === 'post-dispatch' && c.method === 'POST' && c.path === '/v1/memories' && c.body.importance === 'important') return { status: 500, body: {} }
      if (phase === 'bad-readback' && c.path === `/v1/memories/${storedId}` && writes().length === 2) return { body: { id: storedId, content: 'mismatch', title: text } }
    } })
    assert.equal(r.reports.length, 1)
    if (phase === 'pre-dispatch') {
      assert.equal(writes().length, 1); assert.doesNotMatch(r.reports[0], /unconfirmed|no write was submitted/)
    } else {
      assert.equal(writes().length, 2); assert.match(r.reports[0], /unconfirmed/)
      assert.ok(r.reports[0].includes(writes()[1].body.operation_id))
      assert.ok(!r.reports[0].includes(writes()[0].body.operation_id))
    }
    tests++
  }
  // New important records carry the engine's review token after parent verification.
  {
    const r = await fixture({ responses: [extract({ facts: [fact] }), review(),
      answer([call('candidates', { text }), call('taxonomy'), call('show', { id, review_session: 'review-session' })]),
      answer([call('remember', { text, title: text, parent: id, importance: 'important', review_token: 'review-proof' })])],
    httpImpl: c => {
      if (c.path === '/v1/memories/candidates') return { body: { merge: [], review_token: 'review-proof', review_session: 'review-session' } }
      if (c.path === '/v1/taxonomy') return { body: { roots: [{ id, title: 'Project' }] } }
      if (c.path.includes('?review_session=')) return { body: { id, content: 'Project parent', title: 'Project' } }
    } })
    assert.deepEqual(r.reports, []); assert.equal(writes().length, 1)
    assert.equal(writes()[0].body.review_token, 'review-proof'); tests++
  }
  // Merge candidates, not parent suggestions or unrelated recall hits, gate updates.
  for (const scores of [[0.9, 0.8, 0.4, 0.3, 0.2], [0.7, 0.6, 0.5, 0.4, 0.3]]) {
    const required = candidateIds.filter((_, n) => scores[n] >= 0.75)
    if (!required.length) required.push(...candidateIds)
    const r = await fixture({ responses: [extract({ facts: [fact] }), review(),
      answer([call('candidates', { text })]), answer(required.map(id => call('show', { id }))),
      answer([call('show', { id })]), answer([call('remember', { text, title: text, parent: id })])],
    httpImpl: c => c.path === '/v1/memories/candidates'
      ? { body: { merge: candidateIds.map((id, n) => ({ entry: { id }, score: scores[n] })), parent: [{ entry: { id: storedId }, score: 0.99 }] } }
      : candidateHttp(c) })
    assert.deepEqual(r.reports, []); assert.equal(writes().length, 1); tests++
  }
  // Invalid diaries fail extraction before any Runtime HTTP activity.
  for (const [value, observations] of [
    ['token=unsafe-diary-value', transcript], ['x'.repeat(1501), transcript], ['bad\u0001diary', transcript],
    [diary, JSON.stringify([{ role: 'assistant', text: 'Unsupported claim', confirmed: true }])],
    [diary, JSON.stringify([{ role: 'toolResult', text: 'Failed observation', confirmed: false }])],
    [null, transcript], [42, transcript],
  ]) {
    const r = await fixture({ value: observations, responses: [extract({ facts: [], diary: value })] })
    assert.equal(r.reports.length, 1); assert.equal(r.calls.length, 0); assert.equal(httpCalls.length, 0); tests++
  }
  for (const diary of ['', '   ']) {
    const r = await fixture({ responses: [extract({ facts: [], diary })] })
    assert.deepEqual(r.reports, []); assert.equal(httpCalls.length, 0); tests++
  }
  assert.ok(httpCalls.every(c => c.path.startsWith('/v1/')))
  console.log(`Wrap-up check: ${tests} background scenarios passed (synthetic models and isolated Runtime HTTP)`)
} finally { await close() }
