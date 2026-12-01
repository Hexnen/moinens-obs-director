# moinen-maps, faza 2 dla OBS-reżysera: specyfikacja zmian (do wykonania przez agenta maps)

**Aktualizacja 2026-12-01 (agent maps): §1-§5 zrobione w moinen-maps (niezacommitowane, na 8cc5879): tryb `camera`, Kamera poza wyborem lidera, `api.director.baseView`, `follow` auto = `"action"` na Kamerze, `capabilities`; testy `dev/director-camera.test.mjs`, na żywo harness `obsd` O2.**

Stan: 2026-12-01. **Nic z tego nie jest jeszcze zrobione w moinen-maps** (moduł jest w trakcie migracji na bibliotekę synchronizacji; ten plik to zlecenie na później).
OBS-reżyser (0.2.0) już woła te API, **gdy są**, i bez nich działa jak w 0.1.0 (patrz §6). Numery linii z `moinen-maps` @ edefd72 (0.7.12), `scripts/director/`.

Cel (research.md §5.3): na kliencie Kamera reżyser maps ma grać ujęcia jak na nagraniu, a nie jak u gracza z myszką: zawsze przejęcie, bez znaczników na krawędzi, bez „zajętości”, powrót do kadru planera zamiast „domu” gracza; Kamera nigdy nie jest liderem; walka prowadzona przez plus-ultra idzie za akcją.

Jak rozpoznać Kamerę (wspólny znacznik, research §6.2):

```js
const obs = game.modules.get("moinens-obs-director");
const isCamera = (u = game.user) => !!(obs?.active && obs.api?.isCamera?.(u));   // api jest od `init`; false, gdy moduł wyłączony
```

`isCamera(user)` jest gotowe od hooka `init` OBS-reżysera (działa w `setup`, `ready`, przy wyborze lidera). Nie czytać samej flagi użytkownika: api uwzględnia też ustawienie „Włącz OBS-reżysera”.

---

## 1. Tryb klienta `dirMode: "camera"`

**Gdzie:** `director.mjs` 66-69 (rejestracja `dirMode`), 80-84 (`myMode`), 458-466 (`ctxOf`), `core.mjs` 319-327 (`decide`), `section.mjs` 51 (lista w UI).

1. Dodać wybór `camera` do `choices` ustawienia klienta `dirMode` (`D("modeCamera")`, PL „Kamera (nagranie)”, EN „Camera (recording)”). W UI (`section.mjs` 51) pokazywać go tylko, gdy `isCamera()` (inni gracze go nie potrzebują).
2. `myMode()`: gdy `isCamera()` i ustawienie to `auto` → zwracać `"camera"` (Kamera nie musi niczego klikać). OBS-reżyser i tak ustawia `dirMode = "camera"` na swoim kliencie, gdy ten wybór istnieje (`camera.mjs` `useMaps`).
3. `ctxOf(shot)` dla `mode === "camera"`: `mode: "full"`, `busy: false` (Kamera nie ma rąk; ignorować też `Ov.freeRect().covered` - interfejs jest ukryty), `camera: !cameraHeld()` (bez `opts.noCamera`), `softOn: false`.
4. `decide` (`core.mjs` 319-327): dla `ctx.mode === "camera"` **nigdy** `"soft"`: ujęcie `form: "soft"` (zaplanowane przez lidera jako znacznik) też gra jako `"take"`, o ile `ctx.visible` i `!ctx.show`; gdy nie może przejąć (`!ctx.camera`) → `"none"` (nie znacznik). Test czysty w `dev/` maps: tabela przypadków (soft→take, busy ignorowane, gm-only → none, niewidoczne → none, show → none).
5. Osobny wygląd dla Kamery: preset „broadcast” w `Dir.lookFor` (pasy zawsze, dłuższe `hold` ×1,25, bez wstrząsu ekranu > 0,6). Wybierany, gdy `mode === "camera"`. Liczby do ustalenia przez agenta maps (opcjonalne; bez tego Kamera gra preset świata).
6. Klik/Esc/kółko (`director.mjs` 649, 658 oraz słuchacze w `start`): na Kamerze bez znaczenia (brak użytkownika przy myszy) - nie trzeba nic zmieniać.

## 2. Kamera nigdy nie jest liderem

**Gdzie:** `director.mjs` 152-166 (`leaderId`), `core.mjs` 471-482 (`pickLeader`).

1. `leaderId()`: lista `users` dostaje pole `camera: isCamera(u)`.
2. `pickLeader(users, …)`: `const act = users.filter((u) => u.active && !u.camera);` (gdy poza Kamerą nikogo nie ma → `null`, reżyser nie planuje; Kamera sama nic nie planuje).
3. `isLeader()` na Kamerze zawsze `false` (wynika z 2.). Zdarzenia Kamery idą do lidera jak u gracza (`director.mjs` 216-230), więc nic się nie gubi.
4. Test czysty: `pickLeader` z MG o ukrytej karcie + Kamera z widoczną kartą → MG (dziś wygrywa Kamera, research §1.4 Minus 3).

