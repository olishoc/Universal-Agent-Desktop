import { createHash } from "node:crypto";

const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
// One guard per user turn, outside the SDK context so compaction cannot reset it.
const CRAWL =
  /(?:^|[;&|(]\s*|\bsudo\s+)(?:find\s+(?:-[HLP]\s+)*(?:\/|\/mnt(?:\/[a-z])?\/?|\/mnt\/c\/Users\/?)(?=\s|$)|(?:grep\s+(?=(?:-\S+\s+)*(?:-\w*[rR]|--recursive))|rg\s+)(?:-\S+\s+)*(?:"[^"]*"|'[^']*'|[^\s-]\S*)\s+(?:\/|\/mnt(?:\/[a-z])?\/?)(?=\s|$))([^;|&]*)/;
// Commands that stall a turn for minutes: a whole-disk walk crosses into the Windows drive under WSL.
export function slowCommand(command, canBackground = false) {
  const text = String(command || "");
  const crawl = CRAWL.exec(text);
  if (
    crawl &&
    !/-xdev|-mount|-maxdepth\s+[0-6]\b|--one-file-system|--max-depth/.test(
      crawl[1],
    )
  )
    return {
      kind: "crawl",
      message:
        "Not run: this walks the whole disk, including the Windows drive, and can take an hour. Search a specific folder, or add -xdev or -maxdepth 4.",
    };
  const limit = /(?:^|[;&|]\s*)timeout\s+(?:-\S+\s+)*(\d+)([smh]?)\s/.exec(
    text,
  );
  const seconds = limit
    ? Number(limit[1]) * ({ m: 60, h: 3600 }[limit[2]] || 1)
    : 0;
  if (canBackground && seconds >= 300 && !/&\s*$/.test(text))
    return {
      kind: "long",
      message: `Not run: this could block the conversation for ${Math.round(seconds / 60)} minutes. Start it with run_background and keep working; you are woken when it ends. If it really must block, send the same call again.`,
    };
  return null;
}
export function guardTools(tools, stop, budget = 512) {
  const recent = [];
  const canBackground = tools.some((t) => t.name === "run_background");
  const warned = new Set();
  let count = 0,
    reason = "";
  function halt(message) {
    if (!reason) {
      reason = `Loop guard: ${message} Paused. Review the last result before continuing.`;
      stop(reason);
    }
    throw Error(reason);
  }
  return tools.map((tool) => ({
    ...tool,
    async execute(id, args, ...rest) {
      if (reason || ++count > budget)
        halt(`Reached ${budget} tool calls in one turn.`);
      const { next_phase, ...input } = args;
      if (tool.name === "bash") {
        const slow = slowCommand(input.command, canBackground);
        if (slow && (slow.kind === "crawl" || !warned.has(input.command))) {
          warned.add(input.command);
          throw Error(slow.message);
        }
      }
      const key = digest([
        tool.name,
        Object.entries(input).sort(([a], [b]) => a.localeCompare(b)),
      ]);
      const matches = recent.filter((x) => x.key === key);
      const prior = matches.slice(-4);
      if (
        prior.length === 4 &&
        prior.every((x) => x.output === prior[0].output)
      )
        halt(`${tool.name} returned the same result four times.`);
      let result, failure;
      try {
        result = await tool.execute(id, args, ...rest);
      } catch (e) {
        failure = e;
      }
      const output = digest(
        failure ? ["error", String(failure)] : result.content,
      );
      recent.push({ key, output });
      if (recent.length > 16) recent.shift();
      if (
        prior.length >= 3 &&
        prior.slice(-3).every((x) => x.output === output)
      ) {
        const warning =
          "Loop warning: identical call and result four times. Do not repeat it. Change approach or report the blocker. For waiting, use a background job.";
        if (failure) throw Error(`${failure.message}\n${warning}`);
        return {
          ...result,
          content: [...result.content, { type: "text", text: warning }],
        };
      }
      if (failure) throw failure;
      if (budget === 64 && (count === 40 || count === 56 || count === 63)) {
        const text = `Supergoal checkpoint: ${budget - count} tool calls left. Save results and report EVIDENCE and a verdict now. Continue in a fresh round, not another sweep.`;
        return {
          ...result,
          content: [...result.content, { type: "text", text }],
        };
      }
      return result;
    },
  }));
}
