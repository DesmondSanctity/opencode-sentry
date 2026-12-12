import * as Sentry from "@sentry/node"
import type { Span } from "@sentry/node"

import type { Config } from "./config.js"
import type { Attributes, SpanHandle, SpanSink, SpanStart } from "./sink.js"

type SentryAttributes = Parameters<Span["setAttributes"]>[0]

/** Sentry's span status code for errors; `@sentry/node` doesn't re-export the constant. */
const SPAN_STATUS_ERROR = 2
const CLOSE_TIMEOUT_MS = 2000

/**
 * Sends spans with the Sentry Node SDK. Default integrations stay off so the SDK never patches
 * opencode's HTTP, fetch or OpenTelemetry setup: only the spans we create are recorded.
 */
export function createSentrySink(config: Config): SpanSink {
  Sentry.init({
    dsn: config.dsn,
    defaultIntegrations: false,
    tracesSampleRate: config.sampleRate,
    environment: config.environment,
    release: config.release,
    debug: config.debug,
  })
  Sentry.setTags(config.tags)

  return {
    start(span: SpanStart): SpanHandle {
      return new SentrySpan(startSpan(span))
    },
    flush(): void {
      void Sentry.flush()
    },
    async close(): Promise<void> {
      await Sentry.close(CLOSE_TIMEOUT_MS)
    },
  }
}

function startSpan({ name, op, startTime, attributes, parent }: SpanStart): Span {
  const options = { name, op, startTime, attributes: toSentryAttributes(attributes) }
  if (parent instanceof SentrySpan) return Sentry.startInactiveSpan({ ...options, parentSpan: parent.span })
  return Sentry.startNewTrace(() => Sentry.startInactiveSpan({ ...options, parentSpan: null }))
}

class SentrySpan implements SpanHandle {
  constructor(readonly span: Span) {}

  setName(name: string): void {
    this.span.updateName(name)
  }

  setAttributes(attributes: Attributes): void {
    this.span.setAttributes(toSentryAttributes(attributes))
  }

  fail(message: string): void {
    this.span.setStatus({ code: SPAN_STATUS_ERROR, message })
  }

  end(endTime: number): void {
    this.span.end(endTime)
  }
}

function toSentryAttributes(attributes: Attributes): SentryAttributes {
  const converted: SentryAttributes = {}
  for (const [key, value] of Object.entries(attributes)) {
    converted[key] = typeof value === "object" ? [...value] : value
  }
  return converted
}
