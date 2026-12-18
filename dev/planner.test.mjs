// node dev/planner.test.mjs - the broadcast planner (pure): non-combat and combat scoring, hysteresis, minimum shot length, dead zone,
// cuts, zoom limits, idle drift, GM pins; plus the tactics mapping and the event log.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Planner, optionsFor, frame, panMs, DEFAULTS, viewRect } from "../scripts/planner-core.mjs";
import { mapTactics, chatKind, parseUuid, tacticsIds } from "../scripts/signals-core.mjs";
import { EventLog } from "../scripts/eventlog.mjs";

const G = 100;
const V = (x = 1500, y = 1000, scale = 0.8) => ({ x, y, scale, w: 1600, h: 900 });
/** A table: a party of three near (1000..2000, 1000), an NPC a bit off, a hidden NPC, a far NPC. */
function table(o = {}) {
  const p = new Planner(optionsFor("standard", { grid: G, ...o }));
  p.setTokens([
    { id: "a", x: 1000, y: 1000, party: true }, { id: "b", x: 1500, y: 1000, party: true }, { id: "c", x: 2000, y: 1100, party: true },
    { id: "n1", x: 2600, y: 1400 }, { id: "hid", x: 1800, y: 900, visible: false }, { id: "far", x: 9000, y: 6000 }
  ]);
  return p;
}
/** Run ticks every 200 ms from t0 to t1, applying moves to the view (instant). Returns the shot changes. */
function run(p, view, t0, t1, at = {}) {
  const changes = [];
  for (let t = t0; t <= t1; t += 200) {
    for (const [k, fn] of Object.entries(at)) if (Number(k) === t) fn(t);
    const r = p.tick(t, view);
    if (r.changed) changes.push({ t, type: r.shot.type, kind: r.shot.kind, key: r.shot.key, move: r.move, chapter: r.chapter, why: r.why });
    if (r.move) Object.assign(view, { x: r.move.x, y: r.move.y, scale: r.move.scale });
  }
  return changes;
}
const moveTok = (p, id, x, y) => { const t = p.tokens.get(id); p.setTokens([...p.tokens.values()].map((q) => (q.id === id ? { ...q, x, y } : q))); return Math.hypot(x - t.x, y - t.y) / G; };

/* ------------------------------------------------------------------ outside combat */

test("no activity: the first shot is the party (wide), all party tokens framed", () => {
  const p = table(), v = V(500, 500, 1);
  const ch = run(p, v, 0, 1000);
  assert.equal(ch[0].type, "wide"); assert.equal(ch[0].kind, "party");
  const r = viewRect(v);
  for (const id of ["a", "b", "c"]) { const t = p.tokens.get(id); assert.ok(t.x > r.x0 && t.x < r.x1 && t.y > r.y0 && t.y < r.y1, `${id} in view`); }
});

test("a token walking far is followed (after the minimum shot length), the camera moves with it", () => {
  const p = table(), v = V();
  run(p, v, 0, 600);
  const ch = run(p, v, 800, 6000, { 1000: (t) => { const d = moveTok(p, "b", 2400, 1800); p.note({ kind: "move", tokens: ["b"], dist: d }, t); } });
  const f = ch.find((c) => c.kind === "move");
  assert.ok(f, "a move shot"); assert.equal(f.type, "follow");
  assert.ok(f.t >= DEFAULTS.minShot, `held the first shot >= minShot (switched at ${f.t})`);
  // it keeps following: the token walks on, the view follows once it leaves the dead zone
  const before = { ...v };
  run(p, v, 6200, 9000, { 6200: (t) => { const d = moveTok(p, "b", 4200, 2600); p.note({ kind: "move", tokens: ["b"], dist: d }, t); } });
  assert.ok(Math.hypot(v.x - before.x, v.y - before.y) > 500, "the camera followed the walking token");
});

test("hysteresis: a weak event does not take a shot away; a tiny step does not move the camera (dead zone)", () => {
  const p = table(), v = V();
  run(p, v, 0, 600);
  run(p, v, 800, 4000, { 800: (t) => p.note({ kind: "speak", tokens: ["a"], weight: 0.9 }, t) });
  assert.equal(p.cur.kind, "speak");
  const view0 = { ...v };
  const ch = run(p, v, 4200, 7000, { 4400: (t) => p.note({ kind: "note", x: 1600, y: 1000, weight: 0.3 }, t), 4600: (t) => { const d = moveTok(p, "a", 1040, 1010); p.note({ kind: "move", tokens: ["a"], dist: d }, t); } });
  assert.equal(ch.length, 0, `no new shot: ${JSON.stringify(ch)}`);
  assert.ok(Math.hypot(v.x - view0.x, v.y - view0.y) < 60, "camera stayed put inside the dead zone");
});

