"use strict";

const directions = {
  mission: {
    summary: "Control de misión · Software oscuro, cian puntual y tiempos en monoespaciada. La pregunta pendiente domina el panel y el piso queda al centro.",
    tokens: "Segoe UI Variable y Cascadia Mono · 11 / 12 / 14 / 16 / 23 / 30 px · radios 5–11 px · cian #7de9fb · superficie #111d2c.",
    palette: { edge:"#243d52", floor:"#314c61", hall:"#254157", wall:"#57748c", glass:"#8bd9ed", desk:"#714e48", seat:"#8395a5", cyan:"#74e7fa", warm:"#ffbd78", shirt:["#e1a469","#78b9d8","#acd7cb","#b4a9de"], green:"#699d90" },
  },
  workshop: {
    summary: "Taller orbital · Materiales claros y acentos jade. Más aire entre filas, señalética amable y áreas de trabajo reconocibles por el mobiliario.",
    tokens: "Segoe UI Variable · 11 / 12 / 15 / 16 / 23 / 38 px · radios 6–16 px · jade #006556 · superficie #f7fcf9.",
    palette: { edge:"#44625e", floor:"#8eaaa0", hall:"#617f79", wall:"#bccdc4", glass:"#d4f4e9", desk:"#af8160", seat:"#638980", cyan:"#79ffdb", warm:"#ffd085", shirt:["#a15932","#18756b","#4183a1","#694986"], green:"#428969" },
  },
  archive: {
    summary: "Archivo nocturno · Navegación y actividad juntas a la izquierda. Índice compacto, títulos editoriales y un plano oscuro con iluminación localizada.",
    tokens: "Segoe UI Variable, Cascadia Mono y Georgia · 11 / 12 / 13 / 16 / 23 / 36 px · radios 4–6 px · lavanda #e0c2f7 · superficie #1f1b2e.",
    palette: { edge:"#3c304e", floor:"#4b3c5b", hall:"#39364f", wall:"#776487", glass:"#ccb3ea", desk:"#826469", seat:"#9881a6", cyan:"#d7afff", warm:"#ffbe77", shirt:["#e3ae7d","#ce91c8","#9db7ee","#a4caa4"], green:"#7e9a8d" },
  },
};

const canvas = document.querySelector("#office");
const context = canvas.getContext("2d");
const stage = canvas.parentElement;
const roomLabels = document.querySelector("#room-labels");
const status = document.querySelector("#scene-event");
const reduced = document.querySelector("#reduced");
const systemReduced = matchMedia("(prefers-reduced-motion: reduce)");
const tabs = [...document.querySelectorAll('[role="tab"]')];
const floorButtons = [...document.querySelectorAll("[data-floor]")];
const sessionButtons = [...document.querySelectorAll("[data-session]")];
const eventButtons = [...document.querySelectorAll("[data-event]")];
const compactLayout = matchMedia("(max-width: 790px)");

const rooms = [
  { x: 0.7, z: 0.65, w: 4.75, d: 3.3, name: "Arquitectura" },
  { x: 5.9, z: 0.65, w: 4.05, d: 3.3, name: "Desarrollo" },
  { x: 10.4, z: 0.65, w: 3.9, d: 3.3, name: "Pruebas" },
  { x: 0.7, z: 5.6, w: 4.75, d: 2.7, name: "Revisión" },
  { x: 5.9, z: 5.6, w: 4.05, d: 2.7, name: "Sala común" },
  { x: 10.4, z: 5.6, w: 3.9, d: 2.7, name: "Acceso" },
];
const floorLabels = {
  Software: ["Arquitectura", "Desarrollo", "Pruebas", "Revisión"],
  General: ["Coordinación", "Actividad", "Validación", "Revisión"],
};
const events = {
  launch: { title: "Desarrollador · Entró y llegó al escritorio", active: "Desarrollador · Entrando al piso", duration: 1350 },
  report: { title: "Revisor · Informe entregado a Arquitectura", active: "Revisor · Va a informar", duration: 1150 },
  edit: { title: "Desarrollador · Edit completado", active: "Desarrollador · Editando en su puesto", duration: 1050 },
  wait: { title: "Arquitecta · Espera respuesta", active: "Arquitecta · Espera respuesta", duration: 0 },
};

