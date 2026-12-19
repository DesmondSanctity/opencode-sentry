import { readFileSync } from "node:fs"

import { isRecord, readNumber, readString } from "../src/json.js"
import { SESSION_HOOKS, TOOL_HOOKS, parseEvent, parseSessionHook, parseToolHook } from "../src/opencode.js"
import type { SessionHook, ToolHook } from "../src/opencode.js"
import type { Signal } from "../src/signals.js"
import type { AttributeValue, Attributes, SpanHandle, SpanSink, SpanStart } from "../src/sink.js"

/** One line of a recorded opencode session: a hook call or a bus event, `ms` after recording started. */
export interface FixtureRecord {
  readonly ms: number
  readonly source: string
  readonly name: string
  readonly payload: unknown
}

export interface RecordedSpan {
  readonly name: string
  readonly op: string
  readonly startTime: number
  readonly parent: RecordedSpan | undefined
  readonly attributes: Record<string, AttributeValue>
  renamedTo: string | undefined
  error: string | undefined
  endTime: number | undefined
  endOrder: number | undefined
}

export function loadFixture(name: string): FixtureRecord[] {
  return readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line, index) => toFixtureRecord(JSON.parse(line), index + 1))
}

/**
 * Parses a recording into signals the way the plugin would. Hooks carry no timestamp, so they
 * are placed on the events' clock using each record's offset.
 */
export function signalsFrom(records: readonly FixtureRecord[]): Signal[] {
  const clockOrigin = eventClockOrigin(records)
  return records.flatMap((record) => {
    const at = clockOrigin + record.ms
    const signal =
      record.source === "hook:session" && isSessionHook(record.name)
        ? parseSessionHook(record.name, record.payload, at)
        : record.source === "hook:tool" && isToolHook(record.name)
          ? parseToolHook(record.name, record.payload, at)
          : record.source === "event"
            ? parseEvent(record.payload)
            : undefined
    return signal ? [signal] : []
  })
}

export class RecordingSink implements SpanSink {
  readonly spans: RecordedSpan[] = []
  flushes = 0
  private ended = 0

  start(span: SpanStart): SpanHandle {
    const parent = span.parent instanceof RecordingHandle ? span.parent.recorded : undefined
    const recorded: RecordedSpan = {
      name: span.name,
      op: span.op,
      startTime: span.startTime,
      parent,
      attributes: { ...span.attributes },
      renamedTo: undefined,
      error: undefined,
      endTime: undefined,
      endOrder: undefined,
    }
    this.spans.push(recorded)
    return new RecordingHandle(recorded, () => this.ended++)
  }

  flush(): void {
    this.flushes += 1
  }

  async close(): Promise<void> {
    await Promise.resolve()
  }

  byOp(op: string): RecordedSpan[] {
    return this.spans.filter((span) => span.op === op)
  }
}

class RecordingHandle implements SpanHandle {
  constructor(
    readonly recorded: RecordedSpan,
    private readonly nextEndOrder: () => number,
  ) {}

  setName(name: string): void {
    this.recorded.renamedTo = name
  }

  setAttributes(attributes: Attributes): void {
    Object.assign(this.recorded.attributes, attributes)
  }

  fail(message: string): void {
    this.recorded.error = message
  }

  end(endTime: number): void {
    this.recorded.endTime = endTime
    this.recorded.endOrder = this.nextEndOrder()
  }
}

export function displayName(span: RecordedSpan): string {
  return span.renamedTo ?? span.name
}

function toFixtureRecord(value: unknown, line: number): FixtureRecord {
  if (isRecord(value)) {
    const ms = readNumber(value, "ms")
    const source = readString(value, "source")
    const name = readString(value, "name")
    if (ms !== undefined && source !== undefined && name !== undefined)
      return { ms, source, name, payload: value["payload"] }
  }
  throw new Error(`Malformed fixture record on line ${line}`)
}

function eventClockOrigin(records: readonly FixtureRecord[]): number {
  for (const record of records) {
    const created = isRecord(record.payload) ? readNumber(record.payload, "created") : undefined
    if (record.source === "event" && created !== undefined) return created - record.ms
  }
  return 0
}

function isSessionHook(name: string): name is SessionHook {
  return (SESSION_HOOKS as readonly string[]).includes(name)
}

function isToolHook(name: string): name is ToolHook {
  return (TOOL_HOOKS as readonly string[]).includes(name)
}
