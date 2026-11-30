/**
 * THE KAMERA CLIENT: the planner on the canvas, the signal collectors, the OBS link, the event log and the GM's commands.
 * Everything here runs only on the Kamera's browser (a PLAYER user): it sees, hears and records what players may.
 */
import { MODULE_ID, CHANNEL, S, T } from "./shared.mjs";
import { Planner, optionsFor, KIND_W } from "./planner-core.mjs";
import { ObsLink } from "./obs-link.mjs";
import { EventLog } from "./eventlog.mjs";
import { mapTactics, chatKind, parseUuid } from "./signals-core.mjs";

const TICK_MS = 200, STATUS_MS = 3000;
const LS_LOG = `${MODULE_ID}.openLog`, LS_BREAK = `${MODULE_ID}.pausedByBreak`;
const BREAK = "moinens-technical-break";

export const planner = new Planner();
export const log = new EventLog();
export let link = null;

const hold = { director: 0, show: 0, spectacle: 0, reason: "" };   // (until: Date.now() ms; a lost "end" never holds for good)
let lastMove = null, lastStatus = "", tickTimer = 0, saveTimer = 0;
const lastPos = new Map();                 // token id -> { x, y } (scene px, document) for move distances
let combatSeen = { id: null, round: 0, turn: null, started: false };

const now = () => performance.now();
const traceBuf = [];
const trace = (...a) => { traceBuf.push([Math.round(now()), ...a]); if (traceBuf.length > 80) traceBuf.shift(); };
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* storage blocked */ } };
const grid = () => canvas?.grid?.size ?? canvas?.dimensions?.size ?? 100;

/* ------------------------------------------------------------------ start */

export async function startCamera() {
  planner.configure(optionsFor(S("style"), { grid: grid() }));
  // a recording that was open before a reload (technical-break unlock, F5, a crash) goes on
  try { const j = JSON.parse(lsGet(LS_LOG) ?? "null"); if (j && j.endedAt === null) log.restore(j); } catch { /* */ }
  link = new ObsLink({ mode: S("linkMode") ?? "auto", url: S("wsUrl"), password: S("wsPassword"), onChange: (what) => { if (what === "rec") onRecState(); sendStatus(); } });
  wire();
  await link.init().catch((e) => console.warn(`${MODULE_ID} | OBS link`, e));
  await afterReload();
  tickTimer = setInterval(tick, TICK_MS);
  setInterval(() => sendStatus(true), STATUS_MS);
  if (canvas?.ready) onCanvasReady();
  sendStatus(true);
  console.log(`${MODULE_ID} | Kamera ready (link ${link.status().mode}, dry=${link.dry})`);
}

/** After a reload: the log is restored; if the break that paused it is over, resume. */
async function afterReload() {
  if (!log.open) return;
  await link.refresh();
  const breakOn = breakActive();
  if (lsGet(LS_BREAK) && !breakOn && S("pauseOnBreak")) {
    lsSet(LS_BREAK, null);
    if (link.status().rec.paused) await link.resume();
    if (log.resume(Date.now(), "breakEnd")) chapter(T("Ch.resumed"));
  }
  add("reload", { obsRec: link.status().rec.active });
}

/* ------------------------------------------------------------------ the camera loop */

function view() {
  const p = canvas.stage.pivot, s = canvas.stage.scale.x;
  return { x: p.x, y: p.y, scale: s, w: window.innerWidth, h: window.innerHeight };
}
function tokensModel() {
  return canvas.tokens.placeables.map((t) => ({ id: t.id, x: t.x + t.w / 2, y: t.y + t.h / 2, w: t.w, h: t.h,
    visible: !!t.visible && !(t.document.hidden && !t.document.isOwner), party: !!t.actor?.hasPlayerOwner, name: t.name }));
}
function yieldReason() {
  if (!canvas?.ready) return "canvas";
  if (breakActive()) return "break";
  if (hold.show > Date.now()) return "show";
  if (hold.director > Date.now()) return "director";
  if (hold.spectacle > Date.now()) return "spectacle";
  if (document.querySelector(".sketch-reveal-overlay")) return "reveal";
  const st = game.modules.get("moinen-maps")?.api?.director?.status?.();
  if (st?.take?.taken || st?.screen) return "director";
  return "";
}

