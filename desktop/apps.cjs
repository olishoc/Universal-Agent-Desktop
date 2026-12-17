// Desktop applications Workspace can launch: a catalog of useful tools found by path pattern
// (version folders are wildcards, so upgrades keep working), plus the user's own Start Menu
// shortcuts for tools whose install path is unknown. Only these, never a path from a chat.
const { readdirSync, existsSync, statSync } = require("node:fs");
const { join, basename } = require("node:path");

// "*" matches within one path segment; the highest version-sorted match wins.
function expand(pattern) {
  const parts = pattern.split(/[\\/]+/);
  let found = [parts[0] + "\\"];
  for (const part of parts.slice(1)) {
    const next = [];
    for (const dir of found) {
      if (!part.includes("*")) {
        const p = join(dir, part);
        if (existsSync(p)) next.push(p);
        continue;
      }
      const re = new RegExp(
        "^" +
          part.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") +
          "$",
        "i",
      );
      let names = [];
      try {
        names = readdirSync(dir);
      } catch {}
      for (const n of names) if (re.test(n)) next.push(join(dir, n));
    }
    found = next;
    if (!found.length) return null;
  }
  return (
    found
      .filter((p) => {
        try {
          return statSync(p).isFile();
        } catch {
          return false;
        }
      })
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0] ||
    null
  );
}

