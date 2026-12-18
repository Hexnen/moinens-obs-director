/**
 * THE KAMERA CLIENT: the planner on the canvas, the signal collectors, the OBS link, the event log and the GM's commands.
 * Everything here runs only on the Kamera's browser (a PLAYER user): it sees, hears and records what players may.
 */
import { MODULE_ID, CHANNEL, S, T, isCameraUser } from "./shared.mjs";
import { Planner, optionsFor, KIND_W } from "./planner-core.mjs";
import { ObsLink } from "./obs-link.mjs";
import { EventLog } from "./eventlog.mjs";
import { mapTactics, chatKind, parseUuid, soundscapeStarts, voiceEntries, mapPixelVfx, padsFlag } from "./signals-core.mjs";
import { sceneState, SceneSwitcher, ReplayPlanner, AutoRec, LogOutbox } from "./broadcast-core.mjs";
import { sync } from "./shared/sync/index.mjs";

const TICK_MS = 200, STATUS_MS = 3000, BROADCAST_MS = 500;
const TH = "moinens-talking-heads", MAPS = "moinen-maps", MPX = "moinens-map-parallax";
const LS_LOG = `${MODULE_ID}.openLog`, LS_BREAK = `${MODULE_ID}.pausedByBreak`, LS_AUTO = `${MODULE_ID}.autoDisarmed`, LS_OUTBOX = `${MODULE_ID}.outbox`;
const RESEND_MS = 20000;
const BREAK = "moinens-technical-break";

export const planner = new Planner();
export const log = new EventLog();
export let link = null;
export const outbox = new LogOutbox({ get: (k) => lsGet(k), set: (k, v) => lsSet(k, v) }, { key: LS_OUTBOX });
/**
 * One Kamera user may have several pages (bughunt6 OD-1): two OBS Browser Sources (one per OBS scene), OBS + a Chrome window, a
 * page left open. Every page films (planner, the GM's visual commands), but only the ACTING page (moinen-sync page election: the
 * oldest live page) has the OBS DUTY: the OBS link, the event log, the GM's recording commands, the broadcast rules, the status.
 * The log lives in localStorage, so a page of the same browser profile that takes the duty over continues it.
 */
let page = null, duty = false, dutyBusy = null;
const VISUAL_OPS = new Set(["wide", "follow", "cut", "unpin", "ui", "status"]);
const hold = { director: 0, show: 0, spectacle: 0, splash: 0, reason: "" };   // (until: Date.now() ms; a lost "end" never holds for good)
let lastMove = null, lastStatus = "", tickTimer = 0, saveTimer = 0;
// stage 3: OBS scenes per state, replay buffer saves, automatic start / stop
const scenes = new SceneSwitcher({ dwell: 1500 });
const replays = new ReplayPlanner({ delay: 3000, gap: 20000 });
const auto = new AutoRec({ emptyMs: 180000 });
const bc = { state: "explore", reveal: "", lastScene: null, sceneErr: null, lastReplay: null, reviewId: null };
const chapterAt = new Map();               // chapter name -> Date.now() of its last mark (repeats of the same name are throttled)
let thStage = null;                        // talking-heads stage state (entries by id) for the `.voice` ids
const frameMs = [];                        // the last frame times (ms) on this client: the camera moves on steady frames (research 4.5)
const lastPos = new Map();                 // token id -> { x, y } (scene px, document) for move distances
const openDoors = new Set();               // ids of the doors standing open on the viewed scene
let combatSeen = { id: null, round: 0, turn: null, started: false };

const now = () => performance.now();
const traceBuf = [];
const trace = (...a) => { traceBuf.push([Math.round(now()), ...a]); if (traceBuf.length > 80) traceBuf.shift(); };
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* storage blocked */ } };
const grid = () => canvas?.grid?.size ?? canvas?.dimensions?.size ?? 100;

/* ------------------------------------------------------------------ start */

export async function startCamera({ page: pg = null } = {}) {
  planner.configure(optionsFor(S("style"), { grid: grid() }));
  page = pg ?? sync(MODULE_ID).page;
  wire();
  unlockAudio();
  useMaps();
  useParallax();
  try { thStage = game.settings.get(TH, "stage"); } catch { thStage = null; }
  try { canvas.app?.ticker?.add?.(() => { frameMs.push(canvas.app.ticker.deltaMS); if (frameMs.length > 4) frameMs.shift(); }); } catch { /* no ticker */ }
  tickTimer = setInterval(tick, TICK_MS);
  setInterval(broadcast, BROADCAST_MS);
  setInterval(() => { sendStatus(true); resendLogs(); }, STATUS_MS);
  if (canvas?.ready) onCanvasReady();
  page.onChange?.(({ acting }) => { if (acting) takeDuty(); else dropDuty(); });
  if (await page.acting()) await takeDuty();
  console.log(`${MODULE_ID} | Kamera ready (${duty ? `OBS duty, link ${link?.status().mode}, dry=${link?.dry}` : "another Kamera page has the OBS duty"})`);
}