function tick() {
  try {
    if (!S("plannerOn") || !canvas?.ready) return;
    planner.setTokens(tokensModel());
    const why = yieldReason();
    if (why) { if (hold.reason !== why) { hold.reason = why; planner.hold(Infinity, why); add("hold", { why }); } return; }
    if (hold.reason) { hold.reason = ""; planner.release(now()); lastMove = null; add("hold", { why: "" }); }
    const v = view();
    const r = planner.tick(now(), v);
    if (r.changed) {
      add("shot", { type: r.shot.type, subj: r.shot.kind, tokens: r.shot.tokens, caption: r.shot.caption || undefined, why: r.why });
      if (r.chapter) chapter(chapterName(r.shot));
    }
    if (r.move) moveTo(r.move, v);
  } catch (e) { console.warn(`${MODULE_ID} | tick`, e); }
}

function moveTo(m, v) {
  const t = now();
  if (lastMove && t < lastMove.until && Math.hypot(m.x - lastMove.x, m.y - lastMove.y) < grid() * 0.5 && Math.abs(m.scale / lastMove.scale - 1) < 0.02) return;
  if (m.cut || !m.ms) canvas.pan({ x: m.x, y: m.y, scale: m.scale });
  else canvas.animatePan({ x: m.x, y: m.y, scale: m.scale, duration: m.ms, easing: m.drift ? undefined : "easeInOutCosine" });
  lastMove = { ...m, until: t + (m.ms || 0) };
}

function chapterName(shot) {
  if (shot.caption) return shot.caption;
  const names = (shot.tokens ?? []).map((id) => canvas.tokens.get(id)?.name).filter(Boolean).slice(0, 2).join(" / ");
  return `${T(`Kind.${shot.kind}`)}${names ? `: ${names}` : ""}`;
}

/* ------------------------------------------------------------------ signals */

function sig(s, logIt = true) {
  if (!canvas?.ready) return null;
  const subj = planner.note(s, now());
  if (logIt && log.open) add("signal", { sig: s.kind, tokens: s.tokens, w: s.weight === undefined ? undefined : Math.round(s.weight * 100) / 100 });
  return subj;
}
const visibleAt = (x, y) => { try { return !canvas.visibility?.tokenVision || canvas.visibility.testVisibility({ x, y }, { tolerance: grid() * 0.3 }); } catch { return true; } };
const tokenOfActor = (actorId) => canvas.tokens.placeables.find((t) => t.actor?.id === actorId)?.id ?? null;
const combatantToken = (id) => {
  const c = game.combat?.combatants?.get(id);
  if (c?.tokenId) return c.tokenId;
  if (canvas.tokens.get(id)) return id;
  return tokenOfActor(id);
};