test("minimum shot length: a strong event 1 s into a shot waits; an urgent one (kill) cuts in at once", () => {
  const p = table(), v = V();
  run(p, v, 0, 600);
  run(p, v, 800, 1000, { 800: (t) => p.note({ kind: "roll", tokens: ["a"], weight: 1 }, t) });
  const s0 = p.cur.since;
  const ch = run(p, v, 1200, 2400, { 1400: (t) => p.note({ kind: "speak", tokens: ["c"], weight: 1 }, t) });
  assert.equal(ch.length, 0, "speak waited for the minimum shot length");
  const ch2 = run(p, v, 2600, 4000);
  assert.ok(ch2.some((c) => c.kind === "speak" && c.t - s0 >= DEFAULTS.minShot), "then it took the shot");
  const ch3 = run(p, v, 4200, 4600, { 4400: (t) => p.note({ kind: "kill", tokens: ["n1", "b"], weight: 1 }, t) });
  assert.equal(ch3.length, 1); assert.equal(ch3[0].kind, "kill"); assert.equal(ch3[0].why, "urgent"); assert.equal(ch3[0].chapter, true);
  assert.equal(ch3[0].type, "pair");
});

test("a group moving together becomes ONE subject framed whole", () => {
  const p = table(), v = V(1500, 1000, 0.9);
  run(p, v, 0, 600);
  run(p, v, 800, 5000, {
    800: (t) => { const d = moveTok(p, "a", 1300, 1700); p.note({ kind: "move", tokens: ["a"], dist: d }, t); },
    1200: (t) => { const d = moveTok(p, "b", 1600, 1800); p.note({ kind: "move", tokens: ["b"], dist: d }, t); },
    1600: (t) => { const d = moveTok(p, "c", 1900, 1750); p.note({ kind: "move", tokens: ["c"], dist: d }, t); }
  });
  const groups = [...p.subjects.values()].filter((s) => s.kind === "group");
  assert.equal(groups.length, 1); assert.deepEqual(groups[0].tokens.slice().sort(), ["a", "b", "c"]);
  assert.equal(p.cur.kind, "group");
  const r = viewRect(v);
  for (const id of ["a", "b", "c"]) { const t = p.tokens.get(id); assert.ok(t.x > r.x0 && t.x < r.x1 && t.y > r.y0 && t.y < r.y1, `${id} framed`); }
});

test("tokens meeting: a token walks up to another -> a 'near' subject with both", () => {
  const p = table(), v = V();
  const d = moveTok(p, "c", 2500, 1350);
  p.note({ kind: "move", tokens: ["c"], dist: d }, 1000);
  const near = [...p.subjects.values()].find((s) => s.kind === "near");
  assert.ok(near); assert.deepEqual(near.tokens, ["c", "n1"]);
  // two party members ending up side by side is not a meeting
  const q = table(); const d2 = moveTok(q, "a", 1400, 1000); q.note({ kind: "move", tokens: ["a"], dist: d2 }, 1000);
  assert.equal([...q.subjects.values()].filter((s) => s.kind === "near").length, 0);
});