/** This page became the acting Kamera page: the OBS link, the open log (a reload, or a sibling page that went), the auto state. */
function takeDuty() {
  if (duty) return dutyBusy ?? Promise.resolve();
  duty = true;
  dutyBusy = (async () => {
    // a recording that was open before a reload (technical-break unlock, F5, a crash) or on a closed sibling page goes on
    try {
      const j = JSON.parse(lsGet(LS_LOG) ?? "null");
      // (an automatic recording stays automatic: it still stops by itself when the table empties)
      if (j && j.endedAt === null && !log.open && log.restore(j) && j.meta?.auto) { auto.auto = true; auto.armed = false; }
    } catch { /* */ }
    link = new ObsLink({ mode: S("linkMode") ?? "auto", url: S("wsUrl"), password: S("wsPassword"), onChange: (what) => {
      if (!duty) return;
      if (what === "rec") onRecState();
      // (a buffer held by a pause whose restart could not happen yet - OBS was gone - comes back with the link / the running recording)
      if ((what === "ws" || what === "rec") && log.open && !log.paused && log.data.meta.replayHeld) restartHeldReplay();
      sendStatus();
    } });
    await link.init().catch((e) => console.warn(`${MODULE_ID} | OBS link`, e));
    await afterReload();
    if (lsGet(LS_AUTO)) auto.armed = false;
    sendStatus(true);
    resendLogs(true);
  })().finally(() => { dutyBusy = null; });
  return dutyBusy;
}
/** Another page has the duty now (rare: this page was declared gone): hand the log over through storage, let go of OBS. */
function dropDuty() {
  if (!duty) return;
  saveNow();
  duty = false;
  try { link?.close(); } catch { /* */ }
  link = null;
  log.reset();
}

/**
 * Game sound of the Kamera (P10, live): Foundry keeps its audio locked until the first user gesture (pointerdown / keydown on
 * the document), so after every load of the Browser Source (OBS start, F5, the break's reload) the recording was SILENT until
 * someone clicked "Interact". OBS's CEF allows autoplay, so inside OBS (window.obsstudio) one synthetic gesture is enough: Foundry
 * creates its AudioContexts and they run. Not done in a normal browser (there a context without a real gesture stays suspended).
 */
function unlockAudio() {
  if (!window.obsstudio || !game.audio?.locked) return;
  try { document.dispatchEvent(new PointerEvent("pointerdown")); } catch { /* */ }
}

/** Other users' cursors (the GM's pointer with its name) are not drawn on the recording while the interface is hidden. */
function hideCursors() {
  const c = canvas?.controls?.cursors;
  if (c) c.visible = !document.body.classList.contains("obsd-camera");
}

/** After a reload: the log is restored; if the break that paused it is over, resume. */
async function afterReload() {
  if (!log.open) return;
  await link.refresh();
  const breakOn = breakActive();
  if (lsGet(LS_BREAK) && !breakOn && S("pauseOnBreak")) {
    lsSet(LS_BREAK, null);
    if (await resumeRec("breakEnd")) chapter(T("Ch.resumed"));
  }
  add("reload", { obsRec: link.status().rec.active });
  // (reloaded after a resume but before the buffer came back: start it now)
  if (log.data.meta.replayHeld && !log.paused) await restartHeldReplay();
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
  if (revealOverlay()) return "reveal";
  if (hold.splash > Date.now()) return "splash";
  const st = game.modules.get("moinen-maps")?.api?.director?.status?.();
  if (st?.take?.taken || st?.screen) return "director";
  return "";
}

function tick() {
  try {
    planning = !!S("plannerOn") && !!canvas?.ready;
    if (!planning) return;
    planner.setTokens(tokensModel());
    const why = yieldReason();
    if (why) { pendingMove = null; if (hold.reason !== why) { hold.reason = why; planner.hold(Infinity, why); add("hold", { why }); } return; }
    if (hold.reason) { hold.reason = ""; planner.release(now()); lastMove = null; add("hold", { why: "" }); }
    const v = view();
    const r = planner.tick(now(), v);
    if (r.changed) {
      add("shot", { type: r.shot.type, subj: r.shot.kind, tokens: r.shot.tokens, caption: r.shot.caption || undefined, why: r.why });
      if (r.chapter) chapter(chapterName(r.shot));
    }
    const mv = r.move ?? pendingMove; pendingMove = null;
    if (mv) moveTo(mv, v);
  } catch (e) { console.warn(`${MODULE_ID} | tick`, e); }
}