function wire() {
  // GM commands
  game.socket.on(CHANNEL, (msg, sender) => {
    if (msg?.t !== "cmd" || (msg.to && msg.to !== game.user.id)) return;
    if (!game.users.get(sender)?.isGM) return;
    local(msg.op, msg.args ?? {}).catch((e) => console.warn(`${MODULE_ID} | ${msg.op}`, e));
  });

  Hooks.on("canvasReady", onCanvasReady);

  // token movement (who moved, how far) -> move / group / near signals; a token revealed -> a custom signal
  Hooks.on("updateToken", (doc, ch) => {
    trace("updateToken", doc.id, Object.keys(ch).join(), doc.parent?.id === canvas.scene?.id);
    if (doc.parent?.id !== canvas.scene?.id) return;
    if ("hidden" in ch && ch.hidden === false) sig({ kind: "custom", tokens: [doc.id], weight: 0.8, caption: "" });
    if (!("x" in ch) && !("y" in ch)) return;
    // (v14: during an animated move the document still reports the OLD x/y in this hook; the changes carry the new ones)
    const prev = lastPos.get(doc.id), cur = { x: ch.x ?? prev?.x ?? doc.x, y: ch.y ?? prev?.y ?? doc.y };
    lastPos.set(doc.id, cur);
    const dist = prev ? Math.hypot(cur.x - prev.x, cur.y - prev.y) / grid() : 1;
    trace("move", doc.id, prev ? `${prev.x},${prev.y}` : "-", `${cur.x},${cur.y}`, dist.toFixed(2));
    if (dist < 0.3) return;
    planner.setTokens(tokensModel());
    sig({ kind: "move", tokens: [doc.id], dist }, false);
    if (log.open) add("move", { token: doc.id, name: doc.name, dist: Math.round(dist * 10) / 10 });
  });
  Hooks.on("createToken", (doc) => { if (doc.parent?.id === canvas.scene?.id) lastPos.set(doc.id, { x: doc.x, y: doc.y }); });

  // combat (core Foundry: works with or without plus-ultra tactics)
  Hooks.on("updateCombat", (combat) => onCombat(combat));
  Hooks.on("combatStart", (combat) => onCombat(combat));
  Hooks.on("deleteCombat", (combat) => { if (combat.id === combatSeen.id) endCombat(); });

  // chat: rolls / skill checks / in-character lines (the Kamera only receives what a player may see: whispers to others never arrive)
  Hooks.on("createChatMessage", (msg) => {
    if (!msg.visible) return;
    const sp = msg.speaker ?? {};
    let tok = sp.token && (!sp.scene || sp.scene === canvas.scene?.id) ? sp.token : null;
    if (tok && !canvas.tokens.get(tok)) tok = null;
    if (!tok && sp.actor) tok = tokenOfActor(sp.actor);
    const rolls = msg.rolls?.length ?? 0;
    const ic = !!tok && (msg.style === CONST.CHAT_MESSAGE_STYLES?.IC || (!rolls && !!sp.token));
    const skill = /skill|umiej|test|check/i.test(String(msg.flavor ?? ""));
    const { kind, weight } = chatKind({ rolls, ic, skill });
    if (log.open) add("chat", { as: kind, speaker: sp.alias ?? msg.author?.name ?? "", total: rolls ? msg.rolls[0]?.total : undefined });
    if (!tok) return;
    sig({ kind, tokens: [tok], weight }, false);
    if (rolls && game.dice3d?.waitFor3DAnimationByMessageID) game.dice3d.waitFor3DAnimationByMessageID(msg.id).then(() => sig({ kind, tokens: [tok], weight: 1 }, false)).catch(() => {});
  });

  // pings (core: every client gets the "userActivity" socket event with the ping)
  game.socket.on("userActivity", (userId, data) => {
    const p = data?.ping, c = data?.cursor;
    if (!p || !c || (p.scene && p.scene !== canvas.scene?.id) || !visibleAt(c.x, c.y)) return;
    sig({ kind: "ping", x: c.x, y: c.y, weight: p.pull ? 1 : 0.85 });
  });
  // doors and map notes
  Hooks.on("updateWall", (doc, ch) => {
    if (!("ds" in ch) || !doc.door || doc.parent?.id !== canvas.scene?.id) return;
    const [x0, y0, x1, y1] = doc.c, x = (x0 + x1) / 2, y = (y0 + y1) / 2;
    if (visibleAt(x, y)) sig({ kind: "door", x, y, weight: 0.9 });
  });
  Hooks.on("createNote", (doc) => { if (doc.parent?.id === canvas.scene?.id && visibleAt(doc.x, doc.y)) sig({ kind: "note", x: doc.x, y: doc.y }); });

  // moinen-maps director: a take-over owns the screen (the planner holds); the place becomes a subject for after it
  Hooks.on("moinenMapsDirector", (kind, data) => {
    if (kind === "shot" && data?.shot) {
      const s = data.shot;
      if (data.form === "take") hold.director = Date.now() + Math.min(20000, (s.len ?? 8000) + 2000);
      if (log.open) add("director", { shot: s.kind, form: data.form, caption: s.caption || undefined, w: s.weight });
      const tokens = (s.tokens ?? []).filter((id) => canvas.tokens.get(id));
      sig({ kind: "director", x: s.x, y: s.y, box: s.box ?? undefined, tokens: tokens.length ? tokens : undefined, weight: s.weight ?? 0.7, caption: s.caption || "" }, false);
      if ((s.weight ?? 0) >= 0.85 && data.form === "take") chapter(s.caption || T(`Kind.director`));
    } else if (kind === "end") { hold.director = 0; }
    else if (kind === "arrival" && log.open) add("arrival", {});
  });
  // the destruction show
  Hooks.on("moinenMapsCinematic", (phase, data) => {
    if (phase === "start") { hold.show = Date.now() + 90000; chapter(T("Kind.destruction")); }
    else if (phase === "impact" && Number.isFinite(data?.x)) sig({ kind: "destruction", x: data.x, y: data.y, weight: 1 }, false);
    else if (phase === "end") hold.show = 0;
    if (log.open && phase !== "stroke") add("show", { phase });
  });
  // invincible-plus-ultra: the public tactics stream and the splash moment
  Hooks.on("invincible-plus-ultra.tactics", (ev) => {
    const { sig: s, chapter: ch } = mapTactics(ev, combatantToken);
    if (s) sig(s, false);
    if (log.open) add("tactics", { type: ev?.type });
    if (ch === "combatStart" && log.open && game.combat && log.data.meta.combatId !== game.combat.id) { log.data.meta.combatId = game.combat.id; chapter(T("Ch.combatStart")); }
  });
  Hooks.on("invincible-plus-ultra.splashMoment", (m) => { if (log.open && m?.phase === "land") add("splash", {}); });
  // talking heads (if present): the speaker, the Discord voice, the spectacle
  Hooks.on("moinensTalkingHeads.speaker", (entry) => speakEntry(entry, 1));
  Hooks.on("moinensTalkingHeads.voice", (v) => { for (const e of Array.isArray(v) ? v : (v?.speakers ?? [])) speakEntry(e, 0.9); });
  Hooks.on("moinensTalkingHeads.spectacle", (s) => {
    if (s?.phase === "start" || s?.phase === "play") { hold.spectacle = Date.now() + Math.min(30000, Number(s.endsInMs) || 6000); chapter(T("Kind.spectacle")); }
    else if (s?.phase === "end" || s?.phase === "done") hold.spectacle = 0;
    if (log.open) add("spectacle", { phase: s?.phase, show: s?.kind });
  });
  Hooks.on("sketchReveal.phase", (p) => { if (log.open) add("reveal", { phase: typeof p === "string" ? p : p?.phase }); });
  // Sequencer effects (pixel-vfx and others play through it on every client)
  Hooks.on("createSequencerEffect", (eff) => {
    const p = eff?.source?.center ?? eff?.position ?? null;
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y) && visibleAt(p.x, p.y)) sig({ kind: "vfx", x: p.x, y: p.y, weight: 0.8 }, false);
  });
  // technical break: pause / resume the recording
  Hooks.on("updateSetting", (setting) => { if (setting.key === `${BREAK}.active`) onBreak(!!setting.value); });

  window.addEventListener("beforeunload", () => saveNow());
}

