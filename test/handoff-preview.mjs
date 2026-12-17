// Offline preview of what a CLI model receives when it takes over an existing session. No model calls.
// Run: node test/handoff-preview.mjs <session.jsonl>
import { handoff, promptBudget } from "../desktop/cli.mjs";
const { SessionManager } =
  await import("../node_modules/@earendil-works/pi-coding-agent/dist/bundle/index.js");
const sm = SessionManager.open(process.argv[2]);
const messages = sm.buildSessionContext().messages;
for (const provider of ["claude-code", "antigravity"]) {
  const text = handoff({
    messages,
    prompt: "Continue from where the conversation stopped.",
    cwd: sm.getCwd(),
    budget: promptBudget(provider) - 3000,
  });
  console.log(
    provider,
    "messages:",
    messages.length,
    "chars:",
    text.length,
    "bytes:",
    Buffer.byteLength(text),
  );
  if (provider === "claude-code")
    console.log(text.slice(0, 1600), "\n…\n", text.slice(-1400));
}