/** The frames are steady (research 4.5: no pan starts in a hitch); a move waits at most `MAX_WAIT` for it. */
const MAX_WAIT = 700;
let waitSince = 0, pendingMove = null;
function steady() {
  if (frameMs.length < 2) return true;
  const ok = frameMs.slice(-2).every((d) => d < 34);
  if (ok) { waitSince = 0; return true; }
  waitSince ||= now();
  if (now() - waitSince > MAX_WAIT) { waitSince = 0; return true; }
  return false;
}
function moveTo(m, v) {
  const t = now();
  if (lastMove && t < lastMove.until && Math.hypot(m.x - lastMove.x, m.y - lastMove.y) < grid() * 0.5 && Math.abs(m.scale / lastMove.scale - 1) < 0.02) return;
  if (!m.cut && m.ms && !steady()) { pendingMove = m; return; }     // (tried again on the next tick)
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
    if ((msg?.t !== "cmd" && msg?.t !== "logSaved") || (msg.to && msg.to !== game.user.id)) return;
    if (!game.users.get(sender)?.isGM) return;
    if (msg.t === "logSaved") { outbox.ack(msg.id); return; }
    local(msg.op, msg.args ?? {}).catch((e) => console.warn(`${MODULE_ID} | ${msg.op}`, e));
  });

  Hooks.on("canvasReady", onCanvasReady);
  // leaving a scene: moinen-maps drops its destruction show and director shot there without an "end" (a redraw of the same scene says
  // "start" again after canvasReady)
  Hooks.on("canvasTearDown", () => { hold.show = hold.director = hold.splash = 0; });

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
    const half = { x: ((doc.width ?? 1) * grid()) / 2, y: ((doc.height ?? 1) * grid()) / 2 };
    sig({ kind: "move", tokens: [doc.id], dist, from: prev ? { x: prev.x + half.x, y: prev.y + half.y } : undefined }, false);
    if (log.open) add("move", { token: doc.id, name: doc.name, dist: Math.round(dist * 10) / 10 });
  });
  Hooks.on("createToken", (doc) => { if (doc.parent?.id === canvas.scene?.id) lastPos.set(doc.id, { x: doc.x, y: doc.y }); });

  // combat (core Foundry: works with or without plus-ultra tactics)
  Hooks.on("updateCombat", (combat) => onCombat(combat));
  Hooks.on("combatStart", (combat) => onCombat(combat));
  Hooks.on("deleteCombat", (combat) => { if (combat.id === combatSeen.id) endCombat(); });
  // a combatant marked defeated (plus-ultra's taken-out / dead mark, or the GM's skull): a kill, a replay moment
  Hooks.on("updateCombatant", (cb, ch) => {
    if (ch?.defeated !== true || cb.hidden || !cb.tokenId || !canvas.tokens.get(cb.tokenId)) return;
    sig({ kind: "kill", tokens: [cb.tokenId], weight: 1, key: `kill:${cb.tokenId}` }, false);
    bigMoment("kill");
    if (log.open) add("defeated", { token: cb.tokenId, name: cb.token?.name ?? cb.name ?? "" });
  });

  // chat: rolls / skill checks / in-character lines (the Kamera only receives what a player may see: whispers to others never arrive)
  Hooks.on("createChatMessage", (msg) => {
    if (!msg.isContentVisible) return;    // (`visible` is true for a private roll shown to players as "???": its total and roller stay out)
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
    // only a door that opens or closes is something to see: locking a closed one (a secret one above all) stays off the recording
    const open = doc.ds === CONST.WALL_DOOR_STATES.OPEN, was = openDoors.has(doc.id);
    if (open) openDoors.add(doc.id); else openDoors.delete(doc.id);
    if (open === was) return;
    const [x0, y0, x1, y1] = doc.c, x = (x0 + x1) / 2, y = (y0 + y1) / 2;
    if (visibleAt(x, y)) sig({ kind: "door", x, y, weight: 0.9 });
  });
  Hooks.on("createNote", (doc) => { if (doc.parent?.id === canvas.scene?.id && doc.object?.isVisible !== false && visibleAt(doc.x, doc.y)) sig({ kind: "note", x: doc.x, y: doc.y }); });

  // moinen-maps director: a take-over owns the screen (the planner holds); the place becomes a subject for after it
  Hooks.on("moinenMapsDirector", (kind, data) => {
    if (kind === "shot" && data?.shot) {
      const s = data.shot;
      if (data.form === "take") hold.director = Date.now() + Math.min(20000, (s.len ?? 8000) + 2000);
      if (data.form === "take" && s.kind === "destruction" && (s.weight ?? 0) >= 0.9) bigMoment("destruction");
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
    else if (phase === "impact" && Number.isFinite(data?.x)) { sig({ kind: "destruction", x: data.x, y: data.y, weight: 1 }, false); bigMoment("destruction"); }
    else if (phase === "end") hold.show = 0;
    if (log.open && phase !== "stroke") add("show", { phase });
  });
  // invincible-plus-ultra: the public tactics stream and the splash moment
  Hooks.on("invincible-plus-ultra.tactics", (ev) => {
    const { sig: s, chapter: ch, big } = mapTactics(ev, combatantToken);
    if (s) sig(s, false);
    if (s && big) bigMoment(s.kind);
    if (log.open) add("tactics", { type: ev?.type });
    if (ch === "combatStart" && log.open && game.combat && log.data.meta.combatId !== game.combat.id) { log.data.meta.combatId = game.combat.id; chapter(T("Ch.combatStart")); }
  });
  // the splash "POW!" lands on this page: the camera holds still for it (research 4.3 "hold"); a blow that hurt somebody is a chapter
  Hooks.on("invincible-plus-ultra.splashMoment", (m) => {
    if (m?.phase !== "land") return;
    hold.splash = Date.now() + 1800;
    if (log.open) add("splash", { targets: Array.isArray(m.targets) ? m.targets.length : undefined });
    if (Array.isArray(m.targets) && m.targets.length) chapter(T("Ch.blow"), 20000);
  });
  // plus-ultra's session review (the end of the evening): a chapter when it opens; when it is archived an automatic recording stops
  Hooks.on("invincible-plus-ultra.session", (info) => {
    const ses = info?.session;
    if (info?.kind === "state" && ses?.state === "open" && ses.id && ses.id !== bc.reviewId) { bc.reviewId = ses.id; chapter(T("Ch.review")); }
    if (info?.kind === "archive" && auto.sessionEnd(S("autoRec"), log.open) === "stop") {
      add("auto", { op: "stop", why: "sessionEnd" });
      setTimeout(() => { if (log.open) local("stop", { auto: true }); }, 8000);    // (the review's last frames stay on the recording)
    }
  });
  // talking heads (if present): the speaker, the Discord voice, the spectacle
  Hooks.on("moinensTalkingHeads.stageChanged", (st) => { thStage = st; });
  Hooks.on("moinensTalkingHeads.speaker", (entry) => speakEntry(entry, 1));
  Hooks.on("moinensTalkingHeads.voice", (v) => { for (const e of voiceEntries(v, thStage?.entries)) speakEntry(e, 0.9); });
  Hooks.on("moinensTalkingHeads.spectacle", (s) => {
    if (s?.phase === "start" || s?.phase === "play") { hold.spectacle = Date.now() + Math.min(30000, (Number(s.endsInMs) || 6000) + 500); chapter(T("Kind.spectacle"), 5000); }
    else if (s?.phase === "clash") bigMoment("spectacle");
    else if (s?.phase === "end" || s?.phase === "done") hold.spectacle = 0;
    if (log.open) add("spectacle", { phase: s?.phase, show: s?.kind });
  });
  Hooks.on("sketchReveal.phase", (p) => { if (log.open) add("reveal", { phase: typeof p === "string" ? p : p?.phase }); });
  // sketch-reveal overlays on THIS page (splash, scene transition, newspaper): the camera holds, OBS may switch to the "reveal" scene
  try { new MutationObserver(onRevealDom).observe(document.body, { childList: true }); } catch { /* no DOM */ }
  // pixel-vfx: "an effect plays" on this client (where, who, how long) - a planner subject; a top-level power is a replay moment
  Hooks.on("moinenPixelVfx.play", (info) => {
    if (info?.scene && info.scene !== canvas.scene?.id) return;
    const s = mapPixelVfx(info);
    if (!s) return;
    if (s.tokens) s.tokens = s.tokens.filter((id) => canvas.tokens.get(id));
    if (!s.tokens?.length && !(Number.isFinite(s.x) && visibleAt(s.x, s.y))) return;
    lastPvfx = Date.now();
    sig(s, false);
    if (log.open) add("vfx", { preset: info.preset, power: info.power || undefined, level: info.level || undefined, ms: info.ms ?? undefined });
  });
  // Sequencer effects (other modules; pixel-vfx itself is heard above, so its Sequencer plays right after its hook are not counted twice)
  Hooks.on("createSequencerEffect", (eff) => {
    if (Date.now() - lastPvfx < 1500) return;
    const p = eff?.source?.center ?? eff?.position ?? null;
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y) && visibleAt(p.x, p.y)) sig({ kind: "vfx", x: p.x, y: p.y, weight: 0.8 }, false);
  });
  // Moinen's SoundPad (either id): a new soundscape is a new mood -> a chapter (Stop All, stops, volume / position saves are not)
  Hooks.on("updatePlaylist", (pl, ch) => {
    if (!padsFlag(pl, "managed") || !Array.isArray(ch?.sounds)) return;
    for (const name of soundscapeStarts(ch.sounds, (id) => pl.sounds?.get(id))) {
      if (log.open) add("soundscape", { name });
      chapter(T("Ch.soundscape", { name }), 30000);
    }
  });
  // technical break: pause / resume the recording
  Hooks.on("updateSetting", (setting) => { if (setting.key === `${BREAK}.active`) onBreak(!!setting.value); });

  window.addEventListener("beforeunload", () => saveNow());
  // a GM page came online: the logs nobody has saved yet go to it at once
  Hooks.on("userConnected", (u, on) => { if (on && u?.isGM) resendLogs(true); });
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
  hideCursors();
  planner.resetScene();
  const r = canvas.dimensions?.sceneRect;
  planner.configure({ grid: grid(), bounds: r ? { x0: r.x, y0: r.y, x1: r.x + r.width, y1: r.y + r.height } : null });
  lastPos.clear();
  openDoors.clear();
  for (const w of canvas.scene?.walls ?? []) if (w.door && w.ds === CONST.WALL_DOOR_STATES.OPEN) openDoors.add(w.id);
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
  planner.setCombat({ turnToken: hidden ? null : tok, nextToken: nextCombatantToken(combat), round: combat.round }, now());
  if (tok && tok !== combatSeen.turn) { combatSeen.turn = tok; if (!hidden) sig({ kind: "turn", tokens: [tok], weight: 0.9 }); }
}
/** A started fight of the scene on screen (after a scene switch the old scene's fight goes on in the tracker, not in the picture). */
function fightOnScreen() {
  if (!combatSeen.started) return false;
  const scene = game.combats?.get(combatSeen.id)?.scene;
  return !scene || scene.id === canvas.scene?.id;
}
/** The token of the next combatant in the turn order that the Kamera may see (not hidden, not defeated), or null. */
function nextCombatantToken(combat) {
  const turns = combat.turns ?? [], n = turns.length;
  if (n < 2 || !Number.isInteger(combat.turn)) return null;
  for (let k = 1; k < n; k++) {
    const c = turns[(combat.turn + k) % n];
    if (c && !c.hidden && !c.isDefeated && c.tokenId && canvas.tokens.get(c.tokenId)) return c.tokenId;
  }
  return null;
}
function endCombat() {
  combatSeen = { id: null, round: 0, turn: null, started: false };
  planner.setCombat(null);
  chapter(T("Ch.combatEnd"));
}

