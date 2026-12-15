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
- Pomiar na lane, nie na `twoj-serwer.example` (sieć, Cloudflare) [N].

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
2. Czy CEF w OBS pozwala stronie `https://twoj-serwer.example` otworzyć `ws://127.0.0.1:4455` (Local Network Access bez okna pytania).
3. Czy `window.obsstudio` jest dostępne i czy `getControlLevel()` zwraca 5 przy „Page permissions: Full access”.
4. Rozdział Hybrid MP4 z `CreateRecordChapter` (OBS 30.2+, websocket 5.5+), widoczny w odtwarzaczu po zamknięciu pliku.
5. Logowanie Kamery w Browser Source (okno „Interact”) i zapamiętanie sesji.
6. Dźwięk: „Control audio via OBS” na Browser Source vs przechwytywanie aplikacji; brak podwójnej muzyki z karty MG.

### Co trzeba zrobić w OBS (dla właściciela, gdy da zgodę) - dokładna lista

1. Narzędzia -> Ustawienia serwera WebSocket: włączyć serwer, port 4455, uwierzytelnianie włączone, skopiować hasło (moduł go nie wyświetla).
2. Ustawienia -> Wyjście -> Nagrywanie: format **Hybrid MP4** (domyślny od OBS 32) - inaczej rozdziały trafiają tylko do dziennika JSON. Koder NVENC H.264 (lub HEVC), 1080p, 30 lub 60 fps (D?13).
3. Nowa scena (np. „Foundry Kamera”) ze źródłem **Browser** (Browser Source):
   - URL: `https://twoj-serwer.example/join` (raz zalogować się jako „Kamera” przez przycisk „Interact”), szerokość 1920, wysokość 1080;
   - „Page permissions”: **Full access to OBS (level 5)** (start/stop/pauza bez hasła);
   - „Control audio via OBS”: włączone (dźwięk gry z Kamery);
   - „Shutdown source when not visible” i „Refresh browser when scene becomes active”: wyłączone.
4. W kliencie Kamery (raz, przez „Interact” i adres z `?obsdUi`, albo w osobnym Chrome): ustawienia modułu „Połączenie z OBS” = auto,
   adres `ws://127.0.0.1:4455`, hasło z kroku 1.
5. U MG: w panelu „Nagrywanie (OBS)” wybrać użytkownika Kamera i kliknąć przycisk ustawienia (Obserwator na postaciach); w Lock View nie blokować
   Kamery; Hot Pan nie włączać na czas nagrania (decisions.md).
6. Test: Start w panelu MG -> OBS nagrywa; Rozdział; Pauza/Wznów; przerwa techniczna; Stop -> plik `.mp4` z rozdziałami i `obs-director-logs/*.events.json`.
7. Zmierzyć w OBS (Statystyki): klatki pominięte przy renderowaniu/kodowaniu, przy jednej sesji walki z pokazem zniszczeń.

## 5. Wyniki z OBS właściciela (2026-12-01)

Zgoda właściciela na konfigurację OBS (z warunkiem kopii). Kopia całego `%APPDATA%\obs-studio`: `C:\Users\santa\Documents\obs-studio-backup-2026-12-01` (MD5 sprawdzone, nietknięta).
Bez Foundry: nie łączono się z żadnym Foundry, strona testowa była lokalna. Hasło websocket nigdzie nie zapisane ani wypisane (skrypt testu czytał je z configu OBS tylko w pamięci).

### 5.1 Co ustawiono

- **OBS 32.0.1** (`C:\Program Files\obs-studio`), **obs-websocket 5.6.3** (rpc 1), **obs-browser 2.26.2**, CEF = **Chromium 127.0.6533.120** (z `navigator.userAgent` w Browser Source). [Z]
- **Nowy profil „Foundry Kamera”** (`basic\profiles\Foundry Kamera\basic.ini`): tryb Simple; nagrywanie do `D:/NAGRANIA/Foundry Kamera tests` (nowy podfolder ścieżki z profilu RPG `D:/NAGRANIA`); format **Hybrid MP4** (`RecFormat2=hybrid_mp4`); koder jak w RPG: **NVENC HEVC** (`nvenc_hevc`, jakość „Small”, AAC 160); wideo **1920x1080 -> 1920x1080, 30 fps** (D?13); 48 kHz stereo. Bez `service.json` (klucz strumienia nie kopiowany).
- **Nowa kolekcja scen „Foundry Kamera”** (`basic\scenes\Foundry_Kamera.json`): scena „Foundry Kamera” z jednym źródłem Browser „Foundry Kamera (Browser)”: URL `https://twoj-serwer.example/join`, 1920x1080, `webpage_control_level=5` (Full access), `reroute_audio=true` (Control audio via OBS), `shutdown=false`, `restart_when_active=false`, monitoring wyłączony. Kolekcja **nie ma** globalnych źródeł Desktop Audio / mikrofonu (dźwięk tylko z Kamery; zgodnie z §2.6 research: bez podwójnej muzyki).
- **Serwer WebSocket włączony**: `plugin_config\obs-websocket\config.json` `server_enabled=true`, port 4455, uwierzytelnianie włączone, **istniejące hasło zachowane** (16 znaków). To ustawienie globalne OBS (działa w każdym profilu). Uwaga: OBS 32 czyta ustawienia websocket z tego `config.json`; stara sekcja `[OBSWebSocket]` w `user.ini` (z `ServerEnabled=false`) jest nieużywana i została bez zmian - serwer i tak wstał.
- Profile „Gry”, „RPG” i kolekcje „RPG”, „Stream gier”, „Bez tytułu”: **bajt w bajt jak w kopii** (MD5). `global.ini` i `user.ini` też identyczne z kopią po teście (ostatnio używane: profil RPG, kolekcja RPG; OBS przy zamknięciu przepisał `user.ini` - klucze `[Basic]` i `DockState` przywrócone z kopii).

