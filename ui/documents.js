import { unzipSync } from "fflate";
const MiB = 1024 * 1024;
let pdfReady;
function pdfLibrary() {
  return (pdfReady ||= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "./pdf-reader.js";
    s.onload = () => resolve(globalThis.uadPdf);
    s.onerror = () =>
      reject(Error("PDF reader unavailable. Reinstall the complete app."));
    document.head.append(s);
  }));
}
async function pdfPages(file, progress) {
  const pdf = await pdfLibrary();
  const worker = new Worker("./pdf.worker.mjs", { type: "module" });
  const port = new pdf.PDFWorker({ port: worker });
  let task;
  try {
    task = pdf.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      worker: port,
      isEvalSupported: false,
      useWorkerFetch: false,
      disableFontFace: true,
      enableXfa: false,
    });
    const doc = await task.promise,
      pages = [];
    if (doc.numPages > 2000)
      throw Error("Split PDFs longer than 2,000 pages before attaching.");
    let count = 0;
    for (let i = 1; i <= doc.numPages; i++) {
      if (i === 1 || i % 10 === 0)
        progress(`${file.name} · page ${i}/${doc.numPages}`);
      const page = await doc.getPage(i),
        text = await page.getTextContent();
      const body = text.items
        .map((t) => (t.str || "") + (t.hasEOL ? "\n" : " "))
        .join("")
        .trim();
      page.cleanup();
      count += body.length;
      if (count > 10 * MiB)
        throw Error(
          "Extracted text exceeds 10 MiB. Split this PDF into smaller parts.",
        );
      pages.push(body);
    }
    if (!count)
      throw Error(
        "No selectable PDF text. Use OCR or attach page screenshots.",
      );
    return pages;
  } catch (e) {
    if (e.name === "PasswordException")
      throw Error("Unlock the PDF before attaching it.");
    throw e;
  } finally {
    try {
      await task?.destroy();
    } finally {
      port.destroy();
      worker.terminate();
    }
  }
}
const decodeXml = (s) =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) =>
      String.fromCodePoint(parseInt(h, 16)),
    );
const decodeBytes = (u8) => new TextDecoder().decode(u8);
const guardXml = (raw) => {
  if (/<!DOCTYPE/i.test(raw)) throw Error("Unsupported document XML.");
  return raw;
};
const stripTags = (html) =>
  decodeXml(
    html
      .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, "")
      .replace(/<(?:br|\/p|\/div|\/h[1-6]|\/li|\/tr)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

export function extractRtf(raw) {
  return String(raw || "")
    .replace(
      /\{\\\*[^{}]*\}|\{\\(?:fonttbl|colortbl|stylesheet|info|pict)[^{}]*\}/gi,
      " ",
    )
    .replace(/\\par\b|\\line\b/g, "\n")
    .replace(/\\tab\b/g, "\t")
    .replace(/\\'([0-9a-f]{2})/gi, (_, h) =>
      String.fromCharCode(parseInt(h, 16)),
    )
    .replace(/\\[a-z]+-?\d* ?/gi, "")
    .replace(/[{}]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extractOfficeText(data, kind) {
  if (kind === "docx" || kind === "odt" || kind === "ods" || kind === "odp") {
    const path = kind === "docx" ? "word/document.xml" : "content.xml";
    const xml = unzipSync(data, {
      filter: (e) => e.name === path && e.originalSize <= 16 * MiB,
    })[path];
    if (!xml)
      throw Error(
        "Missing or oversized document text. Export as PDF or UTF-8 text.",
      );
    const raw = guardXml(decodeBytes(xml));
    if (kind === "docx") {
      return [...raw.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)]
        .map((m) =>
          [...m[0].matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)]
            .map((t) => decodeXml(t[1]))
            .join(""),
        )
        .join("\n");
    }
    if (kind === "ods") {
      return [...raw.matchAll(/<table:table-row\b[\s\S]*?<\/table:table-row>/g)]
        .map((r) =>
          [...r[0].matchAll(/<table:table-cell\b[\s\S]*?<\/table:table-cell>/g)]
            .map((c) =>
              [...c[0].matchAll(/<text:p\b[^>]*>([\s\S]*?)<\/text:p>/g)]
                .map((p) => stripTags(p[1]))
                .join(" "),
            )
            .join("\t")
            .trimEnd(),
        )
        .filter(Boolean)
        .join("\n");
    }
    return [...raw.matchAll(/<text:(?:p|h)\b[^>]*>([\s\S]*?)<\/text:(?:p|h)>/g)]
      .map((m) => stripTags(m[1]))
      .filter(Boolean)
      .join("\n");
  }
  if (kind === "xlsx") {
    const zip = unzipSync(data, {
      filter: (e) =>
        (e.name === "xl/sharedStrings.xml" ||
          /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.name)) &&
        e.originalSize <= 16 * MiB,
    });
    const shared = [];
    if (zip["xl/sharedStrings.xml"]) {
      const raw = guardXml(decodeBytes(zip["xl/sharedStrings.xml"]));
      for (const si of raw.matchAll(/<si\b[\s\S]*?<\/si>/g))
        shared.push(
          [...si[0].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
            .map((t) => decodeXml(t[1]))
            .join(""),
        );
    }
    const sheets = Object.keys(zip)
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (!sheets.length) throw Error("No worksheets found in XLSX.");
    return sheets
      .map((name, idx) => {
        const raw = guardXml(decodeBytes(zip[name]));
        const rows = [...raw.matchAll(/<row\b[\s\S]*?<\/row>/g)]
          .map((r) => {
            const cells = [
              ...r[0].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g),
            ].map((c) => {
              const attrs = c[1],
                body = c[2];
              const t = /\bt="([^"]+)"/.exec(attrs)?.[1];
              if (t === "inlineStr")
                return [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
                  .map((x) => decodeXml(x[1]))
                  .join("");
              const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "";
              return t === "s" ? (shared[Number(v)] ?? "") : decodeXml(v);
            });
            return cells.join("\t").trimEnd();
          })
          .filter(Boolean);
        return `[Sheet ${idx + 1}]\n${rows.join("\n")}`;
      })
      .join("\n\n");
  }
  if (kind === "pptx") {
    const zip = unzipSync(data, {
      filter: (e) =>
        /^ppt\/slides\/slide\d+\.xml$/i.test(e.name) &&
        e.originalSize <= 8 * MiB,
    });
    const slides = Object.keys(zip).sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true }),
    );
    if (!slides.length) throw Error("No slides found in PPTX.");
    return slides
      .map((name, idx) => {
        const raw = guardXml(decodeBytes(zip[name]));
        const text = [...raw.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)]
          .map((t) => decodeXml(t[1]))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
        return `[Slide ${idx + 1}]\n${text || "[No text]"}`;
      })
      .join("\n\n");
  }
  if (kind === "epub") {
    const zip = unzipSync(data, {
      filter: (e) =>
        /\.(?:xhtml|html|htm)$/i.test(e.name) && e.originalSize <= 8 * MiB,
    });
    const chapters = Object.keys(zip)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .slice(0, 200);
    if (!chapters.length) throw Error("No readable chapters found in EPUB.");
    return chapters
      .map((name) => stripTags(decodeBytes(zip[name])))
      .filter(Boolean)
      .join("\n\n---\n\n");
  }
  throw Error("Unsupported archive format.");
}

