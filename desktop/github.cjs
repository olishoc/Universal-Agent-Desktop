// Public, read-only GitHub API. Never follow a pasted URL or forward credentials.
async function github({ q }, request = fetch) {
  const input = typeof q === "string" ? q.trim() : "";
  if (!input || input.length > 256)
    throw Error("Enter a repository, issue, pull request or search phrase");
  const match = input.match(
    /^(?:https:\/\/github\.com\/)?([\w-]+\/[\w.-]+)(?:(?:\/(?:issues|pull)\/|#)([1-9]\d{0,9}))?\/?$/i,
  );
  if ((!match && /:\/\//.test(input)) || (match && /\/\.{1,2}$/.test(match[1])))
    throw Error("Use a github.com repository, issue or pull request URL");
  const path = match
    ? `repos/${match[1]}/issues${match[2] ? "/" + match[2] : "?state=open&per_page=20"}`
    : `search/repositories?q=${encodeURIComponent(input)}&per_page=12`;
  const res = await request("https://api.github.com/" + path, {
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "Universal-Agent-Desktop",
    },
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok)
    throw Error(
      res.status === 404
        ? "Not found. Only public repositories are supported."
        : `GitHub returned ${res.status}. Check the repository or public API quota.`,
    );
  const data = await res.json();
  return (match ? (match[2] ? [data] : data) : data.items).map((r) => ({
    id: r.id,
    url: r.html_url,
    title:
      r.full_name ||
      `${r.pull_request ? "PR" : "Issue"} #${r.number} · ${r.title}`,
    body: String(r.description || r.body || "").slice(0, 12000),
  }));
}
module.exports = github;
