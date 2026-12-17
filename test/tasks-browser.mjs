import { build } from "esbuild";
import { chromium } from "playwright-core";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { watchReady } from "../desktop/wake.mjs";
const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "jsx",
    contents: `
import {createRoot} from 'react-dom/client';
import Tasks from './ui/Tasks.jsx';
import {useSupergoals} from './ui/supergoals.jsx';
function App(){const supergoals=useSupergoals({backend:'test',ready:true,notify:()=>{},runRound:async(g,p)=>{window.turns.push([g.id,p]);return {snapshot:{id:g.id,rows:[{role:'assistant',body:'Finished'}]}}}});return <Tasks backend="test" cwd={window.folder} id="abc" mode="plan" model="test" level="auto" rows={[]} supergoals={supergoals}/>}
createRoot(document.getElementById('root')).render(<App/>);`,
  },
  jsx: "automatic",
  loader: { ".css": "empty" },
  bundle: true,
  write: false,
});
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH,
});
const cwd = await mkdtemp(join(tmpdir(), "tasks-"));
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => console.error(e));
  await page.exposeFunction("watch", (params) => watchReady(params));
  await page.route("http://localhost/**", (r) =>
    r.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }),
  );
  async function open() {
    await page.goto("http://localhost/");
    await page.evaluate((folder) => {
      window.folder = folder;
      window.turns = [];
      window.desktop = {
        call: (name, p) =>
          name === "watchReady" ? window.watch(p) : Promise.resolve(),
      };
    }, cwd);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
  }
  await open();
  await page.getByPlaceholder("New task").fill("Research");
  await page.getByText("Add", { exact: true }).click();
  await page.getByTitle("Add subtask").click();
  await page.getByPlaceholder("New subtask").fill("Audit");
  await page.getByText("Add", { exact: true }).click();
  const marker = ".uad-ready-bench01";
  await page.getByLabel("Completion marker").fill(marker);
  await page.getByText("Schedule wake").click();
  await page.getByText("Cancel wake").waitFor();
  await open();
  await page.getByText("Audit", { exact: true }).waitFor();
  await page.getByText("Cancel wake").waitFor();
  assert.equal(await page.evaluate(() => window.turns.length), 0);
  await writeFile(join(cwd, marker), "done");
  await page.waitForFunction(() => window.turns.length > 0);
  await page.getByText("Schedule wake").waitFor();
  const turns = await page.evaluate(() => window.turns);
  assert.equal(turns.length, 1);
  assert.equal(turns[0][0], "abc");
  assert.match(turns[0][1], /Scheduled check/);
  console.log("PASS nested tasks, reload, real marker, single mock model turn");
} finally {
  await browser.close();
  await rm(cwd, { force: true, recursive: true });
}
