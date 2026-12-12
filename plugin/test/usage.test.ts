import { describe, expect, it } from "vitest"

import { usageAttributes } from "../src/usage.js"

describe("usageAttributes", () => {
  it("counts cache reads and writes as input, and reasoning as output", () => {
    expect(usageAttributes({ input: 235, output: 12, reasoning: 30, cacheRead: 7616, cacheWrite: 100 })).toEqual({
      "gen_ai.usage.input_tokens": 7951,
      "gen_ai.usage.output_tokens": 42,
      "gen_ai.usage.total_tokens": 7993,
      "gen_ai.usage.cache_read.input_tokens": 7616,
      "gen_ai.usage.cache_creation.input_tokens": 100,
      "gen_ai.usage.reasoning.output_tokens": 30,
    })
  })
})
