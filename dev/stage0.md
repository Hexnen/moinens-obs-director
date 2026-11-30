# Etap 0: pomiary (2026-11-30)

Zakres: to, co dało się sprawdzić **bez dotykania OBS właściciela**. OBS nie był uruchamiany ani konfigurowany.
Środowisko: lane 3 (`http://localhost:30003`, `%LOCALAPPDATA%\FoundryVTT-3`, świat `invincible`, Foundry 14.363, system invincible 2.1.8),
prywatny headless Chrome z `moinen-maps/dev/tools/chrome.mjs` (WebGL: `ANGLE (NVIDIA GeForce RTX 3070 Ti Direct3D11)`, czyli prawdziwe GPU),
dwie strony 1600x900, DPR 1: MG (`127.0.0.31`) i „Kamera” (`127.0.0.32`, użytkownik-gracz). Ekran 165 Hz.
Oznaczenia: **[Z]** zmierzone/sprawdzone, **[N]** niesprawdzone.

## 1. Wydajność: drugi klient „Kamera” obok klienta MG [Z, z zastrzeżeniami]

Pomiar: `requestAnimationFrame` przez 8 s w każdej stronie jednocześnie (mediana, p99, „1% low” = 1000/p99, maks., klatki > 17,5 ms),
pamięć procesów przeglądarki (WMI), pamięć GPU (`nvidia-smi`, całe GPU). „Pan” = ciągły ruch kamery `canvas.pan` po elipsie ze zmianą zoomu
(gorszy przypadek niż planer, który rusza kamerę co kilka sekund).

| Scena | Układ | MG fps / p99 / maks. | Kamera fps / p99 / maks. | Klatki > 17,5 ms (MG / Kamera) |
|---|---|---|---|---|
| The Warehouse (5102x6650, 14 tokenów, widzenie tokenów, 8 świateł, deszcz) | tylko MG, spoczynek | 164,8 / 6,2 ms / 24 ms | — | 1 / — |
| The Warehouse | tylko MG, pan | 165,2 / 6,2 ms / 6 ms | — | 0 / — |
| The Warehouse | MG + Kamera, obaj w spoczynku | 165,2 / 6,2 / 6 | 164,7 / 6,2 / 30 | 0 / 1 |
| The Warehouse | MG spoczynek, Kamera pan | 161,4 / 6,2 / **115** | 164,8 / 6,2 / 18 | 4 / 1 |
| The Warehouse | obaj pan | 164,4 / 6,2 / 42 | 163,7 / 6,2 / 42 | 1 / 2 |
| street (4320x7680, 12 tokenów) | obaj w spoczynku | 164,7 / 6,2 / 24 | 164,8 / 6,2 / 24 | 1 / 1 |
| street | MG spoczynek, Kamera pan | 165,2 / 6,2 / 7 | 164,8 / 6,2 / 24 | 0 / 1 |

Pamięć:

| Stan | GPU (całe, MiB) | Przeglądarka testowa: suma private / working set | Wolny RAM systemu |
|---|---|---|---|
| przed testem (bez testowej przeglądarki) | 1161 | — | — |
| tylko MG (Warehouse) | 2371 | 3324 MB / 2469 MB | 1654 MB |
| MG + Kamera (Warehouse) | 2821-3011 | 3929-4840 MB / 3271-3964 MB | **580-1532 MB** |
| MG + Kamera (street) | 3007-3017 | 4339-4387 MB / 3759-3793 MB | 1093-1432 MB |

Wnioski:
- **GPU nie jest wąskim gardłem przy tych scenach.** Druga strona dokłada ok. 450-650 MiB VRAM (renderer Kamery ok. 0,8-0,9 GB pamięci prywatnej,
  proces GPU przeglądarki +0,6 GB). Na 8 GB zostaje >5 GB zapasu przy tych scenach. Obie strony trzymają ~165 fps, p99 6,2 ms.
