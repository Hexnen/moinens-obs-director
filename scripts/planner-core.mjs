/**
 * THE BROADCAST PLANNER (pure, no Foundry): which shot the "Kamera" client holds between the moinen-maps director's take-overs.
 *
 * Input: SIGNALS (something happened: a move, a roll, a chat line, an attack, a ping, a door, a director shot...) and the world model
 * (token positions, which are party tokens, which are visible to the Kamera user, the running combat). Output, per tick: the current SHOT
 * and, when the camera has to move, a MOVE { x, y, scale, ms, cut }.
 *
 * Scoring (research.md §4.2):   score = kindWeight x eventWeight x decay(age) x visibility x novelty x repeatBonus x (1 - jumpPenalty)
 * A "near" subject = a moved token next to a token that is NOT both party (a party member meeting an NPC, two NPCs); a group = moves of
 * several tokens close in time and place, framed whole, more interesting the more walk together.
 * Anti-jitter (§4.4, §4.5):     a new shot only when it beats the current one by `switchK` (hysteresis), never before `minShot` ms
 *                               (except an urgent event, weight >= `urgent`), a dead zone (the subject inside the central part of the
 *                               view does not move the camera), zoom changes limited to +-`zoomStep` per shot (impact and wide shots
 *                               excepted), a smoothed follow, a cut instead of a long pan when the subject is more than `cutScreens` away.
 * Always a candidate: BASELINES that never decay - in a fight the active combatant, outside a fight the party (all visible party tokens),
 * after `silence` ms without activity a slow drift over the party. So outside combat the planner still picks shots by itself from what
 * happens (moves, groups moving together, tokens meeting, speakers, rolls, pings, doors, notes, director / vfx events, scene changes).
 * Times are plain numbers (ms) given by the caller: the module passes performance.now(), the tests a fake clock.
 */

/** Kind -> base interest 0..1 (§4.2: kill > hit > miss > attack > turn > move; spectacles take the screen). */
export const KIND_W = Object.freeze({
  kill: 1, spectacle: 0.95, hit: 0.9, destruction: 0.85, scene: 0.8, attack: 0.8, damage: 0.75, director: 0.7, miss: 0.6,
  turn: 0.6, vfx: 0.6, ping: 0.7, roll: 0.5, speak: 0.5, group: 0.45, skill: 0.45, letters: 0.4, chat: 0.35, move: 0.3,
  near: 0.3, door: 0.3, note: 0.25, round: 0.5, combat: 0.8, soundscape: 0.3, reveal: 0.6, custom: 0.5,
  turnBase: 1, party: 1, idle: 1          // (baselines: their constant `base` is the whole score)
});
/** Kinds whose shot gets the impact framing (a quicker, closer move allowed past the zoom step). */
export const IMPACT = new Set(["kill", "hit", "destruction", "damage"]);
const PAIR = new Set(["attack", "hit", "kill", "miss", "damage", "vfx"]);
const FOLLOW = new Set(["move", "group"]);

