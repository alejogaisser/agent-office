// Runs the GLSL of the scene in Node, for the tests to look at what a shader works out and not at how it is written. It knows the part
// of the language our shaders and the few lines of three around them use; anything else is an error, never a guess.
//
// Numbers are numbers (in double precision), a `uint` is a BigInt of 32 bits, a vector is an array and a matrix an array of its columns.

const u32 = (n) => BigInt.asUintN(32, typeof n === "bigint" ? n : BigInt(Math.trunc(n)));
const each = (fn) => (...args) => {
  const size = Math.max(...args.map((arg) => (Array.isArray(arg) ? arg.length : 0)));
  if (args.some((arg) => Array.isArray(arg) && arg.length !== size)) throw new Error("GLSL: vectores de distinto largo");
  return size ? Array.from({ length: size }, (_, i) => fn(...args.map((arg) => (Array.isArray(arg) ? arg[i] : arg)))) : fn(...args);
};
const isMatrix = (value) => Array.isArray(value) && Array.isArray(value[0]);
const vector = (size, cast) => (...args) => {
  const all = args.flat();
  if (all.length === 1) return Array(size).fill(cast(all[0]));
  if (args.length === 1 ? all.length < size : all.length !== size) throw new Error(`GLSL: un vector de ${size} con ${all.length} números`);
  return all.slice(0, size).map(cast);
};
const BUILT_IN = {
  float: Number, int: (n) => Math.trunc(Number(n)), uint: u32, vec2: vector(2, Number), vec3: vector(3, Number), vec4: vector(4, Number),
  ivec3: vector(3, (n) => Math.trunc(Number(n))), uvec3: vector(3, u32), mat3: (m) => m.slice(0, 3).map((column) => column.slice(0, 3)),
  abs: each(Math.abs), sign: each(Math.sign), floor: each(Math.floor), sin: each(Math.sin), min: each(Math.min), max: each(Math.max),
};
const times = (m, v) => m[0].map((_, row) => m.reduce((sum, column, i) => sum + column[row] * v[i], 0));
const arithmetic = (fn) => each((a, b) => {
  if (typeof a !== typeof b) throw new Error("GLSL: un uint con otra clase de número");
  return typeof a === "bigint" ? u32(fn(a, b)) : fn(a, b);
});
const multiply = arithmetic((a, b) => a * b);
const OPERATORS = [{ "||": (a, b) => a || b }, { "&&": (a, b) => a && b }, { "|": arithmetic((a, b) => a | b) }, { "^": arithmetic((a, b) => a ^ b) }, { "&": arithmetic((a, b) => a & b) },
  { "==": (a, b) => a === b, "!=": (a, b) => a !== b }, { "<": (a, b) => a < b, ">": (a, b) => a > b, "<=": (a, b) => a <= b, ">=": (a, b) => a >= b },
  { "<<": arithmetic((a, b) => a << b), ">>": arithmetic((a, b) => a >> b) }, { "+": arithmetic((a, b) => a + b), "-": arithmetic((a, b) => a - b) },
  { "*": (a, b) => (isMatrix(a) ? isMatrix(b) ? b.map((column) => times(a, column)) : times(a, b) : multiply(a, b)), "/": arithmetic((a, b) => a / b) }];
const TYPES = /^(?:void|float|int|uint|bool|[iu]?vec[234]|mat[34])$/, QUALIFIERS = /^(?:const|flat|highp|varying|uniform|attribute|in)$/;

