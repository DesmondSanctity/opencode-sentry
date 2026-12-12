/**
 * The plugin's internal vocabulary. opencode hooks and bus events are parsed into these signals
 * at the boundary (`opencode.ts`), so the tracer never touches raw payloads.
 */

export interface ModelRef {
  readonly providerID: string
  readonly modelID: string
}

/** Token counts as opencode reports them: `input` excludes cache, `output` excludes reasoning. */
export interface TokenUsage {
  readonly input: number
  readonly output: number
  readonly reasoning: number
  readonly cacheRead: number
  readonly cacheWrite: number
}

export interface ToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: unknown
}

export type OutputPart =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "reasoning"; readonly text: string }
  | { readonly kind: "tool-call"; readonly callID: string; readonly input: unknown }

export type ToolResult =
  | { readonly status: "completed"; readonly output: unknown }
  | { readonly status: "error"; readonly errorType: string; readonly message: string }

export type TurnOutcome =
  | { readonly status: "succeeded" }
  | { readonly status: "interrupted" }
  | { readonly status: "failed"; readonly message: string }
  /** The plugin stopped while the turn ran: opencode exited mid-turn or hot-reloaded the plugin. */
  | { readonly status: "plugin_unloaded" }

/**
 * A model call is identified by the assistant message it produces. Step events carry that ID;
 * the `context` and `model.request` hooks don't, so they are matched to a step by order instead.
 */
interface ModelCall {
  readonly messageID: string
}

export type Signal = { readonly sessionID: string; readonly at: number } & (
  | { readonly type: "session.created"; readonly parentID: string | undefined; readonly agent: string | undefined }
  | { readonly type: "turn.prompted"; readonly text: string }
  | { readonly type: "turn.started" }
  | { readonly type: "turn.ended"; readonly outcome: TurnOutcome }
  | {
      readonly type: "model.context"
      readonly system: readonly string[]
      readonly messages: readonly unknown[]
      readonly tools: readonly ToolDefinition[]
    }
  | { readonly type: "model.requested"; readonly agent: string; readonly model: ModelRef; readonly kind: string }
  | ({ readonly type: "model.started"; readonly agent: string; readonly model: ModelRef } & ModelCall)
  | ({ readonly type: "model.first-token" } & ModelCall)
  | ({ readonly type: "model.streamed" } & ModelCall)
  | ({ readonly type: "model.output"; readonly part: OutputPart } & ModelCall)
  | ({
      readonly type: "model.ended"
      readonly finish: string | undefined
      readonly usage: TokenUsage
      readonly costUSD: number
    } & ModelCall)
  | ({ readonly type: "model.failed"; readonly message: string } & ModelCall)
  | { readonly type: "model.retried"; readonly attempt: number }
  | { readonly type: "tool.started"; readonly callID: string; readonly tool: string; readonly input: unknown }
  | { readonly type: "tool.ended"; readonly callID: string; readonly result: ToolResult }
)

export type SignalType = Signal["type"]
