import { execFile } from "node:child_process";

export class ToolError extends Error {
  readonly output: string;

  constructor(command: string, output: string) {
    super(`${command} failed: ${lastLines(output, 6)}`);
    this.output = output;
  }
}

/** Runs a command and resolves with its stdout; rejects with a ToolError carrying its output. */
export function run(command: string, args: string[], timeoutMs = 10 * 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new ToolError(command, `${stderr}\n${stdout}\n${error.message}`));
      else resolve(stdout);
    });
  });
}

function lastLines(text: string, count: number): string {
  return text.trim().split("\n").filter(Boolean).slice(-count).join("\n");
}
