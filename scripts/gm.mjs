/**
 * THE GM SIDE: the recording panel, the Kamera's status, saving the event log, setting up the Kamera user.
 * The GM's browser never talks to OBS: it sends commands over the module socket to the Kamera client.
 */
import { MODULE_ID, CHANNEL, S, T, cameraUserId, isCameraUser } from "./shared.mjs";
import { EventLog } from "./eventlog.mjs";
import { sync } from "./shared/sync/index.mjs";

let status = null, statusAt = 0, panel = null;
const saved = [];                           // the logs saved this session: { name, path }

export const cameraStatus = () => (status ? { ...status, fresh: Date.now() - statusAt < 10000 } : null);
export function noteSent(op) { if (panel?.rendered) panel.render(); }

export function startGm() {
  sync(MODULE_ID);                          // (the page election starts now, not at the first log)
  game.socket.on(CHANNEL, (msg, sender) => {
    if (!msg || (msg.t !== "status" && msg.t !== "log")) return;
    const from = game.users.get(sender);
    if (!from || !isCameraUser(from) || from.isGM) return;       // only the Kamera reports
    if (msg.t === "status") { status = msg.st; statusAt = Date.now(); if (panel?.rendered && !panel.element?.contains(document.activeElement)) panel.render(); Hooks.callAll(`${MODULE_ID}.status`, cameraStatus()); }
    else if (msg.t === "log") onLog(msg.json, !!msg.final, sender);
  });
  // the recording time ticks without a full render (a re-render would close an open <select>)
  setInterval(() => {
    const el = panel?.rendered ? panel.element?.querySelector(".obsd-time") : null, lg = status?.log;
    if (el && lg?.open && !lg.paused) el.textContent = EventLog.tc(lg.recMs + (Date.now() - statusAt));
  }, 1000);
}

const saverGm = () => game.users.filter((u) => u.isGM && u.active).sort((a, b) => a.id.localeCompare(b.id))[0]?.id === game.user.id;
async function onLog(json, final, sender) {
  if (!json?.id || !saverGm()) return;
  // (one page of the saving GM uploads: two tabs of one GM both passed saverGm() - bughunt6 OD-3)
  if (!(await sync(MODULE_ID).page.acting())) return;
  const FP = foundry.applications.apps.FilePicker.implementation;
  const folder = String(S("logFolder") || "obs-director-logs").replace(/^\/+|\/+$/g, "");
  try { await FP.createDirectory("data", folder, {}); } catch { /* exists */ }
  const name = `${json.id}.events.json`;
  const file = new File([JSON.stringify(json, null, 1)], name, { type: "application/json" });
  try {
    const r = await FP.upload("data", folder, file, {}, { notify: false });
    const path = r?.path ?? `${folder}/${name}`;
    if (!saved.some((x) => x.name === name && x.final && final)) {      // (a final log sent again before our confirmation arrived)
      saved.unshift({ name, path, final }); saved.length = Math.min(saved.length, 8);
      if (final) ui.notifications?.info(T("Gm.logSaved", { path }));
    }
    // the Kamera keeps a final log until a GM page confirms it (bughunt6 OD-2)
    if (final) game.socket.emit(CHANNEL, { t: "logSaved", id: json.id, to: sender });
  } catch (e) { console.warn(`${MODULE_ID} | log upload`, e); ui.notifications?.warn(T("Gm.logFailed")); }
  if (panel?.rendered) panel.render();
}

/** GM: make `userId` (or a new / existing "Kamera" user) the recording camera: a PLAYER, flagged, Observer on the party's actors. */
export async function setupCamera(userId = null) {
  if (!game.user.isGM) return null;
  let u = userId ? game.users.get(userId) : game.users.getName("Kamera");
  if (!u) u = await User.create({ name: "Kamera", role: CONST.USER_ROLES.PLAYER });
  if (u.isGM) { ui.notifications?.error(T("Err.cameraGm")); return null; }
  await u.setFlag(MODULE_ID, "camera", true);
  // one Kamera: an earlier one stops being the camera (other modules read the flag)
  for (const o of game.users.filter((x) => x.id !== u.id && x.getFlag(MODULE_ID, "camera") === true)) await o.unsetFlag(MODULE_ID, "camera");
  await game.settings.set(MODULE_ID, "cameraUser", u.id);
  const OBS = CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER;
  const updates = game.actors.filter((a) => a.hasPlayerOwner && (a.ownership?.[u.id] ?? -1) < OBS).map((a) => ({ _id: a.id, [`ownership.${u.id}`]: OBS }));
  if (updates.length) await Actor.updateDocuments(updates);
  ui.notifications?.info(T("Gm.setupDone", { name: u.name, n: updates.length }));
  return u.id;
}

/**
 * GM: the remote-control macros (gm-console shows every macro the GM can run in its library: add these to a tablet board; also usable from
 * the hotbar). Kept in one folder, found again by a flag, so a second call refreshes them instead of making copies. -> number created.
 */