/* ------------------------------------------------------------------ broadcast: OBS scenes, replays, automatic start / stop */

let lastPvfx = 0;
/** A sketch-reveal overlay on this page (not its export progress window): "splash" | "transition" | "newspaper" | "". */
function revealOverlay() {
  const el = [...document.querySelectorAll("body > .sketch-reveal-overlay")].find((e) => !e.classList.contains("sr-export-progress"));
  if (!el) return "";
  return el.classList.contains("sr-newspaper") ? "newspaper" : el.classList.contains("sr-transition") ? "transition" : "splash";
}
function onRevealDom() {
  const r = revealOverlay();
  if (r === bc.reveal) return;
  const was = bc.reveal; bc.reveal = r;
  if (log.open) add("reveal", { overlay: r || "end" });
  // (a scene transition gets its chapter from the new scene; a splash or the newspaper gets its own)
  if (r && !was && r !== "transition") chapter(T(r === "newspaper" ? "Ch.newspaper" : "Ch.reveal"), 10000);
}

/** A big moment (kill, big destruction, a spectacle's clash): the replay buffer is saved a few seconds later (several moments -> one save). */
function bigMoment(kind) {
  if (!S("replay") || !log.open || log.paused) return;
  if (replays.moment(kind, Date.now()) && log.open) add("replayMoment", { kind });
}
const playersOnline = () => game.users.filter((u) => u.active && !u.isGM && !isCameraUser(u)).length;

