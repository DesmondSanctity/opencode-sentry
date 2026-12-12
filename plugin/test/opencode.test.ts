import { describe, expect, it } from "vitest"

import { parseEvent, parseSessionHook, parseToolHook } from "../src/opencode.js"
import { loadFixture, signalsFrom } from "./support.js"

describe("parsing a recorded opencode run", () => {
  const signals = signalsFrom(loadFixture("subagent-run.jsonl"))
  const count = (type: string) => signals.filter((signal) => signal.type === type).length

  it("turns hooks and events into the signals the tracer needs", () => {
    expect(count("turn.prompted")).toBe(2)
    expect(count("turn.started")).toBe(2)
    expect(count("turn.ended")).toBe(2)
    expect(count("session.created")).toBe(1)
    expect(count("model.context")).toBe(10)
    expect(count("model.requested")).toBe(10)
    expect(count("model.started")).toBe(10)
    expect(count("model.ended")).toBe(10)
    expect(count("tool.started")).toBe(8)
    expect(count("tool.ended")).toBe(8)
  })

  it("reads the parent link of a subagent session", () => {
    expect(signals.find((signal) => signal.type === "session.created")).toMatchObject({
      sessionID: "ses_d98307bbaffe5qorbDGd58TZ6E",
      parentID: "ses_d983097aaffemtgbA7jGzY03FJ",
      agent: "general",
    })
  })

  it("reads per-call usage exactly as opencode reports it", () => {
    expect(signals.find((signal) => signal.type === "model.ended")).toMatchObject({
      finish: "tool-calls",
      costUSD: 0,
      usage: { input: 7751, output: 14, reasoning: 47, cacheRead: 0, cacheWrite: 0 },
    })
  })
})

describe("parseSessionHook", () => {
  const request = { sessionID: "s", agent: "build", model: { id: "m", providerID: "p" } }

  it("reads every request kind, so the tracer can skip the ones it doesn't trace", () => {
    expect(parseSessionHook("model.request", { ...request, kind: "title" }, 1)).toMatchObject({
      type: "model.requested",
      agent: "build",
      model: { providerID: "p", modelID: "m" },
      kind: "title",
    })
  })

  it("drops input without a session ID", () => {
    expect(parseSessionHook("prompt", { prompt: { text: "hi" } }, 1)).toBeUndefined()
    expect(parseSessionHook("prompt", "not an object", 1)).toBeUndefined()
  })
})

describe("parseToolHook", () => {
  it("reads a tool error", () => {
    const input = {
      sessionID: "s",
      id: "call-1",
      tool: "edit",
      status: "error",
      error: { _tag: "Tool.Error", message: "oldString not found" },
    }

    expect(parseToolHook("execute.after", input, 1)).toMatchObject({
      type: "tool.ended",
      result: { status: "error", errorType: "Tool.Error", message: "oldString not found" },
    })
  })
})

describe("parseEvent", () => {
  it("reads a failed execution's error", () => {
    const event = {
      type: "session.execution.failed",
      created: 5,
      data: { sessionID: "s", error: { type: "ProviderError", message: "rate limited" } },
    }

    expect(parseEvent(event)).toMatchObject({
      type: "turn.ended",
      at: 5,
      outcome: { status: "failed", message: "ProviderError: rate limited" },
    })
  })

  it("ignores events the tracer doesn't use", () => {
    expect(parseEvent({ type: "session.inbox.enqueued", created: 1, data: { sessionID: "s" } })).toBeUndefined()
    expect(parseEvent({ type: "session.step.ended", data: { sessionID: "s" } })).toBeUndefined()
  })
})
