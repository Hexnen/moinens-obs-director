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
      return { sig: S(kill ? "kill" : miss ? "miss" : "hit", 1), chapter: null };
    }
    case "damage": return { sig: S(ev.dead || ev.killed || ev.broken ? "kill" : "damage", 1), chapter: null };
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
