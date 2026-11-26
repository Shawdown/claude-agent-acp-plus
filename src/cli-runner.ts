/** Runs a command-line program (git, the Claude CLI) for the fork's extra commands. */
import { execFile } from "node:child_process";

export type CliResult = { code: number; stdout: string; stderr: string };

export type CliRunner = (args: string[], cwd: string, signal: AbortSignal) => Promise<CliResult>;

const CLI_TIMEOUT_MS = 180_000;

export function createCliRunner(
  cliPath: () => Promise<string>,
  env?: Record<string, string | undefined>,
): CliRunner {
  return async (args, cwd, signal) => {
    const file = await cliPath();
    return new Promise((resolve) => {
      execFile(
        file,
        args,
        {
          cwd,
          env: { ...process.env, ...env },
          signal,
          timeout: CLI_TIMEOUT_MS,
          maxBuffer: 32 * 1024 * 1024,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          const code = error == null ? 0 : typeof error.code === "number" ? error.code : 1;
          resolve({
            code,
            stdout: String(stdout),
            stderr: String(stderr) || (error && code !== 0 && !stdout ? error.message : ""),
          });
        },
      );
    });
  };
}
