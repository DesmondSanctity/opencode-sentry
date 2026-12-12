import {
  ERROR_TYPE,
  GEN_AI_AGENT_NAME,
  GEN_AI_CONVERSATION_ID,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_RESPONSE_FINISH_REASONS,
  GEN_AI_RESPONSE_MODEL,
  GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_TOOL_CALL_ARGUMENTS,
  GEN_AI_TOOL_CALL_RESULT,
  GEN_AI_TOOL_DEFINITIONS,
  GEN_AI_TOOL_NAME,
} from "@sentry/conventions/attributes"
import { GEN_AI_CHAT, GEN_AI_EXECUTE_TOOL, GEN_AI_INVOKE_AGENT } from "@sentry/conventions/op"

import {
  capJson,
  messagesJson,
  systemInstructionsJson,
  toGenAIMessages,
  toOutputMessage,
  toolDefinitionsJson,
  userMessage,
} from "./content.js"
import type { Signal, SignalType, ModelRef, OutputPart, TurnOutcome } from "./signals.js"
import type { Attributes, SpanHandle, SpanSink, SpanStart } from "./sink.js"
import { usageAttributes } from "./usage.js"

export interface TracerOptions {
  readonly captureContent: boolean
  readonly maxAttributeBytes: number
  /** Added to every span as attributes: Sentry scope tags don't reach spans started this way. */
  readonly tags: Readonly<Record<string, string>>
}

/** Defined by the OpenTelemetry GenAI conventions but not yet exported by `@sentry/conventions`. */
const GEN_AI_TOOL_CALL_ID = "gen_ai.tool.call.id"

const OPENCODE_SESSION_ID = "opencode.session.id"
const OPENCODE_PARENT_SESSION_ID = "opencode.session.parent_id"
const OPENCODE_REQUEST_KIND = "opencode.request.kind"
const OPENCODE_COST_USD = "opencode.cost_usd"
const OPENCODE_TURN_OUTCOME = "opencode.turn.outcome"
const OPENCODE_TURN_MODEL_CALLS = "opencode.turn.model_calls"
const OPENCODE_TURN_TOOL_CALLS = "opencode.turn.tool_calls"
const OPENCODE_TURN_TOOL_ERRORS = "opencode.turn.tool_errors"
const OPENCODE_TURN_RETRIES = "opencode.turn.retries"

/** Title and summary generation also call the model, but aren't part of the agent's work. */
const TRACED_REQUEST_KINDS: ReadonlySet<string> = new Set(["primary", "compaction"])

type SignalOf<T extends SignalType> = Extract<Signal, { readonly type: T }>

interface Session {
  readonly id: string
  parentID: string | undefined
  agent: string | undefined
  prompt: string | undefined
  pendingContext: SignalOf<"model.context"> | undefined
  readonly requests: Request[]
  turn: Turn | undefined
}

/**
 * What the hooks tell us about a model call before its `step.started` event arrives.
 * Hooks run inline while events are delivered asynchronously, so a call's hooks can arrive
 * before the events of the call before it; requests wait here until their step starts.
 */
interface Request {
  readonly agent: string
  readonly modelID: string
  readonly kind: string
  readonly context: SignalOf<"model.context"> | undefined
}

interface Turn {
  readonly span: SpanHandle
  readonly parent: Turn | undefined
  named: boolean
  readonly chats: Map<string, Chat>
  readonly tools: Map<string, SpanHandle>
  readonly toolNames: Map<string, string>
  lastOutput: readonly OutputPart[]
  openChildren: number
  pendingEndAt: number | undefined
  modelCalls: number
  toolCalls: number
  toolErrors: number
  retries: number
}

interface Chat {
  readonly span: SpanHandle
  readonly model: ModelRef
  readonly startedAt: number
  firstTokenAt: number | undefined
  streamedAt: number | undefined
  readonly output: OutputPart[]
}

/**
 * Builds one trace per user turn: `invoke_agent` with `chat` and `execute_tool` children.
 * A subagent's turn nests under the turn that launched it, and that parent turn stays open
 * until its subagents finish, because subagents run in the background.
 */
