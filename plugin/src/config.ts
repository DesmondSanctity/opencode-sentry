import { isRecord, readBoolean, readNumber, readRecord, readString } from "./json.js"

export interface Config {
  readonly dsn: string
  readonly captureContent: boolean
  readonly maxAttributeBytes: number
  readonly sampleRate: number
  readonly environment: string | undefined
  readonly release: string | undefined
  readonly tags: Readonly<Record<string, string>>
  readonly debug: boolean
}

export type Environment = Readonly<Record<string, string | undefined>>

const DEFAULT_MAX_ATTRIBUTE_BYTES = 8192
const MIN_ATTRIBUTE_BYTES = 256

/**
 * Plugin options from `opencode.json` win over environment variables, which win over defaults.
 * Returns `undefined` when no DSN is configured: the plugin then stays inactive.
 */
export function resolveConfig(options: unknown, env: Environment): Config | undefined {
  const fromOptions = isRecord(options) ? options : {}

  const dsn = readString(fromOptions, "dsn") ?? nonEmpty(env["SENTRY_DSN"])
  if (dsn === undefined) return undefined

  return {
    dsn,
    captureContent:
      readBoolean(fromOptions, "captureContent") ?? parseBoolean(env["OPENCODE_SENTRY_CAPTURE_CONTENT"]) ?? false,
    maxAttributeBytes: atLeast(
      MIN_ATTRIBUTE_BYTES,
      readNumber(fromOptions, "maxAttributeBytes") ?? DEFAULT_MAX_ATTRIBUTE_BYTES,
    ),
    sampleRate: rate(readNumber(fromOptions, "sampleRate") ?? parseNumber(env["SENTRY_TRACES_SAMPLE_RATE"])) ?? 1,
    environment: readString(fromOptions, "environment") ?? nonEmpty(env["SENTRY_ENVIRONMENT"]),
    release: readString(fromOptions, "release") ?? nonEmpty(env["SENTRY_RELEASE"]),
    tags: { ...parseTags(env["OPENCODE_SENTRY_TAGS"]), ...stringValues(readRecord(fromOptions, "tags")) },
    debug: readBoolean(fromOptions, "debug") ?? parseBoolean(env["OPENCODE_SENTRY_DEBUG"]) ?? false,
  }
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed === "" ? undefined : trimmed
}

function parseBoolean(value: string | undefined): boolean | undefined {
  const normalized = nonEmpty(value)?.toLowerCase()
  if (normalized === "1" || normalized === "true") return true
  if (normalized === "0" || normalized === "false") return false
  return undefined
}

function parseNumber(value: string | undefined): number | undefined {
  const normalized = nonEmpty(value)
  if (normalized === undefined) return undefined
  const parsed = Number(normalized)
  return Number.isFinite(parsed) ? parsed : undefined
}

function rate(value: number | undefined): number | undefined {
  return value !== undefined && value >= 0 && value <= 1 ? value : undefined
}

function atLeast(minimum: number, value: number): number {
  return Math.max(minimum, Math.floor(value))
}

/** `OPENCODE_SENTRY_TAGS="run=baseline-1,task=fix-test"`; malformed entries are skipped. */
function parseTags(value: string | undefined): Record<string, string> {
  const tags: Record<string, string> = {}
  for (const entry of nonEmpty(value)?.split(",") ?? []) {
    const separator = entry.indexOf("=")
    const key = entry.slice(0, separator).trim()
    const tagValue = entry.slice(separator + 1).trim()
    if (separator > 0 && key !== "" && tagValue !== "") tags[key] = tagValue
  }
  return tags
}

function stringValues(record: Readonly<Record<string, unknown>> | undefined): Record<string, string> {
  const values: Record<string, string> = {}
  for (const [key, value] of Object.entries(record ?? {})) {
    if (typeof value === "string") values[key] = value
  }
  return values
}