function speakEntry(entry, weight) {
  if (!entry) return;
  const u = parseUuid(entry.tokenUuid);
  let tok = u.token && (!u.scene || u.scene === canvas.scene?.id) && canvas.tokens.get(u.token) ? u.token : null;
  if (!tok) tok = tokenOfActor(parseUuid(entry.actorUuid).actor);
  if (tok) sig({ kind: "speak", tokens: [tok], weight }, false);
  if (log.open) add("speaker", { name: entry.name ?? "" });
}

function onCanvasReady() {
  planner.resetScene();
  const r = canvas.dimensions?.sceneRect;
  planner.configure({ grid: grid(), bounds: r ? { x0: r.x, y0: r.y, x1: r.x + r.width, y1: r.y + r.height } : null });
  lastPos.clear();
  for (const t of canvas.tokens.placeables) lastPos.set(t.id, { x: t.document.x, y: t.document.y });
  planner.setTokens(tokensModel());
  const d = r;
  planner.note(d ? { kind: "scene", box: { x0: d.x, y0: d.y, x1: d.x + d.width, y1: d.y + d.height }, weight: 1, key: "scene" } : { kind: "scene", x: 0, y: 0 }, now());
  if (game.combat?.started && game.combat.scene?.id === canvas.scene?.id) onCombat(game.combat);
  // (a reload mid-recording - e.g. the end of a technical break - does not repeat the scene's chapter)
  if (log.open && log.data.meta.sceneId !== canvas.scene?.id) { log.data.meta.sceneId = canvas.scene?.id; chapter(T("Ch.scene", { name: canvas.scene?.navName || canvas.scene?.name || "" })); }
}