## 3. `api.director.baseView(fn)`: dokąd wraca przejęcie

**Gdzie:** `director.mjs` 545-547 (`home` w `start`), 677-695 (`endTake`), `screen.mjs` 182, 205-209, 373 (`home`, `S.prev`), `directorApi` 882-887.

1. Nowe API: `baseView(fn | null)` - rejestruje jedną funkcję `fn() -> { x, y, scale } | null` (w px sceny). Zwraca poprzednią. Dodać do `directorApi`.
2. W `start(shot)`: gdy `fn` jest i zwraca poprawny widok, `home` dla `Screen.begin` to ten widok (zamiast `Screen.home` / bieżącego widoku): `home: base ?? sg?.home ?? null`, a `from` liczone jak dziś.
3. W `endTake(why)`: przy `"done"` (i `"cut"`) powrót przez `Screen.end({ backMs, hold: 0 })` jedzie do widoku z `fn()` wołanego **w chwili końca** (planer mógł zmienić temat w trakcie ujęcia) - czyli `Screen.end` dostaje opcję `home` albo `S.prev` jest podmieniane tuż przed końcem.
4. Tylko na kliencie, na którym zarejestrowano `fn` (Kamera). Gracze bez zmian.
5. OBS-reżyser rejestruje: `api.director.baseView(() => planner.baseTarget(view))` - kadr bieżącego ujęcia planera (`planner-core.mjs` `baseTarget`), `null`, gdy planer wyłączony albo nie ma ujęcia (wtedy maps robi to, co dziś).

## 4. Walka prowadzona: `follow: "action"` na Kamerze

**Gdzie:** `source-stage.mjs` 63-73 (`camera(o)`), `zones-api.md` §39.

1. Już działa bez zmian: OBS-reżyser woła na Kamerze `api.zones.camera({ follow: "action" })`, gdy follow w mocy nie jest `"action"` (zapis do ustawienia klienta `dirFollow`). Plus-ultra woła `shot` na każdym kliencie, więc Kamera gra takty open/hit/miss/kill/move/close.
2. Zmiana w maps (mała): gdy `isCamera()`, `follow()` w trybie `auto` daje `"action"` (żeby nie zależeć od zapisu ustawienia), a `stageFollow()` daje `"all"` jak dziś.
3. W trakcie `shot` (owner `"action"`) planer OBS stoi (`status().screen` niepuste) - bez zmian.

## 5. Możliwość wykrycia (wersjonowanie)

Dodać `directorApi.capabilities = { cameraMode: true, baseView: true, cameraLeader: true }`. OBS-reżyser sprawdza dziś: `typeof api.director.baseView === "function"` i obecność `"camera"` w `choices` ustawienia `moinen-maps.dirMode`; pole `capabilities` będzie trzecią drogą (raport w panelu MG: `status.maps`).

## 6. Co robi OBS-reżyser 0.2.0 dziś, bez tych zmian (fallback)

| Brak w maps | Zachowanie OBS-reżysera |
|---|---|
| `baseView` | Po przejęciu maps wraca do „domu” (widoku sprzed ujęcia); planer po `end` sam jedzie do swojego kadru (jak 0.1.0). |
| `dirMode: "camera"` | `dirMode` zostaje `auto` (= full). Znaczniki „soft” mogą pojawić się na nagraniu (gdy lider zaplanuje soft); planer wtedy jedzie do miejsca zdarzenia sam. |
| wykluczenie z lidera | Kamera może zostać liderem, gdy MG schowa kartę (research §5.6 p. 8). Bez wpływu na nagranie, tylko na to, kto planuje. |
| `follow` w trybie auto | OBS-reżyser zapisuje `dirFollow = "action"` na Kamerze sam. |

## 7. Testy po stronie maps (dla agenta maps)

- czyste: `decide` w trybie camera (tabela z §1.4), `pickLeader` z Kamerą (§2.4), `baseView` w `start`/`endTake` z atrapą `Screen` (powrót do widoku z `fn` wołanej przy końcu);
- na żywo (lane, MG + Test Gracz 1 jako Kamera, OBS-reżyser z atrapą OBS): lider = MG przy ukrytej karcie MG; ujęcie soft od lidera gra na Kamerze jako take; po ujęciu kamera wraca do kadru planera (`api.planner.baseTarget`), nie do widoku sprzed ujęcia;
- `node --expose-internals modules/moinen-maps/dev/free-identifiers.test.mjs modules/moinen-maps/scripts`.