/** Every BROADCAST_MS: the OBS scene for the state, a due replay save, the automatic start / stop. */
let bcBusy = false;
async function broadcast() {
  if (bcBusy || !duty || !link) return;                       // (a slow OBS answer: the next round waits for this one)
  bcBusy = true;
  try {
    // automatic recording
    const a = auto.step({ mode: S("autoRec"), gm: !!game.users.activeGM, players: playersOnline(), combat: !!game.combat?.started, recording: log.open, ready: !!canvas?.ready }, Date.now());
    if (a === "start") { await local("start", { auto: true }); add("auto", { op: "start", mode: S("autoRec") }); }
    else if (a === "stop") { add("auto", { op: "stop", why: "empty" }); await local("stop", { auto: true }); }
    // (a GM's manual stop / start keeps the automatic start off across a reload of this page, until the table empties)
    const disarmed = !auto.armed && !auto.auto ? "1" : null;
    if (disarmed !== lsGet(LS_AUTO)) lsSet(LS_AUTO, disarmed);
    // the OBS scene
    const st = sceneState({ breakOn: breakActive(), spectacle: hold.spectacle > Date.now(), show: hold.show > Date.now(), reveal: !!bc.reveal, combat: fightOnScreen() });
    if (st !== bc.state) { bc.state = st; if (log.open) add("state", { state: st }); }
    if (S("obsScenes") && link?.status().can.scene) {
      const names = { explore: S("sceneExplore"), combat: S("sceneCombat"), break: S("sceneBreak"), spectacle: S("sceneSpectacle"), reveal: S("sceneReveal") };
      const want = scenes.step(st, names, Date.now(), link.scene);
      if (want) {
        const r = await link.setScene(want.name);
        bc.lastScene = want.name; bc.sceneErr = r.ok ? null : `${want.name}: ${r.why}`;
        if (log.open) add("obsScene", { name: want.name, state: want.state, ...brief(r) });
        sendStatus();
      }
    }
    // a due replay save
    const due = replays.take(Date.now());
    if (due) {
      const r = await link.saveReplay();
      bc.lastReplay = { ok: r.ok, why: r.why ?? null, at: Date.now(), kinds: due.why };
      if (log.open) add("replay", { kinds: due.why, ...brief(r) });
      sendStatus();
    }
  } catch (e) { console.warn(`${MODULE_ID} | broadcast`, e); }
  finally { bcBusy = false; }
}

