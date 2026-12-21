import { existsSync, readdirSync } from "node:fs";
import { delimiter, join, isAbsolute, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { execFileSync } from "node:child_process";
const win = process.platform === "win32",
  lab = join(homedir(), ".local/share/desktop-lab");
const env = process.env;
if (!win) {
  const parts = [
    join(homedir(), ".local/bin"),
    join(homedir(), ".pi/agent/bin"),
  ];
  if (existsSync(join(lab, "bin/python"))) {
    parts.unshift(join(lab, "bin"));
    env.LD_LIBRARY_PATH = [join(lab, "lib"), env.LD_LIBRARY_PATH]
      .filter(Boolean)
      .join(":");
  }
  env.PATH = [...parts, env.PATH].join(":");
}
function which(name) {
  for (const dir of env.PATH.split(delimiter).filter(isAbsolute)) {
    const file = join(dir, name + (win ? ".exe" : ""));
    if (existsSync(file)) return file;
  }
}
let cache;
export function seedInventory(tools) {
  if (tools) cache = tools;
}
export function inventory() {
  if (cache) return cache;
  const tools = {};
  for (const name of [
    "git",
    "git-lfs",
    "python",
    "python3",
    "uv",
    "node",
    "ffmpeg",
    "pandoc",
    "typst",
    "gh",
    "rg",
    "fd",
    "simpleFoam",
    "foamRun",
    "blockMesh",
    "foamToVTK",
    "xfoil",
    "gmsh",
    "ccx",
    "paraview",
    "blender",
    "freecad",
    "spa_mpi",
    "meshio",
    "openmdao",
    "jiwer",
    "ruff",
    "pytest",
    "mujoco-studio",
    "pymupdf",
  ]) {
    const found = which(name);
    if (found) tools[name] = found;
  }
  if (!win && existsSync("/usr/lib/openfoam/openfoam2606/etc/bashrc"))
    tools.OpenFOAM = "/usr/lib/openfoam/openfoam2606/etc/bashrc";
  if (!win && env.HOME) {
    // Solvers kept in their own micromamba environments, and the Python libraries in the lab python.
    const mm = join(env.HOME, "micromamba/envs");
    for (const [name, file] of Object.entries({
      "code_aster (micromamba run -n aster run_aster case.export)": join(
        mm,
        "aster/bin/run_aster",
      ),
      "FEniCSx + SfePy (micromamba run -n fenicsx python)": join(
        mm,
        "fenicsx/bin/python",
      ),
    }))
      if (existsSync(file)) tools[name] = file;
    const lab = tools.python && join(tools.python, "../../lib");
    try {
      const site = join(
        lab,
        readdirSync(lab).find((d) => d.startsWith("python3")),
        "site-packages",
      );
      const have = [
        "cadquery",
        "build123d",
        "skfem",
        "pyvista",
        "skidl",
        "gmsh",
        "meshio",
        "trimesh",
        "openmdao",
      ].filter(
        (m) => existsSync(join(site, m)) || existsSync(join(site, m + ".py")),
      );
      if (have.length)
        tools[
          "Python libraries (lab python: CAD as code, FEA, meshing, plots)"
        ] = have.join(", ");
    } catch {}
  }
  let local = env.LOCALAPPDATA,
    pf = env.ProgramFiles;
  if (
    !win &&
    (env.WSL_DISTRO_NAME || existsSync("/mnt/c/Windows/System32/cmd.exe"))
  ) {
    pf = "/mnt/c/Program Files";
    try {
      const raw = execFileSync(
        "/mnt/c/Windows/System32/cmd.exe",
        ["/d", "/c", "echo %LOCALAPPDATA%"],
        {
          cwd: "/mnt/c",
          timeout: 2500,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        },
      );
      const p = raw.replace(/\r/g, "").trim().split("\n").at(-1)?.trim();
      if (p)
        local = execFileSync("wslpath", ["-u", p], {
          encoding: "utf8",
          timeout: 1500,
          stdio: ["ignore", "pipe", "ignore"],
        }).trim();
    } catch {}
    if (!local) {
      try {
        const skip = new Set([
          "All Users",
          "Default",
          "Default User",
          "Public",
          "CodexSandboxOffline",
        ]);
        for (const u of readdirSync("/mnt/c/Users")) {
          if (
            !skip.has(u) &&
            existsSync(`/mnt/c/Users/${u}/AppData/Local/Microsoft`)
          ) {
            local = `/mnt/c/Users/${u}/AppData/Local`;
            break;
          }
        }
      } catch {}
    }
  }
  // Version folders vary: the newest match under dir whose name starts with prefix.
  const newest = (dir, prefix, rest) => {
    try {
      const n = readdirSync(dir)
        .filter((d) => d.startsWith(prefix))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
      return n ? join(dir, n, rest) : "";
    } catch {
      return "";
    }
  };
  if (local && pf) {
    const pf86 = pf.replace(/Program Files$/, "Program Files (x86)"),
      wg = join(local, "Microsoft/WinGet/Packages"),
      user = join(local, "Programs"),
      own = join(pf, "..", "tools");
    // Installers put apps for everyone (Program Files) or just this user (AppData\Local\Programs),
    // and zips go in C:\tools: try each, newest version first.
    const first = (...files) => files.find((f) => f && existsSync(f)) || "";
    const either = (prefix, rest) =>
      first(newest(pf, prefix, rest), newest(user, prefix, rest));
    const cmake = newest(wg, "Kitware.CMake_", ""),
      godot = newest(wg, "GodotEngine.GodotEngine_", "");
    const pick = (dir, re) => {
      try {
        const n = readdirSync(dir)
          .filter((f) => re.test(f))
          .sort()
          .at(-1);
        return n ? join(dir, n) : "";
      } catch {
        return "";
      }
    };
    const found = {
      XFOIL: newest(wg, "MIT.XFOIL_", "xfoil.exe"),
      XFLR5: first(
        newest(own, "xflr5", "xflr5.exe"),
        either("XFLR5", "xflr5.exe"),
      ),
      OpenVSP: first(
        newest(own, "OpenVSP", "vsp.exe"),
        either("OpenVSP", "vsp.exe"),
      ),
      "OpenVSP VSPAERO (panel/VLM solver)": first(
        newest(own, "OpenVSP", "vspaero.exe"),
        either("OpenVSP", "vspaero.exe"),
      ),
      "PrePoMax (CalculiX GUI)": newest(own, "PrePoMax", "PrePoMax.exe"),
      "CalculiX (PrePoMax build)": newest(
        own,
        "PrePoMax",
        "Solver/ccx_dynamic.exe",
      ),
      CalculiX: join(user, "FreeCAD 1.1/bin/ccx.exe"),
      Gmsh: join(user, "FreeCAD 1.1/bin/gmsh.exe"),
      FreeCAD: join(user, "FreeCAD 1.1/bin/freecadcmd.exe"),
      "Octave (MATLAB-compatible)": first(
        newest(
          join(user, "GNU Octave"),
          "Octave-",
          "mingw64/bin/octave-cli.exe",
        ),
        newest(join(pf, "GNU Octave"), "Octave-", "mingw64/bin/octave-cli.exe"),
      ),
      "LTspice (batch: -b file.net)": first(
        join(user, "ADI/LTspice/LTspice.exe"),
        join(pf, "ADI/LTspice/LTspice.exe"),
      ),
      "KiCad CLI": first(
        newest(join(user, "KiCad"), "", "bin/kicad-cli.exe"),
        newest(join(pf, "KiCad"), "", "bin/kicad-cli.exe"),
      ),
      "Arduino CLI": first(
        join(
          user,
          "Arduino IDE/resources/app/lib/backend/resources/arduino-cli.exe",
        ),
        join(
          pf,
          "Arduino IDE/resources/app/lib/backend/resources/arduino-cli.exe",
        ),
        newest(
          wg,
          "ArduinoSA.IDE.stable_",
          "resources/app/lib/backend/resources/arduino-cli.exe",
        ),
      ),
      OpenSCAD: first(
        join(pf, "OpenSCAD/openscad.com"),
        join(user, "OpenSCAD/openscad.com"),
      ),
      "PrusaSlicer CLI": first(
        join(pf, "Prusa3D/PrusaSlicer/prusa-slicer-console.exe"),
        join(user, "Prusa3D/PrusaSlicer/prusa-slicer-console.exe"),
      ),
      CuraEngine: either("UltiMaker Cura", "CuraEngine.exe"),
      OrcaSlicer: join(pf, "OrcaSlicer/orca-slicer.exe"),
      CloudCompare: first(
        join(pf, "CloudCompare/CloudCompare.exe"),
        join(user, "CloudCompare/CloudCompare.exe"),
      ),
      "Inkscape CLI": first(
        join(pf, "Inkscape/bin/inkscape.com"),
        join(user, "Inkscape/bin/inkscape.com"),
      ),
      "clang++ (LLVM)": first(
        join(pf, "LLVM/bin/clang++.exe"),
        join(user, "LLVM/bin/clang++.exe"),
      ),
      CMake: first(
        join(pf, "CMake/bin/cmake.exe"),
        cmake && newest(cmake, "cmake-", "bin/cmake.exe"),
      ),
      "Elmer FEM (ElmerSolver case.sif)": first(
        join(own, "ElmerFEM/bin/ElmerSolver.exe"),
        newest(pf, "Elmer ", "bin/ElmerSolver.exe"),
      ),
      "ElmerGrid (mesh conversion)": first(
        join(own, "ElmerFEM/bin/ElmerGrid.exe"),
        newest(pf, "Elmer ", "bin/ElmerGrid.exe"),
      ),
      "BESO topology optimization (python beso_main.py, needs FreeCAD + CalculiX)":
        join(own, "beso/beso_main.py"),
      "FreeFEM (FreeFem++ script.edp)": first(
        join(pf86, "FreeFem++/FreeFem++.exe"),
        join(pf, "FreeFem++/FreeFem++.exe"),
      ),
      "openEMS (RF/antenna FDTD)": join(own, "openEMS/openEMS.exe"),
      "OpenModelica compiler (omc model.mos)": newest(
        pf,
        "OpenModelica",
        "bin/omc.exe",
      ),
      "Scilab CLI": newest(pf, "scilab-", "bin/WScilex-cli.exe"),
      "Freerouting (autorouter: -de board.dsn -do board.ses)": first(
        join(local, "freerouting/freerouting.exe"),
        join(pf, "freerouting/freerouting.exe"),
      ),
      "g++ (MSYS2 UCRT64)": "C:/msys64/ucrt64/bin/g++.exe".replace(
        "C:",
        pf.startsWith("/mnt/") ? "/mnt/c" : "C:",
      ),
      ImageMagick: newest(pf, "ImageMagick-", "magick.exe"),
      "FFmpeg (Windows)": newest(
        newest(wg, "Gyan.FFmpeg_", ""),
        "ffmpeg-",
        "bin/ffmpeg.exe",
      ),
      "Java 21": newest(join(pf, "Eclipse Adoptium"), "jre-21", "bin/java.exe"),
      Gnuplot: join(pf, "gnuplot/bin/gnuplot.exe"),
      "blueCFD-Core (OpenFOAM for Windows)": newest(
        pf,
        "blueCFD-Core-",
        "setvars.bat",
      ),
      MeshLab: join(pf, "VCG/MeshLab/meshlab.exe"),
      "Mission Planner": join(pf86, "Mission Planner/MissionPlanner.exe"),
      QGroundControl: first(
        join(pf, "QGroundControl/bin/QGroundControl.exe"),
        join(pf, "QGroundControl/QGroundControl.exe"),
      ),
      "Godot (console build; add --headless)":
        pick(godot, /_console\.exe$/i) || godot,
      ParaView: newest(pf, "ParaView", "bin/pvpython.exe"),
      Blender: newest(join(pf, "Blender Foundation"), "Blender", "blender.exe"),
      Typst: join(user, "typst/typst.exe"),
      Pandoc: join(user, "pandoc/pandoc.exe"),
      Office: join(user, "LibreOffice/program/soffice.exe"),
    };
    for (const [name, file] of Object.entries(found))
      if (file && existsSync(file)) tools[name] = file;
  }
  return (cache = tools);
}
const labPy = join(lab, "bin/python3");
function buildRecipes(tools) {
  const xfoilBin = tools.XFOIL || tools.xfoil || "xfoil";
  const xfoilNote =
    tools.XFOIL && tools.xfoil
      ? `IMPORTANT on WSL: use "${tools.XFOIL}" (NOT /usr/bin/xfoil, which crashes with SIGFPE on viscous solves!). NEVER use xvfb-run; PLOP\\nG F\\n\\n disables graphics.`
      : `Always start stdin with PLOP\\nG F\\n\\n to disable X11 graphics (never use xvfb-run), and rm -f polar.txt before running so PACC never hangs on overwrite.`;
  const ccxBin =
    tools.ccx || tools["CalculiX (PrePoMax build)"] || tools.CalculiX || "ccx";
  return {
    xfoil: `XFoil batch polar (${xfoilNote}):
  rm -f polar.txt
  printf "PLOP\\nG F\\n\\nNACA 2412\\nPANE\\nOPER\\nVISC 500000\\nITER 120\\nPACC\\npolar.txt\\n\\nASEQ -2 12 2\\n\\nQUIT\\n" | "${xfoilBin}" > xfoil.log 2>&1
  # Output columns in polar.txt: alpha, CL, CD, CDp, CM, Top_Xtr, Bot_Xtr (data starts after '------')`,
    gmsh: `Gmsh CLI & Python meshing (lab python: ${labPy}):
  gmsh -2 model.geo -o mesh2d.msh   # 2D surface mesh (-3 for 3D volume)
  # Python API (do NOT query General.Version; use gmsh.__version__):
  #   import gmsh, meshio
  #   gmsh.initialize(); gmsh.option.setNumber("General.Terminal", 0)
  #   gmsh.model.occ.addRectangle(0,0,0,100,60); ...; gmsh.model.occ.synchronize()
  #   gmsh.model.mesh.generate(2); gmsh.write("out.msh"); gmsh.finalize()`,
    calculix: `CalculiX FEA (expects job name WITHOUT .inp extension):
  "${ccxBin}" jobname > ccx.log 2>&1   # reads jobname.inp, writes jobname.dat & jobname.frd`,
    openfoam: `OpenFOAM v2606 (always source bashrc in bash -lc):
  bash -lc 'source /usr/lib/openfoam/openfoam2606/etc/bashrc && blockMesh && simpleFoam > log.simpleFoam 2>&1'`,
    code_aster: `code_aster FEA:
  micromamba run -n aster run_aster case.export`,
    fenicsx: `FEniCSx / SfePy FEA:
  micromamba run -n fenicsx python script.py`,
    python: `Lab Python (${labPy}):
  Includes: cadquery, build123d, skfem, pyvista, skidl, gmsh, meshio, trimesh, openmdao, matplotlib, numpy, scipy, pymupdf.
  Use MPLBACKEND=Agg for headless matplotlib PNG plots; add ax.margins(y=0.18) and fig.tight_layout() so peak annotations never overlap subplot titles.`,
    pdf: `Creating & verifying crisp PDFs:
  1) Write clean styled HTML/SVG/embedded PNG charts to report.html.
  2) Call web_browse(action="pdf", url="report.html", path="report.pdf") — renders full CSS/SVG/images to A4 PDF!
  3) Verify pages & render page-1 PNG with lab python PyMuPDF:
     ${labPy} -c "import pymupdf; d=pymupdf.open('report.pdf'); print('pages:',len(d)); d[0].get_pixmap(dpi=130).save('pdf_page1.png')"
  4) Visually inspect pdf_page1.png with read!`,
    youtube: `YouTube research:
  Call youtube_read(query="...") to find videos, then youtube_read(url="...", transcript=true, limit=8000) to read metadata, chapters & timestamped transcript.`,
    local_team: `Parallel Local GPU Team (runs 1-4 simultaneous local agents at ~128 agg tok/s via swift/qwen4-team):
  # Parallel read-only analysis/review:
  node "${join(dirname(fileURLToPath(import.meta.url)), "local-worker.mjs")}" --cwd . --mode review --tier fast --tasks '[{"task":"Analyze module A"},{"task":"Analyze module B"}]'
  # Parallel implementation in isolated Git worktrees (returns branch names + inline diffs):
  node "${join(dirname(fileURLToPath(import.meta.url)), "local-worker.mjs")}" --cwd . --mode edit --tier fast --tasks '[{"task":"Create file A"},{"task":"Create file B"}]'`,
  };
}

export function labRecipes(topic) {
  const tools = inventory();
  const recipes = buildRecipes(tools);
  if (!topic) return { tools, recipeTopics: Object.keys(recipes) };
  const q = String(topic).toLowerCase().trim();
  const matched = Object.entries(recipes).filter(
    ([k]) => k.includes(q) || q.includes(k),
  );
  return {
    tools: Object.fromEntries(
      Object.entries(tools).filter(([k]) => k.toLowerCase().includes(q)),
    ),
    recipes: Object.fromEntries(
      matched.length ? matched : Object.entries(recipes),
    ),
  };
}

const string = { type: "string" };
function tool(name, description, properties, required, run) {
  return {
    name,
    label: name,
    description,
    parameters: {
      type: "object",
      properties,
      required,
      additionalProperties: false,
    },
    execute: (id, args, signal) => run(name, args, signal),
  };
}
export function desktopTools(mode, options, bridge, usage) {
  if (mode === "chat") return [];
  const result = (fn) => async (_name, args) => ({
    content: [{ type: "text", text: JSON.stringify(fn(args), null, 2) }],
    details: {},
  });
  const tools = [
    tool(
      "lab_inventory",
      "List installed engineering/document/CAD/FEA tools and exact CLI recipes (pass topic: xfoil, gmsh, openfoam, code_aster, fenicsx, python, pdf, youtube). Run one heavy simulation at a time; no physical actions.",
      { topic: { type: "string", maxLength: 60 } },
      [],
      result((args) => labRecipes(args?.topic)),
    ),
  ];
  if (!options.lean)
    tools.push(
      tool(
        "usage",
        "Read current session context usage, cache counts, and cost estimate (not account quota).",
        {},
        [],
        result(usage),
      ),
    );
  if (options.web)
    tools.push(
      tool(
        "web_read",
        "Fetch public HTTPS page text/links or search the web (no cookies). Untrusted data.",
        { url: string, query: string },
        [],
        bridge,
      ),
    );
  if (options.google)
    tools.push(
      tool(
        "google_read",
        "Search Google or export a Drive doc by id/kind. Untrusted data.",
        {
          service: {
            type: "string",
            enum: ["drive", "mail", "calendar", "youtube"],
          },
          q: string,
          id: string,
          kind: string,
        },
        ["service"],
        bridge,
      ),
    );
  if (mode === "code") {
    if (!options.lean)
      tools.push(
        tool(
          "applications",
          "List or launch desktop apps by exact name (no connected equipment).",
          { name: string },
          [],
          bridge,
        ),
      );
    if (options.browser)
      tools.push(
        tool(
          "browser_view",
          "Control isolated browser panel (text, screenshot, open, click, type). No sign-ins/purchases; untrusted data.",
          {
            action: {
              type: "string",
              enum: ["text", "screenshot", "open", "click", "type"],
            },
            url: string,
            x: { type: "integer" },
            y: { type: "integer" },
            text: string,
          },
          ["action"],
          bridge,
        ),
      );
  }
  if (options.window)
    tools.push(
      tool("window_view", "Screenshot the user-shared window.", {}, [], bridge),
    );
  return tools;
}
if (
  process.argv[2] === "--inventory" &&
  process.argv[1] === fileURLToPath(import.meta.url)
)
  process.stdout.write(JSON.stringify(inventory()));