export const DEFAULTS = Object.freeze({
  grid: 100,              // scene px per grid square (the caller sets the scene's)
  halfLife: 2500,         // ms: an event's interest halves ...
  grace: 1500,            // ... after this long at full value (an event waits its turn while the current shot finishes its minimum)
  switchK: 1.3,           // hysteresis: a new subject must score > current x switchK
  switchEps: 0.02,
  minShot: 2500,          // ms a shot is held at least
  urgent: 0.9,            // kindWeight x weight >= this may cut a shot short
  maxStatic: 12000,       // ms on one shot without activity -> drift / let others win
  silence: 20000,         // ms without any activity -> the idle drift over the party
  floor: 0.05,            // below this an event subject is forgotten
  cooldown: 7000,         // ms: a subject shown recently scores x noveltyK
  noveltyK: 0.6,
  jumpK: 0.05,            // score x (1 - jumpK x screens away from the current view) ...
  jumpMax: 0.3,           // ... at most -30%
  deadZone: 0.7,          // the central part of the view in which a subject does not move the camera
  zoomStep: 0.15,         // max relative zoom change per (non-impact, non-wide) shot
  impactZoom: 0.35,
  cutScreens: 2,          // farther than this -> a cut, not a pan
  groupMs: 1600,          // moves of different tokens this close in time ...
  mergeGrid: 6,           // ... and space (squares) form one group subject
  nearGrid: 2.5,          // a moved token this close to another visible token -> a "near" (meeting) subject
  padGrid: 2,             // squares of margin around a framed box
  focusGrid: 9,           // the smallest framed width (squares): one token is not zoomed in absurdly
  minScale: 0.2, maxScale: 1.6,
  bounds: null,           // { x0, y0, x1, y1 } the scene rect: the view stays on the map (the caller sets it per scene)
  baseCombat: 0.32,       // the active combatant's baseline
  baseParty: 0.12,        // the party's baseline outside a fight
  baseIdle: 0.2,          // the party drift after `silence`
  followTau: 350,         // ms: smoothing of a followed subject's centre
  driftFrac: 0.06, driftMs: 9000,
  chapterAt: 0.85,        // kindWeight x weight >= this marks a chapter
  maxSubjects: 64,
  speakCombatK: 0.6,      // a speaker in a fight counts less (the fight is the show; research 4.3: the speaker shot is for outside combat)
  speakerPan: 1.4,        // the speaker shot pans this much slower (a calm re-centring) ...
  speakerMinMs: 900,      // ... and never quicker than this
  killPush: 0.06,         // the slow push-in on a kill (4.3: +6 %) ...
  killPushAfter: 900,     // ... starting this long after the impact framing ...
  killPushMs: 2500,       // ... and taking this long
  fromMs: 2000,           // ms a move subject also frames where the walk started (4.6: start and destination in one frame)
  leanAfter: 9000,        // ms into a quiet turn after which the frame leans toward the next combatant (4.6 pre-frame) ...
  leanQuiet: 4000,        // ... when nothing happened for this long ...
  leanK: 0.25,            // ... by this part of the way ...
  leanSquares: 22         // ... and only when the next one is this close (squares)
});

/** Style presets (world setting "style"). */
export const PRESETS = Object.freeze({
  calm: { switchK: 1.45, minShot: 3500, halfLife: 3200, zoomStep: 0.1, maxStatic: 16000 },
  standard: {},
  dramatic: { switchK: 1.2, minShot: 2000, halfLife: 2000, zoomStep: 0.2, impactZoom: 0.45, focusGrid: 7 },
  documentary: { switchK: 1.6, minShot: 4500, halfLife: 4000, maxStatic: 20000, focusGrid: 12, zoomStep: 0.1 }
});
export const optionsFor = (style, over = {}) => ({ ...DEFAULTS, ...(PRESETS[style] ?? {}), ...over });

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const isNum = (v) => typeof v === "number" && Number.isFinite(v);

/* ------------------------------------------------------------------ geometry */

/** Box around points/rects ({x,y} centres with optional w,h). */
export function boxOf(items) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of items) {
    if (!p || !isNum(p.x) || !isNum(p.y)) continue;
    const hw = (p.w ?? 0) / 2, hh = (p.h ?? 0) / 2;
    x0 = Math.min(x0, p.x - hw); y0 = Math.min(y0, p.y - hh); x1 = Math.max(x1, p.x + hw); y1 = Math.max(y1, p.y + hh);
  }
  return x0 === Infinity ? null : { x0, y0, x1, y1 };
}
export const centreOf = (b) => ({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 });
/** The view in scene px. view = { x, y (centre, scene px), scale, w, h (screen px) }. */
export const viewRect = (v) => { const w = v.w / v.scale, h = v.h / v.scale; return { x0: v.x - w / 2, y0: v.y - h / 2, x1: v.x + w / 2, y1: v.y + h / 2, w, h }; };
/** Distance of a point from the view centre in "screens" (the shorter view side in scene px). */
export const screensAway = (v, p) => Math.hypot(p.x - v.x, p.y - v.y) / (Math.min(v.w, v.h) / v.scale);
export function inDeadZone(v, p, dz) {
  const r = viewRect(v), mx = (r.w * (1 - dz)) / 2, my = (r.h * (1 - dz)) / 2;
  return p.x >= r.x0 + mx && p.x <= r.x1 - mx && p.y >= r.y0 + my && p.y <= r.y1 - my;
}