test("speaker, roll, ping, door: each can lead the camera outside combat (non-combat scoring order)", () => {
  const p = table();
  const now = 1000, v = V();
  const raw = (sig) => { const q = table(); const s = q.note(sig, now); return q.raw(s, now); };
  const r = {
    speak: raw({ kind: "speak", tokens: ["a"], weight: 0.9 }), roll: raw({ kind: "roll", tokens: ["a"], weight: 0.9 }),
    ping: raw({ kind: "ping", x: 1200, y: 1200, weight: 0.85 }), door: raw({ kind: "door", x: 1200, y: 1200, weight: 0.9 }),
    chat: raw({ kind: "chat", tokens: ["a"], weight: 0.7 }), move: raw({ kind: "move", tokens: ["a"], dist: 3 }), bigMove: raw({ kind: "move", tokens: ["a"], dist: 12 }),
    note: raw({ kind: "note", x: 1200, y: 1200 })
  };
  const base = p.o.baseParty * p.o.switchK + p.o.switchEps;
  for (const k of ["speak", "roll", "ping", "door", "chat", "bigMove", "note"]) assert.ok(r[k] > base, `${k} (${r[k].toFixed(3)}) beats the party baseline (${base.toFixed(3)})`);
  assert.ok(r.ping > r.chat && r.speak > r.chat && r.roll > r.chat && r.bigMove > r.move, JSON.stringify(r));
  // a ping on screen: the camera goes to the place
  run(p, v, 0, 600);
  run(p, v, 800, 4000, { 800: (t) => p.note({ kind: "ping", x: 3000, y: 2000, weight: 1 }, t) });
  assert.equal(p.cur.kind, "ping"); assert.ok(Math.hypot(v.x - 3000, v.y - 2000) < 50);
});

test("invisible to the Kamera: a hidden token's event is ignored; the planner never frames it", () => {
  const p = table();
  assert.equal(p.note({ kind: "kill", tokens: ["hid"] }, 1000), null);
  const s = p.note({ kind: "attack", tokens: ["a", "hid"] }, 1000);
  const b = p.boxOf(s); assert.ok(b.x1 <= 1000 + 50, "the box holds only the visible token");
});

test("decay and novelty: an old event falls back to the party; a just-shown subject scores lower", () => {
  const p = table(), v = V();
  run(p, v, 0, 600);
  run(p, v, 800, 3800, { 800: (t) => p.note({ kind: "roll", tokens: ["c"] }, t) });
  assert.equal(p.cur.kind, "roll");
  run(p, v, 4000, 14000);
  assert.equal(p.cur.kind, "party", "back to the party when the roll faded");
  const s = p.note({ kind: "roll", tokens: ["c"] }, 14200);
  const q = table(); const s2 = q.note({ kind: "roll", tokens: ["c"] }, 14200);
  assert.ok(p.raw(s, 14200) < q.raw(s2, 14200), "novelty: shown 2 s ago -> lower");
});

test("silence: after 20 s with nothing the shot becomes a slow drift over the party", () => {
  const p = table(), v = V();
  run(p, v, 0, 600, { 0: (t) => p.note({ kind: "speak", tokens: ["a"] }, t) });
  const ch = run(p, v, 800, 32000);
  const idle = ch.find((c) => c.kind === "idle");
  assert.ok(idle, "an idle shot"); assert.equal(idle.type, "drift"); assert.ok(idle.t > 20000);
  const p2 = table(); const v2 = V(); run(p2, v2, 0, 40000);
  let drifts = 0; for (let t = 40200; t < 70000; t += 200) { const r = p2.tick(t, v2); if (r.move?.drift) { drifts++; assert.equal(r.move.ms, DEFAULTS.driftMs); Object.assign(v2, r.move); } }
  assert.ok(drifts >= 2, `drifts: ${drifts}`);
});

test("far subject -> a cut, not a pan across the map; zoom changes limited to the zoom step", () => {
  const p = table(), v = V(1500, 1000, 1);
  run(p, v, 0, 600);
  const ch = run(p, v, 800, 4000, { 800: (t) => p.note({ kind: "ping", x: 8800, y: 5800, weight: 1 }, t) });
  const d = ch.find((c) => c.kind === "ping");
  assert.ok(d.move.cut); assert.equal(d.move.ms, 0);
  const f = frame({ x0: 1000, y0: 1000, x1: 1100, y1: 1100 }, { x: 0, y: 0, scale: 0.5, w: 1600, h: 900 }, DEFAULTS, "focus");
  assert.ok(f.scale <= 0.5 * 1.15 + 1e-9, `zoom step (${f.scale})`);
  assert.ok(panMs({ x: 0, y: 0, scale: 1, w: 1600, h: 900 }, { x: 600, y: 0 }, DEFAULTS) > 0);
});

test("GM pins: wide and follow override the planner, then expire", () => {
  const p = table(), v = V();
  run(p, v, 0, 600);
  run(p, v, 800, 1600, { 800: (t) => p.note({ kind: "roll", tokens: ["a"] }, t) });
  p.pinFollow(["n1"], 1800, 5000);
  run(p, v, 1800, 3000);
  assert.equal(p.cur.key, "pin:n1"); assert.equal(p.cur.type, "follow");
  run(p, v, 3200, 9000);
  assert.notEqual(p.cur.key, "pin:n1", "the pin expired");
  p.pinWide(9200, 4000); run(p, v, 9200, 9600);
  assert.equal(p.cur.key, "party"); assert.equal(p.cur.type, "wide");
});