/**
 * moinen-maps (when present): on the Kamera the director's take-overs go back to the planner's shot (`api.director.baseView`), the
 * client uses the director's "camera" mode (always take, never the edge markers, players' busy-ness ignored) and the led fight follows
 * the action. Each only when that maps version offers it (dev/maps-phase2.md); otherwise nothing changes on the maps side.
 */
function useMaps() {
  const api = game.modules.get(MAPS)?.active ? game.modules.get(MAPS).api : null;
  const out = { baseView: false, cameraMode: false, follow: null };
  if (!api) return (bc.maps = out);
  try {
    if (typeof api.director?.baseView === "function") {
      api.director.baseView(() => (S("plannerOn") && canvas?.ready ? planner.baseTarget(view()) : null));
      out.baseView = true;
    }
  } catch (e) { console.warn(`${MODULE_ID} | maps baseView`, e); }
  try {
    const def = game.settings.settings.get(`${MAPS}.dirMode`);
    const choices = def?.choices ?? def?.type?.choices ?? {};
    if (Object.prototype.hasOwnProperty.call(choices, "camera") && game.settings.get(MAPS, "dirMode") !== "camera") { game.settings.set(MAPS, "dirMode", "camera"); }
    out.cameraMode = Object.prototype.hasOwnProperty.call(choices, "camera");
  } catch { /* no dirMode */ }
  try {
    const cam = api.zones?.camera;
    if (typeof cam === "function") {
      const cur = cam();
      if (cur?.follow !== "action") cam({ follow: "action" });
      out.follow = "action";
    }
  } catch (e) { console.warn(`${MODULE_ID} | maps follow`, e); }
  return (bc.maps = out);
}

/**
 * moinens-map-parallax (when present, a version with `api.subject`): the Kamera has no mouse, so its pointer there is virtual - a hand
 * that moves to the subject of the planner's shot (the cursor light lights the action, the tilt-shift's Cursor / Token presets focus on
 * it). Read once per frame there; null (planner off, a hold: the maps director or a show owns the screen) = the screen centre.
 */
let planning = false;
const liveToken = (id) => { const t = canvas.tokens?.get(id); return t && !t.destroyed ? { x: t.x + t.w / 2, y: t.y + t.h / 2 } : null; };
function useParallax() {
  const api = game.modules.get(MPX)?.active ? game.modules.get(MPX).api : null;
  bc.parallax = false;
  if (typeof api?.subject !== "function") return false;
  try { bc.parallax = !!api.subject(() => (planning && !hold.reason && canvas?.ready ? planner.focusSubject(liveToken) : null), MODULE_ID); }
  catch (e) { console.warn(`${MODULE_ID} | parallax subject`, e); }
  return bc.parallax;
}

/* ------------------------------------------------------------------ technical break */

function breakActive() {
  if (!game.modules.get(BREAK)?.active) return false;
  try { return !!game.settings.get(BREAK, "active"); } catch { return false; }
}
async function onBreak(on) {
  if (!S("pauseOnBreak") || !log.open) { if (log.open) add("break", { on }); return; }
  if (on) {
    if (pausedSoon()) return;
    lsSet(LS_BREAK, "1");
    chapter(T("Ch.break"));                // (sent before the pause requests, so OBS gets it while the recording still runs)
    await pauseRec("break");
  } else {
    // (technical-break reloads players' pages when it ends: afterReload() finishes this if the page goes first)
    // (only a pause made BY the break ends with it: a GM's pause from before the break stays - D247)
    if (!lsGet(LS_BREAK)) { add("break", { on }); return; }
    lsSet(LS_BREAK, null);
    if (await resumeRec("breakEnd")) chapter(T("Ch.resumed"));
  }
}

/**
 * Pause / resume the recording without OBS's replay-buffer warning (P10, D245): a running buffer is stopped before the pause and
 * started again after the resume, once the recording runs. Whether it ran is kept in the log's meta (`replayHeld`), which lives in
 * localStorage, so a reload of the Kamera during the pause (the break's end, F5) still restarts it. A replay save that was due is dropped
 * (the buffer's content is lost with the stop). Only the technical break and the GM's Pause / Resume call these; the game pause
 * (Space) does not touch the recording at all (D246).
 */