/** Framing of a box: { x, y, scale }. `type` "wide"/"establish"/"drift" ignore the zoom step, impact shots get a wider one. */
export function frame(box, view, o, type = "focus", impact = false) {
  const pad = o.padGrid * o.grid, minW = o.focusGrid * o.grid;
  const c = centreOf(box);
  const bw = Math.max(minW, box.x1 - box.x0 + 2 * pad), bh = Math.max(minW * (view.h / view.w), box.y1 - box.y0 + 2 * pad);
  let s = clamp(Math.min(view.w / bw, view.h / bh), o.minScale, o.maxScale);
  if (type === "speaker") s = view.scale;                                                                             // a calm re-centring, no zoom
  else if (type === "wide" || type === "establish" || type === "drift") s = Math.min(s, view.scale * (1 + o.zoomStep));   // never zoom in for a wide shot
  else { const k = impact ? o.impactZoom : o.zoomStep; s = clamp(s, view.scale * (1 - k), view.scale * (1 + k)); }
  return clampView({ x: c.x, y: c.y, scale: clamp(s, o.minScale, o.maxScale) }, view, o.bounds);
}
/** Keeps a target view inside `bounds` (the scene rect, scene px) where the view is smaller than it; centred where it is larger. */
export function clampView(t, view, bounds) {
  if (!bounds) return t;
  const w = view.w / t.scale, h = view.h / t.scale, bw = bounds.x1 - bounds.x0, bh = bounds.y1 - bounds.y0;
  const x = w >= bw ? (bounds.x0 + bounds.x1) / 2 : clamp(t.x, bounds.x0 + w / 2, bounds.x1 - w / 2);
  const y = h >= bh ? (bounds.y0 + bounds.y1) / 2 : clamp(t.y, bounds.y0 + h / 2, bounds.y1 - h / 2);
  return { ...t, x, y };
}
/** Pan time (ms) for a move from the view to a target, 0 = cut (research §4.4: 420 ms x (0.75 + 1.6 x screens)). */
export function panMs(view, t, o) {
  const scr = screensAway(view, t);
  if (scr > o.cutScreens) return 0;
  return Math.round(clamp(420 * (0.75 + 1.6 * scr), 350, 2600));
}

/* ------------------------------------------------------------------ the planner */

export class Planner {
  constructor(o = {}) {
    this.o = { ...DEFAULTS, ...o };
    this.subjects = new Map();       // key -> subject
    this.tokens = new Map();         // id -> { id, x, y, w, h, visible, party }
    this.combat = null;              // { turnToken, round } | null
    this.cur = null;                 // the shot on screen
    this.seq = 0;
    this.shown = new Map();          // key -> when its shot ended
    this.lastActivity = null;
    this.held = null;                // { until, why } external hold (a director take-over, a spectacle, a break)
    this.override = null;            // { key, until } GM pin (wide, follow)
    this.smooth = null;              // follow smoothing { x, y, at }
    this.driftDir = 1;
  }
  configure(o) { this.o = { ...this.o, ...o }; }

  /** The token model: list of { id, x, y (centre), w, h, visible, party, name }. Unknown ids drop out. */
  setTokens(list) {
    const seen = new Set();
    for (const t of list ?? []) {
      if (!t?.id || !isNum(t.x) || !isNum(t.y)) continue;
      seen.add(t.id);
      this.tokens.set(t.id, { id: t.id, x: t.x, y: t.y, w: t.w ?? this.o.grid, h: t.h ?? this.o.grid, visible: t.visible !== false, party: !!t.party, name: t.name ?? "" });
    }
    for (const id of [...this.tokens.keys()]) if (!seen.has(id)) this.tokens.delete(id);
  }
  /** The running combat: { turnToken, nextToken?, round } or null. A new turn token restarts the turn's clock (the lean to the next one). */
  setCombat(c, now = this.clock ?? 0) {
    if (!(c && (c.turnToken || c.round))) { this.combat = null; return; }
    const same = this.combat && this.combat.turnToken === (c.turnToken ?? null);
    this.combat = { turnToken: c.turnToken ?? null, nextToken: c.nextToken ?? null, round: c.round ?? 0, turnSince: same ? this.combat.turnSince : now };
  }
  /** Hold the camera (no planner moves) until `until` (ms) - Infinity until release(). */
  hold(until, why = "") { this.held = { until, why }; }
  release(now) { this.held = null; if (this.cur) this.cur.resumeAt = now; }
  isHeld(now) { return !!this.held && now < this.held.until; }

