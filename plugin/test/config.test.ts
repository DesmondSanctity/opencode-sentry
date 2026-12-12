import { describe, expect, it } from "vitest"

import { resolveConfig } from "../src/config.js"

const DSN = "https://key@o1.ingest.sentry.io/2"

describe("resolveConfig", () => {
  it("is inactive without a DSN", () => {
    expect(resolveConfig({}, {})).toBeUndefined()
    expect(resolveConfig(undefined, { SENTRY_DSN: "  " })).toBeUndefined()
  })

  it("uses safe defaults", () => {
    expect(resolveConfig({}, { SENTRY_DSN: DSN })).toEqual({
      dsn: DSN,
      captureContent: false,
      maxAttributeBytes: 8192,
      sampleRate: 1,
      environment: undefined,
      release: undefined,
      tags: {},
      debug: false,
    })
  })

  it("prefers plugin options over environment variables", () => {
    const config = resolveConfig(
      { dsn: "https://option@o1.ingest.sentry.io/3", captureContent: false, sampleRate: 0.5 },
      { SENTRY_DSN: DSN, OPENCODE_SENTRY_CAPTURE_CONTENT: "true", SENTRY_TRACES_SAMPLE_RATE: "0.1" },
    )

    expect(config).toMatchObject({
      dsn: "https://option@o1.ingest.sentry.io/3",
      captureContent: false,
      sampleRate: 0.5,
    })
  })

  it("reads environment variables", () => {
    const config = resolveConfig(undefined, {
      SENTRY_DSN: DSN,
      OPENCODE_SENTRY_CAPTURE_CONTENT: "1",
      SENTRY_TRACES_SAMPLE_RATE: "0.25",
      SENTRY_ENVIRONMENT: "bench",
      OPENCODE_SENTRY_TAGS: "run=baseline-1, task = fix-test ,broken,=x",
    })

    expect(config).toMatchObject({
      captureContent: true,
      sampleRate: 0.25,
      environment: "bench",
      tags: { run: "baseline-1", task: "fix-test" },
    })
  })

  it("ignores invalid values instead of failing", () => {
    const config = resolveConfig(
      { captureContent: "yes", sampleRate: 4, maxAttributeBytes: 10, tags: { run: 1, task: "ok" } },
      { SENTRY_DSN: DSN, SENTRY_TRACES_SAMPLE_RATE: "lots" },
    )

    expect(config).toMatchObject({ captureContent: false, sampleRate: 1, maxAttributeBytes: 256, tags: { task: "ok" } })
  })
})
