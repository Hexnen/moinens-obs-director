/**
 * Pure mapping of other modules' events to planner signals (testable in Node). The Foundry side resolves ids to token ids.
 */

/** Ids named by an invincible-plus-ultra public tactics event (combatant ids; the stream already left out concealed ones). */
export function tacticsIds(ev) {
  const out = [];
  const add = (v) => { if (typeof v === "string" && v) out.push(v); else if (v && typeof v === "object" && typeof v.id === "string") out.push(v.id); };
  for (const k of ["who", "combatant", "actor", "attacker", "by", "member", "source", "target", "defender"]) add(ev?.[k]);
  for (const k of ["targets", "members"]) if (Array.isArray(ev?.[k])) ev[k].forEach(add);
  if (Array.isArray(ev?.decl?.targets)) ev.decl.targets.forEach(add);
  return [...new Set(out)];
}

/**
 * invincible-plus-ultra `.tactics` event -> { sig, chapter } (either may be null). resolve(id) -> token id | null.
 * Types (spec 16): roll, rollAttack, damage, move, roundStart, turnPassed, actionDeclared, outcome, blast, hazard, challenge, chase,
 * zoneChange, combatStart ... Unknown types give a low-weight custom signal when they name somebody.
 */
export function mapTactics(ev, resolve = (id) => id) {
  if (!ev || typeof ev.type !== "string") return { sig: null, chapter: null };
  const tokens = tacticsIds(ev).map(resolve).filter(Boolean);
  const S = (kind, weight = 1) => (tokens.length ? { kind, tokens, weight, key: `tac:${kind}:${tokens.slice().sort().join(",")}` } : null);
  switch (ev.type) {
    case "combatStart": return { sig: S("combat", 1), chapter: "combatStart" };
    case "roundStart": return { sig: null, chapter: "round" };
    case "turnPassed": return { sig: S("turn", 0.8), chapter: null };
    case "actionDeclared": return { sig: S(/attack|power|strike|blast/i.test(ev.decl?.action ?? "") || (ev.targets?.length ?? 0) > 0 ? "attack" : "custom", 0.9), chapter: null };
    case "rollAttack": return { sig: S("attack", 1), chapter: null };
    case "roll": return { sig: S("roll", 0.8), chapter: null };
    case "outcome": {
      const kill = !!(ev.kill || ev.killed || ev.dead || ev.broken || ev.out);
      const miss = ev.hit === false || ev.miss === true || ev.result === "miss";
      return { sig: S(kill ? "kill" : miss ? "miss" : "hit", 1), chapter: null, big: kill };
    }
    case "damage": return { sig: S(ev.dead || ev.killed || ev.broken ? "kill" : "damage", 1), chapter: null };
    // "broken" = the target reached 0 Health (taken out); the GM setting Health to 0 says the same; a critical injury is a big hit
    case "broken": return { sig: S("kill", 1), chapter: null, big: true };
    case "healthSet": return ev.out === "broken" ? { sig: S("kill", 1), chapter: null, big: true } : { sig: null, chapter: null };
    case "crit": return { sig: S("hit", 1), chapter: null, big: true };
    case "move": return { sig: S("move", 0.9), chapter: null };
    case "blast": case "hazard": case "area": case "fireSpread": return { sig: S("destruction", 0.8), chapter: null };
    case "challenge": case "chase": return { sig: S("custom", 0.7), chapter: null };
    default: return { sig: S("custom", 0.4), chapter: null };
  }
}

/** A chat message (as the Kamera receives it) -> signal kind and weight. `rolls` count, `ic`: an in-character line with a token speaker. */
export function chatKind({ rolls = 0, ic = false, skill = false } = {}) {
  if (rolls > 0) return { kind: skill ? "skill" : "roll", weight: 0.9 };
  if (ic) return { kind: "speak", weight: 0.9 };
  return { kind: "chat", weight: 0.7 };
}

/**
 * Moinen's SoundPad (moinens-soundpad; before its 1.0.0 tabletop-audio-soundpads): a soundscape that starts playing. `sounds` = the `changes.sounds` of an updatePlaylist (each { _id, playing? }),
 * `get(id)` -> the PlaylistSound ({ name, flags }) or null. Returns the names of soundscapes switched ON in this change (Stop All, a
 * stop, a volume / position save never count: only `playing: true` of a sound flagged type "soundscape").
 */
export const PADS = "moinens-soundpad";
/** SoundPad's id before its 1.0.0 rename: the sounds and the live-mix playlist it made keep their flags under it. */
export const PADS_OLD = "tabletop-audio-soundpads";
/** One SoundPad flag of a document: the new flag scope first, the old one as fallback (SoundPad reads its flags the same way). */
export function padsFlag(doc, key) {
  const v = doc?.flags?.[PADS]?.[key];
  return v !== undefined ? v : doc?.flags?.[PADS_OLD]?.[key];
}
export function soundscapeStarts(sounds, get) {
  const out = [];
  for (const ch of Array.isArray(sounds) ? sounds : []) {
    if (ch?.playing !== true || typeof ch._id !== "string") continue;
    const snd = get(ch._id);
    if (padsFlag(snd, "type") === "soundscape") out.push(String(snd.name ?? "").trim() || "?");
  }
  return out;
}

/** talking-heads `.voice` payload (an array of stage entry ids, or older shapes) -> stage entries, via `entries` (id -> entry). */
export function voiceEntries(v, entries = {}) {
  const list = Array.isArray(v) ? v : Array.isArray(v?.speakers) ? v.speakers : [];
  return list.map((x) => (typeof x === "string" ? entries?.[x] ?? null : x && typeof x === "object" ? x : null)).filter(Boolean);
}

/** pixel-vfx "an effect plays" (moinenPixelVfx.play) -> a planner signal or null. Ongoing replays (canvasReady / late join) are no event. */
export function mapPixelVfx(info) {
  if (!info || info.resume) return null;
  const tokens = [info.from, info.to].filter((x, i, a) => typeof x === "string" && x && a.indexOf(x) === i);
  const p = info.toPoint ?? info.fromPoint ?? null;
  if (!tokens.length && !p) return null;
  const lvl = String(info.level ?? "").toLowerCase();
  const big = /3|master|ultimate|apex|max/.test(lvl);
  const weight = info.ongoing ? 0.5 : Math.min(1, (big ? 0.95 : 0.8) + (Number(info.ms) > 3000 ? 0.05 : 0));
  return { kind: "vfx", tokens: tokens.length ? tokens : undefined, x: p?.x, y: p?.y, weight, key: `vfx:${info.key ?? `${tokens.join(",")}:${info.preset}`}`,
    caption: info.power ?? "" };
}

/** "Scene.S.Token.T" -> { scene, token }; "Actor.A" -> { actor }. */
export function parseUuid(uuid) {
  const out = { scene: "", token: "", actor: "" };
  const p = String(uuid ?? "").split(".");
  for (let i = 0; i + 1 < p.length; i += 2) {
    if (p[i] === "Scene") out.scene = p[i + 1];
    else if (p[i] === "Token") out.token = p[i + 1];
    else if (p[i] === "Actor") out.actor = p[i + 1];
  }
  return out;
}
