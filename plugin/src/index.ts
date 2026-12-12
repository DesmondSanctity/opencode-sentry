import { Plugin } from "@opencode/plugin"

import { resolveConfig } from "./config.js"
import { EVENT_TYPES, SESSION_HOOKS, TOOL_HOOKS, parseEvent, parseSessionHook, parseToolHook } from "./opencode.js"
import { createSentrySink } from "./sentry-sink.js"
import type { Signal } from "./signals.js"
import { AgentTracer } from "./tracer.js"

const PLUGIN_ID = "opencode-sentry"

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const config = resolveConfig(ctx.options, process.env)
    if (!config) return

    const sink = createSentrySink(config)
    const tracer = new AgentTracer(sink, config)
    const dispatch = guarded((signal: Signal | undefined) => {
      if (signal) tracer.handle(signal)
    })

    for (const hook of SESSION_HOOKS) {
      await ctx.session.hook(hook, (input: unknown) => {
        dispatch(parseSessionHook(hook, input, Date.now()))
      })
    }
    for (const hook of TOOL_HOOKS) {
      await ctx.tool.hook(hook, (input: unknown) => {
        dispatch(parseToolHook(hook, input, Date.now()))
      })
    }

    const abort = new AbortController()
    void (async () => {
      for await (const event of ctx.event.subscribe({ types: EVENT_TYPES, signal: abort.signal })) {
        dispatch(parseEvent(event))
      }
    })().catch(
      guarded((error: unknown) => {
        if (!abort.signal.aborted) throw error
      }),
    )

    return async () => {
      abort.abort()
      tracer.shutdown(Date.now())
      await sink.close()
    }
  },
})

/** Tracing must never break opencode: errors are reported once per message and then swallowed. */
function guarded<T>(handler: (value: T) => void): (value: T) => void {
  const reported = new Set<string>()
  return (value) => {
    try {
      handler(value)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (reported.has(message)) return
      reported.add(message)
      console.error(`[${PLUGIN_ID}] ${message}`)
    }
  }
}
