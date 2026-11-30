/**
 * Moinen's OBS Director - entry point.
 * Roles by user: the KAMERA (the player user named in the world setting / flagged `camera`) hides the interface, runs the broadcast
 * planner and the OBS link; a GM gets the panel, the API and sends commands over the module socket; everyone else does nothing.
 * The Kamera is always a PLAYER (never a GM): it records exactly what players may see.
 */
import { MODULE_ID, CHANNEL, S, isCameraUser, cameraUserId, T } from "./shared.mjs";
import { optionsFor } from "./planner-core.mjs";

const lazy = { camera: null, gm: null };
const loadCamera = () => (lazy.camera ??= import("./camera.mjs"));
const loadGm = () => (lazy.gm ??= import("./gm.mjs"));

Hooks.once("init", () => {
  const f = foundry.data.fields;
  const W = (key, o) => game.settings.register(MODULE_ID, key, { scope: "world", config: true, ...o });
  const C = (key, o) => game.settings.register(MODULE_ID, key, { scope: "client", config: true, ...o });
  W("enabled", { name: "OBSD.Set.enabled", hint: "OBSD.Set.enabledHint", type: new f.BooleanField({ initial: true }), requiresReload: true });
  W("cameraUser", { name: "OBSD.Set.cameraUser", hint: "OBSD.Set.cameraUserHint", type: new f.StringField({ initial: "" }), config: false });
  W("style", { name: "OBSD.Set.style", hint: "OBSD.Set.styleHint", type: new f.StringField({ initial: "standard", choices: { calm: "OBSD.Style.calm", standard: "OBSD.Style.standard", dramatic: "OBSD.Style.dramatic", documentary: "OBSD.Style.documentary" } }) });
  W("pauseOnBreak", { name: "OBSD.Set.pauseOnBreak", hint: "OBSD.Set.pauseOnBreakHint", type: new f.BooleanField({ initial: true }) });
  W("chapters", { name: "OBSD.Set.chapters", hint: "OBSD.Set.chaptersHint", type: new f.BooleanField({ initial: true }) });
  W("logFolder", { name: "OBSD.Set.logFolder", hint: "OBSD.Set.logFolderHint", type: new f.StringField({ initial: "obs-director-logs" }) });
  W("hideUi", { name: "OBSD.Set.hideUi", hint: "OBSD.Set.hideUiHint", type: new f.BooleanField({ initial: true }) });
  // client (only meaningful on the Kamera's browser): the OBS link
  C("linkMode", { name: "OBSD.Set.linkMode", hint: "OBSD.Set.linkModeHint", type: new f.StringField({ initial: "auto", choices: { auto: "OBSD.Link.auto", obsstudio: "OBSD.Link.obsstudio", websocket: "OBSD.Link.websocket", off: "OBSD.Link.off" } }), requiresReload: true });
  C("wsUrl", { name: "OBSD.Set.wsUrl", hint: "OBSD.Set.wsUrlHint", type: new f.StringField({ initial: "ws://127.0.0.1:4455" }), requiresReload: true });
  C("wsPassword", { name: "OBSD.Set.wsPassword", hint: "OBSD.Set.wsPasswordHint", type: new f.StringField({ initial: "" }), requiresReload: true });
  C("plannerOn", { name: "OBSD.Set.plannerOn", hint: "OBSD.Set.plannerOnHint", type: new f.BooleanField({ initial: true }) });
});

// never show the obs-websocket password as plain text in the settings window
Hooks.on("renderSettingsConfig", (app, html) => {
  const el = (html instanceof HTMLElement ? html : html?.[0])?.querySelector?.(`[name="${MODULE_ID}.wsPassword"]`);
  if (el) { el.type = "password"; el.autocomplete = "off"; }
});

// The Kamera's interface is hidden as early as possible (before the canvas draws), so the recording never shows the sidebar.
Hooks.once("setup", () => {
  if (!S("enabled") || !isCameraUser(game.user)) return;
  const show = new URLSearchParams(location.search).has("obsdUi");
  if (S("hideUi") && !show) document.body.classList.add("obsd-camera");
  document.body.classList.add("obsd-camera-role");
});

Hooks.once("ready", async () => {
  const mod = game.modules.get(MODULE_ID);
  const api = mod.api = {
    isCamera: (u) => isCameraUser(u ?? game.user),
    cameraUserId,
    options: () => optionsFor(S("style")),
    /** GM: commands to the Kamera (also callable on the Kamera itself: then local). */
    start: () => command("start"), stop: () => command("stop"), pause: () => command("pause"), resume: () => command("resume"),
    chapter: (name) => command("chapter", { name }), wide: (ms) => command("wide", { ms }), follow: (ids, ms) => command("follow", { ids: ids ?? canvas.tokens?.controlled?.map((t) => t.id) ?? [], ms }),
    unpin: () => command("unpin"), cut: () => command("cut"), showUi: (on = true) => command("ui", { on }), saveLog: () => command("saveLog"),
    status: () => lazy.gmStatus?.() ?? null,
    panel: async () => (await loadGm()).openPanel(),
    setupCamera: async (userId) => (await loadGm()).setupCamera(userId)
  };
  if (!S("enabled")) return;
  if (isCameraUser(game.user)) {
    if (game.user.isGM) { ui.notifications?.error(T("Err.cameraGm")); return; }   // the Kamera must never be a GM
    const cam = await loadCamera();
    await cam.startCamera();
    api.planner = cam.planner; api.log = cam.log; api.link = () => cam.link; api.local = cam.local;
  } else if (game.user.isGM) {
    const gm = await loadGm();
    gm.startGm();
    lazy.gmStatus = gm.cameraStatus;
  }
});

/** A command: on a GM sent over the socket to the Kamera; on the Kamera run locally. */
async function command(op, args = {}) {
  if (isCameraUser(game.user)) return (await loadCamera()).local(op, args);
  if (!game.user.isGM) { ui.notifications?.warn(T("Err.gmOnly")); return false; }
  game.socket.emit(CHANNEL, { t: "cmd", op, args, to: cameraUserId() });
  (await loadGm()).noteSent(op, args);
  return true;
}

// the GM tool button (Token controls) opens the recording panel
Hooks.on("getSceneControlButtons", (controls) => {
  if (!game.user?.isGM || !S("enabled")) return;
  const g = controls?.tokens; if (!g?.tools) return;
  g.tools.obsDirector = { name: "obsDirector", order: Object.keys(g.tools).length + 1, title: "OBSD.Panel.title", icon: "fa-solid fa-video", button: true, visible: true,
    onChange: () => loadGm().then((m) => m.openPanel()) };
});
