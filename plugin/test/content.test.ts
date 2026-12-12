import { describe, expect, it } from "vitest"

import {
  capJson,
  messagesJson,
  scrubSecrets,
  toGenAIMessages,
  toolDefinitionsJson,
  userMessage,
} from "../src/content.js"
import { loadFixture, signalsFrom } from "./support.js"

describe("toGenAIMessages", () => {
  it("converts a real opencode request into GenAI messages", () => {
    const contexts = signalsFrom(loadFixture("subagent-run.jsonl")).flatMap((signal) =>
      signal.type === "model.context" ? [signal] : [],
    )
    const longest = contexts.reduce((a, b) => (b.messages.length > a.messages.length ? b : a))
    const messages = toGenAIMessages(longest.messages)

    expect(messages.map((message) => message.role)).toEqual(expect.arrayContaining(["user", "assistant", "tool"]))
    expect(new Set(messages.flatMap((message) => message.parts.map((part) => part.type)))).toEqual(
      new Set(["text", "reasoning", "tool_call", "tool_call_response"]),
    )
    const call = messages.flatMap((message) => message.parts).find((part) => part.type === "tool_call")
    expect(call).toMatchObject({ name: "glob", arguments: { pattern: "**/calc.py" } })
  })

  it("skips parts it can't represent", () => {
    const messages = toGenAIMessages([{ role: "user", content: [{ type: "file", path: "a.png" }] }, "junk"])

    expect(messages).toEqual([])
  })
})

describe("messagesJson", () => {
  it("keeps the newest messages that fit the budget", () => {
    const messages = ["first", "second", "third"].map((text) => userMessage(text.repeat(40)))
    const json = messagesJson(messages, 600)

    expect(JSON.parse(json)).toHaveLength(2)
    expect(json).toContain("third")
    expect(json).not.toContain("first")
  })

  it("always keeps the newest message, truncated to fit", () => {
    const json = messagesJson([userMessage("x".repeat(5000))], 1000)

    expect(JSON.parse(json)).toHaveLength(1)
    expect(json).toContain("…[truncated]")
    expect(Buffer.byteLength(json)).toBeLessThan(1000)
  })
})

describe("toolDefinitionsJson", () => {
  it("keeps whole definitions in order and drops the ones that don't fit", () => {
    const tools = ["read", "edit", "shell"].map((name) => ({ name, description: "d".repeat(400), parameters: {} }))
    const kept: unknown = JSON.parse(toolDefinitionsJson(tools, 1000))

    expect(kept).toEqual([expect.objectContaining({ name: "read" }), expect.objectContaining({ name: "edit" })])
  })
})

describe("capJson", () => {
  it("returns valid JSON even when the value is too large", () => {
    const json = capJson({ output: "y".repeat(10_000) }, 300)

    expect(() => {
      JSON.parse(json)
    }).not.toThrow()
    expect(Buffer.byteLength(json)).toBeLessThanOrEqual(300)
  })

  it("serializes undefined as null", () => {
    expect(capJson(undefined, 100)).toBe("null")
  })
})

describe("scrubSecrets", () => {
  it.each([
    ["an OpenAI-style key", "key=sk-proj-abcdefghijklmnop1234"],
    ["a GitHub token", "token ghp_abcdefghijklmnopqrstuvwxyz0123"],
    ["a bearer token", "Authorization: Bearer abcdefghijklmnop.qrstuv"],
    ["an AWS access key", "AKIAABCDEFGHIJKLMNOP"],
  ])("redacts %s", (_label, text) => {
    expect(scrubSecrets(text)).toContain("[redacted]")
  })

  it("leaves ordinary code alone", () => {
    const code = "def divide(a, b):\n    if b == 0:\n        raise ValueError('skip-this')"

    expect(scrubSecrets(code)).toBe(code)
  })
})