let direction = "mission";
let floor = "Software";
let night = false;
let turn = 0;
let event = "wait";
let animation = null;
let started = null;
let viewWidth = 0;
let viewHeight = 0;
let floorScale = 0;
let faces = [];
let colorCache = new Map();

function shade(hex, factor) {
  const key = hex + factor;
  if (!colorCache.has(key)) {
    const rgb = [1, 3, 5].map(i => Math.min(255, Math.round(parseInt(hex.slice(i, i + 2), 16) * factor)));
    colorCache.set(key, "rgb(" + rgb.join(",") + ")");
  }
  return colorCache.get(key);
}

function rotate(x, z) {
  const a = x - 7.5;
  const b = z - 4.45;
  if (turn === 1) return [-b, a];
  if (turn === 2) return [-a, -b];
  if (turn === 3) return [b, -a];
  return [a, b];
}

function screen([x, y, z]) {
  const [a, b] = rotate(x, z);
  return [
    viewWidth * 0.5 + (a - b) * floorScale * 0.89,
    viewHeight * 0.54 + ((a + b) * 0.47 - y) * floorScale,
  ];
}

function polygon(points, color, bias = 0) {
  const order = points.reduce((sum, [x, y, z]) => {
    const [a, b] = rotate(x, z);
    return sum + a + b + y * 0.22;
  }, 0) / points.length;
  faces.push({ points, color, order: order + bias });
}

function box(x, y, z, width, height, depth, color, bias = 0) {
  const a = [x, y + height, z];
  const b = [x + width, y + height, z];
  const c = [x + width, y + height, z + depth];
  const d = [x, y + height, z + depth];
  const [left, right] = [
    [[a, d, [x, y, z + depth], [x, y, z]], [b, c, [x + width, y, z + depth], [x + width, y, z]]],
    [[a, b, [x + width, y, z], [x, y, z]], [d, c, [x + width, y, z + depth], [x, y, z + depth]]],
  ];
  polygon(left[turn < 2 ? 1 : 0], shade(color, 0.64), bias);
  polygon(right[turn === 0 || turn === 3 ? 1 : 0], shade(color, 0.79), bias);
  polygon([a, b, c, d], shade(color, 1), bias + 0.025);
}

function seat(x, z, p) {
  box(x, 0.03, z, 0.12, 0.31, 0.12, p.edge);
  box(x - 0.12, 0.32, z - 0.12, 0.37, 0.11, 0.35, p.seat);
}

function desk(x, z, p, monitor) {
  box(x + 0.08, 0.05, z + 0.08, 0.12, 0.52, 0.13, p.edge);
  box(x + 0.93, 0.05, z + 0.08, 0.12, 0.52, 0.13, p.edge);
  box(x, 0.54, z, 1.17, 0.10, 0.61, p.desk);
  box(x + 0.46, 0.65, z + 0.08, 0.23, 0.16, 0.16, p.edge);
  box(x + 0.28, 0.77, z + 0.10, 0.61, 0.33, 0.09, p.edge);
  box(x + 0.31, 0.80, z + 0.19, 0.55, 0.26, 0.025, monitor);
  box(x + 0.40, 0.65, z + 0.37, 0.36, 0.025, 0.13, p.seat);
  seat(x + 0.52, z + 0.90, p);
}

function plant(x, z, p) {
  box(x, 0.02, z, 0.31, 0.30, 0.31, p.desk);
  box(x - 0.03, 0.32, z + 0.05, 0.22, 0.27, 0.19, p.green);
  box(x + 0.13, 0.35, z + 0.11, 0.22, 0.37, 0.21, p.green);
}