### 5.2 Wyniki sprawdzeń (punkty §4)

OBS uruchomiony z `--profile "Foundry Kamera" --collection "Foundry Kamera" --disable-updater`, zamknięty normalnie (zamknięcie okna, czysty `.sentinel`). Skrypt testu: moduł `scripts/obs-ws.mjs` (ten sam klient co w Kamerze) w Node 22.

| Sprawdzenie | Wynik |
|---|---|
| Websocket na `127.0.0.1:4455` z hasłem | **[Z] działa.** `Identified`, `GetVersion`: OBS 32.0.1, websocket 5.6.3, `CreateRecordChapter` dostępne. Bez hasła i ze złym hasłem: odmowa (`auth`). |
| Ustawienia wczytane z plików | **[Z]** `GetInputSettings`, `GetVideoSettings` (1920x1080 @ 30), `GetRecordDirectory`, `GetProfileParameter` (`hybrid_mp4`, `nvenc_hevc`) zgodne z §5.1. |
| §4.3 `window.obsstudio` i `getControlLevel()` | **[Z]** w Browser Source: `typeof window.obsstudio = "object"`, `pluginVersion 2.26.2`, **`getControlLevel()` = 5**; `getStatus()` zwraca `{recording, recordingPaused, replaybuffer, streaming, virtualcam}` (pole `recordingPaused` - tak, jak czyta `obs-link.mjs`); są `startRecording/stopRecording/pauseRecording/unpauseRecording`, `setCurrentScene`. |
| §4.2 Strona w Browser Source otwiera `ws://127.0.0.1:4455` | **[Z] dla strony z `http://127.0.0.1`:** połączenie otwarte, przyszedł `Hello` (op 0, 5.6.3, wymagane uwierzytelnienie), bez żadnego okna. **[N] dla `https://twoj-serwer.example`** (nie dało się wstawić strony testowej na zdalny host bez Foundry). Wniosek pośredni: CEF tu to Chromium 127, a LNA dla WebSocketów weszło w Chrome 147; `navigator.permissions.query({name:"loopback-network"})` i `"local-network-access"` rzucają TypeError (nazwy nieznane), więc LNA w tym CEF nie istnieje. Pytanie wraca przy aktualizacji do OBS 33 (CEF 150). |
| §4.4 Rozdziały Hybrid MP4 | **[Z]** nagranie 10 s przez websocket (`StartRecord`, 2 x `CreateRecordChapter`, `StopRecord`): plik `D:/NAGRANIA/Foundry Kamera tests/2026-12-01 01-00-43.mp4` (257 kB, 10,4 s, HEVC 1920x1080 30 fps, AAC, ścieżka „OBS Chapter Handler”). `ffmpeg -i` (ffmpeg 7.1; **ffprobe brak** na tym PC) pokazuje rozdziały: „Początek” 0-2,4 s (OBS dodaje go sam przy pierwszym rozdziale), „Test rozdział 1” 2,4-6,4 s, „Test chapter 2” 6,4-10,4 s. Polskie znaki zachowane. Klatka z 5 s pokazuje stronę testową. Odtwarzacz (VLC itp.) nie sprawdzony. |
| Zdarzenia | **[Z]** `RecordStateChanged`: STARTING, STARTED (z `outputPath`), STOPPING, STOPPED (z `outputPath`) - `obs-link.mjs` reaguje na STARTED/STOPPED, STARTING/STOPPING pomija. |
| Statystyki przy teście | **[Z]** 30 fps, 0 klatek pominiętych przy renderowaniu i kodowaniu, OBS ~198 MB RAM (tylko strona testowa, bez Foundry - nic nie mówi o §4.1). |

### 5.3 Nadal niesprawdzone

1. §4.1 wydajność Kamery (Foundry) w CEF z nagrywaniem NVENC - wymaga Foundry i użytkownika Kamera.
2. §4.2 dla prawdziwej strony `https://twoj-serwer.example` (mixed content `https -> ws://127.0.0.1` i LNA w CEF 127) - bardzo prawdopodobne, że działa (patrz wyżej), ale niezmierzone.
3. §4.5 logowanie Kamery przez „Interact” i zapamiętanie sesji.
4. §4.6 dźwięk gry przez „Control audio via OBS” (na teście cisza).
5. Rozdziały w odtwarzaczu (tylko ffmpeg).

### 5.4 Jak cofnąć

- Usunąć tylko nowe rzeczy: profil „Foundry Kamera” i kolekcję „Foundry Kamera” (w OBS: Profil / Kolekcja scen -> Usuń, albo przy zamkniętym OBS skasować `basic\profiles\Foundry Kamera\` i `basic\scenes\Foundry_Kamera.json(.bak)`); wyłączyć serwer w Narzędzia -> Ustawienia serwera WebSocket (albo `server_enabled=false` w `plugin_config\obs-websocket\config.json`). Folder `D:\NAGRANIA\Foundry Kamera tests` z jednym plikiem testowym można usunąć.
- Albo całość: przy zamkniętym OBS przywrócić `%APPDATA%\obs-studio` z kopii `C:\Users\santa\Documents\obs-studio-backup-2026-12-01`.
