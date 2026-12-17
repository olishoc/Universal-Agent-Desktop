import { promisify } from "node:util";
import { execFile, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import {
  mkdir,
  realpath,
  readdir,
  stat,
  readFile,
  mkdtemp,
  rm,
} from "node:fs/promises";
import { join, dirname, relative, resolve, isAbsolute, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { review, locate, vendors } from "./review.mjs";
const exec = promisify(execFile);
async function rawGit(cwd, args, env = process.env) {
  return (
    await exec(
      "git",
      [
        "-c",
        "core.hooksPath=" +
          (process.platform === "win32" ? "NUL" : "/dev/null"),
        "-c",
        "core.fsmonitor=false",
        ...args,
      ],
      { cwd, env, timeout: 60000, maxBuffer: 4e6, windowsHide: true },
    )
  ).stdout;
}
async function git(cwd, args) {
  return (await rawGit(cwd, args)).trim();
}
export async function listWorktrees(cwd) {
  const data = await git(cwd, ["worktree", "list", "--porcelain", "-z"]);
  const trees = data
    .split("\0\0")
    .map((block) => {
      const parts = block.split("\0");
      return {
        path: parts.find((s) => s.startsWith("worktree "))?.slice(9),
        branch: parts
          .find((s) => s.startsWith("branch refs/heads/workspace/"))
          ?.slice(18),
      };
    })
    .filter((t) => t.path && t.branch)
    .slice(0, 20);
  return Promise.all(
    trees.map(async (t) => {
      t.path = await realpath(t.path).catch(() => t.path);
      const files = await git(t.path, ["status", "--porcelain", "-uno"]).catch(
        () => null,
      );
      const status =
        files === null
          ? null
          : await git(t.path, [
              "status",
              "--porcelain",
              "--untracked-files=normal",
            ]).catch(() => null);
      return {
        ...t,
        files:
          status === null ? "?" : status.split("\n").filter(Boolean).length,
      };
    }),
  );
}
const LIMITED =
  /usage limit|rate.?limit|quota|subscription sharing|resource.?exhausted|too many requests|\b429\b|limit (?:reached|exceeded)|out of (?:credits|budget)/i;
const SKIP = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  ".desktop-worktrees",
  ".cache",
  "dist",
  "build",
]);
// Files under dir modified after since, for folders without Git. Bounded walk.
async function touched(dir, since, limit = 200) {
  const out = [];
  let seen = 0;
  const queue = [dir];
  while (queue.length && seen < 20000 && out.length < limit) {
    const d = queue.shift();
    let entries = [];
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      seen++;
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (!SKIP.has(e.name)) queue.push(p);
      } else if (e.isFile()) {
        try {
          if ((await stat(p)).mtimeMs >= since) out.push(relative(dir, p));
        } catch {}
      }
    }
  }
  return out;
}
async function gitRoot(cwd) {
  try {
    return await realpath(await git(cwd, ["rev-parse", "--show-toplevel"]));
  } catch {
    return null;
  }
}
async function collectDiff(dir, maxDiff = 6000) {
  const statOut = await git(dir, ["diff", "--stat", "HEAD"]).catch(() => "");
  let diffOut = await git(dir, [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "HEAD",
  ]).catch(() => "");
  const untracked = (
    await rawGit(dir, ["ls-files", "--others", "--exclude-standard", "-z"])
  )
    .split("\0")
    .filter(Boolean);
  for (const file of untracked.slice(0, 4)) {
    if (diffOut.length >= maxDiff) break;
    try {
      const buf = await readFile(join(dir, file));
      if (buf.includes(0)) continue;
      const text = buf.toString("utf8", 0, Math.min(buf.length, 1500));
      diffOut +=
        (diffOut ? "\n" : "") +
        `+++ new file: ${file} (${buf.length} bytes)\n${text}`;
    } catch {}
  }
  return {
    stat: statOut.slice(0, 1200),
    diff: diffOut.slice(0, maxDiff),
    truncated: diffOut.length > maxDiff,
  };
}
async function pruneWorktree(root, wtPath, branch) {
  await git(root, ["worktree", "remove", "--force", wtPath]);
  if (branch && branch.startsWith("workspace/"))
    await git(root, ["branch", "-D", branch]).catch(() => {});
}
function gitInput(cwd, args, input) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(
      "git",
      [
        "-c",
        "core.hooksPath=" +
          (process.platform === "win32" ? "NUL" : "/dev/null"),
        "-c",
        "core.fsmonitor=false",
        ...args,
      ],
      { cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );
    let out = "",
      err = "";
    child.stdout.setEncoding("utf8").on("data", (s) => {
      out += s;
    });
    child.stderr.setEncoding("utf8").on("data", (s) => {
      err = (err + s).slice(-2000);
    });
    child.on("error", reject);
    child.once("close", (code) =>
      code === 0
        ? resolvePromise(out)
        : reject(Error(err.trim() || `git ${args[0]} failed (${code})`)),
    );
    child.stdin.on("error", reject);
    child.stdin.end(input);
  });
}
async function resolveWorkspaceTree(cwd, target) {
  if (typeof target !== "string" || !target.trim())
    throw Error("Specify a workspace worktree path or branch");
  const root = await gitRoot(cwd);
  if (!root) throw Error("Not a Git repository");
  const trees = await listWorktrees(root);
  const raw = target.trim();
  const want = isAbsolute(raw) ? await realpath(raw).catch(() => raw) : raw;
  const hit = trees.find(
    (t) =>
      (isAbsolute(want) && relative(t.path, want) === "") ||
      t.branch === want ||
      t.branch === `workspace/${want}`,
  );
  if (!hit) throw Error("Workspace worktree not found: " + want);
  return { root, tree: hit };
}
export async function inspectWorktree(cwd, target, maxDiff = 16000) {
  const { tree } = await resolveWorkspaceTree(cwd, target);
  const files = await git(tree.path, [
    "status",
    "--short",
    "--untracked-files=all",
  ]).catch(() => "");
  const info = await collectDiff(tree.path, maxDiff);
  return {
    branch: tree.branch,
    path: tree.path,
    files: files.slice(0, 5000),
    ...info,
  };
}
export async function removeWorktree(cwd, target) {
  const { root, tree } = await resolveWorkspaceTree(cwd, target);
  await pruneWorktree(root, tree.path, tree.branch);
  return { branch: tree.branch, path: tree.path, removed: true };
}
export async function applyWorktree(cwd, target, { remove = true } = {}) {
  const { root, tree } = await resolveWorkspaceTree(cwd, target);
  // Capture committed and working changes in one Git patch, without touching the worker index.
  const head = await git(tree.path, ["rev-parse", "HEAD"]);
  const base = await git(root, ["merge-base", "HEAD", head]);
  const untracked = (
    await rawGit(tree.path, [
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
    ])
  )
    .split("\0")
    .filter(Boolean);
  const dir = await mkdtemp(join(tmpdir(), "uad-index-"));
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
  try {
    async function snapshot() {
      await rawGit(tree.path, ["read-tree", head], env);
      await rawGit(tree.path, ["add", "-A", "--", "."], env);
      return (await rawGit(tree.path, ["write-tree"], env)).trim();
    }
    const hash = await snapshot();
    const patch = await rawGit(tree.path, [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--binary",
      base,
      hash,
    ]);
    if (!patch)
      return {
        branch: tree.branch,
        applied: false,
        removed: false,
        note: "No changes; worker retained",
      };
    const args = ["apply", "--whitespace=nowarn"];
    await gitInput(root, [...args, "--check"], patch);
    await gitInput(root, args, patch);
    // Preserve the branch as recovery for worker commits. Never prune on a read or cleanup failure.
    let removed = false,
      note;
    if (remove)
      try {
        if (
          (await git(tree.path, ["rev-parse", "HEAD"])) !== head ||
          (await snapshot()) !== hash ||
          (await rawGit(tree.path, [
            "ls-files",
            "--others",
            "--ignored",
            "--exclude-standard",
            "-z",
          ]))
        )
          note = "Worker changed or contains ignored files; retained";
        else {
          await pruneWorktree(
            root,
            tree.path,
            base === head ? tree.branch : null,
          );
          removed = true;
        }
      } catch (e) {
        note = "Applied; cleanup incomplete: " + e.message;
      }
    return {
      branch: tree.branch,
      applied: true,
      removed,
      tracked: !!patch,
      untracked,
      note,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export async function removeAllWorktrees(cwd) {
  const root = await gitRoot(cwd);
  if (!root) throw Error("Not a Git repository");
  const trees = await listWorktrees(root);
  const removed = [];
  for (const t of trees) {
    await pruneWorktree(root, t.path, t.branch);
    removed.push(t.branch);
  }
  return { removed, count: removed.length };
}
export async function applyAllWorktrees(cwd, { remove = true } = {}) {
  const root = await gitRoot(cwd);
  if (!root) throw Error("Not a Git repository");
  const trees = await listWorktrees(root);
  const applied = [],
    skipped = [],
    failed = [];
  for (const t of trees) {
    try {
      const r = await applyWorktree(root, t.path, { remove });
      if (r.applied) applied.push(t.branch);
      else skipped.push(t.branch);
    } catch (e) {
      failed.push({ branch: t.branch, error: e.message });
    }
  }
  return { applied, skipped, failed };
}
export function worktreeTool(cwd, confirm) {
  return {
    name: "manage_worktree",
    label: "Manage worktree",
    executionMode: "sequential",
    description:
      "Inspect, apply into the main checkout, or discard/release worker worktrees (workspace/*) created by implement_parallel. Use apply_all or discard_all for batch cleanup. Apply validates cleanly with git apply --check before modifying files, then removes the worktree unless keep=true.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["diff", "apply", "discard", "apply_all", "discard_all"],
        },
        worktree: {
          type: "string",
          minLength: 1,
          maxLength: 500,
          description:
            "Worktree path or workspace/* branch name (required for diff, apply, discard).",
        },
        keep: {
          type: "boolean",
          description:
            "For apply/apply_all: keep worktrees after applying (default false: auto-release).",
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
    async execute(_id, { action, worktree, keep = false }, signal) {
      if (action === "diff") {
        const out = await inspectWorktree(cwd, worktree);
        return {
          content: [{ type: "text", text: JSON.stringify(out) }],
          details: out,
        };
      }
      await confirm("manage_worktree", { action, worktree, keep }, signal);
      const out =
        action === "apply"
          ? await applyWorktree(cwd, worktree, { remove: !keep })
          : action === "discard"
            ? await removeWorktree(cwd, worktree)
            : action === "apply_all"
              ? await applyAllWorktrees(cwd, { remove: !keep })
              : await removeAllWorktrees(cwd);
      return {
        content: [{ type: "text", text: JSON.stringify(out) }],
        details: out,
      };
    },
  };
}
export function implementationTool(
  enabled,
  cwd,
  confirm,
  status,
  lean = false,
  localRunner = null,
) {
  const allowed = vendors.filter((n) => enabled.includes(n) && locate(n));
  if (enabled.includes("local") && localRunner) allowed.push("local");
  if (!allowed.length) return;
  return {
    name: "implement_parallel",
    label: "Parallel implementation",
    executionMode: "sequential",
    description:
      'Delegate up to 4 independent implementation tasks to enabled CLI or local parallel GPU workers simultaneously. You can assign multiple tasks to "local" at once (runs concurrently on multi-slot GPU) or mix local with claude/agy. Each worker gets its own Git worktree and branch from committed HEAD (empty worktrees are auto-pruned) and returns changed files + compact diff. In a folder without Git, give each task its own existing subfolder ("folder"). Workers do not see this chat: make each task self-contained.',
    parameters: {
      type: "object",
      properties: {
        shared: {
          type: "string",
          maxLength: 1800,
          description:
            "Optional common constraints and checks sent once to each assigned worker. No secrets.",
        },
        tasks: {
          type: "array",
          minItems: 1,
          maxItems: 4,
          items: {
            type: "object",
            properties: {
              agent: { type: "string", enum: allowed },
              task: { type: "string", minLength: 1, maxLength: 8000 },
              folder: {
                type: "string",
                maxLength: 300,
                description:
                  "Project-relative subfolder the worker owns. Required when the project has no Git.",
              },
              tier: {
                type: "string",
                enum: ["fast", "balanced", "deep"],
                description:
                  "Optional speed/cost tier (default fast in economy).",
              },
            },
            required: ["agent", "task"],
            additionalProperties: false,
          },
        },
        minutes: {
          type: "integer",
          minimum: 2,
          maximum: 60,
          description:
            "Time limit per worker (default 10 in economy, 20 otherwise).",
        },
      },
      required: ["tasks"],
      additionalProperties: false,
    },
    async execute(id, { tasks, minutes, shared = "" }, signal) {
      if (typeof shared !== "string" || shared.length > 1800)
        throw Error("Invalid shared brief");
      if (
        !Array.isArray(tasks) ||
        !tasks.length ||
        tasks.length > 4 ||
        tasks.some(
          (t) =>
            !allowed.includes(t.agent) ||
            typeof t.task !== "string" ||
            !t.task.trim() ||
            t.task.length > 8000,
        )
      )
        throw Error("Invalid assignments");
      const seen = new Set();
      tasks = tasks.filter((t) => {
        const key = JSON.stringify([
          t.agent,
          t.task.trim(),
          t.folder?.trim() || "",
        ]);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      if (shared.trim())
        tasks = tasks.map((t) => ({
          ...t,
          task: t.task + "\nShared constraints: " + shared.trim(),
        }));
      const counts = tasks.reduce(
        (m, t) => ((m[t.agent] = (m[t.agent] || 0) + 1), m),
        {},
      );
      const ordinal = {};
      const labelFor = (a) =>
        counts[a] > 1 ? `${a} #${(ordinal[a] = (ordinal[a] || 0) + 1)}` : a;
      const limit =
        Math.min(60, Math.max(2, Number(minutes) || (lean ? 10 : 20))) * 60000;
      const root = await gitRoot(cwd);
      let jobs = [],
        base = null,
        note = "";
      if (root) {
        base = await git(root, ["rev-parse", "--verify", "HEAD"]).catch(() => {
          throw Error(
            "This Git repository has no commit yet. Commit once so workers can branch from it.",
          );
        });
        const dirty = (
          await git(root, [
            "status",
            "--porcelain",
            "--untracked-files=no",
          ]).catch(() => "")
        )
          .split("\n")
          .filter(Boolean).length;
        if (dirty)
          note = `${dirty} uncommitted change(s) in the main checkout are not in the worktrees; commit first if workers need them.`;
        await confirm("implement_parallel", { tasks, base, root }, signal);
        // Sibling directory keeps worktrees on the original volume, including mounted Windows drives.
        const area = join(dirname(root), ".desktop-worktrees");
        await mkdir(area, { recursive: true, mode: 0o700 });
        for (const t of tasks) {
          signal?.throwIfAborted();
          const label = labelFor(t.agent),
            slug = t.agent + "-" + randomUUID().slice(0, 10),
            branch = "workspace/" + slug,
            path = join(area, slug);
          await git(root, ["worktree", "add", "-b", branch, path, base]);
          jobs.push({ ...t, label, branch, path });
          status({ id, name: label, status: "prepared", branch, path });
        }
      } else {
        // No Git: workers share the folder, each confined by instruction to a distinct existing subfolder.
        const top = await realpath(cwd);
        const dirs = await Promise.all(
          tasks.map(async (t) => {
            if (!t.folder?.trim())
              throw Error(
                'This project has no Git. Give every task its own existing subfolder ("folder"), or run git init and commit first.',
              );
            const p = await realpath(resolve(top, t.folder.trim())).catch(
              () => {
                throw Error("Subfolder not found: " + t.folder);
              },
            );
            const rel = relative(top, p);
            if (!rel || rel.startsWith("..") || isAbsolute(rel))
              throw Error(
                "Each folder must be a subfolder inside the project: " +
                  t.folder,
              );
            if (!(await stat(p)).isDirectory())
              throw Error("Not a folder: " + t.folder);
            return p;
          }),
        );
        for (let i = 0; i < dirs.length; i++)
          for (let j = 0; j < dirs.length; j++)
            if (
              i !== j &&
              (dirs[i] === dirs[j] || dirs[i].startsWith(dirs[j] + sep))
            )
              throw Error(
                "Task folders overlap: " +
                  tasks[i].folder +
                  " and " +
                  tasks[j].folder,
              );
        await confirm(
          "implement_parallel",
          { tasks, root: top, inPlace: true },
          signal,
        );
        jobs = tasks.map((t, i) => ({
          ...t,
          label: labelFor(t.agent),
          path: dirs[i],
          branch: null,
        }));
        for (const j of jobs)
          status({ id, name: j.label, status: "prepared", path: j.path });
      }
      const started = Date.now();
      const reports = await Promise.all(
        jobs.map(async (j) => {
          const meta = { id, name: j.label, path: j.path, branch: j.branch };
          status({ ...meta, status: "running" });
          const scope = j.branch
            ? ""
            : "You own only this folder: " +
              j.path +
              ". Do not create or change files outside it.\n\n";
          let report,
            failed = false;
          try {
            report =
              j.agent === "local"
                ? await localRunner(
                    scope + j.task,
                    j.path,
                    signal,
                    limit,
                    true,
                    lean,
                    j.tier,
                  )
                : await review(
                    j.agent,
                    scope + j.task,
                    j.path,
                    signal,
                    limit,
                    true,
                    lean,
                    j.tier,
                  );
          } catch (e) {
            failed = true;
            report = e.message;
          }
          const files = j.branch
            ? await git(j.path, [
                "status",
                "--short",
                "--untracked-files=all",
              ]).catch((e) => "Status unavailable: " + e.message)
            : (await touched(j.path, started - 2000)).join("\n");
          const hasFiles = !!(
            files && !files.startsWith("Status unavailable:")
          );
          const state = failed
            ? LIMITED.test(report)
              ? "limited"
              : hasFiles
                ? "partial"
                : "failed"
            : hasFiles
              ? "changed"
              : "no changes";
          status({ ...meta, status: state });
          let diffInfo = {};
          if (j.branch && hasFiles) {
            diffInfo = await collectDiff(j.path, lean ? 3500 : 8000);
          } else if (j.branch && !hasFiles && root) {
            await pruneWorktree(root, j.path, j.branch);
            diffInfo = { cleaned: true };
          }
          return {
            ...meta,
            status: state,
            files: files.slice(0, lean ? 40 : 200),
            ...(files.length > (lean ? 40 : 200)
              ? { moreFiles: files.length - (lean ? 40 : 200) }
              : {}),
            ...(diffInfo.stat ? { stat: diffInfo.stat } : {}),
            ...(diffInfo.diff
              ? {
                  diff: diffInfo.diff,
                  truncated: diffInfo.truncated || undefined,
                }
              : {}),
            ...(diffInfo.cleaned ? { cleaned: true } : {}),
            report: report.slice(0, lean ? 2500 : 14000),
          };
        }),
      );
      const visible = lean ? reports.map(({ id, ...r }) => r) : reports;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                base,
                merged: false,
                inPlace: !root,
                note: note || undefined,
                reports: visible,
              },
              null,
              lean ? 0 : 2,
            ),
          },
        ],
        details: { reports },
      };
    },
  };
}
