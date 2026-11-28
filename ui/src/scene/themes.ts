import * as P from "./props";
import { P as C, type Mesher } from "./props";

type Prop = (mesh: Mesher) => void;

interface Theme {
  tint?: number;
  objects: readonly Prop[];
}

function stack(m: Mesher, x: number, z: number): void {
  m.push(x, z);
  for (let disk = 0; disk < 3; disk++) {
    m.cyl(0, disk * 0.31, 0, 0.34, 0.29, disk % 2 === 0 ? C.teal : C.navy);
    m.box(0.12, disk * 0.31 + 0.14, 0.32, 0.09, 0.05, 0.04, C.lime);
  }
}

export const GENERIC_OFFICE: Theme = {
  objects: [
    (m) => P.cabinet(m, 1.25, 0.6),
    (m) => P.crates(m, 4.75, 0.7),
    (m) => P.plant(m, 5.42, 4.8),
  ],
};

// Each entry is one physical themed object. Desks are generated from the catalog.
export const THEMES: Record<string, Theme> = {
  "boss": { tint: 0xd8c7a8, objects: [
    (m) => P.rug(m, 6, 3.6, 5.2, 3.2, 0x8c3f4a),
    (m) => P.table(m, 4.7, 1.55, Math.PI / 2, 1.5, 0.8, C.darkWood),
    (m) => P.chair(m, 4.2, 3.9, Math.PI, C.darkWood),
    (m) => P.chair(m, 7.8, 3.9, Math.PI, C.darkWood),
    (m) => P.sofa(m, 10.2, 4.6, -Math.PI / 2, 2.4, 0x7a4e3a),
    (m) => P.plant(m, 0.6, 0.7),
    (m) => P.plant(m, 11.4, 0.7),
  ] },
  "software-architect": { objects: [
    (m) => P.table(m, 3, 4.65, 0, 1.5, 0.9, C.blue),
    (m) => P.wallBoard(m, 3, 0.35, 0, 2, 0.8, C.white, [C.blue, C.teal, C.blue]),
    (m) => P.paperStack(m, 0.7, 4.6),
  ] },
  "software-engineer": { objects: [
    (m) => P.rack(m, 1.05, 0.65),
    (m) => P.wallBoard(m, 3, 0.35, 0, 2, 0.8, C.white, [C.teal, C.blue]),
    (m) => P.plant(m, 5.5, 4.8),
    (m) => P.crates(m, 0.75, 4.75),
  ] },
  "software-test-engineer": { objects: [
    (m) => P.bench(m, 3, 4.6),
    (m) => P.rack(m, 1.1, 0.65),
    (m) => P.cabinet(m, 5.1, 0.65),
  ] },
  "software-debugger": { objects: [
    (m) => P.magnifier(m, 3, 4.6),
    (m) => P.crates(m, 5.5, 4.9),
    (m) => P.wallBoard(m, 3, 0.35, 0, 2, 0.8, C.dark, [C.red, C.yellow, C.lime]),
  ] },
  "software-code-reviewer": { objects: [
    (m) => P.armchair(m, 3, 4.7, Math.PI),
    (m) => P.shelf(m, 3, 0.45),
    (m) => P.table(m, 0.95, 4.7, 0, 0.85, 0.65, C.paper),
  ] },
  "software-security-reviewer": { objects: [
    (m) => P.safe(m, 3, 4.65, Math.PI),
    (m) => P.safe(m, 5.4, 0.75),
    (m) => P.cabinet(m, 0.85, 0.65),
  ] },
  "software-performance-reviewer": { objects: [
    (m) => P.gauge(m, 3, 4.6),
    (m) => P.gauge(m, 5.35, 4.85),
    (m) => P.wallBoard(m, 3, 0.35, 0, 2.4, 0.85, C.dark, [C.lime, C.orange, C.teal]),
  ] },
  "software-db-engineer": { objects: [
    (m) => stack(m, 1.3, 0.72),
    (m) => stack(m, 3.15, 0.72),
    (m) => P.rack(m, 4.9, 0.7),
  ] },
  "software-devops": { objects: [
    (m) => P.pipes(m, 3, 4.5),
    (m) => P.crates(m, 0.55, 4.9),
    (m) => P.wallBoard(m, 3, 0.35, 0, 2.5, 0.8, C.dark, [C.lime, C.blue, C.orange]),
  ] },
  "software-diagrammer": { objects: [
    (m) => P.board(m, 1.55, 4.9, Math.PI, 1.4, 0.9),
    (m) => P.board(m, 4.45, 4.9, Math.PI, 1.4, 0.9, C.white, [C.purple, C.pink]),
    (m) => P.easel(m, 3, 0.85),
  ] },
  "software-docs-writer": { objects: [
    (m) => P.shelf(m, 1.5, 0.45),
    (m) => P.shelf(m, 4.5, 0.45),
    (m) => P.paperStack(m, 3, 4.55),
  ] },
  "content-brand": { objects: [
    (m) => P.wallBoard(m, 3, 0.35, 0, 2.4, 0.9, C.white, [C.pink, C.yellow, C.teal, C.blue, C.purple]),
    (m) => P.pedestal(m, 1.05, 4.65),
    (m) => P.pedestal(m, 4.95, 4.65),
  ] },
  "content-designer": { objects: [
    (m) => P.easel(m, 3, 4.55),
    (m) => P.board(m, 1.2, 0.75, 0, 1.45, 0.85, C.white, [C.pink, C.teal]),
    (m) => P.cabinet(m, 4.85, 0.65),
  ] },
  "content-qa": { objects: [
    (m) => P.board(m, 3, 4.65, Math.PI, 1.6, 0.9, C.white, [C.lime, C.lime, C.red]),
    (m) => P.bench(m, 1.55, 0.7),
    (m) => P.crates(m, 5.05, 0.7),
  ] },
  "content-scout": { objects: [
    (m) => P.globe(m, 3, 4.55),
    (m) => P.table(m, 5.05, 4.55, 0, 0.9, 0.7, C.paper),
    (m) => P.shelf(m, 3, 0.55),
  ] },
  "content-writer": { objects: [
    (m) => P.typewriter(m, 3, 4.55),
    (m) => P.paperStack(m, 5.05, 4.75),
    (m) => P.shelf(m, 3, 0.5),
  ] },
  "product-discovery": { objects: [
    (m) => P.wallBoard(m, 3, 0.35, 0, 2.6, 1, 0xfff3b0, [C.yellow, C.pink, C.teal, C.orange]),
    (m) => P.shelf(m, 5.12, 0.65),
    (m) => P.globe(m, 1, 4.5),
  ] },
  "product-reviewer": { objects: [
    (m) => P.armchair(m, 3, 4.55, Math.PI),
    (m) => P.paperStack(m, 4.25, 4.65),
    (m) => P.wallBoard(m, 3, 0.35, 0, 2, 0.85, C.white, [C.orange, C.lime]),
  ] },
  "product-spec": { objects: [
    (m) => P.cabinet(m, 1.5, 0.5),
    (m) => P.cabinet(m, 2.5, 0.5),
    (m) => P.cabinet(m, 3.5, 0.5),
    (m) => P.cabinet(m, 4.5, 0.5),
  ] },
  "product-ux": { objects: [
    (m) => P.board(m, 1.6, 4.9, Math.PI, 1.2, 0.9, C.white, [C.teal, C.blue]),
    (m) => P.board(m, 3.2, 4.8, Math.PI, 1.2, 0.9, C.white, [C.pink, C.teal]),
    (m) => P.board(m, 4.8, 4.9, Math.PI, 1.2, 0.9, C.white, [C.orange, C.lime]),
  ] },
  "game-designer": { objects: [
    (m) => P.table(m, 3, 4.6, 0, 1.4, 1, 0x2f6b3f),
    (m) => P.paperStack(m, 1.3, 4.7),
    (m) => P.wallBoard(m, 3, 0.35, 0, 2, 0.9, C.white, [C.teal, C.lime, C.blue]),
  ] },
  "game-network-engineer": { objects: [
    (m) => P.router(m, 4.9, 4.7),
    (m) => P.router(m, 1.1, 4.7),
    (m) => P.rack(m, 3, 0.7),
  ] },
  "game-programmer": { objects: [
    (m) => P.arcade(m, 1, 4.65, Math.PI),
    (m) => P.rack(m, 5.05, 0.7),
    (m) => P.tv(m, 3, 0.65),
    (m) => P.gameConsole(m, 3, 2.3),
  ] },
  "game-qa": { objects: [
    (m) => P.arcade(m, 1, 0.75),
    (m) => P.arcade(m, 5, 0.75),
    (m) => P.tv(m, 3, 5.2, Math.PI),
    (m) => P.sofa(m, 3, 4.1, 0, 1.6, 0x7b5ea7),
  ] },
  "game-technical-artist": { objects: [
    (m) => P.easel(m, 1.4, 4.7),
    (m) => P.pedestal(m, 4.5, 4.7),
    (m) => P.crates(m, 4.8, 0.65),
  ] },
  "explore": { objects: [
    (m) => P.globe(m, 1.4, 4.7),
    (m) => P.table(m, 4.2, 4.7, 0, 1.6, 0.9, C.paper),
    (m) => P.shelf(m, 3, 0.65),
  ] },
  "plan": { objects: [
    (m) => P.kanban(m, 3, 4.8, Math.PI),
    (m) => P.paperStack(m, 1, 4.6),
    (m) => P.shelf(m, 3, 0.65),
  ] },
  "general-purpose": { objects: [
    (m) => P.table(m, 4.2, 4.7, Math.PI, 1.5, 0.8),
    (m) => P.cabinet(m, 1.45, 4.9, Math.PI),
    (m) => P.shelf(m, 3, 0.65),
  ] },
  "lounge": { tint: 0xcfd8cf, objects: [
    (m) => P.rug(m, 3, 3.4, 4, 3, 0x5c7a6a),
    (m) => P.sofa(m, 3, 4, 0, 2.4, 0x7a6d8f),
    (m) => P.plant(m, 0.45, 5.2),
    (m) => P.plant(m, 5.55, 5.2),
  ] },
};
