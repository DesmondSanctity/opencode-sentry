import { describe, expect, it } from "vitest"

import type { Signal } from "../src/signals.js"
import { AgentTracer } from "../src/tracer.js"
import { RecordingSink, displayName, loadFixture, signalsFrom } from "./support.js"

const PARENT = "ses_d983097aaffemtgbA7jGzY03FJ"
const CHILD = "ses_d98307bbaffe5qorbDGd58TZ6E"
const MODEL = { providerID: "opencode-go", modelID: "glm-5.3-flash" }
const USAGE = { input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0 }

function trace(signals: readonly Signal[], captureContent = false): RecordingSink {
  const sink = new RecordingSink()
  const tracer = new AgentTracer(sink, { captureContent, maxAttributeBytes: 8192, tags: {} })
  for (const signal of signals) tracer.handle(signal)
  return sink
}

function traceRecordedRun(captureContent = false): RecordingSink {
  return trace(signalsFrom(loadFixture("subagent-run.jsonl")), captureContent)
}

describe("AgentTracer on a recorded run with a subagent", () => {
  it("creates one invoke_agent span per turn and nests the subagent under its parent", () => {
    const sink = traceRecordedRun()
    const [parent, child] = sink.byOp("gen_ai.invoke_agent")

    expect(sink.byOp("gen_ai.invoke_agent")).toHaveLength(2)
    expect(parent && displayName(parent)).toBe("invoke_agent build")
    expect(child && displayName(child)).toBe("invoke_agent general")
    expect(parent?.parent).toBeUndefined()
    expect(child?.parent).toBe(parent)
  })

  it("puts every model call under the turn of the session that made it", () => {
    const sink = traceRecordedRun()
    const chats = sink.byOp("gen_ai.chat")
    const sessionOf = (span: (typeof chats)[number]) => span.parent?.attributes["opencode.session.id"]

    expect(chats).toHaveLength(10)
    expect(chats.filter((chat) => sessionOf(chat) === PARENT)).toHaveLength(8)
    expect(chats.filter((chat) => sessionOf(chat) === CHILD)).toHaveLength(2)
    expect(chats.every((chat) => chat.name === "chat glm-5.3-flash")).toBe(true)
  })

  it("records every tool call in order", () => {
    const tools = traceRecordedRun().byOp("gen_ai.execute_tool")

    expect(tools.map((tool) => tool.attributes["gen_ai.tool.name"])).toEqual([
      "glob",
      "read",
      "subagent",
      "read",
      "edit",
      "edit",
      "shell",
      "read",
    ])
  })

  it("files the subagent under the parent's conversation", () => {
    const sink = traceRecordedRun()

    expect(new Set(sink.spans.map((span) => span.attributes["gen_ai.conversation.id"]))).toEqual(new Set([PARENT]))
  })

  it("ends every span without errors and flushes once per root turn", () => {
    const sink = traceRecordedRun()

    expect(sink.spans.every((span) => span.endTime !== undefined && span.error === undefined)).toBe(true)
    expect(sink.flushes).toBe(1)
  })

  it("reports tokens with cache counted in input and reasoning counted in output", () => {
    const [first, second] = traceRecordedRun().byOp("gen_ai.chat")

    expect(first?.attributes).toMatchObject({
      "gen_ai.usage.input_tokens": 7751,
      "gen_ai.usage.output_tokens": 61,
      "gen_ai.usage.reasoning.output_tokens": 47,
      "gen_ai.usage.cache_read.input_tokens": 0,
    })
    expect(second?.attributes).toMatchObject({
      "gen_ai.usage.input_tokens": 7851,
      "gen_ai.usage.cache_read.input_tokens": 7616,
      "gen_ai.response.finish_reasons": ["tool-calls"],
    })
  })

  it("ends a model call when streaming finishes, before its tools run", () => {
    const sink = traceRecordedRun()
    const [firstChat] = sink.byOp("gen_ai.chat")
    const [firstTool] = sink.byOp("gen_ai.execute_tool")

    expect(firstChat?.endTime).toBeDefined()
    expect(firstTool?.startTime).toBeDefined()
    expect(firstChat?.endTime).toBeLessThanOrEqual(firstTool?.startTime ?? 0)
  })

  it("records content only when capture is on", () => {
    const withoutContent = traceRecordedRun(false)
    const withContent = traceRecordedRun(true)
    const contentKeys = ["gen_ai.input.messages", "gen_ai.output.messages", "gen_ai.tool.call.arguments"]

    expect(withoutContent.spans.some((span) => contentKeys.some((key) => key in span.attributes))).toBe(false)
    const [firstChat] = withContent.byOp("gen_ai.chat")
    const messages: unknown = JSON.parse(String(firstChat?.attributes["gen_ai.input.messages"]))
    expect(messages).toEqual([expect.objectContaining({ role: "user" })])
    const tools: unknown = JSON.parse(String(firstChat?.attributes["gen_ai.tool.definitions"]))
    expect(tools).toEqual(expect.arrayContaining([expect.objectContaining({ type: "function", name: "edit" })]))
    expect(Buffer.byteLength(String(firstChat?.attributes["gen_ai.tool.definitions"]))).toBeLessThanOrEqual(8192)
  })
})