export class AgentTracer {
  private readonly sessions = new Map<string, Session>()

  constructor(
    private readonly sink: SpanSink,
    private readonly options: TracerOptions,
  ) {}

  handle(signal: Signal): void {
    const session = this.session(signal.sessionID)
    switch (signal.type) {
      case "session.created":
        session.parentID = signal.parentID
        session.agent ??= signal.agent
        return
      case "turn.prompted":
        session.prompt = signal.text
        return
      case "turn.started":
        this.ensureTurn(session, signal.at)
        return
      case "turn.ended":
        this.endTurn(session, signal.at, signal.outcome)
        return
      case "model.context":
        session.pendingContext = signal
        return
      case "model.requested":
        this.queueRequest(session, signal)
        return
      case "model.started":
        this.startChat(session, signal)
        return
      case "model.first-token": {
        const chat = session.turn?.chats.get(signal.messageID)
        if (chat) chat.firstTokenAt ??= signal.at
        return
      }
      case "model.streamed": {
        const chat = session.turn?.chats.get(signal.messageID)
        if (chat) chat.streamedAt = signal.at
        return
      }
      case "model.output":
        session.turn?.chats.get(signal.messageID)?.output.push(signal.part)
        return
      case "model.ended":
        this.endChat(session.turn, signal)
        return
      case "model.failed":
        this.failChat(session.turn, signal.messageID, signal.at, signal.message)
        return
      case "model.retried":
        if (session.turn) session.turn.retries += 1
        return
      case "tool.started":
        this.startTool(session, signal)
        return
      case "tool.ended":
        this.endTool(session.turn, signal)
        return
    }
  }

  /** Ends every open span, for when opencode unloads the plugin mid-turn. */
  shutdown(at: number): void {
    for (const session of this.sessions.values()) this.endTurn(session, at, { status: "plugin_unloaded" })
  }

  private startSpan(span: SpanStart): SpanHandle {
    return this.sink.start({ ...span, attributes: { ...this.options.tags, ...span.attributes } })
  }

  private session(id: string): Session {
    const existing = this.sessions.get(id)
    if (existing) return existing
    const created: Session = {
      id,
      parentID: undefined,
      agent: undefined,
      prompt: undefined,
      pendingContext: undefined,
      requests: [],
      turn: undefined,
    }
    this.sessions.set(id, created)
    return created
  }

  private ensureTurn(session: Session, at: number): Turn {
    if (session.turn) return session.turn
    const parent = session.parentID === undefined ? undefined : this.sessions.get(session.parentID)?.turn
    const attributes: Record<string, string> = {
      [GEN_AI_OPERATION_NAME]: "invoke_agent",
      [GEN_AI_CONVERSATION_ID]: this.conversationID(session),
      [OPENCODE_SESSION_ID]: session.id,
    }
    if (session.parentID !== undefined) attributes[OPENCODE_PARENT_SESSION_ID] = session.parentID
    if (session.agent !== undefined) attributes[GEN_AI_AGENT_NAME] = session.agent
    if (this.options.captureContent && session.prompt !== undefined) {
      attributes[GEN_AI_INPUT_MESSAGES] = messagesJson([userMessage(session.prompt)], this.options.maxAttributeBytes)
    }
    session.prompt = undefined

    const turn: Turn = {
      span: this.startSpan({
        name: agentSpanName(session.agent),
        op: GEN_AI_INVOKE_AGENT,
        startTime: at,
        attributes,
        ...(parent ? { parent: parent.span } : {}),
      }),
      parent,
      named: session.agent !== undefined,
      chats: new Map(),
      tools: new Map(),
      toolNames: new Map(),
      lastOutput: [],
      openChildren: 0,
      pendingEndAt: undefined,
      modelCalls: 0,
      toolCalls: 0,
      toolErrors: 0,
      retries: 0,
    }
    if (parent) parent.openChildren += 1
    session.turn = turn
    return turn
  }