export const MACROS = [
  { key: "start", icon: "fa-solid fa-circle", cmd: "start()" },
  { key: "stop", icon: "fa-solid fa-stop", cmd: "stop()" },
  { key: "pause", icon: "fa-solid fa-pause", cmd: "togglePause()" },
  { key: "chapter", icon: "fa-solid fa-bookmark", cmd: "chapter()" },
  { key: "replay", icon: "fa-solid fa-clock-rotate-left", cmd: "replay()" },
  { key: "wide", icon: "fa-solid fa-expand", cmd: "wide()" },
  { key: "follow", icon: "fa-solid fa-crosshairs", cmd: "follow()" },
  { key: "cut", icon: "fa-solid fa-scissors", cmd: "cut()" },
  { key: "auto", icon: "fa-solid fa-wand-magic-sparkles", cmd: "unpin().then(() => api.obsScene(null))" }
];
const ICON_IMG = { start: "icons/svg/video.svg", stop: "icons/svg/cancel.svg", pause: "icons/svg/sleep.svg", chapter: "icons/svg/book.svg",
  replay: "icons/svg/clockwork.svg", wide: "icons/svg/eye.svg", follow: "icons/svg/target.svg", cut: "icons/svg/sword.svg", auto: "icons/svg/aura.svg" };
export async function createMacros() {
  if (!game.user.isGM) return 0;
  const name = T("Macro.folder");
  let folder = game.folders.find((f) => f.type === "Macro" && f.getFlag(MODULE_ID, "macros") === true);
  if (!folder) folder = await Folder.create({ name, type: "Macro", color: "#7a1f1f", flags: { [MODULE_ID]: { macros: true } } });
  let made = 0;
  for (const m of MACROS) {
    const command = `// ${T(`Macro.${m.key}`)} (Moinen's OBS Director)\nconst api = game.modules.get("${MODULE_ID}")?.api;\nif (!api) return ui.notifications.warn("Moinen's OBS Director: off");\nreturn api.${m.cmd};`;
    const data = { name: `OBS: ${T(`Macro.${m.key}`)}`, type: "script", img: ICON_IMG[m.key], command, folder: folder.id, flags: { [MODULE_ID]: { macro: m.key } } };
    const old = game.macros.find((x) => x.getFlag(MODULE_ID, "macro") === m.key);
    if (old) await old.update({ name: data.name, command, folder: folder.id });
    else { await Macro.create(data); made++; }
  }
  ui.notifications?.info(T("Gm.macrosDone", { n: MACROS.length, folder: name }));
  return made;
}

const send = (op, args = {}) => game.modules.get(MODULE_ID).api[op]?.(...(op === "chapter" ? [args.name] : []));

