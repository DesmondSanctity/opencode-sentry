import { isRecord, readArray, readString } from "./json.js"
import type { OutputPart, ToolDefinition } from "./signals.js"

/** One message in the OpenTelemetry GenAI format that Sentry renders in its AI views. */
export interface GenAIMessage {
  readonly role: string
  readonly parts: readonly GenAIPart[]
}

export type GenAIPart =
  | { readonly type: "text"; readonly content: string }
  | { readonly type: "reasoning"; readonly content: string }
  | { readonly type: "tool_call"; readonly id: string; readonly name: string; readonly arguments: unknown }
  | { readonly type: "tool_call_response"; readonly id: string; readonly response: unknown }

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /(?<=\bBearer\s+)[A-Za-z0-9._~+/=-]{16,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
]

const REDACTED = "[redacted]"
const TRUNCATED = "…[truncated]"
const TOOL_FIELD_BYTES = 512

/** Converts opencode's request messages; parts we can't represent (files, images) are left out. */
export function toGenAIMessages(messages: readonly unknown[]): GenAIMessage[] {
  return messages.flatMap((message) => {
    if (!isRecord(message)) return []
    const role = readString(message, "role")
    if (role === undefined) return []
    const parts = (readArray(message, "content") ?? []).flatMap(toGenAIPart)
    return parts.length > 0 ? [{ role, parts }] : []
  })
}

export function toOutputMessage(parts: readonly OutputPart[], toolNames: ReadonlyMap<string, string>): GenAIMessage {
  return {
    role: "assistant",
    parts: parts.map((part): GenAIPart => {
      switch (part.kind) {
        case "text":
          return { type: "text", content: part.text }
        case "reasoning":
          return { type: "reasoning", content: part.text }
        case "tool-call":
          return {
            type: "tool_call",
            id: part.callID,
            name: toolNames.get(part.callID) ?? "unknown",
            arguments: part.input,
          }
      }
    }),
  }
}

export function userMessage(text: string): GenAIMessage {
  return { role: "user", parts: [{ type: "text", content: text }] }
}

/** Keeps whole definitions, in order, as many as fit; long descriptions and schema strings are shortened. */
export function toolDefinitionsJson(tools: readonly ToolDefinition[], maxBytes: number): string {
  const definitions = tools.map((tool) =>
    sanitize(
      { type: "function", name: tool.name, description: tool.description, parameters: tool.parameters },
      TOOL_FIELD_BYTES,
    ),
  )
  return fitList(definitions, maxBytes, "first")
}

export function systemInstructionsJson(system: readonly string[], maxBytes: number): string {
  const parts = system.map((content) => sanitize({ type: "text", content }, Math.floor(maxBytes / 2)))
  return fitList(parts, maxBytes, "first")
}

/** Keeps the newest messages that fit, so the context closest to the model call survives. */
export function messagesJson(messages: readonly GenAIMessage[], maxBytes: number): string {
  const cleaned = messages.map((message) => sanitize(message, Math.floor(maxBytes / 2)))
  return fitList(cleaned, maxBytes, "last")
}

/** Serializes any value with secrets scrubbed; oversized output becomes a truncated JSON string. */
export function capJson(value: unknown, maxBytes: number): string {
  if (value === undefined) return "null"
  const json = JSON.stringify(sanitize(value, maxBytes))
  if (byteLength(json) <= maxBytes) return json

  let budget = maxBytes
  let capped = JSON.stringify(truncate(json, budget))
  while (byteLength(capped) > maxBytes && budget > 0) {
    budget -= byteLength(capped) - maxBytes
    capped = JSON.stringify(truncate(json, Math.max(0, budget)))
  }
  return capped
}

export function scrubSecrets(text: string): string {
  return SECRET_PATTERNS.reduce((result, pattern) => result.replace(pattern, REDACTED), text)
}

/**
 * Serializes a JSON array holding as many whole items as fit in `maxBytes`, taken from the
 * start or the end of the list. At least one item is always kept so the attribute is never empty.
 */
function fitList(items: readonly unknown[], maxBytes: number, keep: "first" | "last"): string {
  const ordered = keep === "first" ? items : [...items].reverse()
  const kept: unknown[] = []
  let size = 2
  for (const item of ordered) {
    const itemSize = byteLength(JSON.stringify(item)) + 1
    if (kept.length > 0 && size + itemSize > maxBytes) break
    kept.push(item)
    size += itemSize
  }
  return JSON.stringify(keep === "first" ? kept : kept.reverse())
}

function toGenAIPart(part: unknown): GenAIPart[] {
  if (!isRecord(part)) return []
  const text = readString(part, "text")
  const id = readString(part, "id")
  switch (readString(part, "type")) {
    case "text":
      return text === undefined ? [] : [{ type: "text", content: text }]
    case "reasoning":
      return text === undefined ? [] : [{ type: "reasoning", content: text }]
    case "tool-call":
      return id === undefined
        ? []
        : [{ type: "tool_call", id, name: readString(part, "name") ?? "unknown", arguments: part["input"] }]
    case "tool-result":
      return id === undefined ? [] : [{ type: "tool_call_response", id, response: toolResultValue(part["result"]) }]
    default:
      return []
  }
}

function toolResultValue(result: unknown): unknown {
  return isRecord(result) && "value" in result ? result["value"] : result
}

function sanitize(value: unknown, maxStringBytes: number): unknown {
  if (typeof value === "string") return truncate(scrubSecrets(value), maxStringBytes)
  if (Array.isArray(value)) return value.map((item) => sanitize(item, maxStringBytes))
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitize(item, maxStringBytes)]))
  }
  return value
}

/** Cuts text so that, including the marker, it fits in `maxBytes` of UTF-8. */
function truncate(text: string, maxBytes: number): string {
  if (byteLength(text) <= maxBytes) return text
  const budget = Math.max(0, maxBytes - byteLength(TRUNCATED))
  let end = Math.min(text.length, budget)
  while (end > 0 && byteLength(text.slice(0, end)) > budget) end = Math.floor(end * 0.9)
  return text.slice(0, end) + TRUNCATED
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8")
}
