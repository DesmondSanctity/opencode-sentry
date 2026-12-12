/**
 * The boundary with opencode: turns raw hook inputs and bus events into typed signals.
 * Anything missing a field the tracer depends on is dropped here rather than half-handled later.
 */
import { isRecord, readArray, readNumber, readRecord, readString } from "./json.js"
import type { JsonRecord } from "./json.js"
import type { ModelRef, OutputPart, Signal, ToolDefinition, ToolResult, TurnOutcome } from "./signals.js"

export const SESSION_HOOKS = ["prompt", "context", "model.request", "retry"] as const
export const TOOL_HOOKS = ["execute.before", "execute.after"] as const

export const EVENT_TYPES = [
  "session.created",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.step.started",
  "session.step.first-token",
  "session.step.streamed",
  "session.step.ended",
  "session.step.failed",
  "session.text.ended",
  "session.reasoning.ended",
  "session.tool.called",
] as const

export type SessionHook = (typeof SESSION_HOOKS)[number]
export type ToolHook = (typeof TOOL_HOOKS)[number]
type EventType = (typeof EVENT_TYPES)[number]

export function parseSessionHook(hook: SessionHook, input: unknown, at: number): Signal | undefined {
  if (!isRecord(input)) return undefined
  const sessionID = readString(input, "sessionID")
  if (sessionID === undefined) return undefined

  switch (hook) {
    case "prompt": {
      const text = readString(readRecord(input, "prompt") ?? {}, "text")
      return text === undefined ? undefined : { type: "turn.prompted", sessionID, at, text }
    }
    case "context":
      return {
        type: "model.context",
        sessionID,
        at,
        system: (readArray(input, "system") ?? []).flatMap(textOf),
        messages: readArray(input, "messages") ?? [],
        tools: toolDefinitions(readRecord(input, "tools")),
      }
    case "model.request": {
      const agent = readString(input, "agent")
      const model = modelRef(readRecord(input, "model"))
      const kind = readString(input, "kind")
      if (agent === undefined || model === undefined || kind === undefined) return undefined
      return { type: "model.requested", sessionID, at, agent, model, kind }
    }
    case "retry": {
      const attempt = readNumber(input, "attempt")
      return attempt === undefined ? undefined : { type: "model.retried", sessionID, at, attempt }
    }
  }
}

export function parseToolHook(hook: ToolHook, input: unknown, at: number): Signal | undefined {
  if (!isRecord(input)) return undefined
  const sessionID = readString(input, "sessionID")
  const callID = readString(input, "id")
  if (sessionID === undefined || callID === undefined) return undefined

  switch (hook) {
    case "execute.before": {
      const tool = readString(input, "tool")
      return tool === undefined
        ? undefined
        : { type: "tool.started", sessionID, at, callID, tool, input: input["input"] }
    }
    case "execute.after": {
      const result = toolResult(input)
      return result === undefined ? undefined : { type: "tool.ended", sessionID, at, callID, result }
    }
  }
}

export function parseEvent(event: unknown): Signal | undefined {
  if (!isRecord(event)) return undefined
  const type = readString(event, "type")
  const at = readNumber(event, "created")
  const data = readRecord(event, "data")
  const sessionID = data === undefined ? undefined : readString(data, "sessionID")
  if (type === undefined || !isEventType(type) || at === undefined || data === undefined || sessionID === undefined) {
    return undefined
  }

  switch (type) {
    case "session.created":
      return {
        type: "session.created",
        sessionID,
        at,
        parentID: readString(data, "parentID"),
        agent: readString(data, "agent"),
      }
    case "session.execution.started":
      return { type: "turn.started", sessionID, at }
    case "session.execution.succeeded":
      return turnEnded(sessionID, at, { status: "succeeded" })
    case "session.execution.interrupted":
      return turnEnded(sessionID, at, { status: "interrupted" })
    case "session.execution.failed":
      return turnEnded(sessionID, at, { status: "failed", message: errorMessage(data) })
    default:
      return parseStepEvent(type, sessionID, at, data)
  }
}

function isEventType(type: string): type is EventType {
  return (EVENT_TYPES as readonly string[]).includes(type)
}