function catalog({ pf, pf86, local, programs, home }) {
  const winget = join(local, "Microsoft/WinGet/Packages");
  return {
    Engineering: {
      XFOIL: [
        `${winget}/MIT.XFOIL_*/xfoil.exe`,
        `${pf}/XFOIL*/xfoil.exe`,
        `${pf86}/XFOIL*/xfoil.exe`,
        "C:/tools/xfoil*/xfoil.exe",
      ],
      XFLR5: [
        `${pf}/XFLR5*/xflr5.exe`,
        `${pf86}/XFLR5*/xflr5.exe`,
        `${winget}/*XFLR5*/xflr5.exe`,
        `${winget}/*XFLR5*/*/xflr5.exe`,
        "C:/tools/xflr5*/xflr5.exe",
      ],
      QBlade: [`${pf}/QBlade*/QBlade*.exe`, "C:/tools/QBlade*/QBlade*.exe"],
      OpenVSP: [
        `${pf}/OpenVSP*/vsp.exe`,
        `${winget}/*OpenVSP*/OpenVSP*/vsp.exe`,
        "C:/tools/OpenVSP*/vsp.exe",
      ],
      OpenRocket: [`${pf}/OpenRocket/OpenRocket.exe`],
      PrePoMax: [
        `${pf}/PrePoMax*/PrePoMax.exe`,
        "C:/tools/PrePoMax*/PrePoMax.exe",
        `${home}/PrePoMax*/PrePoMax.exe`,
      ],
      "Elmer FEM": [
        `${pf}/Elmer */bin/ElmerGUI.exe`,
        "C:/tools/ElmerFEM*/bin/ElmerGUI.exe",
      ],
      Gmsh: [
        `${pf}/gmsh*/gmsh.exe`,
        `${winget}/*Gmsh*/gmsh*/gmsh.exe`,
        `${programs}/FreeCAD */bin/gmsh.exe`,
      ],
      ParaView: [`${pf}/ParaView */bin/paraview.exe`],
      SU2: [`${pf}/SU2*/bin/SU2_CFD.exe`],
      CloudCompare: [`${pf}/CloudCompare/CloudCompare.exe`],
      Octave: [
        `${programs}/GNU Octave/Octave-*/octave.vbs`,
        `${pf}/GNU Octave/Octave-*/octave.vbs`,
        `${programs}/GNU Octave/Octave-*/mingw64/bin/octave-gui.exe`,
      ],
      Scilab: [`${pf}/scilab-*/bin/WScilex.exe`],
      OpenModelica: [`${pf}/OpenModelica*/bin/OMEdit.exe`],
      Gnuplot: [`${pf}/gnuplot/bin/wgnuplot.exe`],
    },
    "Electronics & PCB": {
      KiCad: [`${pf}/KiCad/*/bin/kicad.exe`],
      LibrePCB: [`${pf}/LibrePCB/bin/librepcb.exe`],
      "Horizon EDA": [`${pf}/Horizon EDA/bin/horizon-eda.exe`],
      Freerouting: [
        `${local}/freerouting/freerouting.exe`,
        `${pf}/freerouting/freerouting.exe`,
      ],
      "Qucs-S": [`${pf}/Qucs-S/bin/qucs-s.exe`],
      LTspice: [
        `${local}/Programs/ADI/LTspice/LTspice.exe`,
        `${pf}/ADI/LTspice/LTspice.exe`,
        `${pf}/LTC/LTspice/LTspice.exe`,
      ],
      PulseView: [
        `${pf86}/sigrok/PulseView/pulseview.exe`,
        `${pf}/sigrok/PulseView/pulseview.exe`,
      ],
      "Arduino IDE": [
        `${pf}/Arduino IDE/Arduino IDE.exe`,
        `${winget}/ArduinoSA.IDE.stable_*/Arduino IDE.exe`,
      ],
    },
    "3D & CAD": {
      Blender: [`${pf}/Blender Foundation/Blender */blender.exe`],
      FreeCAD: [`${pf}/FreeCAD */bin/freecad.exe`],
      SolveSpace: [
        `${winget}/SolveSpace.SolveSpace_*/solvespace*.exe`,
        `${pf}/SolveSpace/solvespace.exe`,
      ],
      "Dune 3D": [`${pf}/Dune 3D/dune3d.exe`],
      LibreCAD: [`${pf}/LibreCAD/LibreCAD.exe`],
      OpenSCAD: [`${pf}/OpenSCAD/openscad.exe`],
      MeshLab: [`${pf}/VCG/MeshLab/meshlab.exe`],
      Inkscape: [`${pf}/Inkscape/bin/inkscape.exe`],
      GIMP: [`${pf}/GIMP */bin/gimp-3*.exe`],
      Krita: [`${pf}/Krita (x64)/bin/krita.exe`],
      Godot: [
        `${winget}/GodotEngine.GodotEngine_*/Godot_*_win64.exe`,
        `${pf}/Godot*/Godot*.exe`,
        "C:/tools/Godot*/Godot_*_win64.exe",
      ],
    },
    "Drones & printing": {
      "Mission Planner": [`${pf86}/Mission Planner/MissionPlanner.exe`],
      QGroundControl: [
        `${pf}/QGroundControl/bin/QGroundControl.exe`,
        `${pf}/QGroundControl/QGroundControl.exe`,
      ],
      "INAV Configurator": [
        `${pf86}/inav-configurator/inav-configurator.exe`,
        `${pf}/inav-configurator/inav-configurator.exe`,
      ],
      OrcaSlicer: [`${pf}/OrcaSlicer/orca-slicer.exe`],
      PrusaSlicer: [`${pf}/Prusa3D/PrusaSlicer/prusa-slicer.exe`],
      "UltiMaker Cura": [`${pf}/UltiMaker Cura */UltiMaker-Cura.exe`],
    },
    Code: {
      "VS Code": [`${pf}/Microsoft VS Code/Code.exe`],
      Cursor: [
        `${programs}/cursor/Cursor.exe`,
        `${programs}/cursor/_/Cursor.exe`,
      ],
      Antigravity: [`${programs}/antigravity/Antigravity.exe`],
      "Visual Studio": [
        `${pf}/Microsoft Visual Studio/2022/*/Common7/IDE/devenv.exe`,
      ],
      "Notepad++": [`${pf}/Notepad++/notepad++.exe`],
      WinMerge: [`${pf}/WinMerge/WinMergeU.exe`],
      "Git Bash": [`${pf}/Git/git-bash.exe`],
      "MSYS2 (gcc/g++)": ["C:/msys64/ucrt64.exe"],
      "LM Studio": [`${programs}/LM Studio/LM Studio.exe`],
      ComfyUI: [`${programs}/Comfy Desktop/Comfy Desktop.exe`],
    },
    Documents: {
      Word: [`${pf}/Microsoft Office/root/Office16/WINWORD.EXE`],
      Excel: [`${pf}/Microsoft Office/root/Office16/EXCEL.EXE`],
      PowerPoint: [`${pf}/Microsoft Office/root/Office16/POWERPNT.EXE`],
      LibreOffice: [`${pf}/LibreOffice/program/soffice.exe`],
      "draw.io": [`${pf}/draw.io/draw.io.exe`],
      Zotero: [`${pf}/Zotero/zotero.exe`],
      Obsidian: [`${pf}/Obsidian/Obsidian.exe`],
      Sunflower: [`${programs}/Sunflower desktop/Sunflower desktop.exe`],
    },
    Media: {
      "OBS Studio": [`${pf}/obs-studio/bin/64bit/obs64.exe`],
      Audacity: [
        `${pf}/Audacity 4/bin/Audacity4.exe`,
        `${pf}/Audacity/Audacity.exe`,
      ],
      HandBrake: [`${pf}/HandBrake/HandBrake.exe`],
      VLC: [`${pf}/VideoLAN/VLC/vlc.exe`],
      Brave: [`${pf}/BraveSoftware/Brave-Browser/Application/brave.exe`],
    },
    Utilities: {
      Everything: [`${pf}/Everything/Everything.exe`],
      "7-Zip": [`${pf}/7-Zip/7zFM.exe`],
    },
  };
}