- **RAM jest na granicy.** Przy otwartych na tym PC innych programach (Edge ~2,2 GB, aplikacja Claude ~1,9 GB, Discord) wolnej pamięci było
  0,6-1,5 GB z 16 GB już bez OBS. OBS (nagrywanie NVENC + Browser Source z własnym CEF) dołoży kilkaset MB do ~1 GB. To główne ryzyko (research §2.5 [N] -> potwierdzone).
  Pierwsza próba nagrania testowego wideo (ffmpeg VP9 1280x720 w tym samym czasie) przerwała się przy ~55 s, najpewniej z braku pamięci.
- Pojedyncze długie klatki (maks. 115 ms u MG przy ruchu Kamery) to pojedyncze zdarzenia, nie trend (p99 bez zmian).

Zastrzeżenia (czego ten pomiar NIE mówi):
- To headless Chrome, nie **CEF w OBS Browser Source** [N] i nie widoczne okno Chrome z Window Capture [N]. CEF bywa wolniejszy (research §2.4).
- `requestAnimationFrame` mierzy tempo strony, nie koszt kompozycji ani kodowania NVENC. Bez nagrywania OBS [N].
- Sceny bez pokazu zniszczeń, ognia, parallaxy i pixel-vfx w trakcie [N]; „street” to kopia bez aktywnych warstw zniszczeń w czasie pomiaru.
- Pomiar na lane, nie na `foundry.snieg.ovh` (sieć, Cloudflare) [N].

## 2. Czy gracz z prawami Obserwatora widzi to, co zakłada raport [Z]

Utworzony użytkownik „Kamera” (rola PLAYER), Obserwator na 3 aktorach z właścicielem-graczem (Denizen x2, Test Caster), ich tokeny
postawione na „The Warehouse” (widzenie tokenów włączone, ciemność 0,9, brak ścian). Kamera **nie kontroluje** żadnego tokenu.

- `canvas.effects.visionSources`: **3 źródła widzenia** = dokładnie 3 tokeny postaci graczy (Denizen A, Denizen B, Test Caster), bez zaznaczania. [Z]
- Ukryte tokeny (3 x Concussion Turret, `hidden: true`): **niewidoczne** dla Kamery (`token.visible = false`). [Z]
- Tokeny NPC w zasięgu widzenia/światła: widoczne; MG-owskie rzeczy (ukryte tokeny, szepty do innych) nie docierają. [Z dla tokenów; szepty: Foundry nie wysyła ich do innych graczy - zachowanie rdzenia, nie testowane osobno]
- Kamera nie jest MG (`isGM: false`), moduł odmawia pracy, gdy Kamera byłaby MG. [Z]
- Reżyser maps: lider pozostał przy MG (`leader = Gamemaster`, `isLeader: false` na Kamerze) przy obu kartach widocznych. Przypadek „MG chowa kartę” [N] (research §1.4 Minus 3).

## 3. Sprawdzone przy okazji (moduł MVP na żywo, lane 3) [Z]

- Ukrycie interfejsu na Kamerze: `#sidebar`, `#ui-left`, `#hotbar` itd. mają `display: none`; panele narzędziowe plus-ultra też (lista w decisions.md D?5).
- Łącznik OBS na Kamerze łączy się z **atrapą** obs-websocket (`dev/mock-obs.mjs`, port 44555) z przeglądarki `http://127.0.0.32` (pętla zwrotna -> pętla zwrotna, bez pytania LNA).
- Polecenia MG -> Kamera socketem (start, pauza, wznowienie, rozdział, stop) dochodzą; atrapa dostaje `StartRecord`, `CreateRecordChapter`, `PauseRecord`, `ResumeRecord`, `StopRecord`.
- Przerwa techniczna: włączenie -> Kamera sama pauzuje (`PauseRecord`), rozdział „Technical break”; wyłączenie -> `ResumeRecord`, technical-break przeładowuje Kamerę, dziennik wraca z `localStorage` i nagrywa dalej; czas pauzy (4,3 s) wyłączony z czasu nagrania.
- Dziennik po Stop trafia do MG i jest zapisany jako `obs-director-logs/rec-*.events.json` w danych lane.
- Gdy reżyser maps przejmuje ekran Kamery (forma „take”), planer stoi; formy „soft” (znacznik na krawędzi) reżyser gra też na Kamerze, bo tak planuje je lider - planer wtedy sam jedzie do miejsca zdarzenia. To potwierdza research §1.4 Minus 1: tryb „camera” w maps (faza 2) usunąłby znaczniki z nagrania.
- Ważne odkrycie (Foundry v14): w hooku `updateToken` przy animowanym ruchu `doc.x/doc.y` mają jeszcze STARE wartości; nowe są tylko w `changes`. Moduł liczy ruch z `changes`.