  private endTurn(session: Session, at: number, outcome: TurnOutcome): void {
    const turn = session.turn
    if (!turn) return
    session.turn = undefined
    session.requests.length = 0

    const cause = outcome.status === "plugin_unloaded" ? "Plugin unloaded" : "Turn ended"
    for (const messageID of turn.chats.keys()) {
      this.failChat(turn, messageID, at, `${cause} before the model call finished`)
    }
    for (const [callID, span] of turn.tools) {
      span.fail(`${cause} before the tool finished`)
      span.end(at)
      turn.tools.delete(callID)
    }

    const attributes: Record<string, string | number> = {
      [OPENCODE_TURN_OUTCOME]: outcome.status,
      [OPENCODE_TURN_MODEL_CALLS]: turn.modelCalls,
      [OPENCODE_TURN_TOOL_CALLS]: turn.toolCalls,
      [OPENCODE_TURN_TOOL_ERRORS]: turn.toolErrors,
      [OPENCODE_TURN_RETRIES]: turn.retries,
    }
    const answer = turn.lastOutput.filter((part) => part.kind === "text")
    if (this.options.captureContent && answer.length > 0) {
      attributes[GEN_AI_OUTPUT_MESSAGES] = messagesJson(
        [toOutputMessage(answer, turn.toolNames)],
        this.options.maxAttributeBytes,
      )
    }
    turn.span.setAttributes(attributes)
    if (outcome.status === "failed") turn.span.fail(outcome.message)

    if (turn.openChildren > 0) turn.pendingEndAt = at
    else this.finishTurn(turn, at)
  }

  private finishTurn(turn: Turn, at: number): void {
    turn.span.end(at)
    const parent = turn.parent
    if (!parent) {
      this.sink.flush()
      return
    }
    parent.openChildren -= 1
    if (parent.openChildren === 0 && parent.pendingEndAt !== undefined) this.finishTurn(parent, parent.pendingEndAt)
  }

  private queueRequest(session: Session, signal: SignalOf<"model.requested">): void {
    const context = session.pendingContext
    session.pendingContext = undefined
    if (!TRACED_REQUEST_KINDS.has(signal.kind)) return
    session.requests.push({ agent: signal.agent, modelID: signal.model.modelID, kind: signal.kind, context })
  }

  /** Takes the oldest request for this agent and model; older unmatched ones never produced a step. */
  private takeRequest(session: Session, agent: string, modelID: string): Request | undefined {
    const index = session.requests.findIndex((request) => request.agent === agent && request.modelID === modelID)
    if (index === -1) return undefined
    const [request] = session.requests.splice(0, index + 1).slice(-1)
    return request
  }

  private startChat(session: Session, signal: SignalOf<"model.started">): void {
    const turn = this.ensureTurn(session, signal.at)
    const request = this.takeRequest(session, signal.agent, signal.model.modelID)

    session.agent = signal.agent
    if (!turn.named) {
      turn.span.setName(agentSpanName(signal.agent))
      turn.span.setAttributes({ [GEN_AI_AGENT_NAME]: signal.agent })
      turn.named = true
    }

    const attributes: Record<string, string> = {
      [GEN_AI_OPERATION_NAME]: "chat",
      [GEN_AI_PROVIDER_NAME]: signal.model.providerID,
      [GEN_AI_REQUEST_MODEL]: signal.model.modelID,
      [GEN_AI_AGENT_NAME]: signal.agent,
      [GEN_AI_CONVERSATION_ID]: this.conversationID(session),
      [OPENCODE_SESSION_ID]: session.id,
    }
    if (request) attributes[OPENCODE_REQUEST_KIND] = request.kind
    if (this.options.captureContent && request?.context) {
      Object.assign(attributes, this.contextAttributes(request.context))
    }

    turn.chats.set(signal.messageID, {
      span: this.startSpan({
        name: `chat ${signal.model.modelID}`,
        op: GEN_AI_CHAT,
        startTime: signal.at,
        attributes,
        parent: turn.span,
      }),
      model: signal.model,
      startedAt: signal.at,
      firstTokenAt: undefined,
      streamedAt: undefined,
      output: [],
    })
  }

