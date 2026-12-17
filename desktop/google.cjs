// Installed-app OAuth. The renderer never receives Google client secrets, access or refresh tokens.
const { createServer } = require("node:http");
const { randomBytes, createHash } = require("node:crypto");
const { readFile, writeFile, rm } = require("node:fs/promises");
const { join } = require("node:path");
const sets = {
  drive: "drive.readonly",
  mail: "gmail.readonly",
  calendar: "calendar.events.readonly",
  youtube: "youtube.readonly",
};
async function json(url, options) {
  const res = await fetch(url, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok)
    throw Error(
      "Google HTTP " +
        res.status +
        ". Check the API is enabled, your OAuth scopes and access.",
    );
  return res.json();
}
const token = (body) =>
  json("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams(body),
  });
function google({ app, safeStorage, shell, dialog }, win) {
  const file = join(app.getPath("userData"), "google-v1.bin");
  let active, cancel;
  function encryption() {
    return (
      safeStorage.isEncryptionAvailable() &&
      !(
        process.platform === "linux" &&
        safeStorage.getSelectedStorageBackend() === "basic_text"
      )
    );
  }
  async function load() {
    if (!encryption()) return;
    try {
      return JSON.parse(safeStorage.decryptString(await readFile(file)));
    } catch {
      return;
    }
  }
  async function login({ services }) {
    if (!encryption())
      throw Error(
        "Enable an OS credential vault first. Plaintext token storage is disabled.",
      );
    if (cancel) throw Error("Sign-in is already running");
    if (
      !Array.isArray(services) ||
      !services.length ||
      services.some((s) => !Object.hasOwn(sets, s))
    )
      throw Error("Select at least one Google service");
    const result = await dialog.showOpenDialog(win(), {
      title: "Select your Google OAuth Desktop client JSON",
      properties: ["openFile"],
      filters: [{ name: "Desktop client", extensions: ["json"] }],
    });
    if (result.canceled) return;
    const { installed } = JSON.parse(
      await readFile(result.filePaths[0], "utf8"),
    );
    if (
      !installed?.client_id?.endsWith(".apps.googleusercontent.com") ||
      !installed.client_secret
    )
      throw Error(
        "Use Desktop app OAuth credentials, not a service account or web client.",
      );
    const { client_id, client_secret } = installed;
    const state = randomBytes(32).toString("hex"),
      verifier = randomBytes(48).toString("base64url");
    const server = createServer();
    let timer;
    try {
      await new Promise((ok, fail) =>
        server.once("error", fail).listen(0, "127.0.0.1", ok),
      );
      const redirect_uri = "http://127.0.0.1:" + server.address().port + "/";
      const code = await new Promise((ok, fail) => {
        cancel = () => fail(Error("Google sign-in cancelled"));
        timer = setTimeout(cancel, 180000);
        server.on("request", (req, res) => {
          const url = new URL(req.url, redirect_uri);
          if (
            req.method !== "GET" ||
            url.pathname !== "/" ||
            url.searchParams.get("state") !== state
          ) {
            res.writeHead(400).end();
            return;
          }
          res
            .writeHead(200, {
              "Content-Type": "text/plain",
              "Cache-Control": "no-store",
              Connection: "close",
            })
            .end("Return to the desktop app. This window can close.");
          const value = url.searchParams.get("code");
          if (value) ok(value);
          else cancel();
        });
        shell
          .openExternal(
            "https://accounts.google.com/o/oauth2/v2/auth?" +
              new URLSearchParams({
                client_id,
                redirect_uri,
                state,
                access_type: "offline",
                prompt: "consent",
                response_type: "code",
                code_challenge_method: "S256",
                code_challenge: createHash("sha256")
                  .update(verifier)
                  .digest("base64url"),
                scope: services
                  .map((s) => "https://www.googleapis.com/auth/" + sets[s])
                  .join(" "),
              }),
          )
          .catch(fail);
      });
      const result = await token({
        client_id,
        client_secret,
        redirect_uri,
        code_verifier: verifier,
        grant_type: "authorization_code",
        code,
      });
      if (!result.refresh_token)
        throw Error("Google did not supply offline access");
      const granted = services.filter((s) =>
        result.scope
          ?.split(" ")
          .includes("https://www.googleapis.com/auth/" + sets[s]),
      );
      await writeFile(
        file,
        safeStorage.encryptString(
          JSON.stringify({
            client_id,
            client_secret,
            refresh_token: result.refresh_token,
            services: granted,
          }),
        ),
        { mode: 0o600 },
      );
      active = null;
      return granted;
    } finally {
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
      cancel = null;
    }
  }
  async function search({ service, q = "", id, kind }) {
    const cfg = await load();
    if (!cfg?.services.includes(service))
      throw Error("Connect this service first");
    if (!active || active.until < Date.now()) {
      const { client_id, client_secret, refresh_token } = cfg;
      const t = await token({
        client_id,
        client_secret,
        refresh_token,
        grant_type: "refresh_token",
      });
      active = {
        key: t.access_token,
        until: Date.now() + Math.max(0, t.expires_in - 60) * 1000,
      };
    }
    const options = { headers: { Authorization: "Bearer " + active.key } };
    const get = (base, params) =>
      json(base + "?" + new URLSearchParams(params), options);
    if (id && !/^[a-zA-Z0-9_-]{1,300}$/.test(id))
      throw Error("Invalid resource ID");
    q = String(q).slice(0, 400);
    if (service === "drive") {
      const base = "https://www.googleapis.com/drive/v3/files";
      if (id) {
        const mimeType =
          kind === "application/vnd.google-apps.spreadsheet"
            ? "text/csv"
            : "text/plain";
        const url = kind?.startsWith("application/vnd.google-apps.")
          ? `${base}/${id}/export?mimeType=${encodeURIComponent(mimeType)}`
          : `${base}/${id}?alt=media`;
        const res = await fetch(url, {
          ...options,
          redirect: "error",
          signal: AbortSignal.timeout(15000),
        });
        if (!res.ok || !/^text\//.test(res.headers.get("content-type") || ""))
          throw Error(
            "Only text, Docs, Slides and Sheets exports are supported",
          );
        let body = "";
        for await (const chunk of res.body) {
          body += Buffer.from(chunk).toString("utf8");
          if (body.length > 100000) break;
        }
        return body.slice(0, 100000);
      }
      const data = await get(base, {
        q: `trashed = false and name contains '${q.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`,
        pageSize: 18,
        fields: "files(id,name,mimeType,webViewLink)",
        orderBy: "modifiedTime desc",
      });
      return data.files.map((f) => ({
        id: f.id,
        title: f.name,
        kind: f.mimeType,
        url: f.webViewLink,
      }));
    }
    if (service === "mail") {
      const base = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
      const list = await get(base, { q, maxResults: 8 });
      return Promise.all(
        (list.messages || []).map(async (m) => {
          const d = await get(base + "/" + m.id, {
            format: "metadata",
            metadataHeaders: "Subject",
            fields: "id,snippet,payload(headers)",
          });
          return {
            id: m.id,
            title: d.payload?.headers?.[0]?.value || "Mail",
            body: d.snippet,
            url: "https://mail.google.com/mail/u/0/#all/" + m.id,
          };
        }),
      );
    }
    if (service === "calendar") {
      const data = await get(
        "https://www.googleapis.com/calendar/v3/calendars/primary/events",
        {
          q,
          timeMin: new Date().toISOString(),
          singleEvents: true,
          orderBy: "startTime",
          maxResults: 20,
        },
      );
      return (data.items || []).map((e) => ({
        id: e.id,
        title: e.summary || "Event",
        body: e.start?.dateTime || e.start?.date,
        url: e.htmlLink,
      }));
    }
    const data = await get("https://www.googleapis.com/youtube/v3/search", {
      part: "snippet",
      q,
      type: "video",
      maxResults: 12,
    });
    return data.items.map((v) => ({
      id: v.id.videoId,
      title: v.snippet.title,
      body: v.snippet.description,
      url: "https://www.youtube.com/watch?v=" + v.id.videoId,
    }));
  }
  return {
    login,
    search,
    cancel: () => cancel?.(),
    status: async () => (await load())?.services || [],
    async disconnect() {
      cancel?.();
      active = null;
      await rm(file, { force: true });
    },
  };
}
module.exports = { google };
