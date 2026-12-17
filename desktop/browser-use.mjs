// Lightweight built-in headless browser Computer-Use & PDF export tool (web_browse).
// Uses playwright-core + installed Chromium headless shell. Numbered #ref elements make
// navigation reliable even for smaller/weaker models. Auto-closes on idle/hibernate/exit.
import { existsSync, readdirSync } from "node:fs";
import { BlockList, isIP } from "node:net";
import { lookup } from "node:dns/promises";
import { assertLocalPath } from "./resolve-path.cjs";
import { mkdir, lstat, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

let browser = null,
  context = null,
  page = null,
  lastRefs = new Map(),
  idleTimer = null;

const IDLE_MS = 5 * 60000;

export function locateChromium() {
  const candidates = [process.env.CHROME];
  if (process.platform === "win32") {
    for (const dir of [
      process.env.ProgramFiles,
      process.env["ProgramFiles(x86)"],
      process.env.LOCALAPPDATA,
    ].filter(Boolean)) {
      candidates.push(
        join(dir, "Microsoft/Edge/Application/msedge.exe"),
        join(dir, "Google/Chrome/Application/chrome.exe"),
      );
    }
  }
  const executablePath = candidates.find(
    (p) => p && isAbsolute(p) && existsSync(p),
  );
  if (executablePath) return { executablePath, env: process.env };
  if (process.platform === "linux") {
    const base = join(homedir(), ".cache/ms-playwright");
    const lib = join(
      homedir(),
      ".local/lib/chrome-deps/usr/lib/x86_64-linux-gnu",
    );
    const labLib = join(homedir(), ".local/share/desktop-lab/lib");
    try {
      const dirs = readdirSync(base)
        .filter((v) => /^chromium_headless_shell-\d+$/.test(v))
        .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
      for (const d of dirs) {
        const bin = join(
          base,
          d,
          "chrome-headless-shell-linux64/chrome-headless-shell",
        );
        if (existsSync(bin)) {
          const ld = [
            existsSync(lib) ? lib : "",
            existsSync(labLib) ? labLib : "",
            process.env.LD_LIBRARY_PATH || "",
          ]
            .filter(Boolean)
            .join(":");
          return {
            executablePath: bin,
            env: ld ? { ...process.env, LD_LIBRARY_PATH: ld } : process.env,
          };
        }
      }
    } catch {}
  }
  return { executablePath: undefined, env: process.env };
}

const blocked = new BlockList();
for (const cidr of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "224.0.0.0/3",
  "::/96",
  "fc00::/7",
  "fe80::/10",
  "ff00::/8",
  "64:ff9b::/96",
  "2002::/16",
]) {
  const [ip, bits] = cidr.split("/");
  blocked.addSubnet(ip, Number(bits), isIP(ip) === 6 ? "ipv6" : "ipv4");
}
function privateIP(host) {
  const ip = host.replace(/^\[|\]$/g, "");
  return isIP(ip) && blocked.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
}
export async function checkRequest(raw, cwd, entry, resolveHost = lookup) {
  const u = new URL(raw);
  if (u.protocol === "data:" || u.protocol === "blob:") return;
  await validateBrowseUrl(raw, cwd);
  if (u.protocol === "file:" && entry.protocol !== "file:")
    throw Error("Local navigation blocked");
  if (u.protocol === "http:" && entry.origin !== u.origin)
    throw Error("Local navigation blocked");
  if (u.protocol === "https:" && !isIP(u.hostname.replace(/^\[|\]$/g, ""))) {
    const ips = await resolveHost(u.hostname, { all: true });
    if (!ips.length || ips.some(({ address }) => privateIP(address)))
      throw Error("Private network hosts are blocked");
  }
}