function person(x, z, p, index, pose, phase = 0) {
  const bob = pose === "walk" ? Math.abs(Math.sin(phase)) * 0.08 : 0;
  const seated = pose === "sit" || pose === "edit";
  const height = seated ? -0.07 : 0;
  const feet = seated ? 0.17 : 0;
  const step = pose === "walk" ? Math.sin(phase) * 0.14 : 0;
  const arm = pose === "edit" ? Math.sin(phase) * 0.09 : 0;
  const shirt = p.shirt[index];
  box(x - 0.14, 0.03, z + feet + step, 0.12, 0.29 + height, 0.16, p.edge);
  box(x + 0.03, 0.03, z + feet - step, 0.12, 0.29 + height, 0.16, p.edge);
  box(x - 0.17, 0.29 + height + bob, z - 0.04, 0.34, 0.36, 0.23, shirt);
  box(x - 0.24, 0.31 + height + bob, z - arm, 0.08, 0.28, 0.13, shirt);
  box(x + 0.17, 0.31 + height + bob, z + arm, 0.08, 0.28, 0.13, shirt);
  box(x - 0.12, 0.65 + height + bob, z - 0.025, 0.24, 0.24, 0.23, "#e5b08a");
  box(x - 0.125, 0.83 + height + bob, z - 0.035, 0.25, 0.09, 0.24, index % 2 ? "#3e3548" : "#584038");
}

function layout(progress) {
  const p = directions[direction].palette;
  const baseLight = night ? 0.76 : 1;
  // The footprint is ordered as a layer independent of the furniture above it.
  box(0, -0.33, 0, 15, 0.32, 8.9, p.edge, -40);
  box(0.15, -0.06, 0.17, 14.7, 0.08, 8.53, p.hall, -36);
  box(0.25, 0.022, 4.43, 14.35, 0.012, 0.04, p.glass, -32);
  box(0.25, 0.022, 5.18, 14.35, 0.012, 0.04, p.glass, -32);
  for (const [i, room] of rooms.entries()) {
    const { x, z, w, d } = room;
    const roomTint = i === 0 ? 0.83 : i === 5 ? 0.7 : 1.03;
    const tile = shade(p.floor, baseLight * roomTint);
    polygon([[x, 0.025, z], [x + w, 0.025, z], [x + w, 0.025, z + d], [x, 0.025, z + d]], tile, -27);
    for (let column = 1; column <= 3; column++) {
      box(x + column * w / 4, 0.029, z + 0.05, 0.016, 0.012, d - 0.10, p.hall, -25);
    }
    const backWall = (offset, length) => {
      box(x + offset, 0.03, z, length, 0.43, 0.10, p.wall);
      box(x + offset + 0.1, 0.39, z + 0.008, length - 0.20, 0.06, 0.105, p.glass);
    };
    if (i === 3 || i === 5) {
      const door = i === 3 ? 3.05 : 1.75;
      backWall(0, door);
      backWall(door + 1.04, w - door - 1.04);
    } else {
      backWall(0, w);
    }
    box(x, 0.03, z, 0.11, 0.37, d - 0.22, p.wall);
    if (i < 4) {
      const monitor = i === 0 ? p.warm : p.cyan;
      desk(x + 0.72, z + 0.72, p, monitor);
      desk(x + 2.32, z + 0.85, p, shade(monitor, 0.58));
    }
    plant(x + w - 0.62, z + 0.36, p);
  }
  box(6.6, 0.03, 6.3, 2.65, 0.4, 0.43, p.seat);
  box(6.6, 0.42, 6.31, 2.65, 0.18, 0.17, p.green);
  box(7.2, 0.22, 7, 1.48, 0.13, 0.54, p.desk);
  box(11.05, 0.03, 6.06, 2.48, 0.04, 1.32, p.edge);
  for (let step = 0; step < 5; step++) {
    box(11.35 + step * 0.33, 0.07, 6.33, 0.34, 0.08 + step * 0.085, 0.88, p.wall);
  }
  for (let x = 1; x < 15; x += 2.15) {
    box(x, 0.025, 4.79, 0.45, 0.028, 0.06, p.cyan, -22);
  }

  let developer = [7.12, 2.20, "sit", 0];
  let reviewer = [2.48, 7.32, "sit", 0];
  const phase = progress * 23;
  if (event === "launch" && progress < 1) {
    // Enter from the stairs and turn into the development room.
    developer = [...positionAlong([[12.7, 6], [12.7, 4.78], [7.5, 4.78], [7.12, 2.20]], progress), "walk", phase];
  }
  if (event === "report") {
    const [x, z] = positionAlong([[2.48, 7.32], [4.20, 6.1], [4.20, 4.78], [3.0, 4.78], [3.0, 2.35]], progress);
    reviewer = [x, z, progress < 1 ? "walk" : "stand", phase];
  }
  if (event === "edit" && progress < 1) {
    developer = [7.12, 2.20, "edit", phase * 2];
    box(6.94, 0.81, 1.57, 0.54, 0.24, 0.03, shade(p.cyan, 1.3), 0.22);
  }
  person(2.35, 2.85, p, 0, event === "wait" || event === "report" ? "stand" : "sit");
  person(developer[0], developer[1], p, 1, developer[2], developer[3]);
  person(11.73, 2.26, p, 2, "sit");
  person(reviewer[0], reviewer[1], p, 3, reviewer[2], reviewer[3]);
}

