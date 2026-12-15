# Moinen's OBS Director

Nagrywanie gry Foundry VTT (v13-v14) przez OBS Studio z osobnego klienta „Kamera”. Kamera to zwykły użytkownik-gracz, więc nagranie pokazuje tylko to, co widzą gracze. Kamera sama wybiera kadr, w walce i poza nią. Moduł steruje OBS: start, stop, pauza, rozdziały, sceny według stanu gry i zapis powtórek.

- **Kamera** (gracz wskazany przez MG): interfejs ukryty, planer ujęć, połączenie z OBS, dziennik zdarzeń.
- **MG**: panel „Nagrywanie (OBS)” (kontrolki tokenów, ikona kamery), API dla makr, makra do tabletu gm-console. Przeglądarka MG nigdy nie łączy się z OBS.
- **Pozostali gracze**: nic się u nich nie zmienia.

## Ustawienie (krok po kroku)

### 1. OBS (raz)

1. **Narzędzia → Ustawienia serwera WebSocket**: włącz serwer, port `4455`, uwierzytelnianie włączone. Skopiuj hasło.
2. **Ustawienia → Wyjście → Nagrywanie**:
   - format **Hybrid MP4** (domyślny od OBS 32). Rozdziały działają tylko w tym formacie. Przy innym formacie są tylko w dzienniku JSON.
   - koder NVENC H.264 (albo HEVC), 1080p, 30 lub 60 kl./s.
3. Opcjonalnie **Ustawienia → Wyjście → Bufor powtórek**: włącz i ustaw długość (np. 30 s). Bez tego powtórki się nie zapisują, a reszta działa.
4. **Scena** (np. „Kamera”) ze źródłem **Przeglądarka** (Browser Source):
   - URL: adres Foundry z `/join` (np. `https://twoj-serwer.example/join`); szerokość 1920, wysokość 1080;
   - zaloguj Kamerę raz przez przycisk **„Interakcja”** (Interact);
   - **Uprawnienia strony** (Page permissions): **Pełny dostęp do OBS** (poziom 5). Wtedy start, stop i pauza działają bez hasła;
   - **Steruj dźwiękiem przez OBS** (Control audio via OBS): włączone. Dźwięk gry pochodzi z Kamery;
   - **Wyłącz źródło, gdy niewidoczne** i **Odśwież przeglądarkę, gdy scena staje się aktywna**: wyłączone.
5. Opcjonalnie: osobne sceny na stany gry, np. „Walka”, „Spektakl”, „Odsłona”, „Przerwa”. Każda zawiera to samo źródło przeglądarki (dodaj je jako odwołanie, nie kopię) plus własne nakładki.
6. Dźwięk: nie nagrywaj całego „Dźwięku pulpitu”, bo karta MG gra tę samą muzykę. Discord (jeśli gracze się zgodzą) dodaj jako osobne źródło: przechwytywanie dźwięku aplikacji.

### 2. Foundry: MG

1. Włącz moduł w świecie. W panelu „Nagrywanie (OBS)” wybierz gracza (albo „nowy użytkownik Kamera”) i kliknij ikonę ustawienia. Kamera dostaje flagę i uprawnienia Obserwatora na postaciach graczy.
2. **Ustawienia modułu (świat)**:
   - styl kamery;
   - pauza na przerwę techniczną;
   - rozdziały;
   - **automatyczne nagrywanie**: wyłączone / gracze przy stole / pierwsza walka;
   - **sceny OBS według stanu**: włącz i wpisz dokładne nazwy scen z OBS. Puste pole oznacza scenę stanu niżej na liście;
   - **powtórki przy wielkich chwilach** i **włączaj bufor powtórek**.
3. Lock View: nie blokuj Kamery. Hot Pan: nie włączaj podczas nagrania.
4. Tablet: w panelu kliknij **Makra**. Powstaje folder „OBS-reżyser” z makrami: Start, Stop, Pauza/Wznów, Rozdział, Powtórka, Szeroko, Śledź zaznaczone, Cięcie, Auto. W gm-console dodaj je do tablicy jako kafelki.