  /** GM pins: wide (party) or follow (token ids) for `ms`. */
  pinWide(now, ms = 15000) { this.override = { key: "party", until: now + ms, type: "wide" }; }
  pinFollow(ids, now, ms = 30000) {
    const tokens = (ids ?? []).filter((id) => this.tokens.has(id));
    if (!tokens.length) return false;
    const key = `pin:${tokens.slice().sort().join(",")}`;
    this.subjects.set(key, { key, kind: "move", weight: 1, tokens, t: now, n: 1, pinned: true });
    this.override = { key, until: now + ms, type: "follow" };
    return true;
  }
  /** GM "cut to the last event": pin the most recent event subject for `ms`. */
  pinLast(now, ms = 8000) {
    let s = [...this.subjects.values()].filter((x) => !x.pinned).sort((a, b) => b.t - a.t)[0];
    // on a quiet table the last event has already faded out of the subjects: bring it back for the length of the pin
    if (this.last && (!s || this.last.t > s.t)) {
      s = { ...this.last, key: "pin:last", t: now, pinned: true };
      if (!this.boxOf(s)) return false;
      this.subjects.set(s.key, s);
    }
    if (!s) return false;
    this.override = { key: s.key, until: now + ms, type: this.typeOf({ ...s, key: "" }) };
    return true;
  }
  unpin() { this.override = null; }
  /** A new scene: forget every subject (their tokens are gone) and the shot. */
  resetScene() { this.subjects.clear(); this.tokens.clear(); this.cur = null; this.shown.clear(); this.override = null; this.smooth = null; this.combat = null; this.held = null; this.last = null; }

  /**
   * A signal. sig = { kind, tokens?: [ids], x?, y?, box?, weight? 0..1, dist? (squares, moves), at? (ms: a cued moment), vis? 0..1, key?, caption? }.
   * Returns the subject it went into (or null: invisible, unknown place).
   */
  note(sig, now) {
    if (!sig || typeof sig.kind !== "string") return null;
    this.clock = now;
    const kind = KIND_W[sig.kind] !== undefined ? sig.kind : "custom";
    if (sig.vis === 0) return null;
    let tokens = Array.isArray(sig.tokens) ? sig.tokens.filter((id) => this.tokens.has(id)) : [];
    if (Array.isArray(sig.tokens) && sig.tokens.length && !tokens.length && !isNum(sig.x) && !sig.box) return null;   // only unknown tokens, no place
    if (tokens.length && !tokens.some((id) => this.tokens.get(id).visible)) return null;                              // nothing of it visible to the Kamera
    let weight = clamp(isNum(sig.weight) ? sig.weight : 1, 0, 1);
    if (kind === "move" && isNum(sig.dist)) weight = clamp(0.35 + sig.dist / 12, 0.35, 1) * (isNum(sig.weight) ? sig.weight : 1);
    const t = Math.max(now, isNum(sig.at) ? sig.at : now);
    const place = sig.box ?? (isNum(sig.x) && isNum(sig.y) ? { x0: sig.x, y0: sig.y, x1: sig.x, y1: sig.y } : null);
    if (!tokens.length && !place) return null;
    this.lastActivity = now;
    this.last = { kind, weight, tokens, place, t, n: 1 };            // (for the GM's Cut, after the subject itself has faded)

    // moves of different tokens close in time and place -> one group subject
    if (kind === "move" && tokens.length) {
      const c = this.centreOfTokens(tokens);
      for (const s of this.subjects.values()) {
        if (s.pinned || (s.kind !== "move" && s.kind !== "group") || now - s.t > this.o.groupMs) continue;
        const sc = this.centreOf(s); if (!sc) continue;
        if (Math.hypot(sc.x - c.x, sc.y - c.y) > this.o.mergeGrid * this.o.grid) continue;
        const all = [...new Set([...s.tokens, ...tokens])];
        if (all.length === s.tokens.length) { s.t = t; s.weight = Math.max(s.weight, weight); s.n++; return s; }   // the same token(s) again
        const key = `group:${all.slice().sort().join(",")}`;
        this.subjects.delete(s.key);
        const g = { key, kind: "group", weight: Math.min(1, Math.max(s.weight, weight) + 0.15 * (all.length - 1)), tokens: all, t, n: s.n + 1 };   // (more walkers, more interest)
        this.subjects.set(key, g);
        if (this.cur?.key === s.key) this.cur.key = key;           // the shot follows its subject into the group
        this.noteNear(tokens, now);
        return g;
      }
    }
    const key = sig.key ?? (tokens.length ? `${kind === "group" ? "move" : kind}:${tokens.slice().sort().join(",")}`
      : `${kind}:${Math.round(place.x0 / (this.o.grid * 4))}:${Math.round(place.y0 / (this.o.grid * 4))}`);
    let s = this.subjects.get(key);
    if (s) { s.weight = Math.max(weight, s.weight * 0.5 ** (Math.max(0, now - s.t) / this.o.halfLife)); s.t = t; s.n++; if (place) s.place = place; s.caption = sig.caption ?? s.caption; }
    else {
      s = { key, kind, weight, tokens, place, t, n: 1, caption: sig.caption ?? "" };
      this.subjects.set(key, s);
      if (this.subjects.size > this.o.maxSubjects) this.prune(now, true);
    }
    if (kind === "move") {
      // the walk's start stays in the frame for a moment (the camera shows where from and where to, not only the walker)
      if (sig.from && isNum(sig.from.x) && isNum(sig.from.y)) s.from = { x: sig.from.x, y: sig.from.y, until: now + this.o.fromMs };
      this.noteNear(tokens, now);
    }
    return s;
  }

