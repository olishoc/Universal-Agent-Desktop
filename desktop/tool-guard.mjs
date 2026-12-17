import { createHash } from "node:crypto";

const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
// One guard per user turn, outside the SDK context so compaction cannot reset it.
export function guardTools(tools, stop, budget = 512) {
  const recent = [];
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
      return result;
    },
  }));
}