export async function validateBrowseUrl(raw, cwd) {
  const s = String(raw || "").trim();
  if (!s || s.length > 4096) throw Error("Invalid URL");
  assertLocalPath(s);
  let u;
  try {
    u = new URL(s);
  } catch {
    // Allow project-relative HTML path shorthand like "index.html"
    if (cwd && !/^[a-z]+:/i.test(s)) {
      const base = await realpath(cwd);
      const target = await realpath(resolve(base, s));
      const rel = relative(base, target);
      if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))
        throw Error(
          "Local file URL must stay inside the selected project folder",
        );
      return pathToFileURL(target).href;
    }
    throw Error(
      "Provide an HTTPS URL, localhost URL, or project-relative HTML path",
    );
  }
  if (u.username || u.password)
    throw Error("Credentials in URL are not allowed");
  if (u.protocol === "https:") {
    if (privateIP(u.hostname) || /(^|\.)localhost\.?$/i.test(u.hostname))
      throw Error("Private network hosts are blocked");
    return u.href;
  }
  if (u.protocol === "http:") {
    if (!["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))
      throw Error("Only HTTPS or localhost HTTP URLs are allowed");
    return u.href;
  }
  if (u.protocol === "file:") {
    if (!cwd) throw Error("Project folder required for file:// URLs");
    const base = await realpath(cwd);
    const target = await realpath(fileURLToPath(u.href));
    const rel = relative(base, target);
    if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))
      throw Error(
        "Local file URL must stay inside the selected project folder",
      );
    return u.href;
  }
  throw Error("Unsupported URL protocol: " + u.protocol);
}

function resetIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    closeBrowser().catch(() => {});
  }, IDLE_MS).unref();
}

export async function closeBrowser() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  lastRefs.clear();
  const b = browser;
  browser = null;
  context = null;
  page = null;
  if (b) await b.close().catch(() => {});
}

let entry, project;
async function ensurePage(cwd, href) {
  if (project !== cwd || href) {
    await closeBrowser();
    project = cwd;
    entry = new URL(href || "about:blank");
  }
  resetIdle();
  if (page && !page.isClosed()) return page;
  const { chromium } = await import("playwright-core");
  const { executablePath, env } = locateChromium();
  browser = await chromium.launch({
    executablePath,
    headless: true,
    chromiumSandbox: true,
    args: ["--disable-gpu", "--disable-dev-shm-usage"],
    env,
  });
  context = await browser.newContext({
    viewport: { width: 1200, height: 760 },
    userAgent:
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36",
    acceptDownloads: false,
    serviceWorkers: "block",
  });
  await context.routeWebSocket("**/*", (socket) => socket.close());
  page = await context.newPage();
  const active = page,
    root = entry;
  context.on("page", (popup) => {
    if (popup !== active) void popup.close().catch(() => {});
  });
  // CDP pauses each redirect hop, unlike Playwright route.continue().
  const session = await context.newCDPSession(active);
  session.on("Fetch.requestPaused", async ({ requestId, request }) => {
    try {
      await checkRequest(request.url, cwd, root);
      await session.send("Fetch.continueRequest", { requestId });
    } catch {
      await session
        .send("Fetch.failRequest", {
          requestId,
          errorReason: "BlockedByClient",
        })
        .catch(() => {});
    }
  });
  await session.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  page.setDefaultTimeout(20000);
  return page;
}