  /** A moved token next to another visible token (not in the move) -> a "near" subject (tokens meeting / interacting). */
  noteNear(ids, now) {
    for (const id of ids) {
      const a = this.tokens.get(id); if (!a?.visible) continue;
      for (const b of this.tokens.values()) {
        if (b.id === id || ids.includes(b.id) || !b.visible || (a.party && b.party)) continue;     // (party members side by side is not a meeting)
        if (Math.hypot(a.x - b.x, a.y - b.y) > this.o.nearGrid * this.o.grid) continue;
        const pair = [id, b.id].sort(), key = `near:${pair.join(",")}`;
        const s = this.subjects.get(key);
        if (s) { s.t = now; s.n++; } else this.subjects.set(key, { key, kind: "near", weight: 0.8, tokens: pair, t: now, n: 1 });
      }
    }
  }

  centreOfTokens(ids) { const b = boxOf(ids.map((id) => this.tokens.get(id)).filter(Boolean)); return b ? centreOf(b) : null; }
  /**
   * A subject's box now (tokens move: their current positions; a fixed place otherwise). Only VISIBLE tokens are framed. `live(id)`
   * (optional) -> {x, y} gives a token's position now instead of the model's (refreshed once per tick).
   */
  boxOf(s, live = null) {
    const toks = (s.tokens ?? []).map((id) => { const t = this.tokens.get(id); if (!t?.visible) return null; const p = live?.(id); return p ? { ...t, x: p.x, y: p.y } : t; }).filter(Boolean);
    const items = toks.slice();
    if (s.place) items.push({ x: s.place.x0, y: s.place.y0 }, { x: s.place.x1, y: s.place.y1 });
    if (s.from && toks.length && (this.clock ?? 0) < s.from.until) items.push({ x: s.from.x, y: s.from.y });
    return boxOf(items);
  }
  centreOf(s) { const b = this.boxOf(s); return b ? centreOf(b) : null; }