function positionAlong(points, progress) {
  const n = points.length - 1;
  const segment = Math.min(n - 1, Math.floor(progress * n));
  const t = progress * n - segment;
  const [x, z] = points[segment];
  const [nextX, nextZ] = points[segment + 1];
  return [x + (nextX - x) * t, z + (nextZ - z) * t];
}

function render(progress) {
  if (!viewWidth || !viewHeight) return;
  faces = [];
  layout(progress);
  context.clearRect(0, 0, viewWidth, viewHeight);
  faces.sort((a, b) => a.order - b.order);
  for (const { points, color } of faces) {
    context.beginPath();
    points.forEach((point, index) => {
      const [x, y] = screen(point);
      if (index) context.lineTo(x, y);
      else context.moveTo(x, y);
    });
    context.closePath();
    context.fillStyle = color;
    context.fill();
  }
}

function placeLabels() {
  roomLabels.replaceChildren();
  if (viewWidth < 340) return;
  for (const [index, name] of floorLabels[floor].entries()) {
    const room = rooms[index];
    const label = document.createElement("span");
    label.className = "room-label";
    label.textContent = name;
    if (index === 0) label.dataset.state = "espera";
    const [x, y] = screen([room.x + room.w * 0.48, 0.75, room.z + room.d * 0.48]);
    label.style.left = x + "px";
    label.style.top = y + "px";
    roomLabels.append(label);
  }
}

function size() {
  viewWidth = stage.clientWidth;
  viewHeight = stage.clientHeight;
  const ratio = Math.min(devicePixelRatio, 2);
  canvas.width = Math.round(viewWidth * ratio);
  canvas.height = Math.round(viewHeight * ratio);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  floorScale = Math.min(viewWidth / 23.3, viewHeight / 17.5);
  placeLabels();
  render(1);
}

function tick(time) {
  if (started === null) started = time;
  const progress = Math.min(1, (time - started) / events[event].duration);
  render(progress);
  if (progress < 1) {
    animation = requestAnimationFrame(tick);
  } else {
    animation = null;
    status.textContent = events[event].title;
  }
}

function play(name) {
  if (animation !== null) cancelAnimationFrame(animation);
  animation = null;
  started = null;
  event = name;
  eventButtons.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.event === event)));
  if (!events[event].duration || reduced.checked || systemReduced.matches || document.hidden) {
    status.textContent = events[event].title;
    render(1);
    return;
  }
  status.textContent = events[event].active;
  animation = requestAnimationFrame(tick);
}