test("an external hold (director take-over, spectacle, break) freezes planner moves; release resumes", () => {
  const p = table(), v = V();
  run(p, v, 0, 600);
  p.hold(Infinity, "director");
  const ch = run(p, v, 800, 3000, { 800: (t) => p.note({ kind: "kill", tokens: ["a", "b"] }, t) });
  assert.equal(ch.length, 0);
  p.release(3200);
  const ch2 = run(p, v, 3200, 3600);
  assert.equal(ch2[0]?.kind, "kill", "the event that happened during the hold is shown after");
});

/* ------------------------------------------------------------------ combat */

test("combat: the active combatant is the baseline; an attack frames attacker + target; the turn moves the camera", () => {
  const p = table(), v = V(1000, 1000, 0.8);
  p.setCombat({ turnToken: "a", round: 1 });
  run(p, v, 0, 600);
  assert.equal(p.cur.key, "turn:a");
  run(p, v, 800, 4000, { 800: (t) => p.note({ kind: "attack", tokens: ["a", "n1"], weight: 1 }, t) });
  assert.equal(p.cur.type, "pair");
  const r = viewRect(v);
  for (const id of ["a", "n1"]) { const t = p.tokens.get(id); assert.ok(t.x > r.x0 && t.x < r.x1, `${id} in the pair frame`); }
  // later, next turn: c
  p.setCombat({ turnToken: "c", round: 1 });
  run(p, v, 4200, 16000, { 9000: (t) => p.note({ kind: "turn", tokens: ["c"], weight: 0.9 }, t) });
  const c = p.tokens.get("c"); const rr = viewRect(v);
  assert.ok(c.x > rr.x0 && c.x < rr.x1, "the new active combatant in view");
});

test("combat baseline beats the party: between events the camera holds on the fighter whose turn it is", () => {
  const p = table();
  p.setCombat({ turnToken: "n1", round: 2 });
  const list = p.ranked(1000, V());
  assert.equal(list[0].s.key, "turn:n1");
});

/* ------------------------------------------------------------------ mappings, log */

test("tactics events map to planner signals and chapters", () => {
  const res = (id) => ({ cb1: "a", cb2: "n1" })[id] ?? null;
  assert.deepEqual(tacticsIds({ who: "cb1", targets: ["cb2", { id: "cb3" }] }), ["cb1", "cb2", "cb3"]);
  assert.equal(mapTactics({ type: "rollAttack", who: "cb1", target: "cb2" }, res).sig.kind, "attack");
  assert.equal(mapTactics({ type: "outcome", who: "cb1", target: "cb2", kill: true }, res).sig.kind, "kill");
  assert.equal(mapTactics({ type: "outcome", who: "cb1", target: "cb2", hit: false }, res).sig.kind, "miss");
  assert.equal(mapTactics({ type: "roundStart" }, res).chapter, "round");
  assert.equal(mapTactics({ type: "combatStart", members: ["cb1"] }, res).chapter, "combatStart");
  assert.equal(mapTactics({ type: "move", who: "zz" }, res).sig, null, "unknown combatant -> no signal");
  assert.deepEqual(chatKind({ rolls: 1 }), { kind: "roll", weight: 0.9 });
  assert.equal(chatKind({ ic: true }).kind, "speak");
  assert.deepEqual(parseUuid("Scene.S1.Token.T1"), { scene: "S1", token: "T1", actor: "" });
});

test("event log: paused time excluded, chapters timed on the recording clock, survives a JSON round trip", () => {
  const log = new EventLog();
  log.begin({ world: "w" }, 1000);
  log.chapter("Scena: X", 1000);
  log.add("shot", { type: "wide" }, 5000);
  log.pause(11000, "break");
  assert.equal(log.recMs(20000), 10000, "frozen while paused");
  log.resume(41000, "breakEnd");
  log.chapter("Runda 1", 46000);
  assert.equal(log.data.chapters.at(-1).t, 15000);
  const copy = new EventLog(); assert.ok(copy.restore(JSON.parse(JSON.stringify(log.toJSON()))));
  copy.add("move", {}, 51000); assert.equal(copy.data.entries.at(-1).t, 20000);
  const out = copy.end(61000, { path: "C:/x.mp4" });
  assert.equal(out.entries.at(-1).kind, "recStop"); assert.equal(out.entries.at(-1).t, 30000); assert.equal(out.meta.path, "C:/x.mp4");
  assert.equal(EventLog.tc(3723000), "01:02:03");
  assert.equal(copy.add("late", {}, 70000), null, "closed log takes nothing");
});

