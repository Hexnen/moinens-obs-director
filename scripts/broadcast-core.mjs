/**
 * THE BROADCAST RULES (pure, no Foundry, testable in Node): which OBS scene the recording shows, when the replay buffer is saved, when the
 * recording starts and stops by itself.
 *
 * 1. OBS scenes per state (stage 3). States by priority: break > spectacle > reveal > combat > explore. The world settings name one OBS scene
 *    per state; an empty name = "no scene of its own": the next state down that has a name is used (a reveal without its own scene stays on
 *    the combat / exploration scene). Going INTO break / spectacle / reveal switches at once; every other change (combat <-> explore, the end
 *    of a spectacle) waits until the state has been stable for `dwell` ms, so a flickering state never makes OBS flicker. The same name is
 *    never requested twice in a row; a GM pin (one scene by name) overrides everything until it is released.
 * 2. Replay buffer saves on big moments (kill, big destruction, a spectacle's clash): the first moment schedules a save `delay` ms later (the
 *    aftermath is in the clip); moments until then join that save; after a save no new one for `gap` ms (the buffer already holds them).
 * 3. Automatic recording: mode "off" | "players" (start when a GM and at least one player - not the Kamera - are online; stop when no
 *    player has been online for `emptyMs`) | "combat" (start at the first combat). A manual stop disarms the automatic start until the
 *    table empties (so the GM's Stop is final for the evening). The plus-ultra session review ending (archive) stops it in either mode.
 */

export const SCENE_STATES = Object.freeze(["break", "spectacle", "reveal", "combat", "explore"]);
const URGENT = new Set(["break", "spectacle", "reveal"]);

/** The state now. f = { breakOn, spectacle, show (destruction show), reveal, combat }. */
export function sceneState(f = {}) {
  if (f.breakOn) return "break";
  if (f.spectacle || f.show) return "spectacle";
  if (f.reveal) return "reveal";
  if (f.combat) return "combat";
  return "explore";
}
/** The OBS scene name for a state (falls down the priority list to the first named one), or "" (no named scene at all). */
export function sceneFor(state, names = {}) {
  const i = Math.max(0, SCENE_STATES.indexOf(state));
  for (let k = i; k < SCENE_STATES.length; k++) {
    const n = String(names?.[SCENE_STATES[k]] ?? "").trim();
    if (n) return n;
  }
  return "";
}

export class SceneSwitcher {
  constructor({ dwell = 1500 } = {}) { this.dwell = dwell; this.state = null; this.since = 0; this.sent = null; this.pin = null; }
  /** GM pin: one scene name (null releases). */
  setPin(name) { this.pin = name ? String(name) : null; if (!this.pin) this.sent = null; }
  /**
   * One step: the wanted state now -> { name, state } to request, or null (nothing to do).
   * `current` = OBS's current program scene if known (no request when it already shows the target).
   */
  step(state, names, now, current = null) {
    if (state !== this.state) { this.state = state; this.since = now; }
    let target, urgent;
    if (this.pin) { target = this.pin; urgent = true; }
    else { target = sceneFor(state, names); urgent = URGENT.has(state); }
    if (!target) return null;
    if (target === this.sent) return null;
    if (!urgent && now - this.since < this.dwell && this.sent !== null) return null;
    this.sent = target;
    if (current && current === target) return null;     // OBS already shows it (first step, or a scene chosen by hand)
    return { name: target, state: this.pin ? "pin" : state };
  }
}

export class ReplayPlanner {
  constructor({ delay = 3000, gap = 20000 } = {}) { this.delay = delay; this.gap = gap; this.due = null; this.why = []; this.lastSave = -Infinity; }
  /** A big moment (kind: "kill" | "destruction" | "spectacle" | ...). Returns true when it starts or joins a pending save. */
  moment(kind, now) {
    if (this.due !== null) { this.why.push(kind); return true; }
    if (now - this.lastSave < this.gap) return false;
    this.due = now + this.delay; this.why = [kind]; return true;
  }
  /** -> { why: [kinds] } when a save is due now (and marks it done), else null. */
  take(now) {
    if (this.due === null || now < this.due) return null;
    const r = { why: [...new Set(this.why)] };
    this.due = null; this.why = []; this.lastSave = now;
    return r;
  }
  pending() { return this.due !== null; }
  /** Drop a pending save (the recording pauses and the buffer stops: there is nothing to save). The gap is not restarted. */
  cancel() { const had = this.due !== null; this.due = null; this.why = []; return had; }
}

/**
 * 4. The finished logs not yet saved by a GM page (bughunt6 OD-2): the Kamera keeps each final log until a GM page confirms its upload
 * (socket "logSaved"), and sends it again while one is online. Without it a log sent while no GM page was online (an automatic stop
 * after the table emptied, a GM reload, a failed upload) was lost for good. `store` = { get(key) -> string|null, set(key, string|null) }.
 */
export class LogOutbox {
  constructor(store, { key = "obsd.outbox", max = 5 } = {}) { this.store = store; this.key = key; this.max = max; }
  pending() { try { const a = JSON.parse(this.store.get(this.key) ?? "[]"); return Array.isArray(a) ? a.filter((j) => j?.id) : []; } catch { return []; } }
  #write(list) { try { this.store.set(this.key, list.length ? JSON.stringify(list) : null); } catch { /* storage full or blocked */ } }
  /** Keep a final log (the same id replaces the older copy; the oldest go beyond `max`). */
  put(json) {
    if (!json?.id) return false;
    const list = this.pending().filter((j) => j.id !== json.id);
    list.push(json);
    this.#write(list.slice(-this.max));
    return true;
  }
  /** A GM page saved it: drop it. -> whether it was there. */
  ack(id) {
    const list = this.pending(), rest = list.filter((j) => j.id !== id);
    if (rest.length === list.length) return false;
    this.#write(rest);
    return true;
  }
}

export class AutoRec {
  constructor({ emptyMs = 180000 } = {}) { this.emptyMs = emptyMs; this.armed = true; this.emptySince = null; this.auto = false; }
  /** A manual stop (or a start by hand): the automatic start stays off until the table empties. */
  manual() { this.armed = false; this.auto = false; }
  /**
   * One check. s = { mode, gm (a GM online), players (online players, not the Kamera), combat (a combat started), recording (log open),
   * ready (the Kamera can record: canvas ready) }. -> "start" | "stop" | null.
   */
  step(s, now) {
    if (!s || s.mode === "off" || !s.mode) { this.emptySince = null; return null; }
    if (s.players > 0) this.emptySince = null;
    else if (this.emptySince === null) this.emptySince = now;
    const empty = this.emptySince !== null && now - this.emptySince >= this.emptyMs;
    if (empty && !s.recording) this.armed = true;                       // the table emptied: the next evening starts by itself again
    if (s.recording) {
      if (this.auto && s.mode === "players" && empty) { this.auto = false; return "stop"; }
      return null;
    }
    if (!this.armed || !s.ready) return null;
    const go = s.mode === "players" ? !!s.gm && s.players > 0 : s.mode === "combat" ? !!s.combat : false;
    if (go) { this.auto = true; this.armed = false; return "start"; }
    return null;
  }
  /** The plus-ultra session review was archived: the evening is over. -> "stop" when a recording runs in an automatic mode. */
  sessionEnd(mode, recording) { if (mode && mode !== "off" && recording) { this.auto = false; return "stop"; } return null; }
}
