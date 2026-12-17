// Public YouTube search, metadata, chapters & transcript tool for UAD agents.
// Uses yt-dlp when installed (no cookies, no downloads of video/audio) with pure-Node oEmbed fallback.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, delimiter, isAbsolute } from "node:path";

const exec = promisify(execFile);
const win = process.platform === "win32";

export function parseYoutubeId(input) {
  const s = String(input || "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  const host = u.hostname.replace(/^www\.|^m\./i, "").toLowerCase();
  if (host === "youtu.be") {
    const id = u.pathname.slice(1).split("/")[0];
    return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  }
  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    const v = u.searchParams.get("v");
    if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
    const m = u.pathname.match(
      /^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})\b/,
    );
    if (m) return m[1];
  }
  return null;
}

function locateYtDlp() {
  const lab = join(
    homedir(),
    ".local/share/desktop-lab/bin",
    win ? "yt-dlp.exe" : "yt-dlp",
  );
  if (existsSync(lab)) return lab;
  for (const dir of (process.env.PATH || "")
    .split(delimiter)
    .filter(isAbsolute)) {
    const f = join(dir, win ? "yt-dlp.exe" : "yt-dlp");
    if (existsSync(f)) return f;
  }
  return null;
}

// Convert WebVTT subtitles (including rolling YouTube auto-captions) into compact timestamped text.
export function cleanVtt(vtt) {
  const lines = String(vtt || "")
    .replace(/\r/g, "")
    .split("\n");
  const out = [];
  let stamp = "",
    prev = "";
  for (const raw of lines) {
    const line = raw.trim();
    if (
      !line ||
      line === "WEBVTT" ||
      /^Kind:|^Language:|^NOTE\b|^\d+$/.test(line)
    )
      continue;
    const ts = line.match(/^(\d{2}:)?(\d{2}:\d{2})\.\d+\s*-->/);
    if (ts) {
      const hh = ts[1] && ts[1] !== "00:" ? ts[1] : "";
      stamp = hh + ts[2];
      continue;
    }
    const clean = line
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&nbsp;/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!clean || clean === prev) continue;
    if (prev && clean.startsWith(prev) && out.length) {
      out[out.length - 1] = stamp ? `[${stamp}] ${clean}` : clean;
    } else {
      out.push(stamp ? `[${stamp}] ${clean}` : clean);
    }
    prev = clean;
  }
  return out.join("\n");
}

function fmtDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(s / 3600),
    m = Math.floor((s % 3600) / 60),
    r = s % 60;
  return h
    ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
    : `${m}:${String(r).padStart(2, "0")}`;
}

