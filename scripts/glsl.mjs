// Runs the GLSL of the scene in Node, for the tests to look at what a shader works out and not at how it is written. It knows the part
// of the language our shaders and the few lines of three around them use; anything else is an error, never a guess.
//
// It is as strict as the card: every name is declared before it is used, every type is the one that goes there (GLSL ES 3.00 converts
// nothing on its own), and whatever is wrong stops `compileGlsl`, also in a branch nobody runs.
//
// When it runs, a `float` is a number in double precision (the card has 32 bits: that is the one difference), an `int` a whole number of
// 32 bits, a `uint` a BigInt of 32 bits, a vector is an array and a matrix an array of its columns.

const u32 = (n) => BigInt.asUintN(32, n);
const each = (fn) => (...args) => {
  const size = Math.max(...args.map((arg) => (Array.isArray(arg) ? arg.length : 0)));
  return size ? Array.from({ length: size }, (_, i) => fn(...args.map((arg) => (Array.isArray(arg) ? arg[i] : arg)))) : fn(...args);
};

/** Type → the kind of its numbers and how many of them (of columns, in a matrix). */
const TYPES = new Map([["void", ["void", 0]], ["bool", ["bool", 1]], ["float", ["float", 1]], ["int", ["int", 1]], ["uint", ["uint", 1]], ["mat3", ["mat", 3]], ["mat4", ["mat", 4]],
  ...[2, 3, 4].flatMap((n) => [[`vec${n}`, ["float", n]], [`ivec${n}`, ["int", n]], [`uvec${n}`, ["uint", n]]])]);
const typeOf = (kind, size) => (size === 1 ? kind : `${{ float: "", int: "i", uint: "u" }[kind]}vec${size}`);
/** Words that are not a name for anything (GLSL ES 3.00, 3.8); the types this file knows are in `TYPES`. */
const RESERVED = new Set(`const uniform layout centroid flat smooth break continue do for while switch case default if else in out inout true false invariant
  discard return mat2 mat2x2 mat2x3 mat2x4 mat3x2 mat3x3 mat3x4 mat4x2 mat4x3 mat4x4 bvec2 bvec3 bvec4 precision highp mediump lowp struct attribute varying coherent
  volatile restrict readonly writeonly resource atomic_uint noperspective patch sample subroutine common partition active asm class union enum typedef template this
  goto inline noinline public static extern external interface long short double half fixed unsigned superp input output filter sizeof cast namespace using
  sampler2D sampler3D samplerCube sampler2DArray sampler2DShadow samplerCubeShadow sampler2DArrayShadow isampler2D usampler2D`.split(/\s+/));

const nothing = (what) => { throw new Error(`GLSL: ${what} no está definido`); };
/** One number of a kind as one of another, that a shader only does when it is asked to: `int(a)`. */
const CONVERT = {
  float: { float: (n) => n, int: (n) => n, uint: Number, bool: Number },
  int: { float: (n) => (Math.abs(Math.trunc(n)) < 2 ** 31 ? Math.trunc(n) : nothing(`int(${n})`)), int: (n) => n, uint: (n) => Number(BigInt.asIntN(32, n)), bool: Number },
  uint: { float: (n) => (n >= 0 && n < 2 ** 32 ? BigInt(Math.trunc(n)) : nothing(`uint(${n})`)), int: (n) => u32(BigInt(n)), uint: (n) => n, bool: BigInt },
};
const NUMBERS = {
  float: { "+": (a, b) => a + b, "-": (a, b) => a - b, "*": (a, b) => a * b, "/": (a, b) => a / b },
  int: { "+": (a, b) => (a + b) | 0, "-": (a, b) => (a - b) | 0, "*": Math.imul, "/": (a, b) => (b === 0 ? nothing(`${a} / 0`) : (a / b) | 0), "&": (a, b) => a & b, "|": (a, b) => a | b, "^": (a, b) => a ^ b },
  uint: { "+": (a, b) => u32(a + b), "-": (a, b) => u32(a - b), "*": (a, b) => u32(a * b), "/": (a, b) => (b === 0n ? nothing(`${a}u / 0u`) : a / b), "&": (a, b) => a & b, "|": (a, b) => a | b, "^": (a, b) => a ^ b },
};
const COMPARE = { "==": (a, b) => a === b, "!=": (a, b) => a !== b, "<": (a, b) => a < b, ">": (a, b) => a > b, "<=": (a, b) => a <= b, ">=": (a, b) => a >= b };
const shift = (left) => (a, by) => {
  const n = Number(by);
  if (n < 0 || n > 31) nothing(`correr ${n} bits`);
  if (typeof a === "bigint") return u32(left ? a << BigInt(n) : a >> BigInt(n));
  return left ? a << n : a >> n;
};
const SHIFT = { "<<": shift(true), ">>": shift(false) };
/** From the one that is worked out last. */
const LEVELS = [["||"], ["&&"], ["|"], ["^"], ["&"], ["==", "!="], ["<", ">", "<=", ">="], ["<<", ">>"], ["+", "-"], ["*", "/"]];
const times = (m, v) => m[0].map((_, row) => m.reduce((sum, column, i) => sum + column[row] * v[i], 0));

