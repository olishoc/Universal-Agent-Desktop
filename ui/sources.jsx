import { useState } from "react";
import { ArrowUpRight, Paperclip, Search, LoaderCircle } from "lucide-react";
import { api } from "./components";
const labels = {
  drive: "Google Drive",
  calendar: "Calendar",
  mail: "Gmail",
  youtube: "YouTube",
  github: "GitHub · public",
};
export function SourceBrowser({ services, attach, close }) {
  const [source, select] = useState("github"),
    [q, query] = useState(""),
    [items, list] = useState(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function work(fn) {
    setError("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(
        e.message.replace(/^Error invoking remote method .*?: Error: /, ""),
      );
    } finally {
      setBusy(false);
    }
  }
  const search = () =>
    work(async () => {
      list(null);
      const rows = await api(
        source === "github" ? "host.github" : "google.search",
        { service: source, q },
      );
      list(rows);
    });
  function use(row) {
    work(async () => {
      const text =
        source === "drive"
          ? await api("google.search", {
              service: source,
              id: row.id,
              kind: row.kind,
            })
          : row.body;
      attach({
        name: row.title + ".txt",
        body: [labels[source], row.title, row.url, text]
          .filter(Boolean)
          .join("\n"),
        source,
      });
      close();
    });
  }
  return (
    <section className="sourcePicker">
      <div className="sectionLabel">
        <Search />
        Find and attach
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          search();
        }}
      >
        <select
          disabled={busy}
          aria-label="Source"
          className="field"
          value={source}
          onChange={(e) => {
            select(e.target.value);
            list(null);
            query("");
            setError("");
          }}
        >
          {["github", ...services].map((s) => (
            <option value={s} key={s}>
              {labels[s]}
            </option>
          ))}
        </select>
        <input
          disabled={busy}
          aria-label="Search source"
          className="field"
          value={q}
          onChange={(e) => query(e.target.value)}
          placeholder={
            source === "github"
              ? "Repo, issue or PR URL, or keywords"
              : "Search " + labels[source]
          }
        />
        <button
          className="secondary"
          disabled={busy || (!q.trim() && source === "github")}
        >
          {busy ? <LoaderCircle className="spin" /> : <Search />}Find
        </button>
      </form>
      {error && <p className="error">{error}</p>}
      {items && (
        <div className="options picks">
          {!items.length && <p>No results.</p>}
          {items.map((row) => (
            <div key={row.id} className="row sourceItem">
              <button
                className="grow"
                disabled={busy}
                title="Attach to draft"
                onClick={() => use(row)}
              >
                <Paperclip />
                <span className="grow ellipsis">
                  {row.title}
                  <small className="ellipsis">{row.body || row.kind}</small>
                </span>
              </button>
              {row.url && (
                <button
                  aria-label="Open in browser"
                  onClick={() => work(() => api("link", { url: row.url }))}
                >
                  <ArrowUpRight />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      <small>
        {source === "github"
          ? "Enter owner/repo for open issues and PRs, or paste a link. Select a result to attach its description, not its code. Review before sending."
          : "Select a result to attach an excerpt. Google sources require OAuth above."}
      </small>
      {source === "github" && (
        <div className="row">
          {[
            ["UAD on GitHub", ""],
            ["Releases", "/releases"],
            ["Report an issue", "/issues/new"],
          ].map(([name, path]) => (
            <button
              type="button"
              className="secondary"
              key={name}
              onClick={() =>
                work(() =>
                  api("link", {
                    url:
                      "https://github.com/olishoc/Universal-Agent-Desktop" +
                      path,
                  }),
                )
              }
            >
              {name}
              <ArrowUpRight />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
