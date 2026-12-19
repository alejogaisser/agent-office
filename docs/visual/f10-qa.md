# F10 · QA independiente (HEAD c35fbfb, rama visual/f10)

Todo re-ejecutado desde cero. Sin cambios de producto ni commits. Fase de captura usada: `f99` (el script exige `f<n>`; `f10qa` da exit=2).

## Resultado: AC1-AC34 PASS (AC9, RAM/CPU/perf solo informados, 0029)

| AC | Veredicto | Evidencia propia |
|----|-----------|------------------|
| AC1 | PASS | typecheck + build exit=0 |
| AC2 | PASS | world 9, chat 6, kit 60, citadel 25, roles 104, motion 17 CHECK, 0 FAIL. test:ambient entera (una sola tanda, ~25 min): 32 CHECK ok, 0 FAIL; ambient.on +312 (rango 180-432) |
| AC3 | PASS | `--fase f99` x2: exit=0, overlap=0 x4, hashes iguales: hero 0dd4f83a4bce, overview 41758fd01b73, main-close 3c74752894fb, island-close 16427cf8bc03 (coinciden con la evidencia F10d) |
| AC4 | PASS | ambient.reduced +0; f10.reduced ok: live todo false, lifts 0 salvo 3 hundidas (-1.2), wind 0, personajes quietos, relay -> events.active=0 |
| AC5 | PASS | grep EffectComposer n=1; ganchos en dist n=1 |
| AC6 | PASS | TOKENS/STYLE/CONTRAST ok |
| AC7 | PASS | n=1 |
| AC8 | PASS | hero --at 80000 accentPct=0.000; --at 45000 accentPct=0.001; palette.nored ok (3/3 modulos, 52 tonos) |
| AC9 | PASS (informativo) | lod overview tris=125769 calls=24 workerMs=836 lod=0/6/6; hero tris=389389 calls=24 workerMs=886 lod=1/11/0 (F9: 121857/383953 calls=21). ambient.on +312 |
| AC10 | PASS | inertia 87.2 grados, reducido 0.000 |
| AC11 | PASS | distancia 432.4 -> 313.7, apagado vuela, reducido salta |
| AC12 | PASS | vuelo a T+8500, teclas sin vuelo |
| AC13 | PASS | gira 29.5 grados en 10 s; tecla/apagado/reducido quietos |
| AC14 | PASS | options + invalid ok |
| AC15 | PASS | 2 corridas exit=0, mismo hash de lamina c52593bd6322 (1278x532, 3x2); --frames 0 / 61, --step 0, varias poses -> exit=2 |
| AC16 | PASS | float: recorrido 0.59-0.60 por isla, 12 islas; test:motion float.* ok |
| AC17 | PASS | 12 rutas ok |
| AC18 | PASS | 0.030 % de pixeles distintos |
| AC19 | PASS | wind 0.08 -> 0 -> 0 |
| AC20 | PASS | Main 5 emisores / 60 gotas; far sin gotas |
| AC21 | PASS | 8 grupos, deriva 7.8, techo 6.5 bajo el fondo |
| AC22 | PASS | 2 corridas mismo hash c43edab5d60d (la evidencia anota 6de678...: esta desactualizada, la lamina cambio con el arreglo de reloj; ver abajo) |
| AC23 | PASS | 1 personaje en 4 islas del guion (resto far); lod overview 0 personajes |
| AC24 | PASS | caminan 3.0-5.9 en 5 s; Main sit + "!" (20 alturas); Architect sleep; Inactivo sit sin "!" |
| AC25 | PASS | main-close agents=main:walk:13.6 (>=12) |
| AC26 | PASS | spots.edge, spots.walk, agents.state ok |
| AC27 | PASS | toggle ok |
| AC28 | PASS | 2 corridas mismo hash a49cff472380 (la evidencia dice "Parcial", tres variantes; ya no reproduce: determinista tras el arreglo de F10d) |
| AC29 | PASS | -18.0 -> 0 a 1396 ms, polvo 32 max |
| AC30 | PASS | 1 mensajero 875-1975 ms, a <=1.37 |
| AC31 | PASS | chispas 1175-1800 ms |
| AC32 | PASS | 900 ms, tinte -> dormant #afb5c0; sink.preloaded y sink.revive ok |
| AC33 | PASS | f10d.end: +0 cuadros |
| AC34 | PASS | 2 corridas mismo hash c5e21115b3c9 (= evidencia) |

## Regresiones fuera de alcance
Ninguna encontrada. Movimiento reducido (+0 cuadros, live false), minimizada (ambient.minimized +0, restaurada +53 en 5 s), apagar ambiente/fps0 (+0), interruptores de Opciones (options/toggle/float world:false -> 0), HUD/chat (test:chat 6 CHECK ok), sin rojo (accentPct 0.000 sin trabajo; palette.nored), sin Math.random en ui/src/scene, `git status` limpio.

## No reproducible / discrepancias de la evidencia
- AC22 hash 6de6788025d3 y AC28 variantes 3d22/bcf3/b93d: ya no coinciden; la evidencia misma explica que el arreglo del reloj de F10d cambio las laminas de F10a-c. Con el codigo actual son estables (2/2). Los hashes de lamina de F10a-F10c en la evidencia estan obsoletos.
- La evidencia dice "Sin commit al escribir esto" en las 4 secciones; ya estan commiteadas (texto obsoleto).
- AC23: el criterio dice "islas con LOD near/mid"; en el arnes 640x400 solo 1 de 4 es near/mid (se verifica la igualdad, no un numero grande).
- AC8: accentPct=0.001 con trabajo (>0 y <=0.3, pasa literalmente; unidad no verificada).
- Notas: la suite test:ambient corre ~25 min en este entorno (supera el limite de 10 min de un comando; se corrio en segundo plano). `--fase f10qa` es invalido para capture-web.
- Procesos: todos los vite/chromium arrancados fueron detenidos (0 restantes).
