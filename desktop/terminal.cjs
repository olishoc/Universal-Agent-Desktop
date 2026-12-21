const { join, delimiter } = require("node:path");
const { homedir } = require("node:os");
const windows = process.platform === "win32";

// The dock's one shell. It opens in the engine's world: WSL when the engine runs there.
function terminalHost({ emit, request }) {
  let terminal,
    backend = "native";
  function close() {
    const old = terminal;
    terminal = null;
    try {
      old?.kill();
    } catch {}
  }
  async function start({ cwd, login }) {
    const dir = await request("folder", { cwd });
    close();
    const pty = require("node-pty");
    const env = {
      ...process.env,
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
    };
    delete env.ELECTRON_RUN_AS_NODE;
    let exe = windows ? "powershell.exe" : "/bin/bash",
      args = windows ? ["-NoLogo"] : ["-i"],
      from = dir;
    if (backend === "wsl") {
      exe = join(process.env.SystemRoot, "System32/wsl.exe");
      from = homedir();
      args = [
        "--cd",
        dir,
        "--exec",
        "/bin/bash",
        "-c",
        'export PATH="$HOME/.local/share/desktop-lab/bin:$HOME/.local/share/pi-node/current/bin:$HOME/.pi/agent/bin:$HOME/.local/bin:$PATH"; export LD_LIBRARY_PATH="$HOME/.local/share/desktop-lab/lib:${LD_LIBRARY_PATH:-}"; exec /bin/bash -i',
      ];
    } else if (!windows) {
      env.PATH =
        join(homedir(), ".local/share/desktop-lab/bin") + delimiter + env.PATH;
      env.LD_LIBRARY_PATH =
        join(homedir(), ".local/share/desktop-lab/lib") +
        delimiter +
        (env.LD_LIBRARY_PATH || "");
    }
    const t = pty.spawn(exe, args, {
      cwd: from,
      env,
      cols: 92,
      rows: 18,
      name: "xterm-256color",
      useConpty: true,
    });
    terminal = t;
    t.onData((s) => {
      if (terminal === t) emit("pty", s);
    });
    t.onExit(({ exitCode }) => {
      if (terminal === t) {
        terminal = null;
        emit("ptyExit", exitCode);
      }
    });
    const commands = {
      agy: "agy login --no-browser",
      claude: "claude auth login",
      gemini: "gemini",
      gh: "gh auth login --web",
    };
    if (Object.hasOwn(commands, login))
      setTimeout(() => {
        if (terminal === t) t.write(commands[login] + "\r");
      }, 550);
    return dir;
  }
  return {
    start,
    close,
    input: ({ data }) => terminal?.write(data),
    resize({ cols, rows }) {
      if (terminal && cols > 1 && rows > 1 && cols <= 1000 && rows <= 500)
        terminal.resize(cols, rows);
    },
    engine(next) {
      backend = next;
    },
  };
}
module.exports = { terminalHost };