### 3. Foundry: klient Kamery (raz)

1. W źródle przeglądarki OBS („Interakcja”) otwórz adres gry z `?obsdUi` na końcu. Interfejs będzie wtedy widoczny.
2. Ustawienia modułu (klient):
   - **Połączenie z OBS** = Automatycznie;
   - **adres** `ws://127.0.0.1:4455`;
   - **hasło** z kroku 1.1. Hasło zostaje tylko w tej przeglądarce.
3. Dice So Nice: pokazuj rzuty innych graczy.
4. Usuń `?obsdUi` z adresu i przeładuj.

### 4. Próba

W panelu MG kliknij Start. OBS nagrywa. Potem: Rozdział, Pauza i Wznów, przerwa techniczna (nagranie stoi), Stop. Wynik: plik `.mp4` z rozdziałami oraz dziennik `obs-director-logs/<id>.events.json` w danych Foundry. W OBS → Statystyki sprawdź pominięte klatki.

## Co Kamera robi sama

- **Śledzi akcję także bez walki**: ruch (start i cel w kadrze), grupy, spotkania, mówiący (czat IC, talking-heads, Discord), rzuty, znaczniki, drzwi, moce pixel-vfx.
- **W walce**: aktywny walczący, para atakujący–cel, uderzenie z najazdem przy pokonaniu, pod koniec spokojnej tury lekkie przesunięcie ku następnemu.
- **Ustępuje** ujęciom reżysera moinen-maps, pokazowi zniszczeń, spektaklom talking-heads, odsłonom sketch-reveal i splashowi plus-ultra.
- **Bez drgań**: histereza, minimalna długość ujęcia, strefa martwa, wygładzanie, ruch dopiero przy równych klatkach.
- **Sceny OBS**: przerwa > spektakl > odsłona > walka > eksploracja. Z przerwy, spektaklu i odsłony przełącza od razu, inne zmiany po 1,5 s stabilnego stanu.
- **Powtórki**: zapis bufora 3 s po pokonaniu, wielkim zniszczeniu albo starciu spektaklu, najwyżej raz na 20 s.
- **Pauza a bufor powtórek**: przerwa techniczna i przycisk Pauza zatrzymują bufor powtórek przed pauzą nagrania (bez okienka OBS „Nie można zapisać powtórek podczas pauzy nagrywania”) i włączają go po wznowieniu, tylko jeśli działał przed pauzą. Zawartość bufora sprzed pauzy przepada. Pauza gry w Foundry (Spacja) nie rusza nagrania.
- **Wirtualny kursor** (z moinens-map-parallax w wersji z `api.subject`): Kamera nie ma myszy, więc jej kursor jest niewidzialną „ręką”, która płynnie jedzie do bohatera bieżącego ujęcia i trzyma się go. Światło kursora (relief, cienie, faktura) oświetla akcję, a tilt-shift w presetach Kursor i Token ustawia ostrość na bohaterze ujęcia i na jego wysokości. Gdy planista ustępuje (ujęcie reżysera, pokaz), ręka wraca na środek ekranu. Nic nie jest rysowane, a kursor widziany przez innych graczy się nie zmienia.
- **Rozdziały**: scena, walka, runda, przerwa, pokaz zniszczeń, spektakl, odsłona i gazeta, cios ze splashu, zmiana klimatu (SoundPads), podsumowanie sesji.

## Dla innych modułów

`game.modules.get("moinens-obs-director")?.api?.isCamera(user, purpose)`: znacznik „ten użytkownik to Kamera (widz, nie gracz przy stole)”. Jest dostępny od `init`. Gdy moduł jest wyłączony, zwraca `false`. Szczegóły: `dev/decisions.md`.

Test bez OBS: `node dev/run-all.mjs` (atrapa obs-websocket w `dev/mock-obs.mjs`).
