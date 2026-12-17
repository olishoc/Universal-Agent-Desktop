import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_QUEUED,
  enqueueItem,
  removeQueuedItem,
  setForcedItem,
  updatePendingOpts,
  takeNextTurn,
  collectUndrained,
} from "../ui/queue-core.mjs";

test("FIFO queue accepts multiple follow-ups, preserves attachments and model updates, and drains cleanly", () => {
  const job = {
    session: "sess-1",
    opts: { id: "sess-1", model: "a", ask: false },
    queues: [],
    forced: null,
  };
  const img = { type: "image", mimeType: "image/png", data: "AAAA" };

  assert.equal(
    enqueueItem(
      job,
      "full-1",
      { model: "a", ask: false, images: [img] },
      "first msg",
      [{ name: "shot.png" }],
    ).ok,
    true,
  );
  assert.equal(
    enqueueItem(
      job,
      "full-2",
      { model: "a", ask: false, images: [] },
      "second msg",
    ).ok,
    true,
  );
  assert.equal(job.queues.length, 2);

  updatePendingOpts(job, (o) => ({ ...o, model: "b", ask: true }));
  assert.equal(job.queues[0].opts.model, "b");
  assert.equal(job.queues[1].opts.ask, true);

  const t1 = takeNextTurn(job, {
    result: { id: "sess-1", rows: [{ role: "assistant", body: "ok" }] },
  });
  assert.equal(t1.kind, "queued");
  assert.equal(t1.opts.prompt, "full-1");
  assert.equal(t1.opts.images.length, 1);
  assert.equal(t1.opts.model, "b");

  const t2 = takeNextTurn(job, {
    result: { id: "sess-1", rows: [{ role: "assistant", body: "ok2" }] },
  });
  assert.equal(t2.kind, "queued");
  assert.equal(t2.opts.prompt, "full-2");
  assert.equal(job.queues.length, 0);

  // Bounded at MAX_QUEUED
  for (let i = 0; i < MAX_QUEUED; i++)
    assert.equal(enqueueItem(job, `p${i}`, {}, `m${i}`).ok, true);
  assert.equal(enqueueItem(job, "overflow", {}, "overflow").reason, "full");
});

test("force send interrupts even after an abort/error and runs immediately ahead of queued items", () => {
  const job = {
    session: "sess-9",
    opts: { id: "sess-9" },
    queues: [],
    forced: null,
    cancelled: false,
  };
  const q1 = enqueueItem(job, "later-1", { model: "m" }, "later 1").item;
  const q2 = enqueueItem(job, "later-2", { model: "m" }, "later 2").item;

  // Promote q2 to force-send now
  setForcedItem(job, q2.prompt, q2.opts, q2.display, q2.files, q2.id);
  assert.equal(job.queues.length, 1);
  assert.equal(job.queues[0].id, q1.id);
  assert.equal(job.interrupting, true);

  // Even when the interrupted turn threw an abort error, forced message STILL runs immediately
  const forcedTurn = takeNextTurn(job, {
    result: null,
    runErr: Error("Stopped"),
  });
  assert.equal(forcedTurn.kind, "forced");
  assert.equal(forcedTurn.opts.id, "sess-9");
  assert.equal(forcedTurn.opts.prompt, "later-2");
  assert.equal(job.interrupting, false);

  // After forced turn completes cleanly, remaining queued item drains next
  const next = takeNextTurn(job, {
    result: { id: "sess-9", rows: [{ role: "assistant", body: "done" }] },
  });
  assert.equal(next.kind, "queued");
  assert.equal(next.opts.prompt, "later-1");
});

test("cancelling or removing preserves original display text and files without data loss", () => {
  const job = {
    session: "s",
    opts: { id: "s" },
    queues: [],
    forced: null,
    cancelled: true,
  };
  const f1 = { name: "doc.pdf" };
  const item = enqueueItem(
    job,
    "--- Attached file: doc.pdf ---\nHUGE",
    { images: [] },
    "summarize this",
    [f1],
  ).item;
  enqueueItem(job, "follow-up 2", { images: [] }, "and check tests", []);

  // Cancelled job does not drain
  assert.equal(takeNextTurn(job, { result: { id: "s", rows: [] } }), null);

  // Undrained items collect clean display text (NOT huge expanded attachment prompt) + files
  const undrained = collectUndrained(job);
  assert.equal(undrained.count, 2);
  assert.equal(undrained.text, "summarize this\n\nand check tests");
  assert.deepEqual(undrained.files, [f1]);

  // Removing individual item returns original object
  const removed = removeQueuedItem(job, item.id);
  assert.equal(removed.display, "summarize this");
  assert.equal(job.queues.length, 1);
});