function onCombat(combat) {
  if (!combat || (combat.scene && combat.scene.id !== canvas.scene?.id)) return;
  if (!combat.started) return;
  const tok = combat.combatant?.tokenId ?? null, hidden = !!combat.combatant?.hidden;
  if (combatSeen.id !== combat.id || !combatSeen.started) {
    combatSeen = { id: combat.id, round: combat.round, turn: null, started: true };
    if (log.open && log.data.meta.combatId !== combat.id) { log.data.meta.combatId = combat.id; chapter(T("Ch.combatStart")); }
    sig({ kind: "combat", tokens: combat.combatants.map((c) => c.tokenId).filter((id) => id && canvas.tokens.get(id)), weight: 1, key: "combat" }, false);
  }
  if (combat.round !== combatSeen.round) { combatSeen.round = combat.round; chapter(T("Ch.round", { n: combat.round })); }
  planner.setCombat({ turnToken: hidden ? null : tok, round: combat.round });
  if (tok && tok !== combatSeen.turn) { combatSeen.turn = tok; if (!hidden) sig({ kind: "turn", tokens: [tok], weight: 0.9 }); }
}
function endCombat() {
  combatSeen = { id: null, round: 0, turn: null, started: false };
  planner.setCombat(null);
  chapter(T("Ch.combatEnd"));
}

/* ------------------------------------------------------------------ technical break */

function breakActive() {
  if (!game.modules.get(BREAK)?.active) return false;
  try { return !!game.settings.get(BREAK, "active"); } catch { return false; }
}
async function onBreak(on) {
  if (!S("pauseOnBreak") || !log.open) { if (log.open) add("break", { on }); return; }
  if (on) {
    if (log.paused) return;
    lsSet(LS_BREAK, "1");
    chapter(T("Ch.break"));
    const r = await link.pause();
    log.pause(Date.now(), "break"); add("obs", { op: "pause", ...brief(r) });
    saveNow();
  } else {
    // (technical-break reloads players' pages when it ends: afterReload() finishes this if the page goes first)
    lsSet(LS_BREAK, null);
    const r = await link.resume();
    if (log.resume(Date.now(), "breakEnd")) { add("obs", { op: "resume", ...brief(r) }); chapter(T("Ch.resumed")); }
    saveNow();
  }
}

/* ------------------------------------------------------------------ recording / log */

const brief = (r) => ({ ok: !!r?.ok, via: r?.via ?? null, ...(r?.why ? { why: r.why } : {}) });
function add(kind, data) { if (!log.open) return; log.add(kind, data); saveSoon(); }
function saveSoon() { if (!saveTimer) saveTimer = setTimeout(saveNow, 1500); }
function saveNow() { clearTimeout(saveTimer); saveTimer = 0; lsSet(LS_LOG, log.open ? JSON.stringify(log.toJSON()) : null); }

async function chapter(name) {
  if (!log.open || !name) return;
  const r = S("chapters") ? await link.chapter(name) : { ok: false };
  log.chapter(name, Date.now(), r.ok ? r.via : null);
  saveSoon(); sendStatus();
}
function onRecState() {
  const rec = link.status().rec;
  if (log.open) add("obsState", { active: rec.active, paused: rec.paused });
  if (!rec.active && log.open && link.status().rec.changedAt) { /* OBS stopped by hand: the log stays open until the GM stops (it says so in status) */ }
}