test("the view stays on the map: a target near the scene edge is clamped inside the scene rect", () => {
  const p = table({ bounds: { x0: 0, y0: 0, x1: 5000, y1: 6000 } }), v = V(2500, 3000, 0.8);
  run(p, v, 0, 600);
  run(p, v, 800, 4000, { 800: (t) => p.note({ kind: "ping", x: 50, y: 5950, weight: 1 }, t) });
  const r = viewRect(v);
  assert.equal(p.cur.kind, "ping");
  assert.ok(r.x0 >= -1 && r.y1 <= 6001, `view inside the scene: ${JSON.stringify(r)}`);
});

test("focusSubject: the shot's subject for the Kamera's virtual cursor (centre, size, visible tokens, live positions, null when held)", () => {
  const p = table(), v = V();
  assert.equal(p.focusSubject(), null, "no shot yet");
  run(p, v, 0, 400);
  run(p, v, 600, 3800, { 600: (t) => p.note({ kind: "attack", tokens: ["a", "n1", "hid"], weight: 1 }, t) });
  assert.equal(p.cur.kind, "attack");
  const s = p.focusSubject();
  assert.equal(s.key, p.cur.key);
  assert.deepEqual(s.tokens, ["a", "n1"], "only the visible tokens");
  // the box of a (1000, 1000) and n1 (2600, 1400), each one grid square
  assert.equal(s.x, 1800); assert.equal(s.y, 1200); assert.equal(s.w, 1700); assert.equal(s.h, 500);
  // live positions (a token walking between the planner's ticks)
  const l = p.focusSubject((id) => (id === "a" ? { x: 1200, y: 1000 } : null));
  assert.equal(l.x, 1900); assert.equal(l.w, 1500);
  // a ping: a point, no tokens
  run(p, v, 4000, 7000, { 4000: (t) => p.note({ kind: "ping", x: 3000, y: 2000, weight: 1 }, t) });
  assert.equal(p.cur.kind, "ping");
  assert.deepEqual(p.focusSubject(), { key: p.cur.key, x: 3000, y: 2000, w: 0, h: 0, tokens: [] });
  // a hold (the maps director's take-over): no subject; released: back
  p.hold(Infinity, "director");
  assert.equal(p.focusSubject(), null);
  p.release(7200);
  assert.equal(p.focusSubject().key, p.cur.key);
});

test("focusSubject: a baseline shot (the party, wide) is a subject too", () => {
  const p = table(), v = V();
  run(p, v, 0, 400);
  assert.equal(p.cur.kind, "party");
  const s = p.focusSubject();
  assert.equal(s.key, "party"); assert.deepEqual(s.tokens.sort(), ["a", "b", "c"]);
  assert.equal(s.x, 1500); assert.equal(s.y, 1050);
});

test("GM wide pin works on a quiet table (the party baseline is the idle drift by then)", () => {
  const p = table(), v = V(9000, 6000, 1.2);
  run(p, v, 0, DEFAULTS.silence + 2000);
  assert.equal(p.cur.key, "idle");
  p.pinWide(30000, 4000); run(p, v, 30000, 30400);
  assert.equal(p.cur.type, "wide");
});

test("Cut on a quiet table still goes to the last event, after it has faded from the subjects", () => {
  const p = new Planner();
  p.setTokens([{ id: "a", x: 0, y: 0, w: 100, h: 100, visible: true, party: true }]);
  p.note({ kind: "door", x: 3000, y: 3000, weight: 0.9 }, 0);
  p.prune(120000);
  assert.equal(p.subjects.size, 0);
  p.pinLast(120000);
  const top = p.ranked(120000, null)[0].s;
  assert.deepEqual(top.place, { x0: 3000, y0: 3000, x1: 3000, y1: 3000 });
});
