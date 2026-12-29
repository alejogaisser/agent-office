import {
  DataTexture, MeshBasicMaterial, MeshStandardMaterial, NearestFilter, NoColorSpace, RGBAFormat, SRGBColorSpace,
} from "three";

// Authentic Minecraft-inspired block palette (4 shades per 16x16 texture: base, highlight, shadow, accent).
const palette = {
  grass: ["#789552", "#8fb04a", "#4f7a2e", "#a7b96f"],
  earth: ["#8a5a3c", "#a77551", "#684933", "#947458"],
  shale: ["#7d7f80", "#969995", "#5d6162", "#a8aaa5"],
  cracked: ["#777a79", "#92948e", "#545859", "#a3a49d"],
  mossy: ["#777d71", "#909787", "#525e4b", "#6d914f"],
  chiseled: ["#898b8a", "#a4a59e", "#5e6262", "#b8b8b0"],
  smoothstone: ["#9b9d98", "#b2b3aa", "#777971", "#c8c8bf"],
  cobble: ["#777b79", "#8e928d", "#565c5b", "#a9aca3"],
  slate: ["#3b3f4a", "#535966", "#2b303c", "#68717b"],
  limestone: ["#b8b8b0", "#dad9cb", "#8f9189", "#c8c7bb"],
  sandstone: ["#d8cb9a", "#ebe0b8", "#b5a676", "#f4ebd0"],
  terracotta: ["#9b5b45", "#b56c52", "#784231", "#cc8266"],
  snow: ["#eef6f8", "#ffffff", "#cde2ea", "#dceef2"],
  copper: ["#4e9f87", "#6cc2a4", "#357865", "#8fd9bd"], // Oxidized Copper / Prismarine
  oak: ["#9c7b4c", "#b8945f", "#735833", "#caa874"],
  pine: ["#3a5c42", "#4d7754", "#294230", "#63916a"],
  leaves: ["#5e813d", "#8fb04a", "#4f7a2e", "#a4b965"],
  cherry: ["#c9a8d8", "#dfbedf", "#a183ad", "#e8cde4"],
  goldleaf: ["#d49b2a", "#f2c24e", "#9e6e18", "#ffdc73"],
  gold: ["#f6d038", "#fff078", "#c49419", "#ffe252"], // Gold Block
  crimson: ["#704a56", "#906575", "#513942", "#a57b86"],
  amethyst: ["#8f4cf5", "#bc8cff", "#5c27b0", "#dcbfff"], // Amethyst / Arcane Glass
  window: ["#ffbe55", "#ffe799", "#c47d2b", "#fff6cc"], // Warm Glowstone / Lit Window
  darkwindow: ["#3a4459", "#4f5e78", "#272f40", "#667896"],
  glazed: ["#44858c", "#6ec2c4", "#2c545e", "#9ce0dc"],
  lantern: ["#ffd060", "#fff4b8", "#d4882a", "#ffe680"],
  water: ["#2bb3c0", "#5fd8d8", "#1b8597", "#b8f2ee"], // F9: agua turquesa
  moss: ["#4f7a2e", "#789947", "#3d5a29", "#8fb04a"],
  foam: ["#9fe8e4", "#e2fbf8", "#6cc9cc", "#ffffff"],
  mistWater: ["#2bb3c0", "#5fd8d8", "#1b8597", "#b8f2ee"],
  mistBlend: ["#2bb3c0", "#5fd8d8", "#1b8597", "#b8f2ee"],
  mistTail: ["#2bb3c0", "#5fd8d8", "#1b8597", "#b8f2ee"],
  wire: ["#6f7885", "#96a0ad", "#49505c", "#c3ccd6"], // Iron Bars / Chains
  packet: ["#ffe285", "#fff7b1", "#eab85b", "#fff4cf"],
  work: ["#b32b38", "#e54855", "#831c29", "#ff6972"],
  cloud: ["#d4d9e6", "#eef1f8", "#aeb6cc", "#ffffff"],
  // F6: kit arquitectónico. Van al final para que los tipos anteriores conserven índice, capa y semilla.
  plaster: ["#e6dfcc", "#f3eedf", "#c9c0a8", "#d8cfb8"], // revoque
  roof: ["#3b3f4a", "#4b505e", "#2a2e37", "#5b6272"], // tejas
  // F8: una isla por rol. Al final, en el orden del plan, para no mover capas ni semillas.
  ice: ["#9fd3e6", "#d6f1fa", "#6fa9c4", "#f2fcff"], // hielo con grietas claras
  brick: ["#a04a34", "#bd6045", "#73301f", "#d8c6ad"], // ladrillo con junta clara
  timber: ["#5a3c27", "#714e33", "#3a281a", "#86613f"], // vigas oscuras de entramado
  hay: ["#d8b04a", "#f0cf6a", "#a9822c", "#f8e49a"], // paja en trazos diagonales
  wheat: ["#d9b94e", "#f2d97c", "#9e8532", "#86a03e"], // espigas con tallo verde
  flowers: ["#5fa83a", "#f7f3e6", "#e0403a", "#f6c82c"], // pasto con pétalos blancos, rojos y amarillos
  sail: ["#e6dcc4", "#f7f1df", "#b9ad92", "#d2c5a6"], // lona con costura y trama
  log: ["#5d4229", "#7a5733", "#3c2a19", "#a07a4b"], // troncos con corteza
  books: ["#8a3428", "#3f5f8a", "#4a3020", "#d6b04c"], // lomos de libros de colores entre estantes
  hedge: ["#3f7a34", "#5d9a42", "#2a5424", "#7fb456"], // seto de hojas chicas densas
  // ADR 0057: flor de cerezo. Al final, para no mover capas ni semillas; `cherry` (lavanda) queda como estaba.
  blossom: ["#efa3be", "#f8c4d5", "#d27d9f", "#ffe3ec"],
  // ADR 0059: hoja de otoño naranja, lejos del rojo, que es del estado. `goldleaf` y `amethyst` ya son la dorada y el cristal.
  orangeleaf: ["#d9782a", "#f0993f", "#a8561c", "#ffbf6b"],
} as const;