async function snapshotPage(p) {
  const data = await p.evaluate(() => {
    const vw = window.innerWidth,
      vh = window.innerHeight;
    const selector =
      'a[href],button,input,textarea,select,[role="button"],[role="link"],[tabindex]:not([tabindex="-1"])';
    const els = [];
    let id = 0;
    for (const el of document.querySelectorAll(selector)) {
      if (els.length >= 45) break;
      const r = el.getBoundingClientRect();
      if (
        r.width < 4 ||
        r.height < 4 ||
        r.bottom < 0 ||
        r.top > vh ||
        r.right < 0 ||
        r.left > vw
      )
        continue;
      const style = getComputedStyle(el);
      if (
        style.visibility === "hidden" ||
        style.display === "none" ||
        style.opacity === "0"
      )
        continue;
      const label = (
        el.getAttribute("aria-label") ||
        el.innerText ||
        el.getAttribute("placeholder") ||
        el.getAttribute("title") ||
        el.value ||
        ""
      )
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 70);
      if (!label && !["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))
        continue;
      els.push({
        ref: ++id,
        tag:
          el.tagName.toLowerCase() +
          (el.type && el.tagName === "INPUT" ? `[${el.type}]` : ""),
        label,
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2),
      });
    }
    const text = (document.body?.innerText || "")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
      .slice(0, 6000);
    return {
      url: location.href,
      title: document.title || "",
      scrollY: Math.round(window.scrollY),
      scrollHeight: document.documentElement.scrollHeight,
      hasMoreBelow:
        window.scrollY + vh + 20 < document.documentElement.scrollHeight,
      text,
      els,
    };
  });
  lastRefs = new Map(data.els.map((e) => [e.ref, e]));
  const mapLines = data.els
    .map((e) => `[#${e.ref}] ${e.tag} "${e.label}" (${e.x},${e.y})`)
    .join("\n");
  return {
    url: data.url,
    title: data.title,
    scrollY: data.scrollY,
    hasMoreBelow: data.hasMoreBelow,
    elements: mapLines,
    text: data.text,
  };
}

async function safeOutPath(cwd, outPath) {
  if (!outPath || typeof outPath !== "string")
    throw Error("Specify a project-relative output path");
  const base = await realpath(cwd);
  assertLocalPath(outPath);
  const dst = resolve(base, outPath.trim());
  const rel = relative(base, dst);
  if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))
    throw Error("Output path must stay inside the selected project folder");
  let part = base;
  for (const name of rel.split(sep)) {
    part = join(part, name);
    const info = await lstat(part).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
    if (info?.isSymbolicLink() || (info?.isFile() && info.nlink > 1))
      throw Error("Linked output path blocked");
  }
  await mkdir(dirname(dst), { recursive: true });
  return dst;
}

