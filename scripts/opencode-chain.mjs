// The sessions of OpenCode as the app gets them (docs/plan/etapa-3-ia-en-islas.md): the deltas that the reader and the
// worker made out of an invented base, over the real store. The file is made by the tests of Rust, never by hand (see
// `crates/office-core/tests/opencode_contract.rs`).
import { readFileSync } from "node:fs";

const FILE = new URL("../crates/office-core/tests/fixtures/opencode/deltas.json", import.meta.url);
export const CHAIN = JSON.parse(readFileSync(FILE, "utf8"));

/** A case up to one of its steps, or whole: the store, its session, the hour, and each delta as `see` finds it. */
export function chain(Store, name, step = CHAIN[name].length - 1, see = () => {}) {
  if (!CHAIN[name]?.[step]) throw new Error(`the chain has no ${name} ${step}`);
  const store = new Store();
  store.load({ generatedAt: CHAIN[name][0].at, sessions: [], error: null });
  for (const { at, delta } of CHAIN[name].slice(0, step + 1)) {
    store.apply(structuredClone(delta));
    see(store, delta, at);
  }
  return { store, at: CHAIN[name][step].at, s: store.selected() };
}
