// Pure job queue & force-send state helpers shared by ui/jobs.js and automated tests.
export const MAX_QUEUED = 8;

export function makeQueueItem(prompt, opts, display, files = []) {
  const id =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const cleanDisplay = String(display ?? prompt ?? "").trim();
  const label =
    cleanDisplay ||
    (files.length
      ? `[${files.map((f) => f.name).join(", ")}]`
      : "(attachment)");
  return {
    id,
    display: cleanDisplay,
    label,
    prompt,
    opts,
    files: Array.isArray(files) ? files : [],
  };
}

export function enqueueItem(job, prompt, opts, display, files = []) {
  if (!job) return { ok: false, reason: "no-job" };
  job.queues ||= [];
  if (job.queues.length >= MAX_QUEUED) return { ok: false, reason: "full" };
  const item = makeQueueItem(prompt, opts, display, files);
  job.queues = [...job.queues, item];
  return { ok: true, item };
}

export function removeQueuedItem(job, qid) {
  if (!job?.queues?.length) return null;
  const hit = job.queues.find((q) => q.id === qid) || null;
  if (hit) job.queues = job.queues.filter((q) => q.id !== qid);
  return hit;
}

export function setForcedItem(
  job,
  prompt,
  opts,
  display,
  files = [],
  fromQueueId = null,
) {
  if (!job) return null;
  if (fromQueueId && job.queues?.length) {
    job.queues = job.queues.filter((q) => q.id !== fromQueueId);
  }
  const item = makeQueueItem(prompt, opts, display, files);
  job.forced = item;
  job.interrupting = true;
  job.cancelled = false;
  job.status = "Interrupting to send…";
  return item;
}

export function updatePendingOpts(job, updater) {
  if (!job) return;
  if (job.forced)
    job.forced = { ...job.forced, opts: updater(job.forced.opts) };
  if (job.queues?.length)
    job.queues = job.queues.map((q) => ({ ...q, opts: updater(q.opts) }));
}

// Decide the next turn after a run finishes or errors.
// Forced messages ALWAYS run (even if the interrupted turn threw an abort error or soft error).
// Normal queued messages drain FIFO on clean turn completion.
export function takeNextTurn(job, { result, runErr }) {
  const sid = result?.id || job.session || job.opts?.id;
  if (job.forced) {
    const next = job.forced;
    job.forced = null;
    job.interrupting = false;
    job.cancelled = false;
    job.failed = false;
    return {
      kind: "forced",
      opts: {
        ...next.opts,
        id: sid,
        prompt: next.prompt,
        images: next.opts?.images || [],
        compact: false,
      },
      status: "Sending forced message…",
    };
  }
  if (runErr || job.cancelled || result?.rows?.at(-1)?.error) return null;
  if (!job.queues?.length) return null;
  const [next, ...rest] = job.queues;
  job.queues = rest;
  return {
    kind: "queued",
    opts: {
      ...next.opts,
      id: sid,
      prompt: next.prompt,
      images: next.opts?.images || [],
      compact: false,
    },
    status: rest.length
      ? `Starting queued follow-up (${rest.length} left)…`
      : "Starting queued follow-up…",
  };
}

// Collect any undrained queued/forced items so stopping or failing NEVER loses the user's messages or attachments.
export function collectUndrained(job) {
  const items = [];
  if (job?.forced) items.push(job.forced);
  if (job?.queues?.length) items.push(...job.queues);
  if (!items.length) return null;
  const text = items
    .map((q) => q.display || "")
    .filter(Boolean)
    .join("\n\n");
  const files = items.flatMap((q) => q.files || []).slice(0, 12);
  return { text, files, count: items.length };
}
