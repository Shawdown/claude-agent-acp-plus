import type { NewSessionRequest } from "@agentclientprotocol/sdk/unstable";
import type { EffortLevel, Options } from "@anthropic-ai/claude-agent-sdk";
import { DEFAULT_AGENT_ID, DEFAULT_MODEL_ID } from "./session-config-ids.js";

/** The session state that a restart of Claude's conversation carries over. */
export type RestartableSession = {
  cwd: string;
  creationParams?: NewSessionRequest;
  models: { currentModelId: string };
  currentAgent: string;
  effortPinnedLevel?: string;
};

/** The `session/new` params that start `session` over on a fresh query (the
 *  fork's `/clear` and message edits): its original params, with the model,
 *  agent and effort the user picked since in place of the original ones. */
export function restartParams(session: RestartableSession): NewSessionRequest {
  const originalParams = session.creationParams ?? { cwd: session.cwd, mcpServers: [] };
  const originalMeta = originalParams._meta as
    ({ claudeCode?: { options?: Options } } & Record<string, unknown>) | undefined;
  const originalOptions = originalMeta?.claudeCode?.options;
  const unmanagedOptions = { ...(originalOptions ?? {}) };
  delete unmanagedOptions.model;
  delete unmanagedOptions.agent;
  delete unmanagedOptions.effort;

  return {
    ...originalParams,
    _meta: {
      ...(originalMeta ?? {}),
      claudeCode: {
        ...(originalMeta?.claudeCode ?? {}),
        options: {
          ...unmanagedOptions,
          ...(session.models.currentModelId !== DEFAULT_MODEL_ID
            ? { model: session.models.currentModelId }
            : {}),
          ...(session.currentAgent !== DEFAULT_AGENT_ID ? { agent: session.currentAgent } : {}),
          ...(session.effortPinnedLevel !== undefined
            ? { effort: session.effortPinnedLevel as EffortLevel }
            : {}),
        },
      },
    },
  };
}
