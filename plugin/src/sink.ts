/**
 * The tracer's only view of the tracing backend. `sentry-sink.ts` implements it with the
 * Sentry SDK; tests use an in-memory recorder.
 */

export type AttributeValue = string | number | boolean | readonly string[]

export type Attributes = Readonly<Record<string, AttributeValue>>

export interface SpanStart {
  readonly name: string
  readonly op: string
  readonly startTime: number
  readonly attributes: Attributes
  /** Omitted for a span that starts a new trace. */
  readonly parent?: SpanHandle
}

export interface SpanHandle {
  setName(name: string): void
  setAttributes(attributes: Attributes): void
  fail(message: string): void
  end(endTime: number): void
}

export interface SpanSink {
  start(span: SpanStart): SpanHandle
  flush(): void
  close(): Promise<void>
}
