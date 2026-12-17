import { containsSecret, MCP_WRITE_DENIAL, memoryToolWrite, memoryWrite, recallMeta, RULES, SKIP_PREFIX, STORE_PREFIX } from './memory.js'
import { Runtime, READ_TOOL, WRITE_TOOLS } from './runtime.js'
import { snapshot, wrapUp } from './wrap-up.js'
import { RuntimeError } from './respire-runtime-client.mjs'
let modelRegistry
async function getModelRegistry() {
  modelRegistry ??= import('@oh-my-pi/pi-ai').then(({ complete }) => ({
    complete: async (model, context, options) => {
      const auth = await options.registry.getApiKeyAndHeaders(model)
      return complete(model, context, { ...options, ...auth })
    },
  }))
  return modelRegistry
}

/** @param {import('@oh-my-pi/pi-coding-agent').ExtensionAPI} pi */
export default function respire(pi) {
  let runtime = new Runtime()
  const recallHistory = { lastRequestId: null, byShort: new Map(), byFull: new Map() }
  const recordRecall = doc => {
    const meta = recallMeta(doc)
    recallHistory.lastRequestId = meta.requestId
    for (const [shortId, fullId] of Object.entries(meta.ids)) {
      recallHistory.byShort.set(shortId, { fullId, requestId: meta.requestId })
      recallHistory.byFull.set(fullId, meta.requestId)
      if (recallHistory.byShort.size > 200) recallHistory.byShort.delete(recallHistory.byShort.keys().next().value)
      if (recallHistory.byFull.size > 200) recallHistory.byFull.delete(recallHistory.byFull.keys().next().value)
    }
    return meta
  }
  const resolveMark = params => {
    const next = { ...params }
    const matched = new Set()
    if (Array.isArray(next.ids)) {
      next.ids = next.ids.map(id => {
        if (typeof id !== 'string') return id
        const entry = recallHistory.byShort.get(id)
        if (entry) { if (entry.requestId) matched.add(entry.requestId); return entry.fullId }
        const req = recallHistory.byFull.get(id)
        if (req) matched.add(req)
        return id
      })
    }
    if (next.request_id === undefined || next.request_id === 'last' || next.request_id === 'current') {
      if (matched.size > 1) throw new RuntimeError('invalid_arguments', 'Supply explicit request_id when marking memories from multiple recalls')
      const resolved = matched.size === 1 ? [...matched][0] : recallHistory.lastRequestId
      if (resolved) next.request_id = resolved
    }
    return next
  }
  const registered = new Set()
  for (const tool of [READ_TOOL, ...WRITE_TOOLS]) {
    pi.registerTool({ ...tool, execute: async (_id, args, signal, _update, ctx) => {
      const operationSignal = signal ? AbortSignal.any([signal, runSignal(ctx)]) : runSignal(ctx)
      const { command, ...params } = args
      const callParams = tool.name === READ_TOOL.name
        ? (command === 'query-log-mark' ? resolveMark(params) : { ...params })
        : args
      const result = await runtime.call(tool.name === READ_TOOL.name ? command : tool.name.slice('respire_memory_'.length),
        callParams, { signal: operationSignal })
      if (tool.name === READ_TOOL.name && command === 'recall' && Array.isArray(result?.hits)) {
        recordRecall(result)
      }
      if (containsSecret(result)) throw new Error('Respire withheld a credential-bearing response')
      return { content: [{ type: 'text', text: JSON.stringify(result) }], details: result }
    } })
    registered.add(tool.name)
  }

  let request
  let generation = 0
  let activeSession = 0
  const warnings = new Map()
  const sessionKey = ctx => ctx?.sessionManager?.getSessionId?.() ?? generation
  const showWarning = (ctx, content) => {
    try {
      if (ctx.hasUI) ctx.ui.notify(`Respire: ${content}`, 'warning')
      else pi.sendMessage({ customType: 'respire-status', content, display: true }, { triggerTurn: false })
      return true
    } catch { return false }
  }
  const flushWarnings = ctx => {
    const pending = warnings.get(activeSession)
    if (pending && ctx && showWarning(ctx, pending)) warnings.delete(activeSession)
  }
  let pending = []
  const contexts = new Map()
  const textOf = message => typeof message.content === 'string' ? message.content
    : (message.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('')
  let lifetime = new AbortController()
  const reset = (_event, ctx) => {
    generation++
    activeSession = sessionKey(ctx)
    flushWarnings(ctx)
    request?.controller.abort('session ended')
    request = undefined
    lifetime.abort()
    lifetime = new AbortController()
    pending = []
    contexts.clear()
    recallHistory.lastRequestId = null
    recallHistory.byShort.clear()
    recallHistory.byFull.clear()
    ready = false
    readable = false
    runtime = new Runtime()
  }
  pi.on('session_start', reset)
  pi.on('session_switch', reset)
  pi.on('session_branch', reset)
  pi.on('session_before_switch', async () => {
    request?.controller.abort('session changing')
    await request?.task
  })
  pi.on('session_shutdown', async () => {
    request?.controller.abort('session ended'); lifetime.abort()
    await request?.task
  })

  let ready = false
  let readable = false

  pi.on('before_agent_start', event => {
    return { systemPrompt: [...event.systemPrompt, RULES] }
  })

  const runSignal = ctx => ctx?.signal
    ? AbortSignal.any([ctx.signal, lifetime.signal]) : lifetime.signal

  pi.on('tool_call', event => {
    if (registered.has(event.toolName)) return
    if (memoryToolWrite(event.toolName)) return { block: true, reason: MCP_WRITE_DENIAL }
    if ((/(?:^|__|^mcp__.+_)(?:bash|powershell|shell|exec|exec_command|terminal)$/i.test(event.toolName)
      && memoryWrite(event.input?.command ?? event.input?.cmd ?? event.input?.script))
      || (event.toolName === 'eval' && memoryWrite(event.input?.code))) return { block: true, reason: MCP_WRITE_DENIAL }
  })

  async function probe(signal) {
    try {
      const health = await runtime.call('health', {}, { signal })
      readable = health.status === 'ready' && health.store_ready !== false && health.workspace_mode !== 'off'
      ready = readable && health.store_ready === true && health.workspace_mode === 'normal'
      if (!ready) return '【respire · status】Runtime is unavailable, readonly or off; follow engine mode and never force a store.'
      return ''
    } catch (error) {
      if (signal.aborted) return null
      ready = false
      readable = false
      const detail = error instanceof RuntimeError && !containsSecret(error.message) ? ` ${error.code}: ${error.message}.` : ''
      return `【respire · status】Runtime unavailable.${detail} Check that Respire Runtime is running with a ready library and valid local discovery. The current task continues.`
    }
  }

  pi.on('input', async (event, ctx) => {
    if (event.source === 'extension') return
    const prompt = event.text.trim()
    if (!prompt) return
    activeSession = sessionKey(ctx)
    flushWarnings(ctx)
    request?.controller.abort('new input')
    const state = { prompt: event.text, receivedAt: Date.now(), controller: new AbortController(), attempted: false,
      sessionKey: activeSession, automatic: !SKIP_PREFIX.test(prompt) && !STORE_PREFIX.test(prompt) && !containsSecret(prompt) }
    request = state
    pending.push(state)
    if (SKIP_PREFIX.test(prompt)) return

    const signal = AbortSignal.any([runSignal(ctx), state.controller.signal])
    let status
    let text
    if (containsSecret(prompt)) {
      text = '【respire · skipped】The input looks like it contains a credential and was not sent to the memory engine. Provide only the fact with the secret removed, or a safe location pointer.'
    } else {
      status = await probe(signal)
      if (!signal.aborted) {
        const prefix = STORE_PREFIX.exec(prompt)
        const content = prefix ? prompt.slice(prefix[0].length).trim() : prompt
        if (!content) {
          text = '【respire · not stored】The content is empty; provide the fact to save.'
        } else if (prefix) {
          text = '【respire · store pending】Nothing was written; the hook made no write request. Save ONLY the stated fact this turn with the plugin’s direct memory tools, subject to engine mode and permissions. Read prompt, agent-config and same-subject candidate bodies first. Prefer update, an authorized merge, or attachment before a new record. Inspect taxonomy/tree and read a suitable parent for important records. If placement is unjustified, remain pending; never force, guess, or downgrade. Read back any actual write; verify unknown outcomes read-only without automatically retrying. If already stored, show and verify that record instead.'
        } else if (readable) {
          try {
            const doc = await runtime.call('recall', {
              text: content.replace(/^\$\s*skill\s*:\s*\S+\s*/i, '').trim() || content,
            }, { signal })
            text = recordRecall(doc).text
          } catch (error) {
            if (signal.aborted) return
            text = '【respire · recall unavailable】Check Runtime health and local discovery; continue with the current materials.'
            if (ctx.hasUI) ctx.ui.notify(`Respire: ${error.message}`, 'warning')
          }
        }
      }
    }
    if (signal.aborted) return
    const note = [status, text].filter(Boolean).join('\n')
    if (note) state.content = note
  })

  pi.on('context', event => {
    const messages = []
    for (const message of event.messages) {
      messages.push(message)
      if (message.role !== 'user') continue
      const prompt = textOf(message)
      const key = JSON.stringify([message.timestamp, prompt])
      let state = contexts.get(key)
      if (!state) {
        const index = pending.findLastIndex(item => message.timestamp >= item.receivedAt
          && (prompt === item.prompt || prompt.startsWith(`${item.prompt}\n\n`)))
        if (index !== -1) {
          state = pending.splice(index, 1)[0]
          contexts.set(key, state)
        }
      }
      if (state?.content) messages.push({
        role: 'custom', customType: 'respire-context', content: state.content,
        display: false, timestamp: message.timestamp,
      })
    }
    return { messages }
  })

  pi.on('agent_end', (event, ctx) => {
    const state = request
    if (!state || state.attempted) return
    state.attempted = true
    const last = event.messages.findLast(message => message.role === 'assistant')
    if (event.willContinue || ['aborted', 'error'].includes(last?.stopReason)
      || !state.automatic || !ready) return
    let transcript
    try { transcript = snapshot({ context: { llmMessages: event.messages } }, state) } catch { transcript = undefined }
    const report = content => {
      const warning = request === state ? content : `Previous request: ${content}`
      if (activeSession !== state.sessionKey || !showWarning(ctx, warning)) warnings.set(state.sessionKey, warning)
    }
    if (!transcript) { report('Background memory context unavailable; no automatic retry.'); return }
    const workerRuntime = runtime
    state.task = getModelRegistry().then(registry => wrapUp({ model: ctx.model, registry, modelRegistry: ctx.modelRegistry, transcript,
      controller: state.controller, report,
      run: (command, params, options) => workerRuntime.call(command, params, options),
    })).catch(() => report('Background memory wrap-up failed; no automatic retry.'))
  })
}