export const voxelKinds = Object.keys(palette) as (keyof typeof palette)[];
export type VoxelKind = (typeof voxelKinds)[number];
export const tileVariants = 4;
export const mistStarts = new Map<VoxelKind, number>([["mistWater", 2 / 3], ["mistBlend", 1 / 3], ["mistTail", 0]]);

function grain(x: number, y: number, seed: number): number {
  const n = Math.imul(x + 1, 374761393) + Math.imul(y + 1, 668265263) + Math.imul(seed, 1274126177);
  return ((n ^ (n >>> 13)) >>> 0) % 101;
}

function texel(kind: VoxelKind, x: number, y: number, seed: number, variant: number): number {
  const random = grain(x, y, seed);
  const cluster = grain(Math.floor(x / 3), Math.floor((y + Math.floor(x / 4) % 2) / 3), seed);
  const fleck = grain(Math.floor(x / 2), Math.floor(y / 2), seed + 11);
  if (kind === "glazed" || kind === "amethyst") {
    const edge = x === 0 || x === 15 || y === 0 || y === 15;
    const arch = Math.abs(x - 7.5) + Math.abs(y - 7.5);
    if (edge || x === 7 || x === 8 || y === 8) return 2;
    if (arch < 3.5) return 3;
    return (x + y) % 4 === 0 ? 1 : 0;
  }
  if (kind === "window" || kind === "darkwindow" || kind === "lantern") {
    if (x < 2 || x > 13 || y < 2 || y > 13 || x === 8 || (kind !== "lantern" && y === 8)) return 2;
    return y < 5 || fleck > 88 ? 1 : 3;
  }
  if (kind === "gold") {
    const border = Math.min(x, y, 15 - x, 15 - y);
    if (border === 0) return 2;
    if (border === 1 && (x < 12 || y < 12)) return 1;
    return (x + y) % 7 === 0 ? 3 : 0;
  }
  if (kind === "crimson") {
    if (x === 0 || x === 15) return 3;
    return (x + y) % 2 === 0 ? (cluster > 60 ? 1 : 0) : (cluster < 30 ? 2 : 0);
  }
  if (kind === "copper") {
    // Chapa con juntas alzadas cada 4 px y vetas de pátina.
    if (x % 4 === 0) return 2;
    if (x % 4 === 1) return 1;
    return fleck > 80 || (random > 93 && y % 5 === 0) ? 3 : cluster < 14 ? 2 : 0;
  }
  if (kind === "roof") {
    // Hileras de tejas de 4 px: línea inferior oscura, junta vertical desplazada 2 px en hileras alternas.
    const row = Math.floor(y / 4);
    if (y % 4 === 3) return 2;
    if ((x + (row % 2) * 2) % 4 === 0) return 2;
    if (y % 4 === 0) return 1;
    return random > 91 ? 3 : 0;
  }
  if (kind === "plaster") {
    // Revoque liso con manchas suaves y alguna grieta fina según la variante.
    if ((variant === 1 && x - y === 4 && x >= 6 && x <= 11) || (variant === 3 && x + y === 17 && x >= 5 && x <= 10)) return 2;
    return cluster > 82 ? 1 : cluster < 12 ? 2 : random > 96 ? 3 : 0;
  }
  if (kind === "snow") {
    // Nieve en ventisqueros: bandas suaves que ondulan en diagonal y algún destello de un píxel.
    const drift = (y + Math.floor(Math.sin((x + variant * 3) * 0.7) * 2) + 16) % 6;
    if (drift === 0 && cluster > 30) return 2;
    if (drift === 1) return 3;
    return random > 95 ? 1 : 0;
  }
  if (kind === "ice") {
    // Hielo: base translúcida con grietas claras en zigzag que cruzan el mosaico y burbujas oscuras sueltas.
    const crackA = (x + Math.floor(y / 3) * 2 + variant * 5) % 11 === 0;
    const crackB = (y + (x >> 1) + variant * 3) % 13 === 0 && x > 2 && x < 14;
    if (crackA || crackB) return 3;
    if (fleck > 90) return 2;
    return cluster > 70 || (x + y) % 9 === 0 ? 1 : 0;
  }
  if (kind === "brick") {
    // Hiladas de 4 px trabadas: junta clara abajo de cada hilada y llagas cada 8 px corridas 4 en hiladas alternas.
    const row = Math.floor((y + variant) / 4);
    if ((y + variant) % 4 === 3 || (x + (row % 2) * 4 + variant * 2) % 8 === 0) return 3;
    if ((y + variant) % 4 === 0 && random > 40) return 1;
    return fleck > 84 ? 2 : random > 93 ? 1 : 0;
  }
  if (kind === "timber") {
    // Viga oscura con veta vertical que ondula y algún nudo.
    const streak = (x * 3 + Math.floor(Math.sin(y * 0.5 + variant) * 1.5) + 16) % 5;
    if (streak === 0) return 2;
    if (streak === 2 && cluster > 45) return 1;
    if (Math.abs(x - 4 - variant * 2) + Math.abs(y - 10) < 2) return 3;
    return random > 94 ? 3 : 0;
  }
  if (kind === "hay") {
    // Paja: trazos diagonales cruzados, oscuros cada 4 y claros entre medio, con brizna suelta.
    const a = (x + y + variant) % 4, b = (x - y + 32 + variant * 3) % 7;
    if (a === 0) return 2;
    if (b === 0) return 3;
    return a === 2 ? 1 : random > 92 ? 3 : 0;
  }
  if (kind === "wheat") {
    // Espigas verticales: tallo verde abajo, espiga dorada arriba con granos alternos; columnas desfasadas.
    const col = x % 3, top = 3 + ((x * 5 + variant * 7) % 4);
    if (col === 2) return y > 11 ? 3 : 2;
    if (y < top) return random > 60 ? 1 : 0;
    if (y > top + 7) return 3;
    return (y + x) % 2 === 0 ? 1 : 0;
  }
  if (kind === "flowers") {
    // Pasto con flores: en cada celda de 4×4 una flor en cruz o en roseta de 3×3 (centro de otro color) en una posición del ruido. Las
    // variantes 0–2 tienen un color dominante (blanco, rojo, amarillo) y la 3 mezcla los tres, así la pradera sale en
    // manchas de color bloque a bloque y no en un verde parejo.
    const cx = Math.floor(x / 4), cy = Math.floor(y / 4);
    const pick = grain(cx + variant * 5, cy, seed + 23);
    const fx = cx * 4 + 1 + (pick % 2), fy = cy * 4 + 1 + ((pick >> 1) % 2);
    const mixed = pick % 3 === 0 ? 1 : pick % 3 === 1 ? 2 : 3;
    const color = variant < 3 && pick % 4 !== 0 ? variant + 1 : mixed;
    const dx = Math.abs(x - fx), dy = Math.abs(y - fy);
    if (pick < 10) return 0;
    if (dx + dy === 0) return color === 3 ? 2 : 3;
    if (dx + dy === 1 || (variant < 3 && dx === 1 && dy === 1 && pick % 3 !== 2)) return color;
    return 0;
  }
  if (kind === "sail") {
    // Lona: costura oscura cada 8 px, dobladillo arriba y abajo, trama en damero suave.
    if (x % 8 === 7 || y === 0 || y === 15) return 2;
    if (x % 8 === 0) return 1;
    return (x + y + variant) % 2 === 0 ? (cluster > 70 ? 3 : 0) : random > 85 ? 3 : 1;
  }
  if (kind === "log") {
    // Corteza: surcos verticales oscuros que serpentean, crestas claras y un nudo anillado según la variante.
    const furrow = (x + Math.floor(Math.sin(y * 0.6 + variant * 2) * 1.6) + 16) % 4;
    const knot = Math.hypot(x - 5 - variant * 2, y - 8);
    if (knot < 1.2) return 2;
    if (knot < 2.2) return 3;
    if (furrow === 0) return 2;
    if (furrow === 2) return cluster > 40 ? 1 : 0;
    return random > 94 ? 3 : 0;
  }
  if (kind === "books") {
    // Estante: tabla oscura arriba y abajo (filas 0–1 y 14–15) y lomos de 1–3 px de ancho entre medio. Cada lomo toma
    // un color (rojo, azul o dorado) del ruido de su columna, con una banda de título clara a media altura y alguno
    // inclinado o más bajo que deja ver el fondo del estante.
    if (y <= 1 || y >= 14) return y === 1 || y === 14 ? (x % 5 === variant % 5 ? 3 : 2) : 2;
    let start = 0, spine = 0;
    for (let s = 0, i = 0; s <= x; i++) {
      start = s;
      spine = i;
      s += 1 + (grain(i + variant * 7, 3, seed + 31) % 3);
    }
    const pick = grain(spine + variant * 7, 5, seed + 37);
    const short = pick % 7 === 0 ? 5 : pick % 5 === 0 ? 3 : 2;
    if (y < short) return 2;
    if (x === start && pick % 3 === 0) return 2;
    const color = pick % 3 === 0 ? 1 : pick % 3 === 1 ? 0 : 3;
    if (y === 7 + (pick % 3) && color !== 3) return 3;
    return color;
  }
  if (kind === "hedge") {
    // Seto recortado: hojitas de 1–2 px muy juntas, huecos de sombra en grupos chicos y brillos sueltos arriba.
    const leaf = grain(Math.floor((x + variant) / 2), Math.floor(y / 2), seed + 41);
    if (cluster < 18 || (leaf < 22 && random > 50)) return 2;
    if (random > 90 || (leaf > 80 && y % 2 === 0)) return 3;
    return (x + y * 3 + variant) % 4 === 0 ? 1 : leaf > 55 ? 1 : 0;
  }
  if (kind === "blossom") {
    // Flor de cerezo: racimos de pétalos de 2 px con centro claro. Cada variante tiene otro tono dominante (rosa, claro, rosa,
    // rosa hondo), así la copa se lee en cubos sueltos y no como un globo de un solo color.
    const petal = grain((x + variant) >> 1, (y + (x >> 2)) >> 1, seed + 53);
    if (petal > 90) return 3;
    if (variant === 1) return petal < 58 ? 1 : petal < 88 ? 0 : 3;
    if (variant === 3) return petal < 52 ? 2 : 0;
    return petal < 18 ? 2 : petal > 66 ? 1 : 0;
  }
  if (kind === "oak") {
    if (y === 0 || y === 7 || y === 15 || x === (y < 7 ? 10 : 4)) return 2;
    return y === 1 || y === 8 ? 3 : cluster > 75 ? 1 : 0;
  }
  if (kind === "limestone") {
    // Classic quartz / stone brick mortar lines
    if (y === 0 || y === 8 || x === ((y < 8 ? 5 : 13) + variant * 3) % 16) return 2;
    return y === 1 || y === 9 ? 1 : random > 88 ? 3 : 0;
  }
  if (kind === "shale" || kind === "slate" || kind === "cracked" || kind === "mossy") {
    // Crisp Minecraft stone brick / deepslate brick / cracked / mossy pattern
    const course = y + variant;
    const row = Math.floor(course / 4);
    const mortarY = course % 4 === 0;
    const mortarX = (x + row * 4 + variant * 2) % 8 === 0;
    if (kind === "cracked" && ((x + y === 10 && x >= 3 && x <= 7) || (x - y === 3 && x >= 9 && x <= 13))) return 2;
    if (kind === "mossy" && (cluster > 62 || (mortarY && fleck > 35) || (mortarX && random > 45))) return 3;
    if (mortarY || mortarX) return 2;
    if (course % 4 === 1 && random > 45) return 1;
    return fleck > 82 ? 3 : 0;
  }
  if (kind === "chiseled") {
    // Concentric Minecraft chiseled stone brick squares
    const ring = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
    if (ring > 6.6 || (ring > 3.6 && ring < 4.6) || ring < 1.6) return 2;
    if (ring > 5.6 || (ring > 2.6 && ring < 3.6)) return 1;
    return 0;
  }
  if (kind === "smoothstone") {
    if (x === 0 || y === 0 || x === 15 || y === 15) return 2;
    if (x === 1 || y === 1) return 1;
    return random > 86 ? 3 : 0;
  }
  if (kind === "cobble") {
    const cellX = (x + (y >> 2) * 3) % 5;
    const cellY = (y + (x >> 2) * 2) % 4;
    if (cellX === 0 || cellY === 0) return 2;
    return cluster > 68 ? 1 : fleck > 80 ? 3 : 0;
  }
  if (kind === "earth" || kind === "sandstone" || kind === "terracotta") {
    const seam = (y + Math.floor(x / 5)) % (kind === "earth" ? 6 : 5);
    if (seam === 0 && cluster > 35) return 2;
    if (seam === 1 && cluster > 72) return 1;
    if (cluster > 76 && random > 84) return 3;
    return fleck < 24 ? 2 : 0;
  }
  if (kind === "water" || kind === "foam") {
    const crest = (x + Math.floor(y / 3) * 5) % 14;
    if (crest < 5 && [2, 8, 13].includes(y)) return x % 3 ? 1 : 3;
    return cluster > 52 ? 0 : 2;
  }
  if (kind === "grass" || kind === "leaves" || kind === "cherry" || kind === "goldleaf" || kind === "orangeleaf" || kind === "pine" || kind === "moss") {
    const vein = (x + (y % 4)) % 5;
    if (vein === 1 && fleck > 78 && cluster > 60) return 3;
    return cluster > 66 || (vein === 0 && cluster > 40) ? 1 : cluster < 24 ? 2 : 0;
  }
  return random > 92 && cluster > 78 ? 3 : cluster > 74 ? 1 : cluster < 22 ? 2 : 0;
}

