# Paso 0C: clic en una notificación de Windows (resultado del tester)

Fecha: 2026-11-28 (hora local 19:45 a 20:10). Artefacto del tester; no se commitea código del probe.

## Veredicto: PASA (con C5 y C7 informativos negativos)

El clic en el banner de un aviso lleva `Arguments = ao-session=probe-0c-<n>` al `Activated` del proceso en marcha, restaura la ventana al frente y no abre una segunda instancia. AC8 exige entonces la rama con la sesión seleccionada. El clic desde el centro de notificaciones (banner vencido) no llegó, y con la app cerrada no se abre nada: el diseño de S3 ya lo asume (fuera de alcance: clic con la app cerrada).

## Qué se instaló y cómo (autorizado por el usuario)
- Instalación paralela `Agent Office 0C` (por usuario, `%LOCALAPPDATA%\Agent Office 0C`, accesos en Inicio y escritorio, clave HKCU de desinstalación, AUMID `dev.agent-office.paso0c`). Build de un worktree temporal (`%TEMP%\ao-0c`, HEAD `dc8bbf8`) con `windows` 0.62 (ya en `Cargo.lock`) y `src-tauri/src/probe0c.rs`; `CARGO_TARGET_DIR=%TEMP%\ao-0c-target`; `tauri build --config` con `productName` "Agent Office 0C" e `identifier` `dev.agent-office.paso0c`; `...setup.exe /S`.
- Arranque con `AGENT_OFFICE_LOG=debug`, `AO_PASO0C=1`, `AGENT_OFFICE_CLAUDE_DIR` a una carpeta vacía de `%TEMP%`, y `APPDATA` y `LOCALAPPDATA` apuntando a una carpeta de trabajo (el log del probe no tocó `%LOCALAPPDATA%\agent-office`).
- El probe: AUMID = `identifier`; seis toasts (a los 20 s y cada 45 s) con `launch="ao-session=probe-0c-<i>"`, `activationType="foreground"`.
- C6 se omitió por indicación del usuario (no se cambió ninguna configuración de notificaciones de Windows).

## Resultados
Horas en UTC (local = UTC-3). Las líneas son del log del probe (`stderr`).

- **C2 (instalación y arranque): OK.** El instalador creó la carpeta, el acceso en Inicio y la clave de desinstalación. Primera llamada a `Setting()` (la primera vez que corre el AUMID): error `0x80070490` (elemento no encontrado); desde la segunda vez, `NotificationSetting(0)` (= Enabled). `Show` no falló nunca. El historial de Windows (`ToastNotificationManager.History.GetHistory`) mostró los avisos en el centro (5, después 15). Hay que tener en cuenta para AC11: el primer `Setting()` de una app recién instalada puede dar error; el diseño ya dice «si `Setting()` da error, se intenta mostrar igual».
- **El banner no es visible por UI Automation ni por `EnumWindows`** (ninguna ventana nueva ni elemento con el texto, ni en el árbol de explorer ni de ShellHost). Aparece unos 2,5 a 3 s después de `Show` y se ve en pantalla abajo a la derecha. Hubo que usar el mouse real (ver abajo). Para AC7/AC8 de S3 esto implica que la verificación del banner no se automatiza con UIA: hay que mirar la pantalla o el log.
- **C3 (app minimizada, clic en el banner): PASA.** Aviso 2 (el aviso 1 se vio en pantalla pero no se tocó en esa corrida):
  - `22:57:54.520 probe0c shown 2`; clic a las `22:57:57.673`.
  - `22:57:57.761 probe0c activated args=ao-session=probe-0c-2` (0,09 s después del clic).
  - `22:57:57.768 minimized false`; `22:57:58.063 probe0c foreground=true iconic=false`.
  - Una sola instancia (`Get-Process agent-office`: un solo pid, el de `Agent Office 0C`). Tras el clic, `iconic=False foregroundIsApp=True` medido desde fuera.
- **C4 (ventana restaurada pero detrás, sin minimizar; clic en el banner): PASA.** Detrás de una ventana propia maximizada (formulario WinForms de prueba, en lugar del Bloc de notas), con la ventana de Agent Office `iconic=False foregroundIsApp=False`:
  - clic a las `22:59:27.679`; `22:59:27.760 probe0c activated args=ao-session=probe-0c-3`; `22:59:28.067 probe0c foreground=true iconic=false`; desde fuera `foregroundIsApp=True`. Misma instancia.
  - Observación: el `args` fue el del aviso 3 (el 4 se había mostrado 3 s antes); Windows muestra los banners en cola, así que el que se toca puede ser el anterior. No cambia el resultado.
- **C5 (informativo, banner vencido, clic desde el centro con Win+N): NO LLEGA.** Dos intentos con el panel abierto y la tarjeta «Paso 0C · Aviso 6: tocalo» verificada en pantalla en el punto del clic: sin línea `activated` en el log, la ventana siguió minimizada (`iconic=True`), sin segunda instancia. Es el límite que se esperaba sin activador COM.
- **C6: no se hizo** (decisión del usuario).
- **C7 (informativo, app cerrada, clic en un aviso del centro): no pasa nada.** Dos intentos (uno con el panel verificado en pantalla): no apareció ningún proceso `agent-office` en 4 s.

## Efecto en S3
- AC8 se exige en la rama «sesión seleccionada» (clic en el banner con la app en marcha: `args` llega y la app queda al frente en menos de 1 s).
- El clic desde el centro (banner vencido) y con la app cerrada quedan sin restaurar la app. Si S3 quiere cubrir el centro de notificaciones, hace falta el activador COM o un mutex propio (opciones del plan, sección «Si el Paso 0C frena»); no es necesario para AC8.
- Los banners no se ven por UIA: los checks de S3 que dependan del banner (AC7) tienen que usar el log (`notify shown`) y, para verlo, la pantalla.

## Seguridad y limpieza (AC109, C0)
- Antes: los `.exe` de la instalación del usuario (`agent-office.exe` `C73280FC…8815995`, `uninstall.exe` `B649A150…ED98DF1`) y su `config.json` (`16584BC0…FC5B8`). No había procesos `agent-office` del usuario en marcha cuando empezó el Paso 0C; no se tocó ninguno.
- Después: `uninstall.exe /S` de la 0C y se borraron `%LOCALAPPDATA%\dev.agent-office.paso0c`, la clave `Notifications\Settings\dev.agent-office.paso0c`, `%TEMP%\ao-0c-target`, `%TEMP%\ao-0c-conf.json`, `%TEMP%\ao-0c-claude`, el historial de avisos de la 0C y el worktree `%TEMP%\ao-0c` (`git worktree list` solo muestra `functional` y `graphics`). Repetidos los chequeos de C0: los hashes del usuario son idénticos, no queda `Agent Office 0C` (carpeta, accesos de Inicio y escritorio, clave de desinstalación), y el repositorio no tiene cambios del probe (`git status` solo muestra `slices.md` modificado y `S3-plan.md` nuevo, que no son del tester).
- Incidente a señalar: en un intento de C5, un clic con el mouse real cayó fuera del panel (Win+N se había abierto y cerrado al repetirlo) sobre una ventana de Claude, en una fila de texto sin acción; no hubo efecto visible.

## Notas de proceso
- Se usó el mouse y el teclado reales (Win+N) en ráfagas cortas, tras anotar la ocupación en «Pantalla» de la nota de coordinación. Se tomaron capturas de recortes de pantalla (esquina del banner y panel de notificaciones) para ubicar el banner; se borraron. El primer recorte de panel mostró notificaciones de otras apps (no se guardó nada).
