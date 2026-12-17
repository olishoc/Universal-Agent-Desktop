import { watch } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";

const active = new Map();
export function watchReady({ id, cwd, marker, until, cancel }) {
  if (!/^[a-z0-9-]{1,90}$/i.test(id)) return false;
  active.get(id)?.(false);
  if (
    cancel ||
    !/^\.uad-ready-[a-z0-9_-]{6,64}$/.test(marker) ||
    !cwd ||
    !Number.isFinite(until) ||
    until <= Date.now() ||
    active.size >= 20
  )
    return false;
  return new Promise((resolve) => {
    let watcher, timer;
    function finish(found) {
      if (active.get(id) !== finish) return;
      active.delete(id);
      clearTimeout(timer);
      watcher?.close();
      resolve(found);
    }
    async function check() {
      const file = await lstat(join(cwd, marker)).catch(() => null);
      if (file?.isFile()) finish(true);
    }
    active.set(id, finish);
    try {
      watcher = watch(cwd, { persistent: false }, (_, name) => {
        if (!name || name === marker) check();
      });
      watcher.on("error", () => finish(false));
      timer = setTimeout(
        () => finish(false),
        Math.min(43200000, Math.max(1, until - Date.now())),
      );
      check(); // also catch completion before the watch was armed
    } catch {
      finish(false);
    }
  });
}