function voxelTexture(name: string, data: Uint8Array<ArrayBuffer>): DataTexture {
  const map = new DataTexture(data, 16, 16, RGBAFormat);
  map.name = `ao-voxel-${name}-16`;
  map.colorSpace = SRGBColorSpace;
  map.magFilter = map.minFilter = NearestFilter;
  map.generateMipmaps = false;
  map.needsUpdate = true;
  return map;
}

function stoneRelief(indices: Uint8Array): Uint8Array<ArrayBuffer> {
  const data = new Uint8Array(16 * 16 * 4);
  const heights = [0.52, 0.72, 0.14, 0.86];
  const at = (x: number, y: number): number => heights[indices[(y & 15) * 16 + (x & 15)]];
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * 0.62;
      const dy = (at(x, y + 1) - at(x, y - 1)) * 0.62;
      const inv = 127.5 / Math.hypot(dx, dy, 1);
      data.set([127.5 - dx * inv, 127.5 - dy * inv, 127.5 + inv, 255], (y * 16 + x) * 4);
    }
  }
  return data;
}

export function voxelTraceMaterial(): MeshBasicMaterial {
  const data = new Uint8Array(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const edge = Math.min(x, y, 15 - x, 15 - y);
      const value = edge === 0 ? 164 : edge === 1 ? 218 : y < 6 ? 255 : 236;
      data.set([value, value, value, 255], (y * 16 + x) * 4);
    }
  }
  return new MeshBasicMaterial({
    map: voxelTexture("trace", data),
    toneMapped: false,
  });
}