// Pause and resume take a while in OBS: one at a time, so a resume (the break ends) asked while a pause is still on its way
// undoes it instead of finding nothing to resume. `pausedSoon` = the state once everything asked for is done.
let recChain = Promise.resolve(), recWant = null;
const pausedSoon = () => recWant ?? log.paused;
function recStep(want, step) {
  recWant = want;
  const done = recChain.then(step);
  const tail = recChain = done.catch(() => {}).then(() => { if (recChain === tail) recWant = null; });
  return done;
}
const pauseRec = (why) => recStep(true, () => doPause(why));
const resumeRec = (why) => recStep(false, () => doResume(why));
async function doPause(why) {
  if (!log.open || log.paused) return false;
  replays.cancel();
  const r = await link.pauseQuiet();
  if (r.replayWasOn) { log.data.meta.replayHeld = true; add("obs", { op: "replayStop", ...brief(r.replay) }); }
  log.pause(Date.now(), why); add("obs", { op: "pause", ...brief(r.rec) });
  saveNow(); sendStatus();
  return true;
}
async function doResume(why) {
  if (!log.paused) return false;
  const held = !!log.data.meta.replayHeld;
  const r = await link.resumeQuiet();
  log.resume(Date.now(), why); add("obs", { op: "resume", ...brief(r.rec) });
  saveNow();
  if (held) restartHeldReplay();         // (not awaited: the "resumed" chapter goes first; the buffer follows once OBS runs again)
  sendStatus();
  return true;
}
/** The buffer that a pause stopped starts again once the recording runs; kept for later (an OBS reconnect, a reload) when it cannot yet. */
let replayBusy = false;
async function restartHeldReplay() {
  if (replayBusy || !log.open || log.paused || !log.data.meta.replayHeld) return;
  replayBusy = true;
  try {
    const r = await link.replayAfterResume();
    if (r.ok || r.already) delete log.data.meta.replayHeld;
    else if (link.status().dry) return;                // (no OBS link now: try again when it comes back)
    else if (r.why === "recNotRunning" && !link.status().rec.active) delete log.data.meta.replayHeld;   // (OBS stopped recording: nothing to pair with)
    add("obs", { op: "replayStart", after: "pause", ...brief(r) });
    saveNow();
  } finally { replayBusy = false; }
}

/* ------------------------------------------------------------------ recording / log */

const brief = (r) => ({ ok: !!r?.ok, via: r?.via ?? null, ...(r?.why ? { why: r.why } : {}) });
function add(kind, data) { if (!log.open) return; log.add(kind, data); saveSoon(); }
function saveSoon() { if (!saveTimer) saveTimer = setTimeout(saveNow, 1500); }
export function saveNow() { clearTimeout(saveTimer); saveTimer = 0; if (duty) lsSet(LS_LOG, log.open ? JSON.stringify(log.toJSON()) : null); }

/** A chapter (in the log always, in OBS when it can). `minGap` ms: the same name again within it is skipped (a splash per blow, a
 *  soundscape toggled back and forth must not flood the chapter list). */