  /** The baselines (never decay): the active combatant in a fight; the party (or the idle drift) outside one. */
  baselines(now) {
    const out = [];
    const ct = this.combat?.turnToken ? this.tokens.get(this.combat.turnToken) : null;
    if (ct?.visible) {
      const b = { key: `turn:${ct.id}`, kind: "turnBase", baseline: true, base: this.o.baseCombat, tokens: [ct.id], t: now, n: 1, weight: 1 };
      // late in a quiet turn the frame leans a little toward the next combatant (pre-frame); the active one stays in the frame
      const nx = this.combat.nextToken ? this.tokens.get(this.combat.nextToken) : null;
      if (nx?.visible && nx.id !== ct.id && now - (this.combat.turnSince ?? now) > this.o.leanAfter && now - (this.lastActivity ?? now) > this.o.leanQuiet
        && Math.hypot(nx.x - ct.x, nx.y - ct.y) <= this.o.leanSquares * this.o.grid) {
        const px = ct.x + (nx.x - ct.x) * this.o.leanK, py = ct.y + (nx.y - ct.y) * this.o.leanK;
        b.place = { x0: px, y0: py, x1: px, y1: py }; b.lean = nx.id;
      }
      out.push(b);
    }
    let party = [...this.tokens.values()].filter((t) => t.party && t.visible).map((t) => t.id);
    if (!party.length) party = [...this.tokens.values()].filter((t) => t.visible).map((t) => t.id);
    const quiet = this.override?.key !== "party" && now - (this.lastActivity ?? now) > this.o.silence;   // (a GM "wide" pin is the party, also on a quiet table)
    if (party.length) out.push({ key: quiet ? "idle" : "party", kind: quiet ? "idle" : "party", baseline: true, base: quiet ? this.o.baseIdle : this.o.baseParty, tokens: party, t: now, n: 1, weight: 1 });
    return out;
  }

  /** Raw interest of a subject (no jump penalty). */
  raw(s, now) {
    if (s.baseline) return s.base;
    const age = Math.max(0, now - s.t - this.o.grace);
    const dec = 0.5 ** (age / this.o.halfLife);
    let vis = 1;
    if (s.tokens?.length) { const v = s.tokens.filter((id) => this.tokens.get(id)?.visible).length; vis = v / s.tokens.length; if (!v && !s.place) return 0; }
    const ended = this.shown.get(s.key);
    const nov = this.cur?.key !== s.key && ended !== undefined && now - ended < this.o.cooldown ? this.o.noveltyK : 1;
    const rep = 1 + Math.min(0.3, 0.1 * (s.n - 1));
    const ctx = s.kind === "speak" && this.combat ? this.o.speakCombatK : 1;
    return (KIND_W[s.kind] ?? 0.5) * s.weight * dec * vis * nov * rep * ctx;
  }
  score(s, now, view) {
    let v = this.raw(s, now);
    if (this.override && this.override.key === s.key && now < this.override.until) v += 10;
    // the jump penalty scales the score (an absolute one would freeze two decaying subjects in their order for good)
    if (this.cur && this.cur.key !== s.key && view) { const c = this.centreOf(s); if (c) v *= 1 - Math.min(this.o.jumpMax, this.o.jumpK * screensAway(view, c)); }
    return v;
  }

  prune(now, hard = false) {
    for (const [k, s] of this.subjects) {
      if (s.pinned && this.override?.key === k && now < this.override.until) continue;
      if (this.cur?.key === k && !hard) continue;
      if (now - s.t > 3 * this.o.halfLife && this.raw(s, now) < this.o.floor) this.subjects.delete(k);
    }
    if (hard && this.subjects.size > this.o.maxSubjects) {
      const old = [...this.subjects.values()].sort((a, b) => a.t - b.t);
      for (const s of old.slice(0, this.subjects.size - this.o.maxSubjects)) this.subjects.delete(s.key);
    }
    if (this.override && now >= this.override.until) { if (this.override.key.startsWith("pin:")) this.subjects.delete(this.override.key); this.override = null; }
  }

  /** All candidates with scores (sorted best first). */
  ranked(now, view) {
    this.prune(now);
    const list = [...this.subjects.values(), ...this.baselines(now)];
    return list.map((s) => ({ s, score: this.score(s, now, view), raw: this.raw(s, now) })).filter((c) => c.raw >= this.o.floor || c.s.baseline || this.cur?.key === c.s.key)
      .sort((a, b) => b.score - a.score);
  }

