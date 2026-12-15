# Moinen's OBS Director

[![Foundry VTT v13-v14](https://img.shields.io/badge/Foundry_VTT-v13--v14-f06a2f)](https://foundryvtt.com)
[![Latest release](https://img.shields.io/github/v/release/Hexnen/moinens-obs-director?label=release)](https://github.com/Hexnen/moinens-obs-director/releases/latest)

Record your Foundry VTT sessions with OBS Studio from a separate **Kamera** client: an ordinary player account that runs
in an OBS Browser Source, hides the interface and frames the action by itself, in combat and out of it. The GM starts,
pauses and stops the recording from Foundry; the module switches OBS scenes by game state, adds chapters and saves
replays of the big moments.

![The Recording (OBS) panel](docs/images/panel.webp)
<sub>The GM's Recording (OBS) panel: who the Kamera is, its connection, the recording state and the camera commands.</sub>

## Features

| | |
|---|---|
| **Kamera client** | A player account records, so the video shows only what players may see |
| **Shot planner** | Follows moves, groups, speakers, rolls, pings, doors and effects; in combat the active combatant and attacker-target pairs |
| **Calm camera** | Hysteresis, minimum shot length, dead zone and smoothing, so the frame does not jitter |
| **OBS control** | Start, stop, pause, chapters, through `window.obsstudio` or obs-websocket v5 |
| **Scenes by state** | Exploration, combat, spectacle, reveal and break can each have their own OBS scene |
| **Replays** | Saves the replay buffer 3 s after a takedown, a big destruction or a spectacle clash (at most once per 20 s) |
| **Automatic recording** | Off, when a GM and a player are online, or from the first combat |
| **Event log** | Every recording gets a JSON log of chapters and events, saved by the GM into the Foundry data |

## How it works

![Diagram: GM, Kamera client and OBS](docs/images/how-it-works.webp)
<sub>The GM's browser never connects to OBS. Commands go to the Kamera client, which talks to OBS on the recording PC.</sub>

The Kamera yields to other modules' shots when they run: Moinen's Maps director shots and destruction show,
Talking Heads spectacles, Sketch Reveal reveals and Invincible Plus Ultra's splash. With Moinen's Map Parallax its
invisible "virtual cursor" follows the subject of the current shot, so cursor light and tilt-shift focus on the action.

## Settings

![The module settings](docs/images/settings.webp)
<sub>World settings, set by the GM. The Kamera's OBS connection (address and password) is a client setting of that browser and is not shown here.</sub>

## Installation

In Foundry: **Add-on Modules → Install Module**, paste this manifest URL and click **Install**:

```
https://github.com/Hexnen/moinens-obs-director/releases/latest/download/module.json
```

Then enable **Moinen's OBS Director** in your world.

**Requirements**

- Foundry VTT **v13** or **v14**.
- OBS Studio with obs-websocket v5 (built in since OBS 28). Chapters need the **Hybrid MP4** format (obs-websocket 5.5+);
  without it they are only in the JSON log.
- A spare player account for the Kamera (the panel can create one).
- Optional: Moinen's Maps, Moinen's Technical Break, Invincible Plus Ultra, Moinen's Talking Heads, Moinen's Pixel VFX,
  Sketch Reveal, Moinen's SoundPad and GM Console add shots, chapters and states (see module.json).

## Getting started

1. **OBS:** enable the WebSocket server (Tools → WebSocket Server Settings). Add a Browser Source at 1920 x 1080 with
   your Foundry `/join` URL, page permission **Full access to OBS**, and **Control audio via OBS** on.
2. **GM:** open **Recording (OBS)** in the token controls, pick a player (or "new user Kamera") and press the setup
   button. The Kamera gets Observer on the player characters.
3. **Kamera, once:** in the Browser Source (Interact), open the game with `?obsdUi` at the end, log in as the Kamera,
   set **OBS connection** to Automatic and enter the obs-websocket address and password. Remove `?obsdUi` and reload.
4. **GM:** press **Start**. Try **Chapter**, **Pause**, **Resume**, then **Stop**. You get an `.mp4` with chapters and
   `obs-director-logs/<id>.events.json` in the Foundry data.

The full step-by-step setup (in Polish) is in [docs/REFERENCE.md](docs/REFERENCE.md).

## Privacy

The obs-websocket password is a client setting of the Kamera's browser and is never stored in the world. Only the
Kamera connects to OBS; the GM's and other players' browsers never do.

## For module developers

`game.modules.get("moinens-obs-director")?.api?.isCamera(user, purpose)` tells other modules that a user is the Kamera
(a viewer, not a player at the table); it is available from `init` and returns `false` when the module is off. The API
also has the panel's commands (start, stop, chapter, wide, follow, cut). Design notes: `dev/decisions.md`. Tests
without OBS: `node dev/run-all.mjs` (uses a mock obs-websocket). Interface languages: English and Polish.

## Credits

Made by Hexnen. Bugs and ideas: [issues](https://github.com/Hexnen/moinens-obs-director/issues).