function selectDirection(name) {
  direction = name;
  document.body.dataset.direction = name;
  document.querySelectorAll(".directions button").forEach(button =>
    button.setAttribute("aria-pressed", String(button.dataset.direction === name)));
  document.querySelector("#direction-summary").textContent = directions[name].summary;
  document.querySelector("#token-summary").textContent = directions[name].tokens;
  orderWorkspace();
  size();
}

function orderWorkspace() {
  const workspace = stage.parentElement;
  const panel = workspace.querySelector(".panel");
  if (direction === "archive" && !compactLayout.matches) {
    if (panel.nextElementSibling !== stage) workspace.insertBefore(panel, stage);
  } else if (stage.nextElementSibling !== panel) {
    workspace.insertBefore(stage, panel);
  }
}

function selectTab(active) {
  for (const tab of tabs) {
    tab.setAttribute("aria-selected", String(tab === active));
    tab.tabIndex = tab === active ? 0 : -1;
    document.getElementById(tab.getAttribute("aria-controls")).hidden = tab !== active;
  }
}

function selectFloor(name) {
  floor = name;
  document.querySelector("#floor-title").textContent = floor;
  const selected = sessionButtons.find(button => button.getAttribute("aria-pressed") === "true");
  const number = floor === "Software" ? "02" : "01";
  document.querySelector("#project-label").textContent = selected.querySelector("small").textContent + " · Piso " + number;
  floorButtons.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.floor === name)));
  placeLabels();
  render(1);
}

for (const button of document.querySelectorAll(".directions button")) {
  button.addEventListener("click", () => selectDirection(button.dataset.direction));
}
for (const button of sessionButtons) {
  button.addEventListener("click", () => {
    sessionButtons.forEach(session => session.setAttribute("aria-pressed", String(session === button)));
    document.querySelector("#session-title").textContent = button.title;
    document.querySelector("#session-project").textContent = button.querySelector("small").textContent;
    document.querySelector(".floors").hidden = button.dataset.session !== "office";
    selectFloor(button.dataset.session === "office" ? "Software" : "General");
    selectTab(document.querySelector(button.dataset.session === "office" ? "#tab-now" : "#tab-session"));
  });
}
for (const button of floorButtons) button.addEventListener("click", () => selectFloor(button.dataset.floor));
for (const button of eventButtons) button.addEventListener("click", () => play(button.dataset.event));
for (const button of document.querySelectorAll("[data-camera]")) {
  button.addEventListener("click", () => {
    const step = Number(button.dataset.camera);
    turn = step === 0 ? 0 : (turn + step + 4) % 4;
    placeLabels();
    render(1);
  });
}
document.querySelector("#lighting").addEventListener("click", ({ currentTarget }) => {
  night = !night;
  document.body.classList.toggle("is-night", night);
  currentTarget.textContent = night ? "Ver día" : "Ver noche";
  currentTarget.setAttribute("aria-pressed", String(night));
  render(1);
});
document.querySelector("#open-question").addEventListener("click", ({ currentTarget }) => {
  const open = currentTarget.getAttribute("aria-expanded") === "true";
  currentTarget.setAttribute("aria-expanded", String(!open));
  document.querySelector("#question-preview").hidden = open;
  currentTarget.textContent = open ? "Ver pregunta" : "Ocultar pregunta";
});
tabs.forEach((tab, index) => {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", event => {
    const commands = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 };
    if (!(event.key in commands)) return;
    event.preventDefault();
    const next = tabs[commands[event.key]];
    selectTab(next);
    next.focus();
  });
});
reduced.checked = systemReduced.matches;
reduced.addEventListener("change", () => { if (reduced.checked && animation !== null) play(event); });
systemReduced.addEventListener("change", () => {
  reduced.checked = systemReduced.matches;
  if (reduced.checked && animation !== null) play(event);
});
compactLayout.addEventListener("change", orderWorkspace);
document.addEventListener("visibilitychange", () => { if (document.hidden && animation !== null) play(event); });
new ResizeObserver(size).observe(stage);
const requestedDirection = location.hash.slice(1);
selectDirection(Object.hasOwn(directions, requestedDirection) ? requestedDirection : direction);
play(event);
