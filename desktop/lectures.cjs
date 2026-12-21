const { join } = require("node:path");
const { promises: fs } = require("node:fs");

// Cleaned transcripts saved by the Sunflower lecture recorder.
function lectureLibrary(sun) {
  const lectures = new Map();
  async function scan() {
    const folders = await fs
      .readdir(sun, { withFileTypes: true })
      .catch(() => []);
    const results = [];
    for (let i = 0; i < folders.length; i += 16)
      await Promise.all(
        folders
          .slice(i, i + 16)
          .filter((d) => d.isDirectory())
          .map(async (d) => {
            try {
              const dir = join(sun, d.name),
                file = join(dir, "transcript", "cleaned.md");
              const [meta, stat] = await Promise.all([
                fs.readFile(join(dir, "metadata.json"), "utf8"),
                fs.stat(file),
              ]);
              const m = JSON.parse(meta);
              if (!stat.size || m.archived || !m.session_id) return;
              const id = m.session_id;
              lectures.set(id, file);
              results.push({
                id,
                title: m.user_title || m.auto_title || m.title || d.name,
                time: m.created_at,
                course: m.category || "",
                duration: m.total_duration,
              });
            } catch {}
          }),
      );
    return results.sort((a, b) => String(b.time).localeCompare(String(a.time)));
  }
  async function read({ id }) {
    if (!lectures.has(id)) throw Error("Refresh Sunflower first");
    return (await fs.readFile(lectures.get(id), "utf8")).slice(0, 130000);
  }
  return { scan, read };
}
module.exports = { lectureLibrary };