  typeOf(s) {
    if (this.override?.key === s.key) return this.override.type;
    if (s.kind === "idle") return "drift";
    if (s.kind === "party") return "wide";
    if (s.kind === "scene") return "establish";
    if (s.kind === "speak") return "speaker";
    if (PAIR.has(s.kind) && (s.tokens?.length ?? 0) >= 2) return "pair";
    if (IMPACT.has(s.kind)) return "impact";
    if (FOLLOW.has(s.kind) || s.kind === "turnBase") return "follow";
    return "focus";
  }

  /**
   * One planning step. view = { x, y, scale, w, h } (the camera now). Returns
   * { shot, move: { x, y, scale, ms, cut } | null, changed, chapter: bool, why }.
   */
  tick(now, view) {
    this.clock = now;
    this.lastActivity ??= now;              // (silence counts from the planner's start)
    if (this.isHeld(now)) return { shot: this.cur, move: null, changed: false, held: true, why: this.held.why };
    if (this.held && now >= this.held.until) this.release(now);
    const list = this.ranked(now, view);
    if (!list.length) return { shot: this.cur, move: null, changed: false, why: "nothing" };
    const best = list[0];
    const curC = this.cur ? list.find((c) => c.s.key === this.cur.key) : null;
    if (!this.cur || !curC) return this.take(best, now, view, this.cur ? "lost" : "first");
    if (best.s.key !== this.cur.key) {
      const age = now - this.cur.since;
      const urgent = !best.s.baseline && (KIND_W[best.s.kind] ?? 0) * best.s.weight >= this.o.urgent && best.s.t >= this.cur.since;
      const pinned = this.override && this.override.key === best.s.key && now < this.override.until;
      let curScore = curC.score;
      if (!curC.s.baseline && now - Math.max(this.cur.since, curC.s.t) > this.o.maxStatic) curScore *= 0.5;      // a stale shot lets others win
      if ((age >= this.o.minShot || urgent || pinned) && best.score > curScore * this.o.switchK + this.o.switchEps) return this.take(best, now, view, urgent ? "urgent" : pinned ? "pin" : "better");
    }
    return this.keep(curC, now, view);
  }

  take(c, now, view, why) {
    const s = c.s, type = this.typeOf(s), box = this.boxOf(s);
    if (this.cur) this.shown.set(this.cur.key, now);
    const strength = s.baseline ? 0 : (KIND_W[s.kind] ?? 0) * s.weight;
    this.cur = { id: ++this.seq, key: s.key, kind: s.kind, type, since: now, lastAct: s.t, score: c.score, tokens: (s.tokens ?? []).slice(), caption: s.caption ?? "", strength, staticSince: now };
    this.smooth = null;
    if (!box) return { shot: this.cur, move: null, changed: true, chapter: false, why };
    const tgt = frame(box, view, this.o, type, IMPACT.has(s.kind));
    let move = null;
    const scaleOk = Math.abs(tgt.scale / view.scale - 1) < 0.05;
    if (!(type !== "establish" && inDeadZone(view, tgt, this.o.deadZone) && scaleOk)) {
      let ms = panMs(view, tgt, this.o);
      if (ms && IMPACT.has(s.kind)) ms = Math.min(ms, 900);
      if (ms && type === "speaker") ms = Math.max(this.o.speakerMinMs, Math.round(ms * this.o.speakerPan));
      move = { ...tgt, ms, cut: ms === 0 };
    }
    return { shot: this.cur, move, changed: true, chapter: strength >= this.o.chapterAt, why };
  }

