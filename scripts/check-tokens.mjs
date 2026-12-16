#!/usr/bin/env node
// ADR 0026: local pixel font, tokens, style and contrast. Node 20, no dependencies.
// Usage: node scripts/check-tokens.mjs        Prints TOKENS|STYLE|CONTRAST ok|fail and a JSON detail line each.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ui = join(root, "ui");
const read = (p) => readFileSync(p, "utf8");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const rel = (p) => relative(root, p).replaceAll("\\", "/");
const tokens = JSON.parse(read(join(ui, "src", "tokens.json")));
const files = walk(join(ui, "src"));
const srcFiles = files.filter((f) => /\.(ts|css)$/.test(f));
const cssPath = join(ui, "src", "styles.css");
const cssFiles = srcFiles.filter((file) => file.endsWith(".css"));
const css = cssFiles.map(read).join("\n");

let failed = false;
function report(name, problems, detail) {
  const ok = problems.length === 0;
  if (!ok) failed = true;
  console.log(`${name} ${ok ? "ok" : "fail"}`);
  console.log(JSON.stringify(ok ? detail ?? {} : { problems, ...(detail ?? {}) }));
}

// ---- TOKENS -----------------------------------------------------------------
{
  const problems = [];
  const expect = [
    ["color", "bg", "#0a0a0a"], ["color", "accent", "#c42b2b"], ["color", "accentStrong", "#e04848"],
    ["color", "accentDim", "#6e1a1a"], ["color", "accentFill", "#1a0d0d"],
    ["size", "radius", "8px"], ["size", "radiusCtl", "6px"], ["size", "radiusChip", "999px"], ["size", "hair", "1px"],
    ["size", "fsMeta", "12px"], ["size", "fsBody", "14px"], ["size", "fsTitle", "18px"],
    ["size", "fsHero", "clamp(32px,2.6vw,40px)"], ["size", "cardPad", "16px"], ["size", "gap", "12px"],
  ];
  for (const [group, key, value] of expect) {
    if (tokens[group]?.[key] !== value) problems.push(`${group}.${key} is ${tokens[group]?.[key]}, expected ${value}`);
  }
  const sans = tokens.font?.sans ?? "";
  if (!sans.startsWith('"Segoe UI Variable"')) problems.push('font.sans must start with "Segoe UI Variable"');
  const mono = tokens.font?.mono ?? "";
  if (!mono.startsWith('"Monocraft"')) problems.push('font.mono must start with "Monocraft"');
  if (!mono.includes("Consolas")) problems.push("font.mono must contain Consolas");
  if (!mono.includes("monospace")) problems.push("font.mono must contain monospace");
  for (const group of ["color", "scene", "font", "size", "contrastPairs"]) {
    if (!tokens[group]) problems.push(`missing group ${group}`);
  }
  const importers = files.filter((f) => f.endsWith(".ts") && /tokens\.json/.test(read(f))).map(rel);
  if (importers.length !== 1 || importers[0] !== "ui/src/theme.ts") {
    problems.push(`only ui/src/theme.ts may import tokens.json, found: ${importers.join(", ") || "none"}`);
  }
  // Every var(--x) in styles.css comes from a token, from the css itself or from a script.
  const kebab = (n) => n.replace(/[A-Z0-9]/g, (c) => "-" + c.toLowerCase());
  const known = new Set(Object.keys(tokens.font));
  for (const g of ["color", "size"]) for (const k of Object.keys(tokens[g])) known.add(kebab(k));
  for (const m of css.matchAll(/(--[\w-]+)\s*:/g)) known.add(m[1].slice(2));
  for (const f of srcFiles.filter((x) => x.endsWith(".ts"))) {
    for (const m of read(f).matchAll(/setProperty\(\s*["'`]--([\w-]+)/g)) known.add(m[1]);
  }
  const unknown = [...new Set([...css.matchAll(/var\(--([\w-]+)/g)].map((m) => m[1]))].filter((n) => !known.has(n));
  if (unknown.length) problems.push(`undefined custom properties: ${unknown.join(", ")}`);
  report("TOKENS", problems, { importers });
}

// ---- STYLE ------------------------------------------------------------------
{
  const problems = [];
  const fontFile = join(ui, "src", "fonts", "Monocraft.ttf");
  const license = join(ui, "src", "fonts", "OFL.txt");
  if (!existsSync(fontFile)) problems.push("Monocraft.ttf is missing");
  if (!existsSync(license) || !read(license).includes("SIL OPEN FONT LICENSE Version 1.1")) {
    problems.push("Monocraft's original OFL 1.1 license is missing");
  }
  const faces = cssFiles
    .flatMap((file) => [...read(file).matchAll(/@font-face\s*\{([^}]*)\}/g)].map((match) => ({ file, body: match[1] })));
  const fontFace = faces[0];
  if (faces.length !== 1 || fontFace.file !== cssPath
      || !/font-family:\s*"Monocraft"\s*;/.test(fontFace.body)
      || !/src:\s*url\("\.\/fonts\/Monocraft\.ttf"\)\s*format\("truetype"\)\s*;/.test(fontFace.body)
      || (fontFace.body.match(/url\s*\(/g) ?? []).length !== 1) {
    problems.push("expected only the local Monocraft @font-face in styles.css");
  }
  const hex = css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
  if (hex.length) problems.push(`Stylesheets have hex colors: ${[...new Set(hex)].join(", ")}`);
  const rgb = css.match(/rgba?\(/g) ?? [];
  if (rgb.length) problems.push(`Stylesheets have ${rgb.length} rgb()/rgba() colors`);

  const banned = "7de9fb 9cf1ff 111d2c 0b111a 16273a 1a2d42 eef7ff 2a4157 526e87 ffcd81 ffbc96 a6dfb7 ffaaa6 1b1f27 11141a 4f7cac 333b4a 4a5568 2c3340 333c4d 9cc4ff cbd9e7 a4b9cd f2c14e".split(" ");
  const bannedRe = new RegExp(`(#|0x)(${banned.join("|")})`, "i");
  const scanned = [...srcFiles, join(ui, "index.html")];
  for (const f of scanned) {
    const text = read(f);
    text.split(/\r?\n/).forEach((line, i) => {
      if (/https?:\/\//i.test(line.replaceAll("http://www.w3.org/2000/svg", ""))) {
        problems.push(`${rel(f)}:${i + 1} external URL`);
      }
      if (bannedRe.test(line)) problems.push(`${rel(f)}:${i + 1} banned color`);
      if (/createElement\(\s*["'`]style["'`]\s*\)/.test(line)) problems.push(`${rel(f)}:${i + 1} createElement("style")`);
      if (/Segoe/i.test(line)) problems.push(`${rel(f)}:${i + 1} Segoe`);
      const slotPulse = rel(f) === "ui/src/scene/hud-chat.css" && /^\s*animation-iteration-count: infinite;\s*$/.test(line);
      if (/infinite/i.test(line) && !slotPulse) problems.push(`${rel(f)}:${i + 1} infinite`);
    });
  }
  // Declaration rules, read on the css without comments.
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@font-face\s*\{[^}]*\}/g, "");
  const decls = [];
  for (const m of bare.matchAll(/(?:^|[;{}\s])(border-radius|font-family|font|box-shadow)\s*:\s*([^;}]*)/g)) {
    decls.push([m[1], m[2].trim()]);
  }
  for (const [prop, value] of decls) {
    if (prop === "border-radius" && !value.split(/\s+/).every((v) => v === "0" || v === "50%" || v.startsWith("var(--radius"))) {
      problems.push(`border-radius: ${value}`);
    }
    if (prop === "font" || prop === "font-family") {
      const font = value.replace(/\s*!important$/i, "").trim();
      const token = prop === "font-family" ? /^var\(--(?:sans|mono)\)$/ : /(?:^|\s)var\(--(?:sans|mono)\)$/;
      if (font !== "inherit" && !token.test(font)) problems.push(prop + ": " + value);
    }
    if (prop === "box-shadow" && !(value.includes("--accent-glow") || value === "none")) {
      problems.push(`box-shadow: ${value}`);
    }
  }
  report("STYLE", problems, { declarationsChecked: decls.length, filesScanned: scanned.length });
}

// ---- CONTRAST ---------------------------------------------------------------
{
  const problems = [];
  const lookup = (name) => tokens.color[name] ?? tokens.scene[name];
  const channel = (v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const luminance = (hex) => {
    const n = parseInt(hex.slice(1, 7), 16); // 8-digit hex is compared on its RGB
    const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => channel(c / 255));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const ratios = {};
  for (const [kind, min] of [["text", 4.5], ["ui", 3.0]]) {
    for (const [fg, bg] of tokens.contrastPairs[kind]) {
      const a = lookup(fg);
      const b = lookup(bg);
      if (!a || !b) {
        problems.push(`unknown token in pair ${fg}/${bg}`);
        continue;
      }
      const r = ratio(a, b);
      ratios[`${kind}:${fg}/${bg}`] = Number(r.toFixed(2));
      if (r < min) problems.push(`${kind} ${fg}/${bg} is ${r.toFixed(2)}, needs ${min}`);
    }
  }
  report("CONTRAST", problems, { ratios });
}

process.exit(failed ? 1 : 0);