class RecPanel extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "obsd-panel", classes: ["obsd-panel"], tag: "section",
    window: { title: "OBSD.Panel.title", icon: "fa-solid fa-video", resizable: false },
    position: { width: 340, height: "auto" },
    actions: {
      start: () => send("start"), stop: () => send("stop"), pause: () => send("pause"), resume: () => send("resume"),
      chapter: async () => {
        const name = await foundry.applications.api.DialogV2.prompt({ window: { title: "OBSD.Panel.chapter" }, content: `<input type="text" name="n" autofocus>`, ok: { callback: (ev, btn) => btn.form.elements.n.value } }).catch(() => null);
        if (name) game.modules.get(MODULE_ID).api.chapter(name);
      },
      wide: () => game.modules.get(MODULE_ID).api.wide(), follow: () => game.modules.get(MODULE_ID).api.follow(), cut: () => game.modules.get(MODULE_ID).api.cut(),
      unpin: () => { const a = game.modules.get(MODULE_ID).api; a.unpin(); a.obsScene(null); }, saveLog: () => game.modules.get(MODULE_ID).api.saveLog(),
      replay: () => game.modules.get(MODULE_ID).api.replay(), macros: () => createMacros(),
      setup: async (ev) => { const sel = ev.target.closest(".obsd-panel")?.querySelector("select[name=cam]"); await setupCamera(sel?.value || null); panel?.render(); }
    }
  };
  async _renderHTML() {
    const st = cameraStatus(), camId = cameraUserId(), cam = game.users.get(camId);
    const online = !!cam?.active, fresh = !!st?.fresh;
    const L = st?.link, lg = st?.log;
    const esc = (s) => foundry.utils.escapeHTML?.(String(s ?? "")) ?? String(s ?? "").replace(/[&<>"]/g, "");
    const obs = !L ? "—" : L.dry ? T("Panel.obsDry") : [L.studio?.present ? `obsstudio L${L.studio.level ?? "?"}` : null, L.ws?.state === "identified" ? `websocket ${L.ws.version ?? ""}` : L.ws?.error ? `websocket: ${L.ws.error}` : null].filter(Boolean).join(" + ");
    const rec = !lg?.open ? T("Panel.idle") : lg.paused ? T("Panel.paused") : T("Panel.recording");
    const players = game.users.filter((u) => !u.isGM).map((u) => `<option value="${u.id}" ${u.id === camId ? "selected" : ""}>${esc(u.name)}</option>`).join("");
    const el = document.createElement("div");
    el.className = "obsd-body";
    el.innerHTML = `
      <div class="obsd-row"><label>${T("Panel.camera")}</label><select name="cam"><option value="">${T("Panel.newCamera")}</option>${players}</select>
        <button type="button" data-action="setup" data-tooltip="${T("Panel.setupHint")}"><i class="fa-solid fa-user-gear"></i></button></div>
      <div class="obsd-row"><span class="obsd-dot ${online && fresh ? "on" : "off"}"></span>${online ? (fresh ? T("Panel.online") : T("Panel.noModule")) : T("Panel.offline")}</div>
      <div class="obsd-row"><label>OBS</label><span>${esc(obs)}</span></div>
      <div class="obsd-row obsd-rec ${lg?.open ? (lg.paused ? "paused" : "live") : ""}"><span class="obsd-dot"></span><b>${rec}</b>
        <span class="obsd-time">${lg?.open ? EventLog.tc(lg.recMs) : ""}</span><span class="obsd-ch">${lg?.open ? `${T("Panel.chapters")}: ${lg.chapters}` : ""}</span></div>
      ${lg?.last ? `<div class="obsd-row obsd-last">${esc(lg.last)}</div>` : ""}
      <div class="obsd-row"><label>${T("Panel.state")}</label><span>${st?.state ? esc(T(`State.${st.state}`)) : "—"}${st?.obsScene ? ` · ${esc(st.obsScene)}` : ""}${st?.scenePin ? " 📌" : ""}${st?.sceneErr ? ` <i class="obsd-err">${esc(st.sceneErr)}</i>` : ""}</span></div>
      ${st?.replay ? `<div class="obsd-row"><label>${T("Panel.replay")}</label><span>${st.replay.ok ? esc(T("Panel.replaySaved", { t: new Date(st.replay.at).toLocaleTimeString() })) : `<i class="obsd-err">${esc(T(`Panel.replayErr.${st.replay.why === "replayOff" ? "off" : "other"}`))}</i>`}</span></div>` : ""}
      <div class="obsd-row"><label>${T("Panel.shot")}</label><span>${st?.shot ? esc(`${T(`Shot.${st.shot.type}`)} · ${T(`Kind.${st.shot.kind}`)}`) : "—"}${st?.hold ? ` <i>(${esc(T(`Hold.${st.hold}`))})</i>` : ""}${st?.pinned ? " 📌" : ""}</span></div>
      <div class="obsd-buttons">
        <button type="button" data-action="start" ${lg?.open ? "disabled" : ""}><i class="fa-solid fa-circle"></i> ${T("Panel.start")}</button>
        ${lg?.paused ? `<button type="button" data-action="resume"><i class="fa-solid fa-play"></i> ${T("Panel.resume")}</button>` : `<button type="button" data-action="pause" ${lg?.open ? "" : "disabled"}><i class="fa-solid fa-pause"></i> ${T("Panel.pause")}</button>`}
        <button type="button" data-action="stop" ${lg?.open ? "" : "disabled"}><i class="fa-solid fa-stop"></i> ${T("Panel.stop")}</button>
        <button type="button" data-action="chapter" ${lg?.open ? "" : "disabled"}><i class="fa-solid fa-bookmark"></i> ${T("Panel.chapter")}</button>
      </div>
      <div class="obsd-buttons">
        <button type="button" data-action="wide" data-tooltip="${T("Panel.wideHint")}"><i class="fa-solid fa-expand"></i> ${T("Panel.wide")}</button>
        <button type="button" data-action="follow" data-tooltip="${T("Panel.followHint")}"><i class="fa-solid fa-crosshairs"></i> ${T("Panel.follow")}</button>
        <button type="button" data-action="cut" data-tooltip="${T("Panel.cutHint")}"><i class="fa-solid fa-scissors"></i> ${T("Panel.cut")}</button>
        <button type="button" data-action="unpin" data-tooltip="${T("Panel.autoHint")}"><i class="fa-solid fa-wand-magic-sparkles"></i> ${T("Panel.auto")}</button>
      </div>
      <div class="obsd-buttons">
        <button type="button" data-action="replay" data-tooltip="${T("Panel.replayHint")}" ${st?.replayOn ? "" : "disabled"}><i class="fa-solid fa-clock-rotate-left"></i> ${T("Panel.replayBtn")}</button>
        <button type="button" data-action="macros" data-tooltip="${T("Panel.macrosHint")}"><i class="fa-solid fa-tablet-screen-button"></i> ${T("Panel.macros")}</button>
      </div>
      ${saved.length ? `<div class="obsd-row obsd-saved">${T("Panel.saved")}: ${esc(saved[0].path)}</div>` : ""}`;
    return el;
  }
  _replaceHTML(result, content) { content.replaceChildren(result); }
}

export function openPanel() {
  if (!game.user.isGM) return null;
  panel ??= new RecPanel();
  panel.render({ force: true });
  return panel;
}