## 4. Czego nie sprawdzono (wymaga OBS właściciela)

1. Wydajność Kamery jako **OBS Browser Source** (CEF) vs okno Chrome, z nagrywaniem NVENC (fps, 1% low, VRAM, RAM). Decyzja A/B (D?2).
2. Czy CEF w OBS pozwala stronie `https://foundry.snieg.ovh` otworzyć `ws://127.0.0.1:4455` (Local Network Access bez okna pytania).
3. Czy `window.obsstudio` jest dostępne i czy `getControlLevel()` zwraca 5 przy „Page permissions: Full access”.
4. Rozdział Hybrid MP4 z `CreateRecordChapter` (OBS 30.2+, websocket 5.5+), widoczny w odtwarzaczu po zamknięciu pliku.
5. Logowanie Kamery w Browser Source (okno „Interact”) i zapamiętanie sesji.
6. Dźwięk: „Control audio via OBS” na Browser Source vs przechwytywanie aplikacji; brak podwójnej muzyki z karty MG.

### Co trzeba zrobić w OBS (dla właściciela, gdy da zgodę) - dokładna lista

1. Narzędzia -> Ustawienia serwera WebSocket: włączyć serwer, port 4455, uwierzytelnianie włączone, skopiować hasło (moduł go nie wyświetla).
2. Ustawienia -> Wyjście -> Nagrywanie: format **Hybrid MP4** (domyślny od OBS 32) - inaczej rozdziały trafiają tylko do dziennika JSON. Koder NVENC H.264 (lub HEVC), 1080p, 30 lub 60 fps (D?13).
3. Nowa scena (np. „Foundry Kamera”) ze źródłem **Browser** (Browser Source):
   - URL: `https://foundry.snieg.ovh/join` (raz zalogować się jako „Kamera” przez przycisk „Interact”), szerokość 1920, wysokość 1080;
   - „Page permissions”: **Full access to OBS (level 5)** (start/stop/pauza bez hasła);
   - „Control audio via OBS”: włączone (dźwięk gry z Kamery);
   - „Shutdown source when not visible” i „Refresh browser when scene becomes active”: wyłączone.
4. W kliencie Kamery (raz, przez „Interact” i adres z `?obsdUi`, albo w osobnym Chrome): ustawienia modułu „Połączenie z OBS” = auto,
   adres `ws://127.0.0.1:4455`, hasło z kroku 1.
5. U MG: w panelu „Nagrywanie (OBS)” wybrać użytkownika Kamera i kliknąć przycisk ustawienia (Obserwator na postaciach); w Lock View nie blokować
   Kamery; Hot Pan nie włączać na czas nagrania (decisions.md).
6. Test: Start w panelu MG -> OBS nagrywa; Rozdział; Pauza/Wznów; przerwa techniczna; Stop -> plik `.mp4` z rozdziałami i `obs-director-logs/*.events.json`.
7. Zmierzyć w OBS (Statystyki): klatki pominięte przy renderowaniu/kodowaniu, przy jednej sesji walki z pokazem zniszczeń.
