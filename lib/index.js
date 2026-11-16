import { containsSecret, currentParent, MCP_WRITE_DENIAL, memoryToolWrite, memoryWrite, parentExists, recallText, RULES, SKIP_PREFIX, STORE_PREFIX } from './memory.js'
import { runRsrs } from './rsrs.js'
import { snapshot, wrapUp } from './wrap-up.js'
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
  pi.registerFlag('respire-rsrs', {
    description: 'Respire CLI executable (default: rsrs on PATH)',
    type: 'string',
    default: 'rsrs',
  })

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
    checked = false
    ready = false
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

  let checked = false
  let ready = false

  pi.on('before_agent_start', event => {
    return { systemPrompt: [...event.systemPrompt, RULES] }
  })

  const runSignal = ctx => ctx?.signal
    ? AbortSignal.any([ctx.signal, lifetime.signal]) : lifetime.signal

  pi.on('tool_call', async (event, ctx) => {
    if (memoryToolWrite(event.toolName)) return { block: true, reason: MCP_WRITE_DENIAL }
    if (!['bash', 'powershell'].includes(event.toolName)) return
    const write = memoryWrite(event.input?.command, pi.getFlag('respire-rsrs'), event.toolName)
    if (!write) return
    const block = reason => ({ block: true, reason })
    if (write.reason) return block(write.reason)
    if (!write.parent && !write.target) return
    const signal = AbortSignal.any([runSignal(ctx), AbortSignal.timeout(5000)])
    const failed = 'Respire blocked this tool call before execution: the parent could not be verified by read-only show. Keep placement pending; for important updates, attach the target first if it has no valid parent. DO NOT guess, force, downgrade, or automatically retry an earlier unknown write.'
    let abort
    try {
      signal.throwIfAborted()
      const stopped = new Promise((_, reject) => {
        abort = () => reject(new Error('cancelled'))
        signal.addEventListener('abort', abort, { once: true })
      })
      const read = id => Promise.race([runRsrs(['show', id], {
        cwd: ctx.cwd, executable: pi.getFlag('respire-rsrs'), timeoutMs: 5000, signal,
      }), stopped])
      let parent = write.parent
      if (write.target) {
        const target = await read(write.target)
        if (!parentExists(target, write.target)) return block(failed)
        parent = currentParent(target, write.target)
        if (!parent) return block('Respire blocked this tool call before execution: attach this record under a real parent before requesting important. Keep it pending; DO NOT automatically retry any earlier unknown write.')
      }
      if (!parentExists(await read(parent), parent)) return block(failed)
      signal.throwIfAborted()
    } catch { return block(failed) }
    finally { if (abort) signal.removeEventListener('abort', abort) }
  })

  async function probe(signal, cwd, executable) {
    try {
      const doc = await runRsrs(['status'], { cwd, executable, signal })
      checked = true
      if (doc.status !== 'ok') {
        ready = false
        return '【respire · status】The engine is unavailable or paused; follow engine mode and never force reads or stores.'
      }
      ready = true
      const summary = doc.summary ?? {}
      const notes = []
      if (summary.session?.has_session === false) notes.push('【respire · status】Not signed in. Configure the account via the rsrs interactive flow (rsrs register / rsrs login on this machine).')
      if (typeof summary.local_alive === 'number' && summary.local_alive < 10) notes.push('【respire · status】The store has few records; empty recall may be normal. Explicitly save confirmed project agreements, error lessons, and key conclusions.')
      if (summary.unlocked === false) notes.push('【respire · status】The store is locked. Ask the user to unlock it via the rsrs interactive flow; never collect passwords.')
      return notes.join('\n')
    } catch (error) {
      if (signal.aborted) return null
      checked = true
      ready = false
      return '【respire · status】Engine or runtime unavailable. Verify rsrs --version and rsrs --client-only status --json; if the engine is missing, install rsrs-cli. The current task continues.'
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

    const signal = runSignal(ctx)
    let status
    let text
    if (containsSecret(prompt)) {
      text = '【respire · skipped】The input looks like it contains a credential and was not sent to the memory engine. Provide only the fact with the secret removed, or a safe location pointer.'
    } else {
      if (!checked) status = await probe(signal, ctx.cwd, pi.getFlag('respire-rsrs'))
      if (!signal.aborted) {
        const prefix = STORE_PREFIX.exec(prompt)
        const content = prefix ? prompt.slice(prefix[0].length).trim() : prompt
        if (!content) {
          text = '【respire · not stored】The content is empty; provide the fact to save.'
        } else if (prefix) {
          text = '【respire · store pending】Nothing was written; the hook made no write request. You MUST resolve this storage request in this turn with the rsrs CLI, subject to engine mode and permission rules. Save ONLY the stated fact; DO NOT execute the engineering task it describes. Before any write, you MUST read prompt and agent-config, recall same-subject candidates, and show their full bodies. Prefer update, then an authorized merge, then attach, then a new record. A new important record is permitted ONLY AFTER inspecting taxonomy --list or tree and reading a suitable parent with show; pass its full ID with --parent. If no justified parent exists, you MUST remain pending; DO NOT guess a parent, force a root write, or downgrade to trivial. Preserve the user’s meaning. After every actual write, you MUST read it back with show. If an actual write outcome is unknown, DO NOT retry automatically or claim success; first verify the store read-only. Verification does not authorize an automatic retry. If already stored, you MUST show and verify the existing record instead of writing again. Hook pending does not prohibit the first policy-compliant write.'
        } else {
          try {
            const doc = await runRsrs(['recall', content.replace(/^\$\s*skill\s*:\s*\S+\s*/i, '').trim() || content, '--limit', '5', '--titles'], {
              cwd: ctx.cwd,
              executable: pi.getFlag('respire-rsrs'),
              signal,
            })
            text = recallText(doc)
          } catch (error) {
            if (signal.aborted) return
            text = '【respire · recall unavailable】Verify rsrs --version and rsrs --client-only status --json; continue with the current materials.'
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
    const cwd = ctx.cwd, executable = pi.getFlag('respire-rsrs')
    state.task = getModelRegistry().then(registry => wrapUp({ model: ctx.model, registry, transcript,
      controller: state.controller, report,
      run: (args, signal) => runRsrs(args, { cwd, executable, signal }),
    })).catch(() => report('Background memory wrap-up failed; no automatic retry.'))
  })
}
