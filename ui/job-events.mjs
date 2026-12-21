// Folds one engine event into a running job. Returns false for events that change nothing on screen.
export function applyEvent(j, event, data) {
  switch (event) {
    case "inference":
      j.inference = data;
      j.status = "Thinking…";
      break;
    case "speed":
      j.speed = data;
      if (!data.live) j.speeds = [...(j.speeds || []).slice(-29), data];
      break;
    case "start":
      j.inference = null;
      j.speed = null;
      j.session = data.id;
      j.status = "Thinking…";
      j.snapshot = { ...j.snapshot, recalled: data.recalled };
      break;
    case "message":
      if (data.role === "assistant") {
        j.stream = "";
        j.snapshot = {
          ...j.snapshot,
          rows: j.snapshot.rows.filter((r) => !r.live),
        };
      }
      if (data.role === "toolResult") {
        const step = j.steps.find((s) => s.id === data.call);
        if (step) step.error = data.failed;
      }
      j.snapshot = { ...j.snapshot, rows: [...j.snapshot.rows, data] };
      break;
    case "delta":
      j.stream += data;
      j.status = "Responding…";
      break;
    case "cliResult": {
      const step = j.steps.find((s) => s.id === data.call);
      if (step) step.error = data.failed;
      j.snapshot = { ...j.snapshot, rows: [...j.snapshot.rows, data] };
      break;
    }
    // CLI turns stream text and tools in one run: park the text said so far above the tool, as in a chat.
    case "tool":
      if (data.cli || j.stream.trim()) {
        j.snapshot = {
          ...j.snapshot,
          rows: [
            ...j.snapshot.rows,
            {
              role: "assistant",
              id: "live:" + data.id,
              body: j.stream.trim(),
              live: true,
              calls: data.cli ? [data] : [],
            },
          ],
        };
        j.stream = "";
      }
      j.steps.push(data);
      j.tools = [...j.tools, data.id];
      j.status = "Running " + data.name + "…";
      break;
    case "toolEnd": {
      const step = j.steps.find((s) => s.id === data);
      if (step) step.done = true;
      j.tools = j.tools.filter((id) => id !== data);
      j.status = j.tools.length ? "Running tools…" : "Thinking…";
      break;
    }
    case "teamReports":
      j.snapshot = { ...j.snapshot, teamReports: data };
      break;
    case "teamLive":
      j.liveAgents = Array.isArray(data) ? data : [];
      break;
    case "teamIntervention":
      if (data)
        j.snapshot = {
          ...j.snapshot,
          teamInterventions: [
            ...(j.snapshot?.teamInterventions || []).filter(
              (x) => x.id !== data.id,
            ),
            data,
          ].slice(-80),
        };
      break;
    case "crewSwapped":
      j.snapshot = {
        ...j.snapshot,
        teamSwaps: [
          ...(j.snapshot?.teamSwaps || []),
          ...(data?.swapped || []),
        ].slice(-60),
      };
      break;
    case "sessionTitle":
      if (data?.id && data?.title && j.session === data.id) {
        j.snapshot = { ...j.snapshot, title: data.title };
      }
      break;
    case "review":
      j.reviews = { ...j.reviews, [data.name]: data.status };
      if (data?.status === "running") {
        j.liveAgents = [
          ...(j.liveAgents || []).filter((a) => a.name !== data.name),
          { ...data, startedAt: data.startedAt || Date.now() },
        ];
      } else if (data?.name) {
        j.liveAgents = (j.liveAgents || []).filter((a) => a.name !== data.name);
      }
      break;
    case "status":
      j.status = data;
      break;
    default:
      return false;
  }
  return true;
}