describe("AgentTracer turn lifecycle", () => {
  it("keeps a parent turn open until its background subagent finishes", () => {
    const sink = trace([
      { type: "turn.started", sessionID: "parent", at: 0 },
      { type: "session.created", sessionID: "child", at: 10, parentID: "parent", agent: "general" },
      { type: "turn.started", sessionID: "child", at: 20 },
      { type: "turn.ended", sessionID: "parent", at: 100, outcome: { status: "succeeded" } },
      { type: "turn.ended", sessionID: "child", at: 200, outcome: { status: "succeeded" } },
    ])
    const [parent, child] = sink.byOp("gen_ai.invoke_agent")

    expect(parent?.endTime).toBe(100)
    expect(child?.endTime).toBe(200)
    expect(parent?.endOrder).toBeGreaterThan(child?.endOrder ?? Infinity)
    expect(sink.flushes).toBe(1)
  })

  it("marks a failed tool and counts it on the turn", () => {
    const sink = trace([
      { type: "turn.started", sessionID: "s", at: 0 },
      { type: "tool.started", sessionID: "s", at: 10, callID: "call-1", tool: "edit", input: {} },
      {
        type: "tool.ended",
        sessionID: "s",
        at: 20,
        callID: "call-1",
        result: { status: "error", errorType: "Tool.Error", message: "oldString not found" },
      },
      { type: "turn.ended", sessionID: "s", at: 30, outcome: { status: "succeeded" } },
    ])
    const [tool] = sink.byOp("gen_ai.execute_tool")
    const [turn] = sink.byOp("gen_ai.invoke_agent")

    expect(tool?.error).toBe("oldString not found")
    expect(tool?.attributes["error.type"]).toBe("Tool.Error")
    expect(turn?.attributes["opencode.turn.tool_errors"]).toBe(1)
  })

  it("fails spans still open when the turn ends", () => {
    const sink = trace([
      { type: "turn.started", sessionID: "s", at: 0 },
      { type: "model.started", sessionID: "s", messageID: "m1", at: 5, agent: "build", model: MODEL },
      { type: "turn.ended", sessionID: "s", at: 50, outcome: { status: "interrupted" } },
    ])
    const [chat] = sink.byOp("gen_ai.chat")
    const [turn] = sink.byOp("gen_ai.invoke_agent")

    expect(chat?.error).toBe("Turn ended before the model call finished")
    expect(chat?.endTime).toBe(50)
    expect(turn?.attributes["opencode.turn.outcome"]).toBe("interrupted")
    expect(turn?.error).toBeUndefined()
  })

  it("marks a failed turn as an error", () => {
    const sink = trace([
      { type: "turn.started", sessionID: "s", at: 0 },
      { type: "turn.ended", sessionID: "s", at: 10, outcome: { status: "failed", message: "Provider: rate limited" } },
    ])

    expect(sink.byOp("gen_ai.invoke_agent")[0]?.error).toBe("Provider: rate limited")
  })

  it("starts a turn on the first model call when the start event was missed", () => {
    const sink = trace([
      { type: "model.started", sessionID: "s", messageID: "m1", at: 5, agent: "plan", model: MODEL },
      { type: "model.ended", sessionID: "s", messageID: "m1", at: 9, finish: "stop", usage: USAGE, costUSD: 0.002 },
    ])
    const [turn] = sink.byOp("gen_ai.invoke_agent")
    const [chat] = sink.byOp("gen_ai.chat")

    expect(turn && displayName(turn)).toBe("invoke_agent plan")
    expect(chat?.parent).toBe(turn)
    expect(chat?.attributes["opencode.cost_usd"]).toBe(0.002)
  })

  it("matches each model call to its own usage when the next call's hooks overtake its events", () => {
    const request = { sessionID: "s", agent: "explore", model: MODEL, kind: "primary" } as const
    const context = { sessionID: "s", system: [], tools: [] } as const
    const sink = trace(
      [
        { type: "turn.started", sessionID: "s", at: 0 },
        {
          ...context,
          type: "model.context",
          at: 1,
          messages: [{ role: "user", content: [{ type: "text", text: "a" }] }],
        },
        { ...request, type: "model.requested", at: 1 },
        { type: "model.started", sessionID: "s", messageID: "m1", at: 2, agent: "explore", model: MODEL },
        {
          ...context,
          type: "model.context",
          at: 10,
          messages: [{ role: "user", content: [{ type: "text", text: "b" }] }],
        },
        { ...request, type: "model.requested", at: 10 },
        { type: "model.ended", sessionID: "s", messageID: "m1", at: 9, finish: "tool-calls", usage: USAGE, costUSD: 0 },
        { type: "model.started", sessionID: "s", messageID: "m2", at: 11, agent: "explore", model: MODEL },
        {
          type: "model.ended",
          sessionID: "s",
          messageID: "m2",
          at: 20,
          finish: "stop",
          usage: { ...USAGE, input: 99 },
          costUSD: 0,
        },
        { type: "turn.ended", sessionID: "s", at: 21, outcome: { status: "succeeded" } },
      ],
      true,
    )
    const [first, second] = sink.byOp("gen_ai.chat")

    expect(sink.spans.every((span) => span.error === undefined)).toBe(true)
    expect(first?.attributes["gen_ai.usage.input_tokens"]).toBe(10)
    expect(second?.attributes["gen_ai.usage.input_tokens"]).toBe(99)
    expect(first?.attributes["gen_ai.input.messages"]).toContain('"a"')
    expect(second?.attributes["gen_ai.input.messages"]).toContain('"b"')
    expect(second?.attributes["opencode.request.kind"]).toBe("primary")
  })

  it("does not trace title generation", () => {
    const sink = trace([
      { type: "turn.started", sessionID: "s", at: 0 },
      { type: "model.requested", sessionID: "s", at: 1, agent: "title", model: MODEL, kind: "title" },
      { type: "model.requested", sessionID: "s", at: 2, agent: "build", model: MODEL, kind: "primary" },
      { type: "model.started", sessionID: "s", messageID: "m1", at: 3, agent: "build", model: MODEL },
    ])

    expect(sink.byOp("gen_ai.chat")[0]?.attributes["opencode.request.kind"]).toBe("primary")
  })

  it("puts the configured tags on every span", () => {
    const sink = new RecordingSink()
    const tracer = new AgentTracer(sink, {
      captureContent: false,
      maxAttributeBytes: 8192,
      tags: { run: "baseline-1" },
    })
    for (const signal of signalsFrom(loadFixture("subagent-run.jsonl"))) tracer.handle(signal)

    expect(sink.spans.length).toBeGreaterThan(0)
    expect(sink.spans.every((span) => span.attributes["run"] === "baseline-1")).toBe(true)
  })

  it("closes everything on shutdown", () => {
    const sink = new RecordingSink()
    const tracer = new AgentTracer(sink, { captureContent: false, maxAttributeBytes: 8192, tags: {} })
    tracer.handle({ type: "turn.started", sessionID: "s", at: 0 })
    tracer.handle({ type: "tool.started", sessionID: "s", at: 1, callID: "c", tool: "shell", input: {} })
    tracer.shutdown(99)

    expect(sink.spans.every((span) => span.endTime === 99)).toBe(true)
  })

  it("labels turns still open on shutdown as plugin_unloaded, not interrupted", () => {
    const sink = new RecordingSink()
    const tracer = new AgentTracer(sink, { captureContent: false, maxAttributeBytes: 8192, tags: {} })
    tracer.handle({ type: "turn.started", sessionID: "s", at: 0 })
    tracer.handle({ type: "tool.started", sessionID: "s", at: 1, callID: "c", tool: "shell", input: {} })
    tracer.shutdown(99)

    expect(sink.byOp("gen_ai.invoke_agent")[0]?.attributes["opencode.turn.outcome"]).toBe("plugin_unloaded")
    expect(sink.byOp("gen_ai.execute_tool")[0]?.error).toBe("Plugin unloaded before the tool finished")
  })
})
