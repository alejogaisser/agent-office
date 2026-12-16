type PortraitRole = "main" | "architect" | "coder" | "tester" | "debugger" | "docs" | "explore" | "general";

interface Palette {
  background: string;
  dark: string;
  light: string;
  skin: string;
  shade: string;
}

// Original 16 px sprites. The strong colors belong to clothing, independent of agent state.
const palettes: Record<PortraitRole, Palette> = {
  main: { background: "#29433f", dark: "#26332d", light: "#dbb260", skin: "#dfb38d", shade: "#a47559" },
  architect: { background: "#2f4255", dark: "#374c70", light: "#aac6df", skin: "#c29472", shade: "#8f5e44" },
  coder: { background: "#254642", dark: "#275b4e", light: "#89c69d", skin: "#e1b394", shade: "#a67457" },
  tester: { background: "#564323", dark: "#7e652e", light: "#f0ca71", skin: "#d99a68", shade: "#9c6141" },
  debugger: { background: "#443753", dark: "#5a4480", light: "#c6a0e1", skin: "#e7bfa2", shade: "#a77865" },
  docs: { background: "#465141", dark: "#596043", light: "#f1ddb0", skin: "#a87f64", shade: "#775341" },
  explore: { background: "#2a4649", dark: "#2f626c", light: "#8ed9d8", skin: "#c28b65", shade: "#89573d" },
  general: { background: "#424954", dark: "#515461", light: "#b5c4d1", skin: "#d5ae87", shade: "#906953" },
};

const aliases: Readonly<Record<string, PortraitRole>> = {
  main: "main",
  architect: "architect",
  plan: "architect",
  "software-architect": "architect",
  coder: "coder",
  engineer: "coder",
  "software-engineer": "coder",
  tester: "tester",
  qa: "tester",
  "software-test-engineer": "tester",
  debugger: "debugger",
  "software-debugger": "debugger",
  docs: "docs",
  "docs-writer": "docs",
  "software-docs-writer": "docs",
  explore: "explore",
  explorer: "explore",
};

export function portrait(roleKey: string): HTMLCanvasElement {
  const key = roleKey.toLowerCase();
  const role = Object.hasOwn(aliases, key) ? aliases[key] : "general";
  const p = palettes[role];
  const face = document.createElement("canvas");
  face.className = "voxel-portrait";
  face.width = face.height = 16;
  face.setAttribute("aria-hidden", "true");
  const ctx = face.getContext("2d");
  if (!ctx) return face;

  const ink = "#1b2027";
  const px = (x: number, y: number, width: number, height: number, color: string): void => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, width, height);
  };

  px(0, 0, 16, 16, p.background);
  px(2, 13, 12, 3, ink);
  px(3, 14, 10, 2, p.dark);
  px(5, 14, 5, 1, p.light);
  px(4, 3, 8, 10, ink);
  px(5, 5, 6, 7, p.skin);
  px(10, 5, 1, 7, p.shade);
  px(6, 11, 4, 1, p.shade);
  px(7, 10, 2, 1, p.shade);
  px(6, 8, 1, 1, ink);
  px(9, 8, 1, 1, ink);
  px(5, 4, 6, 2, p.dark);

  switch (role) {
    case "main":
      px(3, 5, 10, 1, p.light);
      px(5, 2, 6, 3, p.dark);
      px(6, 3, 4, 1, p.light);
      px(6, 11, 4, 1, p.dark);
      break;
    case "architect":
      px(4, 4, 8, 2, p.light);
      px(5, 3, 6, 1, p.light);
      px(3, 6, 10, 1, p.dark);
      break;
    case "coder":
      px(4, 4, 2, 7, p.dark);
      px(10, 4, 2, 6, p.dark);
      px(5, 8, 6, 1, p.light);
      px(6, 8, 1, 1, ink);
      px(9, 8, 1, 1, ink);
      break;
    case "tester":
      px(4, 3, 8, 3, p.light);
      px(7, 2, 2, 2, p.light);
      px(3, 6, 10, 1, p.dark);
      break;
    case "debugger":
      px(3, 6, 2, 4, p.dark);
      px(11, 6, 2, 4, p.dark);
      px(4, 8, 8, 1, p.dark);
      px(6, 8, 1, 1, p.light);
      px(9, 8, 1, 1, p.light);
      px(5, 10, 2, 1, p.dark);
      break;
    case "docs":
      px(5, 6, 2, 1, p.dark);
      px(9, 6, 2, 1, p.dark);
      px(5, 8, 6, 1, p.dark);
      px(6, 9, 1, 1, p.light);
      px(9, 9, 1, 1, p.light);
      break;
    case "explore":
      px(4, 3, 7, 2, p.dark);
      px(3, 5, 10, 2, p.light);
      px(5, 11, 6, 2, p.dark);
      break;
  }
  return face;
}
