// Read-only replay: no session branch changes, inference, or transcript output.
import {
  SessionManager,
  estimateTokens,
  buildSessionProjection,
} from "@earendil-works/pi-coding-agent";
import {
  prepareCompaction,
  estimateProjectedContextTokens,
} from "../node_modules/@earendil-works/pi-coding-agent/dist/core/compaction/compaction.js";
import { cliHandoffManager } from "../desktop/cli.mjs";
import { resolve } from "node:path";

if (!process.argv[2])
  throw Error(
    "Usage: node scripts/compaction-audit.mjs <session.jsonl> [minimum tokens]",
  );
const session = SessionManager.open(resolve(process.argv[2]));
const compactions = session
  .getEntries()
  .filter(
    (e) =>
      e.type === "compaction" &&
      e.parentId &&
      e.tokensBefore >= Number(process.argv[3] || 0),
  );
for (const event of compactions) {
  const branch = session.getBranch(event.parentId);
  const snapshot = {
    getLeafId: () => event.parentId,
    getBranch: () => branch,
    buildSessionProjection: () =>
      buildSessionProjection(branch, event.parentId),
  };
  const last = snapshot
    .buildSessionProjection()
    .messages.findLast((m) => m.role === "assistant");
  if (last?.api !== "cli") continue;
  function measure(sm) {
    const p = sm.buildSessionProjection(),
      b = sm.getBranch();
    return {
      last: p.messages.findLast((m) => m.role === "assistant").usage
        .totalTokens,
      projected: estimateProjectedContextTokens(p, b).tokens,
      prepared:
        prepareCompaction(b, { keepRecentTokens: 16000 })?.tokensBefore ?? null,
    };
  }
  console.log(
    JSON.stringify({
      timestamp: event.timestamp,
      recorded: event.tokensBefore,
      provider: last.provider,
      lastCall: last.usage.context,
      stop: last.stopReason,
      original: measure(snapshot),
      corrected: measure(cliHandoffManager(snapshot, estimateTokens)),
    }),
  );
}