export async function documentFile(file, progress) {
  const name = file.name,
    pdf = /\.pdf$/i.test(name) || file.type === "application/pdf";
  const kindMatch = name.match(/\.(docx|odt|xlsx|ods|pptx|odp|epub|rtf)$/i);
  const kind = kindMatch ? kindMatch[1].toLowerCase() : "";
  const max = pdf ? 50 : kind ? 20 : 10;
  if (file.size > max * MiB) throw Error(`${name}: limit is ${max} MiB`);
  if (pdf)
    return {
      name,
      pages: await pdfPages(file, progress),
      range: "",
      unit: "pages",
    };
  const data = new Uint8Array(await file.arrayBuffer());
  let body;
  if (kind === "rtf") body = extractRtf(decodeBytes(data));
  else if (kind) body = extractOfficeText(data, kind);
  else {
    const encoding =
      data[0] === 255 && data[1] === 254
        ? "utf-16le"
        : data[0] === 254 && data[1] === 255
          ? "utf-16be"
          : "utf-8";
    try {
      body = new TextDecoder(encoding, { fatal: true }).decode(data);
    } catch {
      throw Error(
        `${name}: expected PDF, DOCX, XLSX, PPTX, ODT/ODS/ODP, EPUB, RTF, UTF-8 or UTF-16 text.`,
      );
    }
    if (body.includes("\0")) throw Error(`${name}: unsupported binary file.`);
  }
  if (!body.trim()) throw Error(`${name}: no readable text.`);
  const pages = [];
  for (let i = 0; i < body.length;) {
    let end = Math.min(i + 8000, body.length);
    if (/[\uD800-\uDBFF]/.test(body[end - 1])) end--;
    pages.push(body.slice(i, end));
    i = end;
  }
  return { name, pages, range: "", unit: "parts" };
}
export function selectedText(f) {
  if (!f.pages) return f.body;
  const range = f.range.trim(),
    match = range.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
  const start = range ? Number(match?.[1]) : 1,
    end = range ? Number(match?.[2] || start) : f.pages.length;
  if (!start || start > end || end > f.pages.length)
    throw Error(`${f.name}: choose ${f.unit} 1–${f.pages.length}, e.g. 1-3.`);
  const pages = f.pages.slice(start - 1, end);
  if (f.unit === "parts") return pages.join("");
  if (!pages.some(Boolean))
    throw Error(
      "No selectable text on those pages. Attach screenshots or use OCR.",
    );
  return pages
    .map((s, i) => `[Page ${start + i}]\n${s || "[No extractable text]"}`)
    .join("\n\n");
}
export function attachmentPrompt(message, files, model) {
  // Stdin stream-json lifts the old 26 KB Windows CLI arg limit for Antigravity and Claude Code.
  const max = Math.min(
    349000,
    model?.cli
      ? 220000
      : Math.max(8000, Math.floor((model?.window || 128000) * 1.9)),
  );
  const prompt = [message.trim() || "Please examine the attached files."];
  let count = prompt[0].length;
  for (const f of files) {
    if (f.image) continue;
    const text = selectedText(f),
      part = `--- Attached file: ${f.name} ---\n${text}\n--- End attachment ---`;
    count += part.length + 2;
    if (f.pages && count > max)
      throw Error(
        `Too much text for one request (${count.toLocaleString()} chars; budget ${max.toLocaleString()}). Select fewer ${f.unit} or remove files.`,
      );
    prompt.push(part);
  }
  return prompt.join("\n\n");
}