/** Commands (from the GM over the socket, or local API calls on the Kamera). */
export async function local(op, args = {}) {
  const t = now();
  switch (op) {
    case "start": {
      if (log.open) return sendStatus(true);
      log.begin({ world: game.world.id, user: game.user.name, scene: canvas.scene?.name ?? "", style: S("style"), version: game.modules.get(MODULE_ID).version });
      const r = await link.start();
      add("obs", { op: "start", ...brief(r) });
      if (!r.ok && r.why !== "noObs") ui.notifications?.warn(T("Err.obs", { why: r.why }));
      log.data.meta.sceneId = canvas.scene?.id;
      if (game.combat?.started && game.combat.scene?.id === canvas.scene?.id) log.data.meta.combatId = game.combat.id;
      chapter(T("Ch.scene", { name: canvas.scene?.navName || canvas.scene?.name || "" }));
      saveNow(); break;
    }
    case "stop": {
      if (!log.open) return sendStatus(true);
      const r = await link.stop();
      const json = log.end(Date.now(), { path: r?.data?.outputPath ?? link.status().rec.path ?? null, obs: brief(r) });
      saveNow(); sendLog(json, true); break;
    }
    case "pause": { if (!log.open || log.paused) break; const r = await link.pause(); log.pause(Date.now(), "gm"); add("obs", { op: "pause", ...brief(r) }); saveNow(); break; }
    case "resume": { if (!log.paused) break; lsSet(LS_BREAK, null); const r = await link.resume(); log.resume(Date.now(), "gm"); add("obs", { op: "resume", ...brief(r) }); saveNow(); break; }
    case "chapter": await chapter(args.name || T("Ch.manual")); break;
    case "wide": planner.pinWide(t, args.ms ?? 15000); add("gm", { op }); break;
    case "follow": if (planner.pinFollow(args.ids ?? [], t, args.ms ?? 30000)) add("gm", { op, tokens: args.ids }); break;
    case "cut": planner.pinLast(t); add("gm", { op }); break;
    case "unpin": planner.unpin(); break;
    case "ui": document.body.classList.toggle("obsd-camera", !args.on); break;
    case "saveLog": sendLog(log.toJSON(), false); break;
    case "reconnect": await link.reconnect(); break;
    case "status": break;
    default: return false;
  }
  sendStatus(true);
  return true;
}

function sendLog(json, final) {
  if (!json) return;
  game.socket.emit(CHANNEL, { t: "log", json, final });
}

export function statusNow() {
  const ls = link?.status();
  return {
    user: game.user.id, at: Date.now(), scene: canvas.scene?.name ?? "",
    link: ls ? { mode: ls.mode, dry: ls.dry, studio: ls.studio, ws: { state: ls.ws.state, error: ls.ws.error, version: ls.ws.version }, rec: ls.rec, scene: ls.scene, can: ls.can } : null,
    log: log.data ? { id: log.data.id, open: log.open, paused: log.paused, recMs: log.recMs(Date.now()), chapters: log.data.chapters.length, entries: log.data.entries.length, last: log.data.chapters.at(-1)?.name ?? "" } : null,
    shot: planner.cur ? { type: planner.cur.type, kind: planner.cur.kind, tokens: planner.cur.tokens } : null,
    hold: hold.reason, pinned: planner.override ? planner.override.type : null, plannerOn: !!S("plannerOn")
  };
}
function sendStatus(force = false) {
  const st = statusNow();
  const sig = JSON.stringify({ ...st, at: 0, log: st.log ? { ...st.log, recMs: Math.floor((st.log.recMs ?? 0) / 5000) } : null });
  if (!force && sig === lastStatus) return;
  lastStatus = sig;
  game.socket.emit(CHANNEL, { t: "status", st });
}

/** For checks: what the planner holds now. */
export const debug = () => ({ trace: traceBuf.slice(), lastPos: Object.fromEntries(lastPos), cur: planner.cur, subjects: [...planner.subjects.values()].map((s) => ({ key: s.key, kind: s.kind, raw: +planner.raw(s, now()).toFixed(3) })), hold: { ...hold }, KIND_W });