/** Leaves the lines `defines` lets through. `chunks`: the text of the `#include` that count; the rest are left out. */
function preprocess(text, defines, chunks) {
  const whole = text.replace(/#include <(\w+)>/g, (_, name) => chunks[name] ?? "").replace(/\/\/.*$/gm, ""), out = [], open = [];
  for (const line of whole.split("\n")) {
    const [, word, rest] = line.match(/^\s*#(\w+)\s*(.*?)\s*$/) ?? [];
    const holds = () => { const [, name, value] = rest.match(/^(\w+) == (\w+)$/) ?? []; if (!name) throw new Error(`GLSL: ${line}`); return String(defines[name]) === value; };
    if (word === "ifdef" || word === "ifndef" || word === "if") { const now = word === "if" ? holds() : rest in defines === (word === "ifdef"); open.push({ now, met: now }); }
    else if (word === "elif") { const top = open.at(-1); top.now = !top.met && holds(); top.met ||= top.now; }
    else if (word === "else") { const top = open.at(-1); top.now = !top.met; }
    else if (word === "endif") open.pop();
    else if (open.every(({ now }) => now) && word !== "define") out.push(line);
  }
  return out.join("\n");
}

/** `run(values)` runs `main` with the attributes, uniforms and varyings of `values` and gives back every variable there is after it, or `null` if it was discarded; `call(name, ...args)`, a function of the shader. */
export function compileGlsl(source, { defines = {}, chunks = {} } = {}) {
  const text = preprocess(source, defines, chunks), tokens = text.match(/0x[\da-f]+u?|(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?u?|\w+|[-+*/]=|[<>=!]=|<<|>>|&&|\|\||\S/gi) ?? [];
  let at = 0;
  const peek = (value) => tokens[at] === value, take = (value) => { if (value !== undefined && !peek(value)) throw new Error(`GLSL: «${tokens.slice(Math.max(0, at - 6), at + 3).join(" ")}», y va ${value}`); return tokens[at++]; };
  const skip = (value) => peek(value) && Boolean(take());
  const list = (end, one) => { const out = []; while (!skip(end)) { out.push(one()); if (!peek(end)) take(","); } return out; };
  const functions = new Map(), swizzle = (name) => [...name].map((letter) => { const i = "xyzw".indexOf(letter) + 1 || "rgba".indexOf(letter) + 1; if (!i) throw new Error(`GLSL: .${name}`); return i - 1; });
  const call = (name, args, env) => {
    const own = functions.get(name);
    if (!own) { if (!Object.hasOwn(BUILT_IN, name)) throw new Error(`GLSL: no conoce ${name}()`); return BUILT_IN[name](...args); }
    const inner = Object.create(env.globals, { globals: { value: env.globals } });
    own.names.forEach((parameter, i) => define(inner, parameter, args[i]));
    return own.body(inner)?.value;
  };
  const define = (env, name, value) => Object.defineProperty(env, name, { value, writable: true, enumerable: true, configurable: true });
  const read = (env, name) => { if (!(name in env)) throw new Error(`GLSL: ${name} no tiene valor`); return env[name]; };
  function primary() {
    const token = take();
    if (token === "(") { const inner = expression(); take(")"); return inner; }
    if (token === "-") { const inner = postfix(); return (env) => each((n) => -n)(inner(env)); }
    if (token === "!") { const inner = postfix(); return (env) => !inner(env); }
    if (/^[\d.]/.test(token)) { const value = token.endsWith("u") ? u32(BigInt(token.slice(0, -1))) : Number(token); return () => value; }
    if (token === "true" || token === "false") return () => token === "true";
    if (!/^[a-z_]\w*$/i.test(token)) throw new Error(`GLSL: «${tokens.slice(Math.max(0, at - 6), at + 3).join(" ")}»`);
    if (skip("(")) { const args = list(")", expression); return (env) => call(token, args.map((arg) => arg(env)), env); }
    return (env) => read(env, token);
  }
  function postfix() {
    let value = primary();
    for (;;) {
      const inner = value;
      if (skip(".")) { const places = swizzle(take()); value = (env) => { const all = inner(env); return places.length === 1 ? all[places[0]] : places.map((i) => all[i]); }; }
      else if (skip("[")) { const place = expression(); take("]"); value = (env) => inner(env)[Number(place(env))]; }
      else return value;
    }
  }
  function binary(level) {
    if (level === OPERATORS.length) return postfix();
    let value = binary(level + 1);
    while (Object.hasOwn(OPERATORS[level], tokens[at] ?? "")) { const work = OPERATORS[level][take()], a = value, b = binary(level + 1); value = (env) => work(a(env), b(env)); }
    return value;
  }
  function expression() {
    const test = binary(0);
    if (!skip("?")) return test;
    const yes = expression();
    take(":");
    const no = expression();
    return (env) => (test(env) ? yes(env) : no(env));
  }
  /** `float a = 1.0, b;`, after its type. */
  function declaration() {
    const made = [];
    do { const name = take(), value = skip("=") ? expression() : null; made.push([name, value]); } while (skip(","));
    take(";");
    return (env) => { for (const [name, value] of made) if (value || !(name in env)) define(env, name, value ? value(env) : undefined); };
  }
  function block() {
    take("{");
    const all = [];
    while (!skip("}")) all.push(statement());
    return (env) => { for (const one of all) { const end = one(env); if (end) return end; } };
  }
  function statement() {
    if (peek("{")) return block();
    if (skip("if")) {
      take("(");
      const test = expression();
      take(")");
      const yes = statement(), no = skip("else") ? statement() : null;
      return (env) => (test(env) ? yes(env) : no?.(env));
    }
    if (skip("return")) { const value = peek(";") ? () => undefined : expression(); take(";"); return (env) => ({ value: value(env) }); }
    if (skip("discard")) { take(";"); return () => ({ discarded: true }); }
    while (QUALIFIERS.test(tokens[at])) take();
    if (TYPES.test(tokens[at]) && tokens[at + 1] !== "(") { take(); return declaration(); }
    if (tokens[at + 1] === "(") { const value = expression(); take(";"); return (env) => { value(env); }; }
    const name = take(), places = skip(".") ? swizzle(take()) : null, operator = take(), value = expression();
    take(";");
    if (!/^[-+*/]?=$/.test(operator)) throw new Error(`GLSL: ${name} ${operator}`);
    const work = operator === "=" ? (_, now) => now : OPERATORS.find((group) => Object.hasOwn(group, operator[0]))[operator[0]];
    return (env) => {
      let holder = env; // the variable of the function, or else the one of the shader
      while (!Object.hasOwn(holder, name)) { holder = Object.getPrototypeOf(holder); if (!holder) { holder = env.globals; break; } }
      const now = value(env);
      if (!places) { define(holder, name, work(holder[name], now)); return; }
      const next = [...read(env, name)], part = work(places.map((i) => next[i]), now);
      places.forEach((i, k) => { next[i] = Array.isArray(part) ? part[k] : part; });
      define(holder, name, next);
    };
  }
  while (at < tokens.length) {
    while (QUALIFIERS.test(tokens[at])) take();
    if (!TYPES.test(tokens[at])) throw new Error(`GLSL: «${tokens.slice(at, at + 5).join(" ")}» fuera de una función`);
    take();
    if (tokens[at + 1] === "(") {
      const name = take();
      take("(");
      const names = list(")", () => { while (QUALIFIERS.test(tokens[at])) take(); take(); return take(); });
      functions.set(name, { names, body: block() });
    } else {
      do { take(); if (skip("[")) { expression(); take("]"); } } while (skip(","));
      take(";");
    }
  }
  const fresh = (values) => { const env = Object.create(null); Object.assign(env, values); Object.defineProperty(env, "globals", { value: env }); return env; };
  return {
    run(values) { const env = fresh(values); return functions.get("main").body(env)?.discarded ? null : env; },
    call: (name, ...args) => call(name, args, fresh({})),
  };
}
