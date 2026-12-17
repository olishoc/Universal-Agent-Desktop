// Shared Quality Lab scoring rubric and deterministic helpers.
// Rubric (docs/QUALITY-LAB.md): 55 correctness, 20 robustness, 15 usability, 10 reproducibility.
// Any critical failure zeroes the total score; subjective criteria remain unscored until human review.
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const RUBRIC_MAX = Object.freeze({
  correctness: 55,
  robustness: 20,
  usability: 15,
  reproducibility: 10,
});

export function createScorer(unscored = []) {
  const criteria = [];
  let criticalFail = false;
  let criticalReason = "";
  return {
    check(
      category,
      id,
      maxPoints,
      passed,
      detail,
      { critical = false, ratio } = {},
    ) {
      const clamped =
        ratio !== undefined
          ? Math.max(0, Math.min(1, Number(ratio) || 0))
          : passed
            ? 1
            : 0;
      const earned = Math.round(maxPoints * clamped * 100) / 100;
      const ok = !!passed;
      criteria.push({
        category,
        id,
        maxPoints,
        earned,
        passed: ok,
        critical,
        detail: String(detail || ""),
      });
      if (critical && !ok && !criticalFail) {
        criticalFail = true;
        criticalReason = `${id}: ${detail || "critical gate failed"}`;
      }
      return ok;
    },
    finish() {
      const byCategory = {
        correctness: 0,
        robustness: 0,
        usability: 0,
        reproducibility: 0,
      };
      const maxByCategory = {
        correctness: 0,
        robustness: 0,
        usability: 0,
        reproducibility: 0,
      };
      for (const c of criteria) {
        if (!Object.hasOwn(byCategory, c.category)) continue;
        byCategory[c.category] += c.earned;
        maxByCategory[c.category] += c.maxPoints;
      }
      for (const k of Object.keys(byCategory)) {
        const cap = RUBRIC_MAX[k];
        byCategory[k] = Math.round(Math.min(cap, byCategory[k]) * 100) / 100;
      }
      const rawScore =
        Math.round(
          (byCategory.correctness +
            byCategory.robustness +
            byCategory.usability +
            byCategory.reproducibility) *
            100,
        ) / 100;
      const score = criticalFail ? 0 : rawScore;
      const pass =
        !criticalFail &&
        byCategory.correctness >= RUBRIC_MAX.correctness * 0.8 &&
        score >= 75;
      return {
        pass,
        score,
        rawScore,
        criticalFail,
        criticalReason: criticalFail ? criticalReason : null,
        breakdown: byCategory,
        maxByCategory,
        criteria,
        unscored: unscored.map((name) => ({
          criterion: name,
          unscored: true,
          note: "Requires human blind review",
        })),
      };
    },
  };
}

export async function sha256File(filePath) {
  const buf = await readFile(filePath);
  return createHash("sha256").update(buf).digest("hex");
}

export function sha256Text(text) {
  return createHash("sha256")
    .update(String(text || ""), "utf8")
    .digest("hex");
}

export function locateChromium() {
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

// Minimal deterministic PDF-1.4 writer (pure Node, searchable Helvetica text, custom page coordinates).
// Used by reference solutions and failing controls so PDF verifier tests need no external binaries.
export function buildSimplePdf(pages, { width = 595, height = 842 } = {}) {
  const escapePdf = (s) =>
    String(s)
      .replace(/\\/g, "\\\\")
      .replace(/\(/g, "\\(")
      .replace(/\)/g, "\\)");
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };
  const fontId = addObj(
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  );
  const pageIds = [];
  const pagesRootId = objects.length + pages.length * 2 + 1;
  for (const page of pages) {
    const lines = Array.isArray(page) ? page : page.lines || [];
    const ops = ["BT", "/F1 11 Tf"];
    let y = height - 56;
    for (const item of lines) {
      const text = typeof item === "string" ? item : item.text;
      const x =
        typeof item === "object" && Number.isFinite(item.x) ? item.x : 48;
      const py =
        typeof item === "object" && Number.isFinite(item.y) ? item.y : y;
      const size =
        typeof item === "object" && Number.isFinite(item.size) ? item.size : 11;
      ops.push(`/F1 ${size} Tf 1 0 0 1 ${x} ${py} Tm (${escapePdf(text)}) Tj`);
      y -= Math.max(15, size + 5);
    }
    ops.push("ET");
    const stream = ops.join("\n");
    const contentId = addObj(
      `<< /Length ${Buffer.byteLength(stream, "utf8")} >>\nstream\n${stream}\nendstream`,
    );
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesRootId} 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }
  const actualPagesRoot = addObj(
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`,
  );
  if (actualPagesRoot !== pagesRootId) throw Error("PDF object index mismatch");
  const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesRootId} 0 R >>`);
  let out = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(out, "utf8"));
    out += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefPos = Buffer.byteLength(out, "utf8");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(out, "utf8");
}