async function chapter(name, minGap = 0) {
  if (!log.open || !name) return;
  if (minGap && Date.now() - (chapterAt.get(name) ?? -Infinity) < minGap) return;
  chapterAt.set(name, Date.now());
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
  if (!VISUAL_OPS.has(op)) {
    if (!duty) {                                               // (a sibling Kamera page has the OBS duty: it runs this one)
      if (!(await page?.acting?.())) return false;
      await takeDuty();
    } else if (dutyBusy) await dutyBusy;
    if (!link) return false;
  }
  switch (op) {
    case "start": {
      if (log.open) return sendStatus(true);
      if (!args.auto) auto.manual();
      lsSet(LS_BREAK, null);
      log.begin({ world: game.world.id, user: game.user.name, scene: canvas.scene?.name ?? "", style: S("style"), version: game.modules.get(MODULE_ID).version, auto: !!args.auto });
      const r = await link.start();
      add("obs", { op: "start", ...brief(r) });
      if (!r.ok && r.why !== "noObs") ui.notifications?.warn(T("Err.obs", { why: r.why }));
      if (S("replay") && S("replayStart")) { const rb = await link.startReplay(); if (!rb.already) add("obs", { op: "replayStart", ...brief(rb) }); }
      chapterAt.clear();
      log.data.meta.sceneId = canvas.scene?.id;
      if (game.combat?.started && game.combat.scene?.id === canvas.scene?.id) log.data.meta.combatId = game.combat.id;
      // obsstudio.startRecording() returns before the output runs; a chapter sent before that is refused by OBS (P10: the first
      // chapter "Scene: ..." was missing from the MP4). Wait for the recording to be active (at most 3 s).
      for (let i = 0; r.ok && i < 30 && !link.status().rec.active; i++) await new Promise((res) => setTimeout(res, 100));
      chapter(T("Ch.scene", { name: canvas.scene?.navName || canvas.scene?.name || "" }));
      saveNow(); break;
    }
    case "stop": {
      if (!log.open) return sendStatus(true);
      if (!args.auto) auto.manual();
      lsSet(LS_BREAK, null); delete log.data.meta.replayHeld;     // (stopped during a pause: the buffer is not restarted for nothing)
      const r = await link.stop();
      const json = log.end(Date.now(), { path: r?.data?.outputPath ?? link.status().rec.path ?? null, obs: brief(r) });
      outbox.put(json);                    // (kept until a GM page confirms the upload: OD-2)
      saveNow(); sendLog(json, true); lastResend = Date.now(); break;
    }
    // (the GM's Pause / Resume also stop / restart the replay buffer, as the break does: no OBS warning - D248, for the owner to confirm)
    case "pause": await pauseRec("gm"); break;
    case "resume": { if (!pausedSoon()) break; lsSet(LS_BREAK, null); await resumeRec("gm"); break; }
    case "pauseToggle": return local(pausedSoon() ? "resume" : "pause", args);
    case "chapter": await chapter(args.name || T("Ch.manual")); break;
    case "replay": {                       // save the replay buffer now (a GM's tile)
      const r = await link.saveReplay();
      bc.lastReplay = { ok: r.ok, why: r.why ?? null, at: Date.now(), kinds: ["gm"] };
      add("replay", { kinds: ["gm"], ...brief(r) });
      break;
    }
    case "scene": {                        // pin one OBS scene by name (null / "" = back to the automatic choice)
      scenes.setPin(args.name || null);
      add("gm", { op, name: args.name || null });
      break;
    }
    case "wide": planner.pinWide(t, args.ms ?? 15000); add("gm", { op }); break;
    case "follow": if (planner.pinFollow(args.ids ?? [], t, args.ms ?? 30000)) add("gm", { op, tokens: args.ids }); break;
    case "cut": planner.pinLast(t); add("gm", { op }); break;
    case "unpin": planner.unpin(); break;
    case "ui": document.body.classList.toggle("obsd-camera", !args.on); hideCursors(); break;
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
/** The final logs no GM page has confirmed yet: sent again (at most every RESEND_MS, `now` = at once) while a GM is online. */
let lastResend = 0;
export function resendLogs(force = false) {
  if (!duty) return 0;
  const list = outbox.pending();
  if (!list.length || !game.users.activeGM) return 0;
  if (!force && Date.now() - lastResend < RESEND_MS) return 0;
  lastResend = Date.now();
  for (const j of list) sendLog(j, true);
  return list.length;
}

export function statusNow() {
  const ls = link?.status();
  return {
    user: game.user.id, at: Date.now(), scene: canvas.scene?.name ?? "",
    link: ls ? { mode: ls.mode, dry: ls.dry, studio: ls.studio, ws: { state: ls.ws.state, error: ls.ws.error, version: ls.ws.version }, rec: ls.rec, scene: ls.scene, can: ls.can } : null,
    log: log.data ? { id: log.data.id, open: log.open, paused: log.paused, recMs: log.recMs(Date.now()), chapters: log.data.chapters.length, entries: log.data.entries.length, last: log.data.chapters.at(-1)?.name ?? "" } : null,
    shot: planner.cur ? { type: planner.cur.type, kind: planner.cur.kind, tokens: planner.cur.tokens } : null,
    hold: hold.reason, pinned: planner.override ? planner.override.type : null, plannerOn: !!S("plannerOn"),
    state: bc.state, obsScene: ls?.scene ?? null, scenePin: scenes.pin, sceneErr: bc.sceneErr, replay: bc.lastReplay, replayOn: !!ls?.replay?.active,
    auto: S("autoRec") ?? "off", maps: bc.maps ?? null, parallax: !!bc.parallax
  };
}
function sendStatus(force = false) {
  if (!duty) return;                       // (only the acting Kamera page reports: the GM panel shows one recording)
  const st = statusNow();
  const sig = JSON.stringify({ ...st, at: 0, log: st.log ? { ...st.log, recMs: Math.floor((st.log.recMs ?? 0) / 5000) } : null });
  if (!force && sig === lastStatus) return;
  lastStatus = sig;
  game.socket.emit(CHANNEL, { t: "status", st });
}

/** For checks: what the planner holds now. */
export const debug = () => ({ trace: traceBuf.slice(), lastPos: Object.fromEntries(lastPos), cur: planner.cur, subjects: [...planner.subjects.values()].map((s) => ({ key: s.key, kind: s.kind, raw: +planner.raw(s, now()).toFixed(3) })), hold: { ...hold }, KIND_W,
  bc: { ...bc }, scenes: { state: scenes.state, sent: scenes.sent, pin: scenes.pin }, replays: { due: replays.due, why: replays.why.slice(), lastSave: replays.lastSave },
  auto: { armed: auto.armed, auto: auto.auto, emptySince: auto.emptySince }, combat: planner.combat });