/** The functions of the language our shaders use, on floats and vectors of them. */
const BUILT_IN = { abs: [1, Math.abs], sign: [1, Math.sign], floor: [1, Math.floor], sin: [1, Math.sin], min: [2, Math.min], max: [2, Math.max] };

/** Leaves the lines `defines` lets through. `chunks`: the texts three has for an `#include`; the ones of `includes` count and the rest are left out. */
function preprocess(source, defines, chunks, includes) {
  const known = { ...defines }, out = [], open = [];
  const text = source.replace(/#include <(\w+)>/g, (line, name) => {
    if (!Object.hasOwn(chunks, name)) throw new Error(`GLSL: ${line} no existe`);
    return includes.includes(name) ? chunks[name] : "";
  }).replace(/\/\/.*$/gm, "");
  for (const line of text.split("\n")) {
    const [, word, rest] = line.match(/^\s*#\s*(\w+)\s*(.*?)\s*$/) ?? [], top = open.at(-1), wrong = () => { throw new Error(`GLSL: no conoce «${line.trim()}»`); };
    const holds = () => {
      const [, name, value] = rest.match(/^(\w+) == (\w+)$/) ?? [];
      if (!name || !Object.hasOwn(known, name)) wrong();
      return String(known[name]) === value;
    };
    if (word === "ifdef" || word === "ifndef" || word === "if") {
      const seen = open.every(({ now }) => now), now = seen && (word === "if" ? holds() : /^\w+$/.test(rest) ? Object.hasOwn(known, rest) === (word === "ifdef") : wrong());
      open.push({ now, met: now || !seen });
    } else if (word === "elif" || word === "else" || word === "endif") {
      if (!top) wrong();
      if (word === "endif") open.pop();
      else {
        top.now = !top.met && (word === "else" || holds());
        top.met ||= top.now;
      }
    } else if (open.every(({ now }) => now)) {
      if (word === "define" && /^\w+$/.test(rest)) known[rest] = "";
      else if (word) wrong();
      else out.push(line);
    }
  }
  if (open.length) throw new Error("GLSL: falta un #endif");
  return out.join("\n");
}

/**
 * A shader of `stage` ("vertex" or "fragment"), or an error if the card would not take it. `declared`: the declarations three puts in
 * front of it, and the ones of the chunks that are left out, in GLSL; a name that is not there or in the shader does not exist.
 * `run(values)` runs `main` with the attributes, uniforms and varyings of `values` and gives back the variables of the shader and the
 * ones of `main`, or `null` if it was discarded; `call(name, ...args)`, a function of the shader.
 */
