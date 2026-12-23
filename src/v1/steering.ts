import { PromptRequest, RequestError } from "@agentclientprotocol/sdk/unstable";

/** Custom (extension) request method a client uses to steer the turn that is
 *  currently running: the message is injected into the in-flight turn rather
 *  than queued as a separate `session/prompt`. Named `_session/steering` per the
 *  agreed ACP steering wire protocol; advertised to clients via the top-level
 *  `InitializeResponse._meta.steering.supported`. */
export const STEER_METHOD = "_session/steering";

/** Request-level steering options. `promptRequired` is opt-in so existing Hosts
 *  keep the established idle fallback behavior. A steer with
 *  `claudeCodePlus.clientUserMessageId` is reported back as a
 *  `user_message_chunk` with that `messageId` when Claude Code takes it in. */
type SteerMeta = {
  [key: string]: unknown;
  steering?: {
    idleBehavior?: "promptRequired";
  };
};

/** Params of a {@link STEER_METHOD} request. Shaped like the relevant subset of
 *  a `PromptRequest` so the same `promptToClaude` conversion applies. Delivery
 *  priority is deliberately NOT exposed here — it's an internal detail the agent
 *  chooses. */
export type SteerRequest = {
  sessionId: string;
  prompt: PromptRequest["prompt"];
  _meta?: SteerMeta | null;
};

/** Result of a {@link STEER_METHOD} request. The legacy `startedNewTurn` result
 *  remains the default idle behavior; `promptRequired` is returned only when the
 *  Host explicitly opts into the host-owned fallback in request `_meta`. */
export type SteerResponse =
  | { outcome: "injected" }
  | { outcome: "startedNewTurn" }
  | { outcome: "promptRequired"; reason: "noRunningTurn" };

/** Validate raw JSON-RPC params into a {@link SteerRequest}. Kept minimal — the
 *  content blocks are handed to `promptToClaude`, which tolerates unknown block
 *  types — but `sessionId` and a non-empty `prompt` array are required. */
export function parseSteerRequest(params: unknown): SteerRequest {
  if (!params || typeof params !== "object") {
    throw RequestError.invalidParams(undefined, "steer params must be an object");
  }
  const { sessionId, prompt, _meta } = params as Record<string, unknown>;
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    throw RequestError.invalidParams(undefined, "steer params require a non-empty sessionId");
  }
  if (!Array.isArray(prompt) || prompt.length === 0) {
    throw RequestError.invalidParams(undefined, "steer params require a non-empty prompt array");
  }
  const steering =
    _meta && typeof _meta === "object" ? (_meta as Record<string, unknown>).steering : undefined;
  const idleBehavior =
    steering && typeof steering === "object"
      ? (steering as Record<string, unknown>).idleBehavior
      : undefined;
  if (idleBehavior !== undefined && idleBehavior !== "promptRequired") {
    throw RequestError.invalidParams(undefined, "unsupported steering idleBehavior");
  }
  return {
    sessionId,
    prompt: prompt as PromptRequest["prompt"],
    _meta: _meta as SteerMeta | null | undefined,
  };
}

/** Custom request a client uses to take back a steer that Claude Code has not
 *  taken in yet, e.g. when the user deletes or edits a queued message. The
 *  steer is named by the `claudeCodePlus.clientUserMessageId` it was sent
 *  with. Advertised as `claudeCodePlus.steeredUserMessages.withdrawMethod`. */
export const WITHDRAW_STEER_METHOD = "_claudeCodePlus/withdrawSteer";

export type WithdrawSteerRequest = {
  sessionId: string;
  clientUserMessageId: string;
};

/** `withdrawn: false` means Claude Code already took the message in (or never
 *  had it): its echo reports it in the transcript. */
export type WithdrawSteerResponse = { withdrawn: boolean };

export function parseWithdrawSteerRequest(params: unknown): WithdrawSteerRequest {
  if (!params || typeof params !== "object") {
    throw RequestError.invalidParams(undefined, "withdrawSteer params must be an object");
  }
  const { sessionId, clientUserMessageId } = params as Record<string, unknown>;
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    throw RequestError.invalidParams(
      undefined,
      "withdrawSteer params require a non-empty sessionId",
    );
  }
  if (typeof clientUserMessageId !== "string" || clientUserMessageId.length === 0) {
    throw RequestError.invalidParams(
      undefined,
      "withdrawSteer params require a non-empty clientUserMessageId",
    );
  }
  return { sessionId, clientUserMessageId };
}

/** The session state a reported steer leaves behind (see `steer()`). */
export type SteerBookkeeping = {
  query: object;
  activeTurn?: { steeredEchoes?: Set<string>; steeredUuids?: Set<string> } | null;
  reportedSteers?: Set<string>;
  sentUserUuids?: Set<string>;
  clientMessageOrder?: string[];
};

/** Ask Claude Code to drop the queued steer `uuid` and, when it did, forget the
 *  steer so the turn settles as if it was never sent. Only a steer still
 *  awaiting its echo (in `reportedSteers`) is asked about: one Claude Code took
 *  in has already been reported. The SDK implements the request as
 *  `Query.cancelAsyncMessage` without typing it, and it answers `false` once
 *  the message left the queue. */
export async function withdrawSteer(
  session: SteerBookkeeping,
  uuid: string,
): Promise<WithdrawSteerResponse> {
  if (!session.reportedSteers?.has(uuid)) return { withdrawn: false };
  const cancelAsyncMessage = (session.query as { cancelAsyncMessage?: unknown }).cancelAsyncMessage;
  if (typeof cancelAsyncMessage !== "function") {
    throw RequestError.internalError(
      undefined,
      "This Claude Code version can't take back a queued message. Stop the turn to discard it.",
    );
  }
  const cancelled = await (cancelAsyncMessage as (uuid: string) => Promise<unknown>).call(
    session.query,
    uuid,
  );
  // The echo can land while the request is out: its handler already deleted
  // the uuid from `reportedSteers`, and the message counts as taken in.
  if (cancelled !== true || session.reportedSteers?.delete(uuid) !== true) {
    return { withdrawn: false };
  }
  session.activeTurn?.steeredEchoes?.delete(uuid);
  session.activeTurn?.steeredUuids?.delete(uuid);
  session.sentUserUuids?.delete(uuid);
  const order = session.clientMessageOrder;
  const position = order?.lastIndexOf(uuid) ?? -1;
  if (order && position >= 0) order.splice(position, 1);
  return { withdrawn: true };
}
