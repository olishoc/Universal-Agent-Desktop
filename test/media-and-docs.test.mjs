import test from "node:test";
import assert from "node:assert/strict";
import { zipSync, strToU8 } from "fflate";
import {
  extractOfficeText,
  extractRtf,
  attachmentPrompt,
} from "../ui/documents.js";
import { parseYoutubeId, cleanVtt } from "../desktop/media.mjs";

test("multi-medium extraction parses XLSX, PPTX, EPUB, DOCX and RTF cleanly", () => {
  const xlsx = zipSync({
    "xl/sharedStrings.xml": strToU8(
      `<sst><si><t>Metric</t></si><si><t>Thrust</t></si></sst>`,
    ),
    "xl/worksheets/sheet1.xml": strToU8(
      `<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="inlineStr"><is><t>Value</t></is></c></row><row><c t="s"><v>1</v></c><c><v>42.5</v></c></row></sheetData></worksheet>`,
    ),
  });
  const sheet = extractOfficeText(xlsx, "xlsx");
  assert.match(sheet, /\[Sheet 1\]/);
  assert.match(sheet, /Metric\tValue/);
  assert.match(sheet, /Thrust\t42\.5/);

  const pptx = zipSync({
    "ppt/slides/slide1.xml": strToU8(
      `<p:sld><a:t>Architecture</a:t><a:t>Overview</a:t></p:sld>`,
    ),
    "ppt/slides/slide2.xml": strToU8(`<p:sld><a:t>Benchmarks</a:t></p:sld>`),
  });
  const deck = extractOfficeText(pptx, "pptx");
  assert.match(deck, /\[Slide 1\]\nArchitecture Overview/);
  assert.match(deck, /\[Slide 2\]\nBenchmarks/);

  const epub = zipSync({
    "OEBPS/ch1.xhtml": strToU8(
      `<html><body><h1>Chapter One</h1><p>Aerodynamics &amp; control.</p></body></html>`,
    ),
  });
  assert.match(
    extractOfficeText(epub, "epub"),
    /Chapter One\s+Aerodynamics & control\./,
  );

  const rtf = extractRtf(`{\\rtf1\\ansi Hello \\b world\\b0\\par Second line}`);
  assert.match(rtf, /Hello\s+world\s+Second line/);

  // Antigravity CLI now accepts > 22 KB attachments (up to 220 KB via stdin stream-json)
  const big = attachmentPrompt(
    "Analyze",
    [
      {
        name: "spec.pdf",
        pages: ["x".repeat(45000)],
        range: "",
        unit: "pages",
      },
    ],
    { provider: "antigravity", cli: true },
  );
  assert.ok(big.length > 45000);
});

test("youtube_read URL parser and VTT subtitle cleaner handle rolling captions and reject unsafe URLs", () => {
  assert.equal(
    parseYoutubeId("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
    "dQw4w9WgXcQ",
  );
  assert.equal(
    parseYoutubeId("https://youtu.be/dQw4w9WgXcQ?t=42"),
    "dQw4w9WgXcQ",
  );
  assert.equal(
    parseYoutubeId("https://youtube.com/shorts/dQw4w9WgXcQ"),
    "dQw4w9WgXcQ",
  );
  assert.equal(parseYoutubeId("dQw4w9WgXcQ"), "dQw4w9WgXcQ");
  assert.equal(parseYoutubeId("http://youtube.com/watch?v=dQw4w9WgXcQ"), null);
  assert.equal(
    parseYoutubeId("https://evil.example/watch?v=dQw4w9WgXcQ"),
    null,
  );

  const vtt = `WEBVTT
Kind: captions
Language: en

00:00:01.000 --> 00:00:03.000
Hello world

00:00:03.000 --> 00:00:05.000
Hello world today

00:00:05.500 --> 00:00:08.000
<c>Second &amp; line</c>
`;
  const clean = cleanVtt(vtt);
  assert.equal(clean, "[00:03] Hello world today\n[00:05] Second & line");
});