function parseStepEvent(type: EventType, sessionID: string, at: number, data: JsonRecord): Signal | undefined {
  const messageID = readString(data, "assistantMessageID")
  if (messageID === undefined) return undefined

  switch (type) {
    case "session.step.started": {
      const agent = readString(data, "agent")
      const model = modelRef(readRecord(data, "model"))
      if (agent === undefined || model === undefined) return undefined
      return { type: "model.started", sessionID, messageID, at: readNumber(data, "started") ?? at, agent, model }
    }
    case "session.step.first-token":
      return { type: "model.first-token", sessionID, messageID, at }
    case "session.step.streamed":
      return { type: "model.streamed", sessionID, messageID, at }
    case "session.step.ended":
      return stepEnded(sessionID, messageID, at, data)
    case "session.step.failed":
      return { type: "model.failed", sessionID, messageID, at, message: errorMessage(data) }
    case "session.text.ended":
      return outputPart(sessionID, messageID, at, data, "text")
    case "session.reasoning.ended":
      return outputPart(sessionID, messageID, at, data, "reasoning")
    case "session.tool.called": {
      const callID = readString(data, "id")
      if (callID === undefined) return undefined
      return {
        type: "model.output",
        sessionID,
        messageID,
        at,
        part: { kind: "tool-call", callID, input: data["input"] },
      }
    }
    default:
      return undefined
  }
}

function turnEnded(sessionID: string, at: number, outcome: TurnOutcome): Signal {
  return { type: "turn.ended", sessionID, at, outcome }
}

function stepEnded(sessionID: string, messageID: string, at: number, data: JsonRecord): Signal | undefined {
  const tokens = readRecord(data, "tokens")
  if (tokens === undefined) return undefined
  const cache = readRecord(tokens, "cache") ?? {}
  return {
    type: "model.ended",
    sessionID,
    messageID,
    at,
    finish: readString(data, "finish"),
    costUSD: readNumber(data, "cost") ?? 0,
    usage: {
      input: readNumber(tokens, "input") ?? 0,
      output: readNumber(tokens, "output") ?? 0,
      reasoning: readNumber(tokens, "reasoning") ?? 0,
      cacheRead: readNumber(cache, "read") ?? 0,
      cacheWrite: readNumber(cache, "write") ?? 0,
    },
  }
}

function outputPart(
  sessionID: string,
  messageID: string,
  at: number,
  data: JsonRecord,
  kind: "text" | "reasoning",
): Signal | undefined {
  const text = readString(data, "text")
  if (text === undefined) return undefined
  const part: OutputPart = { kind, text }
  return { type: "model.output", sessionID, messageID, at, part }
}

function toolResult(input: JsonRecord): ToolResult | undefined {
  switch (readString(input, "status")) {
    case "completed": {
      const result = readRecord(input, "result")
      return { status: "completed", output: result?.["output"] ?? result?.["content"] }
    }
    case "error": {
      const error = readRecord(input, "error") ?? {}
      return {
        status: "error",
        errorType: readString(error, "_tag") ?? "Tool.Error",
        message: readString(error, "message") ?? "Tool failed",
      }
    }
    default:
      return undefined
  }
}

function errorMessage(data: JsonRecord): string {
  const error = readRecord(data, "error") ?? {}
  const type = readString(error, "type")
  const message = readString(error, "message") ?? "Unknown error"
  return type === undefined ? message : `${type}: ${message}`
}

function modelRef(model: JsonRecord | undefined): ModelRef | undefined {
  if (model === undefined) return undefined
  const providerID = readString(model, "providerID")
  const modelID = readString(model, "id")
  return providerID === undefined || modelID === undefined ? undefined : { providerID, modelID }
}

function toolDefinitions(tools: JsonRecord | undefined): ToolDefinition[] {
  return Object.entries(tools ?? {}).flatMap(([name, tool]) =>
    isRecord(tool) ? [{ name, description: readString(tool, "description") ?? "", parameters: tool["input"] }] : [],
  )
}

function textOf(part: unknown): string[] {
  if (!isRecord(part)) return []
  const text = readString(part, "text")
  return text === undefined ? [] : [text]
}