export function compileGlsl(source, { stage, declared = "", defines = {}, chunks = {}, includes = [] }) {
  if (stage !== "vertex" && stage !== "fragment") throw new Error(`GLSL: «${stage}» es vertex o fragment`);
  const DISCARDED = {}, functions = new Map(), scopes = [new Map()];
  let tokens = [], at = 0, ours = false, slots = 0, inside = null;

  const near = () => `«${tokens.slice(Math.max(0, at - 8), at + 3).join(" ")}»`;
  const fail = (what) => { throw new Error(`GLSL: ${what}, en ${near()}`); };
  const peek = (value) => tokens[at] === value;
  const take = (value) => {
    if (at >= tokens.length) fail("se corta");
    if (value !== undefined && !peek(value)) fail(`va «${value}» y está «${tokens[at]}»`);
    return tokens[at++];
  };
  const skip = (value) => peek(value) && Boolean(take());
  const list = (one) => { const out = []; if (skip(")")) return out; do out.push(one()); while (skip(",")); take(")"); return out; };

  // --- names ---
  const lookup = (name) => { for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].has(name)) return scopes[i].get(name); return null; };
  function newName() {
    const name = take();
    if (!/^[a-z_]\w*$/i.test(name) || RESERVED.has(name) || TYPES.has(name) || (ours && name.startsWith("gl_"))) fail(`«${name}» no puede ser un nombre`);
    return name;
  }
  /** `input`: its value comes from outside, and the shader does not change it. */
  function declare(type, name, input = false) {
    const scope = scopes.at(-1), global = scopes.length === 1;
    if (type === "void") fail(`${name} es void`);
    if (scope.has(name) || (global && functions.has(name))) fail(`${name} ya está declarado`);
    const variable = { type, name, input, global, slot: global ? name : `${name} ${slots++}` };
    scope.set(name, variable);
    return variable;
  }
  function known(name) {
    const variable = lookup(name);
    if (!variable) fail(`${name} no está declarado`);
    return variable;
  }
  const place = ({ global }) => (global ? (globals) => globals : (_, locals) => locals);
  function reader(variable) {
    const { name, slot } = variable, from = place(variable);
    return (globals, locals) => { const holder = from(globals, locals); if (!(slot in holder)) throw new Error(`GLSL: ${name} no tiene valor`); return holder[slot]; };
  }
  /** The places of `.xz` in a vector of `type`. */
  function swizzle(type) {
    const name = take(), [kind, size] = TYPES.get(type), letters = ["xyzw", "rgba"].find((all) => [...name].every((letter) => all.includes(letter)));
    if (!letters || name.length > 4 || kind === "mat" || size < 2) fail(`.${name} de ${type}`);
    const places = [...name].map((letter) => letters.indexOf(letter));
    if (places.some((i) => i >= size)) fail(`.${name} de ${type}`);
    return { places, type: typeOf(kind, places.length) };
  }

  // --- expressions: each one is `{ type, run(globals, locals) }`, and its type is known before anything runs ---
  function combine(op, a, b) {
    const [kindA, sizeA] = TYPES.get(a.type), [kindB, sizeB] = TYPES.get(b.type), wrong = () => fail(`no existe ${a.type} ${op} ${b.type}`);
    const make = (type, work) => ({ type, run: (globals, locals) => work(a.run(globals, locals), b.run(globals, locals)) });
    if (op === "&&" || op === "||") {
      if (a.type !== "bool" || b.type !== "bool") wrong();
      return { type: "bool", run: op === "&&" ? (globals, locals) => a.run(globals, locals) && b.run(globals, locals) : (globals, locals) => a.run(globals, locals) || b.run(globals, locals) };
    }
    if (Object.hasOwn(COMPARE, op)) {
      if (a.type !== b.type || sizeA !== 1 || (kindA === "bool" && op !== "==" && op !== "!=")) wrong();
      return make("bool", COMPARE[op]);
    }
    if (kindA === "mat" || kindB === "mat") {
      if (op !== "*" || kindA !== "mat" || sizeA !== sizeB || (kindB !== "mat" && kindB !== "float")) wrong();
      return make(b.type, kindB === "mat" ? (m, n) => n.map((column) => times(m, column)) : times);
    }
    if (Object.hasOwn(SHIFT, op)) { // the only one that takes an int and a uint
      const whole = (kind) => kind === "int" || kind === "uint";
      if (!whole(kindA) || !whole(kindB) || (sizeB !== 1 && sizeB !== sizeA)) wrong();
      return make(a.type, each(SHIFT[op]));
    }
    const work = NUMBERS[kindA]?.[op];
    if (!work || kindA !== kindB || (sizeA !== sizeB && sizeA !== 1 && sizeB !== 1)) wrong();
    return make(sizeA === 1 ? b.type : a.type, each(work));
  }
  /** `vec3(a, 1.0)`: from numbers of any kind. */
  function construct(type, args) {
    const [kind, size] = TYPES.get(type), from = args.map((arg) => TYPES.get(arg.type)), total = from.reduce((sum, [, n]) => sum + n, 0), wrong = () => fail(`no conoce ${type}(${args.map((arg) => arg.type).join(", ")})`);
    if (type === "mat3" && args.length === 1 && args[0].type === "mat4") return { type, run: (globals, locals) => args[0].run(globals, locals).slice(0, 3).map((column) => column.slice(0, 3)) };
    if (!Object.hasOwn(CONVERT, kind) || !args.length || from.some(([one]) => !Object.hasOwn(CONVERT[kind], one))) wrong();
    if (args.length === 1 ? total !== 1 && (size === 1 || total < size) : total !== size) wrong();
    const casts = from.map(([one]) => each(CONVERT[kind][one]));
    return { type, run: (globals, locals) => {
      const all = args.flatMap((arg, i) => casts[i](arg.run(globals, locals)));
      if (size === 1) return all[0];
      return all.length === 1 ? Array(size).fill(all[0]) : all.slice(0, size);
    } };
  }
  function call(name, args) {
    const types = args.map((arg) => arg.type), wrong = () => fail(`no existe ${name}(${types.join(", ")})`);
    if (lookup(name)) fail(`${name} es una variable`);
    if (Object.hasOwn(BUILT_IN, name)) {
      const [count, work] = BUILT_IN[name];
      if (types.length !== count || types.some((type) => TYPES.get(type)[0] !== "float") || (count === 2 && types[1] !== types[0] && types[1] !== "float")) wrong();
      const all = each(work);
      return { type: types[0], run: (globals, locals) => all(...args.map((arg) => arg.run(globals, locals))) };
    }
    const own = functions.get(name);
    if (!own) fail(`no conoce ${name}()`);
    if (own.parameters.map(({ type }) => type).join() !== types.join()) wrong();
    return { type: own.type, run: (globals, locals) => own.run(globals, args.map((arg) => arg.run(globals, locals))) };
  }
  function literal(token) {
    if (/^(?:\d+\.\d*|\.\d+|\d+(?=e))(?:e[-+]?\d+)?$/i.test(token)) { const value = Number(token); return { type: "float", run: () => value }; }
    if (!/^(?:0x[\da-f]+|0|[1-9]\d*)u?$/i.test(token)) fail(`«${token}» no es un número que conozca`);
    const unsigned = /u$/i.test(token), whole = BigInt(token.replace(/u$/i, ""));
    if (whole !== u32(whole)) fail(`${token} no entra en 32 bits`);
    const value = unsigned ? whole : Number(BigInt.asIntN(32, whole));
    return { type: unsigned ? "uint" : "int", run: () => value, whole: Number(whole) };
  }
  function primary() {
    const token = take();
    if (token === "(") { const inner = expression(); take(")"); return inner; }
    if (token === "-") {
      const inner = postfix(), [kind] = TYPES.get(inner.type);
      if (!Object.hasOwn(NUMBERS, kind)) fail(`no existe -${inner.type}`);
      const opposite = each(kind === "float" ? (n) => -n : kind === "int" ? (n) => -n | 0 : (n) => u32(-n));
      return { type: inner.type, run: (globals, locals) => opposite(inner.run(globals, locals)) };
    }
    if (token === "!") {
      const inner = postfix();
      if (inner.type !== "bool") fail(`no existe !${inner.type}`);
      return { type: "bool", run: (globals, locals) => !inner.run(globals, locals) };
    }
    if (/^[.\d]/.test(token) && token !== ".") return literal(token);
    if (token === "true" || token === "false") return { type: "bool", run: () => token === "true" };
    if (!/^[a-z_]\w*$/i.test(token) || RESERVED.has(token)) fail(`«${token}» no va acá`);
    if (skip("(")) { const args = list(expression); return TYPES.has(token) ? construct(token, args) : call(token, args); }
    const variable = known(token);
    return { type: variable.type, run: reader(variable) };
  }
  function postfix() {
    let value = primary();
    for (;;) {
      const inner = value, [kind, size] = TYPES.get(inner.type);
      if (skip(".")) {
        const { places, type } = swizzle(inner.type);
        value = { type, run: (globals, locals) => { const all = inner.run(globals, locals); return places.length === 1 ? all[places[0]] : places.map((i) => all[i]); } };
      } else if (skip("[")) {
        const index = expression();
        take("]");
        if (size < 2 || (index.type !== "int" && index.type !== "uint") || index.whole >= size) fail(`no existe ${inner.type}[${index.whole ?? index.type}]`);
        value = { type: kind === "mat" ? typeOf("float", size) : kind, run: (globals, locals) => { const i = Number(index.run(globals, locals)); return i >= 0 && i < size ? inner.run(globals, locals)[i] : nothing(`${inner.type}[${i}]`); } };
      } else return value;
    }
  }
  function binary(level) {
    if (level === LEVELS.length) return postfix();
    let value = binary(level + 1);
    while (LEVELS[level].includes(tokens[at])) { const op = take(); value = combine(op, value, binary(level + 1)); }
    return value;
  }
  const isTest = ({ type }) => { if (type !== "bool") fail(`una condición es bool y es ${type}`); };
  function expression() {
    const test = binary(0);
    if (!skip("?")) return test;
    isTest(test);
    const yes = expression();
    take(":");
    const no = expression();
    if (yes.type !== no.type || yes.type === "void") fail(`no existe ? ${yes.type} : ${no.type}`);
    return { type: yes.type, run: (globals, locals) => (test.run(globals, locals) ? yes : no).run(globals, locals) };
  }
  const isFor = (what, type, value) => { if (value.type !== type) fail(`${what} es ${type} y le toca ${value.type}`); };

  // --- statements: each one is `run(globals, locals)`, and gives back `{ value }` when the function ends there ---
  /** What is in it is not seen from outside. */
  function scoped(one) {
    scopes.push(new Map());
    const inner = one();
    scopes.pop();
    return inner;
  }
  function block() {
    const all = [];
    take("{");
    while (!skip("}")) all.push(statement());
    return (globals, locals) => { for (const one of all) { const end = one(globals, locals); if (end) return end; } };
  }
  /** `float a = 1.0, b;` */
  function declaration() {
    const type = take(), made = [];
    do {
      const name = newName(), value = skip("=") ? expression() : null;
      if (value) isFor(name, type, value);
      made.push([declare(type, name), value]);
    } while (skip(","));
    take(";");
    return (globals, locals) => { for (const [{ slot }, value] of made) if (value) locals[slot] = value.run(globals, locals); };
  }
  function assignment() {
    const variable = known(take()), { name, slot } = variable, part = skip(".") ? swizzle(variable.type) : null, type = part?.type ?? variable.type, operator = take();
    if (variable.input) fail(`${name} no se puede cambiar`);
    if (part && new Set(part.places).size !== part.places.length) fail(`${name} se cambia dos veces en el mismo lugar`);
    if (!/^[-+*/]?=$/.test(operator)) fail(`no conoce «${name} ${operator}»`);
    const now = reader(variable), from = place(variable), given = expression();
    take(";");
    const old = { type, run: part ? (globals, locals) => { const all = now(globals, locals); return part.places.length === 1 ? all[part.places[0]] : part.places.map((i) => all[i]); } : now };
    const value = operator === "=" ? given : combine(operator[0], old, given);
    isFor(name, type, value);
    if (!part) return (globals, locals) => { from(globals, locals)[slot] = value.run(globals, locals); };
    return (globals, locals) => {
      const next = [...now(globals, locals)], result = [value.run(globals, locals)].flat();
      part.places.forEach((i, k) => { next[i] = result[k]; });
      from(globals, locals)[slot] = next;
    };
  }
  function statement() {
    if (peek("{")) return scoped(block);
    if (skip("if")) {
      take("(");
      const test = expression();
      isTest(test);
      take(")");
      const yes = scoped(statement), no = skip("else") ? scoped(statement) : null;
      return (globals, locals) => (test.run(globals, locals) ? yes(globals, locals) : no?.(globals, locals));
    }
    if (skip("return")) {
      const value = peek(";") ? null : expression();
      take(";");
      if ((value?.type ?? "void") !== inside.type || (value && inside.type === "void")) fail(`${inside.name} devuelve ${inside.type} y no ${value?.type ?? "void"}`);
      inside.returns = true;
      return (globals, locals) => ({ value: value?.run(globals, locals) });
    }
    if (skip("discard")) {
      take(";");
      if (stage !== "fragment") fail("discard es de un fragment");
      return () => { throw DISCARDED; };
    }
    if (TYPES.has(tokens[at]) && tokens[at + 1] !== "(") return declaration();
    if (tokens[at + 1] === "(") { const value = expression(); take(";"); return (globals, locals) => { value.run(globals, locals); }; }
    if (RESERVED.has(tokens[at])) fail(`no conoce «${tokens[at]}» acá`);
    return assignment();
  }

  // --- the shader ---
  function define(type) {
    const name = newName(), parameters = [];
    if (functions.has(name) || Object.hasOwn(BUILT_IN, name) || scopes[0].has(name)) fail(`${name} ya está declarado`);
    const own = { name, type, parameters, returns: false };
    inside = own;
    take("(");
    scopes.push(new Map());
    parameters.push(...list(() => { const one = take(); if (!TYPES.has(one)) fail(`no conoce el tipo ${one}`); return declare(one, newName()); }));
    own.scope = scopes.at(-1);
    const body = block();
    scopes.pop();
    if (type !== "void" && !own.returns) fail(`${name} no devuelve nada`);
    own.run = (globals, args, locals = {}) => {
      parameters.forEach(({ slot }, i) => { locals[slot] = args[i]; });
      const end = body(globals, locals);
      if (type !== "void" && !end) throw new Error(`GLSL: ${name} termina sin devolver nada`);
      return end?.value;
    };
    functions.set(name, own); // from here on, and not in itself: there is no recursion
  }
  function read(text, shader) {
    tokens = text.match(/0x[\da-f]+u?|(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?\w*|\w+|[-+*/]=|[<>=!]=|<<|>>|&&|\|\||\+\+|--|\^\^|\S/gi) ?? [];
    at = 0;
    ours = shader;
    while (at < tokens.length) {
      const words = [];
      while (/^(?:flat|varying|uniform|attribute|highp)$/.test(tokens[at])) words.push(take());
      const [, flat, storage] = `${words.join(" ")} `.match(/^(?:(flat )?(varying|uniform|attribute) )?(?:highp )?\s?$/) ?? fail(`no conoce «${words.join(" ")}»`), type = take();
      if (!TYPES.has(type)) fail(`no conoce el tipo ${type}`);
      if (flat && storage !== "varying") fail("flat es de un varying");
      if (storage === "varying" && !flat && ["int", "uint"].includes(TYPES.get(type)[0])) fail("un varying entero es flat");
      if (storage === "attribute" && stage !== "vertex") fail("un attribute es de un vertex");
      if (tokens[at + 1] === "(") {
        if (words.length || !shader) fail("no va una función");
        define(type);
        continue;
      }
      do declare(type, newName(), storage === "uniform" || storage === "attribute" || (storage === "varying" && stage === "fragment")); while (skip(","));
      take(";");
    }
  }
  read(preprocess(declared, {}, {}, []), false);
  read(preprocess(source, defines, chunks, includes), true);
  const main = functions.get("main");
  if (!main || main.type !== "void" || main.parameters.length) fail("falta void main()");

  /** The tests give what the card would: as many numbers as the type has, and of its kind. */
  function fits(name, type, value) {
    const [kind, size] = TYPES.get(type), one = { float: (n) => typeof n === "number", int: (n) => Number.isInteger(n) && (n | 0) === n, uint: (n) => typeof n === "bigint" && u32(n) === n, bool: (n) => typeof n === "boolean" }[kind === "mat" ? "float" : kind];
    const whole = (list, inner) => Array.isArray(list) && list.length === size && list.every(inner);
    if (!(size === 1 ? one(value) : whole(value, kind === "mat" ? (column) => whole(column, one) : one))) throw new Error(`GLSL: ${name} es ${type} y le dan ${value}`);
    return value;
  }
  return {
    run(values) {
      const globals = {}, locals = {};
      for (const { name, type, input } of scopes[0].values()) if (Object.hasOwn(values, name)) {
        if (!input) throw new Error(`GLSL: ${name} no viene de afuera`);
        globals[name] = fits(name, type, values[name]);
      }
      try {
        main.run(globals, [], locals);
      } catch (e) {
        if (e === DISCARDED) return null;
        throw e;
      }
      const out = { ...globals };
      for (const { name, slot } of main.scope.values()) if (slot in locals) out[name] = locals[slot];
      return out;
    },
    call(name, ...args) {
      const own = functions.get(name);
      if (!own || own.parameters.length !== args.length) throw new Error(`GLSL: no conoce ${name}() con ${args.length}`);
      return own.run({}, args.map((arg, i) => fits(own.parameters[i].name, own.parameters[i].type, arg)));
    },
  };
}