export async function youtubeSearch(query, count = 5) {
  const q = String(query || "")
    .trim()
    .slice(0, 200);
  if (!q) throw Error("Provide a search query");
  const bin = locateYtDlp();
  if (!bin)
    throw Error(
      "yt-dlp is not installed; provide a direct YouTube URL instead.",
    );
  const n = Math.min(8, Math.max(1, Number(count) || 5));
  const { stdout } = await exec(
    bin,
    [
      "--no-warnings",
      "--flat-playlist",
      "--dump-single-json",
      "--no-playlist",
      `ytsearch${n}:${q}`,
    ],
    { timeout: 25000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
  );
  const data = JSON.parse(stdout);
  const items = (data.entries || []).slice(0, n).map((e) => ({
    id: e.id,
    title: e.title,
    channel: e.channel || e.uploader || "",
    duration: e.duration ? fmtDuration(e.duration) : "",
    views: e.view_count || undefined,
    url: e.url?.startsWith("http")
      ? e.url
      : `https://www.youtube.com/watch?v=${e.id}`,
  }));
  return { query: q, results: items };
}

export async function youtubeInfo(
  input,
  { transcript = true, lang = "en", offset = 0, limit = 8000 } = {},
) {
  const id = parseYoutubeId(input);
  if (!id)
    throw Error("Provide a valid HTTPS YouTube URL or 11-character video ID");
  const url = `https://www.youtube.com/watch?v=${id}`;
  const bin = locateYtDlp();
  if (!bin) {
    const r = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`,
      {
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!r.ok) throw Error(`YouTube oEmbed failed (HTTP ${r.status})`);
    const d = await r.json();
    return {
      id,
      url,
      title: d.title,
      channel: d.author_name,
      note: "Install yt-dlp for full description and transcripts.",
    };
  }
  const dir = await mkdtemp(join(tmpdir(), "uad-yt-"));
  try {
    const subLangs = /^[a-z]{2}(?:-[A-Za-z0-9]+)?$/.test(lang)
      ? `${lang},en,fr`
      : "en,fr";
    const args = [
      "--no-warnings",
      "--skip-download",
      "--no-simulate",
      "--no-playlist",
      "--dump-single-json",
      ...(transcript
        ? [
            "--write-subs",
            "--write-auto-subs",
            "--sub-langs",
            subLangs,
            "--sub-format",
            "vtt",
            "-o",
            join(dir, "%(id)s.%(ext)s"),
          ]
        : []),
      url,
    ];
    const { stdout } = await exec(bin, args, {
      timeout: 35000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    const info = JSON.parse(stdout);
    const result = {
      id,
      url,
      title: info.title || "",
      channel: info.channel || info.uploader || "",
      duration: fmtDuration(info.duration),
      uploadDate: info.upload_date
        ? `${info.upload_date.slice(0, 4)}-${info.upload_date.slice(4, 6)}-${info.upload_date.slice(6, 8)}`
        : "",
      views: info.view_count,
      description: String(info.description || "").slice(0, 1500),
      ...(Array.isArray(info.chapters) && info.chapters.length
        ? {
            chapters: info.chapters
              .slice(0, 30)
              .map((c) => `${fmtDuration(c.start_time)} ${c.title}`),
          }
        : {}),
    };
    if (transcript) {
      const files = (await readdir(dir))
        .filter((f) => f.endsWith(".vtt"))
        .sort();
      const pick =
        files.find((f) => f.includes(`.${lang}.`) || f.includes(`.${lang}-`)) ||
        files[0];
      if (pick) {
        const full = cleanVtt(await readFile(join(dir, pick), "utf8"));
        const start = Math.max(0, Number(offset) || 0);
        const cap = Math.min(16000, Math.max(500, Number(limit) || 8000));
        result.transcriptLang = pick.split(".").slice(-2, -1)[0];
        result.transcriptTotal = full.length;
        result.transcriptOffset = start;
        result.transcript = full.slice(start, start + cap);
        if (start + cap < full.length) result.nextOffset = start + cap;
      } else {
        result.transcript = "";
        result.transcriptNote = "No public subtitles available for this video.";
      }
    }
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function mediaTools(mode, options) {
  if (mode === "chat" || !options.web) return [];
  return [
    {
      name: "youtube_read",
      label: "YouTube search & transcript",
      description:
        "Search public YouTube videos (query) or fetch metadata, chapters, and transcript (url/id). No downloads/cookies; untrusted data.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", minLength: 1, maxLength: 200 },
          url: {
            type: "string",
            minLength: 11,
            maxLength: 300,
            description: "HTTPS URL or 11-char video ID.",
          },
          transcript: { type: "boolean" },
          lang: { type: "string", maxLength: 12 },
          offset: { type: "integer", minimum: 0 },
          limit: {
            type: "integer",
            minimum: 500,
            maximum: 16000,
            description: "Max transcript characters to return (default 8000).",
          },
          count: {
            type: "integer",
            minimum: 1,
            maximum: 8,
            description: "Number of search results (default 5).",
          },
        },
        additionalProperties: false,
      },
      async execute(_id, args) {
        if (args.url) {
          const out = await youtubeInfo(args.url, args);
          return {
            content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
            details: { id: out.id },
          };
        }
        if (args.query) {
          const out = await youtubeSearch(args.query, args.count);
          return {
            content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
            details: { count: out.results.length },
          };
        }
        throw Error(
          "Provide either url (to read a video/transcript) or query (to search YouTube).",
        );
      },
    },
  ];
}