  keep(c, now, view) {
    const s = c.s, box = this.boxOf(s);
    if (!box) return { shot: this.cur, move: null, changed: false, why: "nobox" };
    if (s.t > this.cur.lastAct) { this.cur.lastAct = s.t; this.cur.staticSince = now; }
    const type = this.cur.type;
    // a kill: once the impact framing has landed, one slow push-in (+killPush), then it holds
    if (this.cur.kind === "kill" && type === "impact" && !this.cur.pushed && now - this.cur.since >= this.o.killPushAfter) {
      this.cur.pushed = true; this.cur.staticSince = now;
      const t = clampView({ x: view.x, y: view.y, scale: Math.min(this.o.maxScale, view.scale * (1 + this.o.killPush)) }, view, this.o.bounds);
      return { shot: this.cur, move: { ...t, ms: this.o.killPushMs, cut: false, push: true }, changed: false, why: "push" };
    }
    if (this.cur.pushed) return { shot: this.cur, move: null, changed: false, why: "hold" };
    let tgt = frame(box, view, this.o, type, false);
    // a followed / pair / wide subject that moved: smooth its centre, re-frame once it leaves the dead zone
    if (type === "follow" || type === "pair" || type === "wide" || type === "focus" || type === "impact" || type === "speaker") {
      if (this.smooth) {
        const a = 1 - Math.exp(-Math.max(0, now - this.smooth.at) / this.o.followTau);
        this.smooth = { x: this.smooth.x + (tgt.x - this.smooth.x) * a, y: this.smooth.y + (tgt.y - this.smooth.y) * a, at: now };
      } else this.smooth = { x: tgt.x, y: tgt.y, at: now };
      tgt = clampView({ ...tgt, x: this.smooth.x, y: this.smooth.y }, view, this.o.bounds);
      const bx = viewRect(view), fits = box.x0 >= bx.x0 && box.x1 <= bx.x1 && box.y0 >= bx.y0 && box.y1 <= bx.y1;
      if (inDeadZone(view, tgt, this.o.deadZone) && fits) {
        if (now - this.cur.staticSince > this.o.maxStatic) return this.drift(now, view, box);
        return { shot: this.cur, move: null, changed: false, why: "deadzone" };
      }
      const ms = panMs(view, tgt, this.o);
      return { shot: this.cur, move: { ...tgt, ms: ms ? Math.max(ms, type === "speaker" ? this.o.speakerMinMs : 600) : 0, cut: ms === 0 }, changed: false, why: "follow" };
    }
    if (type === "drift" || now - this.cur.staticSince > this.o.maxStatic) return this.drift(now, view, box);
    return { shot: this.cur, move: null, changed: false, why: "hold" };
  }

  /**
   * Where the camera belongs now, for moinen-maps `api.director.baseView(fn)`: the director's take-over goes back HERE instead of a
   * player's "home". The current shot's framing, or null (the director then keeps its own default).
   */
  baseTarget(view) {
    if (!this.cur || !view) return null;
    const s = this.subjects.get(this.cur.key) ?? this.baselines(this.clock ?? 0).find((b) => b.key === this.cur.key);
    const box = s ? this.boxOf(s) : null;
    if (!box) return null;
    const t = frame(box, view, this.o, this.cur.type === "impact" ? "focus" : this.cur.type, false);
    return { x: Math.round(t.x), y: Math.round(t.y), scale: +t.scale.toFixed(4) };
  }

  /**
   * The subject of the shot now, for a focus that follows the action (moinens-map-parallax `api.subject`: the Kamera's virtual cursor
   * and tilt-shift): { key, x, y (the centre of what is framed), w, h (its size), tokens (the visible ones) } in scene px, or null.
   * `live(id)` as in boxOf. Held (a take-over owns the screen): null.
   */
  focusSubject(live = null) {
    if (!this.cur || this.isHeld(this.clock ?? 0)) return null;
    const s = this.subjects.get(this.cur.key) ?? this.baselines(this.clock ?? 0).find((b) => b.key === this.cur.key);
    const box = s ? this.boxOf(s, live) : null;
    if (!box) return null;
    const c = centreOf(box);
    return { key: this.cur.key, x: c.x, y: c.y, w: box.x1 - box.x0, h: box.y1 - box.y0, tokens: (s.tokens ?? []).filter((id) => this.tokens.get(id)?.visible) };
  }

  /** A slow drift (the idle shot, or a shot static for too long): a few % of the view across the subject, back and forth. */
  drift(now, view, box) {
    if (this.cur.driftUntil && now < this.cur.driftUntil) return { shot: this.cur, move: null, changed: false, why: "drifting" };
    const c = centreOf(box), r = viewRect(view);
    this.driftDir = -this.driftDir;
    this.cur.driftUntil = now + this.o.driftMs; this.cur.staticSince = now;
    const t = clampView({ x: c.x + this.driftDir * r.w * this.o.driftFrac, y: c.y, scale: view.scale }, view, this.o.bounds);
    return { shot: this.cur, move: { ...t, ms: this.o.driftMs, cut: false, drift: true }, changed: false, why: "drift" };
  }
}
