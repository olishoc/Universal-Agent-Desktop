import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";

// A foreground tool call starts one bounded shell job. Only the app, never a
// command's stdout, supplies the one-shot wake metadata.
const running = new Map();
export function backgroundTool(cwd, job, shell, approve) {
  return {
    name: "run_background",
    label: "Run and wake",
    description: `For long builds/tests: run a ${shell.name} command and resume this chat once on completion or timeout. End your turn immediately after launch. Do not poll. One per user turn.`,
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["command"],
      properties: {
        command: { type: "string", minLength: 1, maxLength: 16000 },
        minutes: { type: "integer", minimum: 1, maximum: 120 },
      },
    },
    async execute(id, { command, minutes = 15 }, signal) {
      signal?.throwIfAborted();
      if (job.background || running.size >= 4)
        throw Error("Background job limit reached");
      await approve("run_background", { command, minutes }, signal);
      signal?.throwIfAborted();
      if (job.cancelled || job.background || running.size >= 4)
        throw Error("Stopped or job limit reached");
      const nonce = randomUUID(),
        marker = ".uad-ready-" + nonce,
        log = ".uad-job-" + nonce + ".log";
      const controller = new AbortController();
      const wake = { marker, log, minutes: minutes + 1 };
      job.background = wake;
      running.set(marker, controller);
      let file;
      try {
        file = await open(join(cwd, log), "wx", 0o600);
      } catch (e) {
        running.delete(marker);
        delete job.background;
        throw e;
      }
      const cancel = () => controller.abort();
      job.stopBackground = cancel;
      const timer = setTimeout(cancel, minutes * 60000);
      async function run() {
        let text;
        try {
          if (job.cancelled || signal?.aborted) cancel();
          controller.signal.throwIfAborted();
          const result = await shell.execute(
            id,
            { command, timeout: minutes * 60 },
            controller.signal,
          );
          text =
            (result.isError ? "FAILED" : "EXIT OK") +
            "\n" +
            result.content.map((c) => c.text || "").join("\n");
        } catch (e) {
          text =
            (controller.signal.aborted ? "STOPPED OR TIMED OUT" : "FAILED") +
            "\n" +
            e.message;
        }
        try {
          await file.writeFile(text.slice(0, 128000));
        } finally {
          await file.close();
        }
        const ready = await open(join(cwd, marker), "wx", 0o600);
        await ready.close();
      }
      run()
        .catch((e) => console.error("Background result:", e.message))
        .finally(() => {
          clearTimeout(timer);
          running.delete(marker);
        });
      return {
        content: [
          {
            type: "text",
            text: `Started. End this turn now. UAD will check ${log} once on completion or timeout; do not poll.`,
          },
        ],
        details: wake,
      };
    },
  };
}
export function cancelBackground({ marker }) {
  const task = running.get(marker);
  task?.abort();
  return !!task;
}
