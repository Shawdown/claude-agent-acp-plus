import { beforeEach, vi } from "vitest";

// Every `session/new` starts a spare Claude Code process with `prewarm`. Test
// files that spread the real SDK would spawn the real CLI, which exits with
// code 1 here, and its "prewarm failed" log can arrive after the file's worker
// has shut down, failing the run with EnvironmentTeardownError. Test files that
// cover the spare session mock `prewarm` themselves, which replaces this mock.
vi.mock("@anthropic-ai/claude-agent-sdk", async () => ({
  ...(await vi.importActual<typeof import("@anthropic-ai/claude-agent-sdk")>(
    "@anthropic-ai/claude-agent-sdk",
  )),
  prewarm: async () => {
    throw new Error("prewarm is disabled in tests");
  },
}));

// `providers/set` lists the gateway's models with `fetch` (gateway-models.ts),
// and a failed listing fails the call. Tests that set an `anthropic` or
// `bedrock` provider would otherwise send that request to their example
// gateway URLs, so every test gets an empty listing instead. An empty listing
// narrows the picker to no model: a test that checks the picker after
// `providers/set` stubs `fetch` with the models it expects. This default is
// deliberate: listing fixture models for every test would hide which tests
// depend on a listing.
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ data: [], modelSummaries: [] }))),
  );
});
