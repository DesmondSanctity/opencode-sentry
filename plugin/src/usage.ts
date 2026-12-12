import {
  GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS,
  GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_USAGE_REASONING_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
} from "@sentry/conventions/attributes"

import type { Attributes } from "./sink.js"
import type { TokenUsage } from "./signals.js"

/**
 * Converts opencode's token split into Sentry's: Sentry counts cached tokens inside input
 * and reasoning tokens inside output, while opencode reports both separately.
 */
export function usageAttributes(usage: TokenUsage): Attributes {
  const input = usage.input + usage.cacheRead + usage.cacheWrite
  const output = usage.output + usage.reasoning
  return {
    [GEN_AI_USAGE_INPUT_TOKENS]: input,
    [GEN_AI_USAGE_OUTPUT_TOKENS]: output,
    [GEN_AI_USAGE_TOTAL_TOKENS]: input + output,
    [GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS]: usage.cacheRead,
    [GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS]: usage.cacheWrite,
    [GEN_AI_USAGE_REASONING_OUTPUT_TOKENS]: usage.reasoning,
  }
}
