// vitest.config.ts points `@anthropic-ai/claude-agent-sdk` here for runs
// without the real CLI. Every `session/new` starts a spare Claude Code process
// with `prewarm`; against the stand-in CLI it exits with code 1, and its
// "prewarm failed" log can arrive after the file's worker has shut down,
// failing the run with EnvironmentTeardownError. A `vi.mock` in a setup file
// can't stop it: test files that mock the SDK replace that mock, and their
// `importActual` would hand back the real `prewarm`. An alias reaches them all.
// A test that unsets CLAUDE_CODE_EXECUTABLE runs the real CLI and gets the
// real `prewarm`; test files that mock `prewarm` still replace this one.
import process from "node:process";
import { prewarm as realPrewarm } from "../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs";

export * from "../../node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs";

export async function prewarm(...args) {
  if (process.env.CLAUDE_CODE_EXECUTABLE) {
    throw new Error("prewarm is disabled in tests");
  }
  return realPrewarm(...args);
}