  private endChat(turn: Turn | undefined, signal: SignalOf<"model.ended">): void {
    const chat = turn?.chats.get(signal.messageID)
    if (!turn || !chat) return
    turn.chats.delete(signal.messageID)

    const attributes: Record<string, string | number | readonly string[]> = {
      ...usageAttributes(signal.usage),
      [GEN_AI_RESPONSE_MODEL]: chat.model.modelID,
      [OPENCODE_COST_USD]: signal.costUSD,
    }
    if (signal.finish !== undefined) attributes[GEN_AI_RESPONSE_FINISH_REASONS] = [signal.finish]
    if (chat.firstTokenAt !== undefined) {
      attributes[GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK] = (chat.firstTokenAt - chat.startedAt) / 1000
    }
    if (this.options.captureContent && chat.output.length > 0) {
      attributes[GEN_AI_OUTPUT_MESSAGES] = messagesJson(
        [toOutputMessage(chat.output, turn.toolNames)],
        this.options.maxAttributeBytes,
      )
    }
    chat.span.setAttributes(attributes)
    chat.span.end(chat.streamedAt ?? signal.at)

    turn.modelCalls += 1
    turn.lastOutput = chat.output
  }

  private failChat(turn: Turn | undefined, messageID: string, at: number, message: string): void {
    const chat = turn?.chats.get(messageID)
    if (!turn || !chat) return
    turn.chats.delete(messageID)
    chat.span.fail(message)
    chat.span.end(at)
  }

  private startTool(session: Session, signal: SignalOf<"tool.started">): void {
    const turn = this.ensureTurn(session, signal.at)
    const attributes: Record<string, string> = {
      [GEN_AI_OPERATION_NAME]: "execute_tool",
      [GEN_AI_TOOL_NAME]: signal.tool,
      [GEN_AI_TOOL_CALL_ID]: signal.callID,
      [GEN_AI_CONVERSATION_ID]: this.conversationID(session),
      [OPENCODE_SESSION_ID]: session.id,
    }
    if (session.agent !== undefined) attributes[GEN_AI_AGENT_NAME] = session.agent
    if (this.options.captureContent) {
      attributes[GEN_AI_TOOL_CALL_ARGUMENTS] = capJson(signal.input, this.options.maxAttributeBytes)
    }

    turn.tools.set(
      signal.callID,
      this.startSpan({
        name: `execute_tool ${signal.tool}`,
        op: GEN_AI_EXECUTE_TOOL,
        startTime: signal.at,
        attributes,
        parent: turn.span,
      }),
    )
    turn.toolNames.set(signal.callID, signal.tool)
    turn.toolCalls += 1
  }

  private endTool(turn: Turn | undefined, signal: SignalOf<"tool.ended">): void {
    const span = turn?.tools.get(signal.callID)
    if (!turn || !span) return
    turn.tools.delete(signal.callID)

    const { result } = signal
    if (result.status === "error") {
      turn.toolErrors += 1
      span.setAttributes({ [ERROR_TYPE]: result.errorType })
      span.fail(result.message)
    } else if (this.options.captureContent) {
      span.setAttributes({ [GEN_AI_TOOL_CALL_RESULT]: capJson(result.output, this.options.maxAttributeBytes) })
    }
    span.end(signal.at)
  }

  private contextAttributes(context: SignalOf<"model.context">): Attributes {
    const { maxAttributeBytes } = this.options
    return {
      [GEN_AI_INPUT_MESSAGES]: messagesJson(toGenAIMessages(context.messages), maxAttributeBytes),
      [GEN_AI_SYSTEM_INSTRUCTIONS]: systemInstructionsJson(context.system, maxAttributeBytes),
      [GEN_AI_TOOL_DEFINITIONS]: toolDefinitionsJson(context.tools, maxAttributeBytes),
    }
  }

  /** A subagent belongs to the conversation of the session that launched it. */
  private conversationID(session: Session): string {
    const visited = new Set<string>()
    let current = session
    while (current.parentID !== undefined && !visited.has(current.id)) {
      visited.add(current.id)
      const parent = this.sessions.get(current.parentID)
      if (!parent) return current.parentID
      current = parent
    }
    return current.id
  }
}

function agentSpanName(agent: string | undefined): string {
  return agent === undefined ? "invoke_agent" : `invoke_agent ${agent}`
}