export function voxelTile(kind: VoxelKind, variant: number) {
  const textureKind = mistStarts.has(kind) ? "water" : kind;
  const seed = voxelKinds.indexOf(textureKind) + 1 + variant * 101;
  const colors = palette[kind].map((value) => Number.parseInt(value.slice(1), 16));
  const stone = kind === "limestone" || kind === "shale" || kind === "cracked" || kind === "mossy"
    || kind === "chiseled" || kind === "smoothstone" || kind === "cobble" || kind === "slate"
    || kind === "sandstone" || kind === "terracotta" || kind === "roof" || kind === "brick";
  const data = new Uint8Array(16 * 16 * 4);
  const indices = new Uint8Array(16 * 16);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const shade = texel(textureKind, x, y, seed, variant);
      // A grain pass also varies motifs with fixed outlines, such as chiseled stone.
      const index = variant > 0 && shade === 0 && grain(x, y, seed + 7) > 94 ? 1 : shade;
      indices[y * 16 + x] = index;
      const rgb = colors[index];
      data.set([(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255, 255], (y * 16 + x) * 4);
    }
  }
  return { color: data, relief: stone ? stoneRelief(indices) : null };
}

export function voxelMaterial(kind: VoxelKind, phase: { value: number }): MeshStandardMaterial {
  const flowing = kind === "water" || kind === "foam" || mistStarts.has(kind);
  const { color, relief } = voxelTile(kind, 0);
  const map = voxelTexture(kind, color);
  const normalMap = relief ? voxelTexture(`${kind}-relief`, relief) : null;
  if (normalMap) normalMap.colorSpace = NoColorSpace;
  const intensity = kind === "packet" ? 2
    : kind === "amethyst" ? 0.95
    : kind === "lantern" ? 0.85
    : kind === "window" ? 0.55
    : kind === "glazed" ? 0.42
    : kind === "work" ? 0.72
    : kind === "gold" ? 0.14
    : 0;
  const material = new MeshStandardMaterial({
    map,
    normalMap,
    roughness: flowing ? 0.16 : kind === "gold" ? 0.28 : relief ? 0.84 : 0.90,
    metalness: kind === "gold" ? 0.55 : kind === "wire" ? 0.35 : 0,
    emissiveMap: intensity ? map : null,
    emissive: 0xffffff,
    emissiveIntensity: intensity,
    fog: true,
  });
  if (kind === "work") {
    material.customProgramCacheKey = () => "ao-voxel-work";
    material.onBeforeCompile = (shader) => {
      shader.uniforms.voxelTime = phase;
      shader.fragmentShader = "uniform float voxelTime;\n" + shader.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        "#include <emissivemap_fragment>\n totalEmissiveRadiance *= 0.75 + 0.25 * cos(floor(voxelTime * 60. + .5) / 60. * 4.);",
      );
    };
  }
  return material;
}
