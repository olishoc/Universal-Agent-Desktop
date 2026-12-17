// Static Model2Vec vectors: offline WordPiece tokenization + normalized mean pooling.
import {
  readFileSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
let weights, vocab;
function load() {
  if (weights) return;
  const bin = readFileSync(
    new URL("../assets/model.safetensors", import.meta.url),
  );
  const offset = 8 + Number(bin.readBigUInt64LE());
  const meta = JSON.parse(bin.toString("utf8", 8, offset));
  const tokens = JSON.parse(
    readFileSync(new URL("../assets/tokenizer.json", import.meta.url), "utf8"),
  ).model.vocab;
  if (
    meta.embeddings.dtype !== "F32" ||
    meta.embeddings.shape.join() !== "29528,256" ||
    bin.length - offset !== 29528 * 256 * 4
  )
    throw Error("Invalid embedding model");
  vocab = new Map(Object.entries(tokens));
  weights = new Float32Array(bin.buffer, bin.byteOffset + offset, 29528 * 256);
}
export function embed(text) {
  load();
  const vec = new Float32Array(256);
  const words =
    text
      .slice(0, 6000)
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu) || [];
  for (const word of words.slice(0, 512)) {
    if (word.length > 80) continue;
    let start = 0;
    while (start < word.length) {
      let end = word.length,
        id;
      while (end > start) {
        id = vocab.get((start ? "##" : "") + word.slice(start, end));
        if (id !== undefined) break;
        end--;
      }
      if (id === undefined) break;
      for (let i = 0; i < 256; i++) vec[i] += weights[id * 256 + i];
      start = end;
    }
  }
  const norm = Math.hypot(...vec) || 1;
  return vec.map((x) => x / norm);
}
export const similarity = (a, b) => a.reduce((v, x, i) => v + x * b[i], 0);
// Do not ingest attachments, tool logs, or obvious credentials into cross-session memory.
function excerpt(raw, limit) {
  const clean = raw
    .split(/--- Attached file:|--- Sunflower|```/)[0]
    .replace(/\s+/g, " ")
    .trim();
  if (
    /(?:authorization:|Bearer\s+\S+|\b(?:password|secret|token|api.?key|mot de passe)\s*[:=]|-----BEGIN|\b(?:sk-|ghp_|AIza|ya29\.)[\w-]{10}|https?:\/\/[^\s]+\?[^\s]*code=)/i.test(
      raw,
    )
  )
    return "";
  return clean.slice(0, limit);
}
const hash = (x) => createHash("sha256").update(x).digest("hex");
const ignored = new Set(
  "the and for this that with how what where when why from have please about then into you are les des une pour dans est avec mon sur cette que quel comment nous".split(
    " ",
  ),
);
const terms = (s) =>
  new Set(
    (
      s
        .normalize("NFKC")
        .toLowerCase()
        .match(/[\p{L}\p{N}_]+(?:[.-][\p{L}\p{N}_]+)*/gu) || []
    ).filter((w) => w.length >= 3 && !ignored.has(w)),
  );
const symbols = (s) =>
  new Set(
    (s.match(/[\p{L}_][\p{L}\p{N}_]*(?:[.-][\p{L}\p{N}_]+)*/gu) || [])
      .filter(
        (w) =>
          /[_.]|[a-z][A-Z]|\d|^[A-Z]{4,}$/.test(w) &&
          !["TODO", "NEXT", "TEST", "CODE", "WHAT", "WHEN"].includes(w),
      )
      .map((w) => w.toLowerCase()),
  );
function facts(answer) {
  const out = {};
  for (const line of answer.split(/\n|(?<=[.!?])\s+/)) {
    const m = line
      .replace(/[*#]/g, "")
      .trim()
      .match(
        /^(?:[-•]\s*)?(decision|décision|constraint|contrainte|verified|vérifié|next|todo|à faire|blocked|bloqué)\s*:\s*(.+)/i,
      );
    if (m) out[m[1].toLowerCase()] = m[2].slice(0, 180);
  }
  return out;
}
export function memoryStore(root) {
  const file = (cwd) => join(root, hash(cwd) + ".json");
  function read(cwd) {
    try {
      return JSON.parse(readFileSync(file(cwd), "utf8"));
    } catch (e) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
  }
  function store(cwd, items) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const tmp = file(cwd) + randomUUID();
    writeFileSync(tmp, JSON.stringify(items), { mode: 0o600 });
    renameSync(tmp, file(cwd));
  }
  function capture(cwd, session, question, answer) {
    if (
      /--- Sunflower|--- Connected source|--- Attached file:|\b(?:github_pat_|gh[oprsu]_|sk-)[\w-]{10}/i.test(
        answer + "\n" + question,
      )
    )
      return;
    if (
      /(?:do not|don['’]t|never) (?:memorize|remember|save|store)|ne (?:retiens|mémorise) pas/i.test(
        question,
      )
    )
      return;
    if (
      /^(?:Continue from where the conversation stopped|Supergoal round \d+\.)/i.test(
        question.trim(),
      )
    )
      return;
    if (/^\s*(?:test|hi|hello|ok|continue|go|yes|no)[.!?\s]*$/i.test(question))
      return;
    if (/SUPERGOAL\s*:\s*\**\s*WAIT\b/i.test(answer)) return;
    const q = excerpt(
        question.split(
          /\s+Supergoal protocol \(Pi Desktop runs you in rounds/,
          1,
        )[0],
        340,
      ),
      a = excerpt(answer, 850);
    if (!q || !a || a.length < 12) return;
    const body = `${q}\n${a}`,
      id = hash(body);
    const items = read(cwd);
    if (items.some((m) => m.id === id)) return;
    const vector = Buffer.from(embed(body).buffer).toString("base64");
    const fields = facts(
      answer
        .split(/```|--- Attached file:|--- Connected source|--- Sunflower/)[0]
        .slice(0, 850),
    );
    store(
      cwd,
      [{ id, session, body, fields, vector, time: Date.now() }, ...items].slice(
        0,
        320,
      ),
    );
  }
  function search(cwd, prompt, skipSession) {
    const items = read(cwd);
    if (!items.length) return [];
    const query = embed(prompt),
      needle = prompt.trim().toLowerCase(),
      words = terms(needle),
      keys = symbols(prompt);
    if (!needle) return [];
    return items
      .filter((m) => m.session !== skipSession)
      .map(({ vector, ...m }) => {
        const data = Buffer.from(vector, "base64");
        const v = new Float32Array(data.buffer, data.byteOffset, 256);
        const score = similarity(query, v),
          doc = terms(m.body),
          exact = m.body.toLowerCase().includes(needle);
        let hits = 0,
          symbol = false;
        for (const word of words)
          if (doc.has(word)) {
            hits++;
            if (keys.has(word)) symbol = true;
          }
        const overlap = hits / Math.max(1, words.size),
          rank = score + 0.24 * overlap + 0.65 * Number(symbol);
        // Long or generic answers dilute the mean-pooled vector; shared rare terms still recall them.
        const keyword = hits >= 2 && overlap >= 0.5;
        return { ...m, score, exact, symbol, keyword, rank };
      })
      .filter((m) => m.score > 0.24 || m.exact || m.symbol || m.keyword)
      .sort((a, b) => Number(b.exact) - Number(a.exact) || b.rank - a.rank);
  }
  function recall(
    cwd,
    session,
    prompt,
    budget = 1800,
    maxItems = 4,
    strict = false,
  ) {
    const question = prompt
      .split(
        /--- Attached file:|--- Sunflower|--- Connected source|\s+Supergoal protocol \(Pi Desktop runs you in rounds/,
      )[0]
      .trim();
    if (question.length < 6) return [];
    if (
      strict &&
      ((terms(question).size < 3 && !symbols(question).size) ||
        /^Inspect \.uad-job-/i.test(question))
    )
      return [];
    const found = search(cwd, question, session).filter((m) =>
      strict
        ? m.exact ||
          (m.symbol && m.score > 0.32) ||
          (m.keyword && m.score > 0.48)
        : m.score > 0.42 || m.exact || m.symbol || m.keyword,
    );
    const seen = new Set(),
      out = [],
      queryKeys = symbols(question);
    let remaining = budget;
    for (const m of found) {
      const [q, ...lines] = m.body.split("\n"),
        answer = lines.join(" ").trim();
      if (seen.has(answer) || seen.has(q)) continue;
      const fields = Object.entries(m.fields || {});
      const compact = fields.length
        ? `${q}\n${fields.map(([k, v]) => `${k}: ${v}`).join("; ")}`
        : m.body;
      const body =
        compact.length < m.body.length &&
        !m.exact &&
        (!m.symbol ||
          [...queryKeys].some((s) => compact.toLowerCase().includes(s)))
          ? compact
          : m.body;
      if (body.length > remaining) continue;
      out.push({ ...m, body });
      remaining -= body.length;
      seen.add(answer);
      seen.add(q);
      if (out.length === maxItems) break;
    }
    return out;
  }
  return {
    capture,
    recall,
    search,
    list: (cwd) => read(cwd).map(({ vector, ...m }) => m),
    forget(cwd, id) {
      if (id === "all") rmSync(file(cwd), { force: true });
      else
        store(
          cwd,
          read(cwd).filter((m) => m.id !== id),
        );
    },
  };
}