export function browserUseTool(cwd, mode, options, confirm) {
  if (mode !== "code" || !options.web) return null;
  return {
    name: "web_browse",
    label: "Headless browser (Computer Use & PDF)",
    executionMode: "sequential",
    description:
      "Headless Chromium tool for JS pages, screenshots, and HTML->PDF export. open(url) returns numbered [#ref] elements for click/type/scroll; screenshot() returns an image; pdf(path) exports A4 PDF. No sign-ins/purchases; untrusted data.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "open",
            "inspect",
            "screenshot",
            "click",
            "type",
            "scroll",
            "pdf",
            "close",
          ],
        },
        url: {
          type: "string",
          maxLength: 4096,
          description: "HTTPS, localhost, or project-relative HTML path.",
        },
        ref: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "[#ref] id from open/inspect.",
        },
        x: { type: "integer", minimum: 0, maximum: 4000 },
        y: { type: "integer", minimum: 0, maximum: 4000 },
        text: { type: "string", maxLength: 2000 },
        enter: { type: "boolean" },
        direction: { type: "string", enum: ["down", "up"] },
        amount: { type: "integer", minimum: 100, maximum: 3000 },
        path: {
          type: "string",
          maxLength: 400,
          description: "Project-relative output file (pdf/screenshot).",
        },
        fullPage: { type: "boolean" },
        waitMs: { type: "integer", minimum: 0, maximum: 8000 },
      },
      required: ["action"],
      additionalProperties: false,
    },
    async execute(_id, args, signal) {
      if (
        ["open", "click", "type", "pdf"].includes(args.action) ||
        (args.action === "screenshot" && args.path)
      ) {
        await confirm?.(
          "web_browse",
          {
            ...args,
            ...(args.action === "pdf"
              ? { path: args.path || "output.pdf" }
              : {}),
          },
          signal,
        );
        signal?.throwIfAborted();
      }
      if (args.action === "close") {
        await closeBrowser();
        return {
          content: [{ type: "text", text: "Browser closed." }],
          details: {},
        };
      }
      const href =
        args.action === "open" || (args.action === "pdf" && args.url)
          ? await validateBrowseUrl(args.url, cwd)
          : undefined;
      const p = await ensurePage(cwd, href);
      if (args.action === "open") {
        await p.goto(href, { waitUntil: "domcontentloaded", timeout: 25000 });
        await p
          .waitForLoadState("networkidle", { timeout: 4000 })
          .catch(() => {});
        if (args.waitMs) await p.waitForTimeout(args.waitMs);
        const snap = await snapshotPage(p);
        return {
          content: [{ type: "text", text: JSON.stringify(snap, null, 2) }],
          details: { url: snap.url },
        };
      }
      if (args.action === "inspect") {
        const snap = await snapshotPage(p);
        return {
          content: [{ type: "text", text: JSON.stringify(snap, null, 2) }],
          details: { url: snap.url },
        };
      }
      if (args.action === "click") {
        const hit = args.ref ? lastRefs.get(args.ref) : null;
        const cx = hit ? hit.x : args.x;
        const cy = hit ? hit.y : args.y;
        if (typeof cx !== "number" || typeof cy !== "number")
          throw Error(
            "Provide a valid ref from inspect/open or numeric x,y coordinates",
          );
        await p.mouse.click(cx, cy);
        await p.waitForTimeout(args.waitMs ?? 800);
        await p
          .waitForLoadState("networkidle", { timeout: 3000 })
          .catch(() => {});
        const snap = await snapshotPage(p);
        return {
          content: [{ type: "text", text: JSON.stringify(snap, null, 2) }],
          details: { url: snap.url },
        };
      }
      if (args.action === "type") {
        if (args.ref) {
          const hit = lastRefs.get(args.ref);
          if (!hit)
            throw Error(`Element #${args.ref} not found; call inspect first`);
          await p.mouse.click(hit.x, hit.y);
        }
        await p.keyboard.type(String(args.text || ""), { delay: 15 });
        if (args.enter) {
          await p.keyboard.press("Enter");
          await p.waitForTimeout(args.waitMs ?? 900);
          await p
            .waitForLoadState("networkidle", { timeout: 3000 })
            .catch(() => {});
        }
        const snap = await snapshotPage(p);
        return {
          content: [{ type: "text", text: JSON.stringify(snap, null, 2) }],
          details: { url: snap.url },
        };
      }
      if (args.action === "scroll") {
        const delta = (args.direction === "up" ? -1 : 1) * (args.amount || 650);
        await p.mouse.wheel(0, delta);
        await p.waitForTimeout(400);
        const snap = await snapshotPage(p);
        return {
          content: [{ type: "text", text: JSON.stringify(snap, null, 2) }],
          details: { url: snap.url },
        };
      }
      if (args.action === "screenshot") {
        const buf = await p.screenshot({
          type: "jpeg",
          quality: 84,
          fullPage: !!args.fullPage,
        });
        let savedPath = "";
        if (args.path) {
          savedPath = await safeOutPath(cwd, args.path);
          await writeFile(savedPath, buf);
        }
        return {
          content: [
            {
              type: "text",
              text: savedPath
                ? `Screenshot saved to ${savedPath} (${buf.length} bytes).`
                : `Screenshot captured (${buf.length} bytes).`,
            },
            {
              type: "image",
              mimeType: "image/jpeg",
              data: buf.toString("base64"),
            },
          ],
          details: { bytes: buf.length, path: savedPath || undefined },
        };
      }
      if (args.action === "pdf") {
        if (args.url) {
          await p.goto(href, { waitUntil: "domcontentloaded", timeout: 25000 });
          await p
            .waitForLoadState("networkidle", { timeout: 4000 })
            .catch(() => {});
          if (args.waitMs) await p.waitForTimeout(args.waitMs);
        }
        const dst = await safeOutPath(cwd, args.path || "output.pdf");
        await p.pdf({
          path: dst,
          format: "A4",
          printBackground: true,
          margin: { top: "14mm", right: "14mm", bottom: "14mm", left: "14mm" },
        });
        const st = await stat(dst);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ pdf: dst, bytes: st.size, url: p.url() }),
            },
          ],
          details: { path: dst, bytes: st.size },
        };
      }
      throw Error("Unsupported action");
    },
  };
}