// Start Menu shortcuts worth offering when no exe was found by pattern. Name → group.
const shortcuts = {
  "Autodesk Fusion": "3D & CAD",
  Betaflight: "Drones & printing",
  "ExpressLRS Configurator": "Drones & printing",
  "Creality Print*": "Drones & printing",
  "Android Studio": "Code",
  "GitHub Desktop": "Code",
  "Developer PowerShell for VS 2022": "Code",
  "blueCFD-Core terminal": "Engineering",
  "Gnuplot GUI": "Engineering",
  "Roblox Studio": "Code",
  "Oracle VirtualBox": "Code",
  Neovim: "Code",
  OneNote: "Documents",
  "Outlook (classic)": "Documents",
  Steam: "Media",
  Discord: "Media",
  Telegram: "Media",
  "Google Chrome": "Media",
  "Microsoft Edge": "Media",
};

function startMenu(env) {
  const roots = [
    join(
      env.ProgramData || "C:/ProgramData",
      "Microsoft/Windows/Start Menu/Programs",
    ),
    join(env.APPDATA || "", "Microsoft/Windows/Start Menu/Programs"),
  ];
  const out = new Map();
  const walk = (dir, depth) => {
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory() && depth < 3) walk(p, depth + 1);
      else if (e.isFile() && /\.lnk$/i.test(e.name)) {
        const name = basename(e.name, ".lnk");
        if (!out.has(name)) out.set(name, p);
      }
    }
  };
  roots.forEach((r) => walk(r, 0));
  return out;
}

function discoverApps(dirs, env = process.env) {
  const apps = {},
    groups = {};
  for (const [group, list] of Object.entries(catalog(dirs)))
    for (const [name, patterns] of Object.entries(list)) {
      // Installers put an app in Program Files (everyone) or AppData\Local\Programs (this user): try both.
      const both = patterns.flatMap((p) =>
        dirs.programs && p.startsWith(`${dirs.pf}/`)
          ? [p, dirs.programs + p.slice(dirs.pf.length)]
          : [p],
      );
      const found = both
        .map((p) => expand(p.replace(/\//g, "\\")))
        .find(Boolean);
      if (found) {
        apps[name] = found;
        groups[name] = group;
      }
    }
  const links = startMenu(env);
  for (const [want, group] of Object.entries(shortcuts)) {
    const re = new RegExp(
      "^" +
        want.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") +
        "$",
      "i",
    );
    const hit = [...links.keys()].find((n) => re.test(n));
    const label = hit?.replace(/\s+\d+(\.\d+)*$/, "");
    if (
      hit &&
      !apps[label] &&
      !Object.keys(apps).some((a) => a.toLowerCase() === label.toLowerCase())
    ) {
      apps[label] = links.get(hit);
      groups[label] = group;
    }
  }
  return { apps, groups };
}

module.exports = { discoverApps, expand };
