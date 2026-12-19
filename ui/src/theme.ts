// ADR 0018 and 0020: the single entry point of the design tokens. tokens.json is the only source;
// this module maps it to CSS custom properties. It must be imported first.
import tokens from "./tokens.json";

export const TOKENS = tokens;

/** `fsLabel` to `--fs-label`. */
function kebab(name: string): string {
  return name.replace(/[A-Z0-9]/g, (c) => "-" + c.toLowerCase());
}

/** Sets every color, size and font as a CSS custom property (`color.accentStrong` -> `--accent-strong`). */
export function applyCssTokens(root: HTMLElement = document.documentElement): void {
  for (const [name, value] of Object.entries(tokens.color)) root.style.setProperty("--" + kebab(name), value);
  for (const [name, value] of Object.entries(tokens.size)) root.style.setProperty("--" + kebab(name), value);
  root.style.setProperty("--sans", tokens.font.sans);
  root.style.setProperty("--mono", tokens.font.mono);
}

applyCssTokens();
