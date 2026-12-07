// node dev/stage2.test.mjs - stage 2-3 logic (pure): speaker shots, the kill push-in, framing a walk's start, the lean to the next combatant,
// no jitter under noisy signals, the base view for moinen-maps; OBS scenes per state, replay saves, automatic start / stop; the signal maps
// (plus-ultra "broken", soundpads soundscapes, talking-heads voice ids, pixel-vfx plays).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Planner, optionsFor, DEFAULTS, viewRect } from "../scripts/planner-core.mjs";
import { mapTactics, soundscapeStarts, voiceEntries, mapPixelVfx, PADS, PADS_OLD, padsFlag } from "../scripts/signals-core.mjs";
import { sceneState, sceneFor, SceneSwitcher, ReplayPlanner, AutoRec } from "../scripts/broadcast-core.mjs";

const G = 100;
const V = (x = 1500, y = 1000, scale = 0.8) => ({ x, y, scale, w: 1600, h: 900 });
function table(o = {}) {
  const p = new Planner(optionsFor("standard", { grid: G, ...o }));
  p.setTokens([
    { id: "a", x: 1000, y: 1000, party: true }, { id: "b", x: 1500, y: 1000, party: true }, { id: "c", x: 2000, y: 1100, party: true },
    { id: "n1", x: 2600, y: 1400 }, { id: "n2", x: 3400, y: 1600 }, { id: "far", x: 9000, y: 6000 }
  ]);
  return p;
}
function run(p, view, t0, t1, at = {}) {
  const changes = [], moves = [];
  for (let t = t0; t <= t1; t += 200) {
    for (const [k, fn] of Object.entries(at)) if (Number(k) === t) fn(t);
    const r = p.tick(t, view);
    if (r.changed) changes.push({ t, type: r.shot.type, kind: r.shot.kind, key: r.shot.key, move: r.move, why: r.why });
    if (r.move) { moves.push({ t, ...r.move }); Object.assign(view, { x: r.move.x, y: r.move.y, scale: r.move.scale }); }
  }
  return { changes, moves };
}

/* ------------------------------------------------------------------ planner, stage 2 */

test("a speaker outside combat gets the calm speaker shot: no zoom pumping, a slower pan", () => {
  const p = table(), v = V(1500, 1000, 0.8);
  run(p, v, 0, 600);
  const before = v.scale;
  p.setTokens([...p.tokens.values(), { id: "sp", x: 2900, y: 1000 }]);
  const { changes } = run(p, v, 800, 4000, { 800: (t) => p.note({ kind: "speak", tokens: ["sp"], weight: 1 }, t) });
  const sp = changes.find((c) => c.kind === "speak");
  assert.ok(sp, "a speaker shot"); assert.equal(sp.type, "speaker");
  assert.ok(sp.move && !sp.move.cut, "it pans to the speaker");
  assert.ok(sp.move.ms >= DEFAULTS.speakerMinMs, `calm pan (${sp.move.ms} ms)`);
  assert.equal(sp.move.scale, before, "no zoom change");
});

test("in a fight a speaker counts less than the fighter whose turn it is", () => {
  const p = table(), v = V();
  p.setCombat({ turnToken: "a", round: 1 }, 0);
  run(p, v, 0, 3000);
  p.note({ kind: "speak", tokens: ["n2"], weight: 0.5 }, 3200);
  const s = p.subjects.get("speak:n2");
  assert.ok(p.raw(s, 3200) < 0.5 * 0.5, "speaker damped in combat");
});

test("a kill: impact framing, then one slow push-in (+6 %), then it holds still", () => {
  const p = table(), v = V();
  run(p, v, 0, 3000);
  const { changes, moves } = run(p, v, 3200, 8000, { 3200: (t) => p.note({ kind: "kill", tokens: ["n1"], weight: 1 }, t) });
  const k = changes.find((c) => c.kind === "kill");
  assert.ok(k && k.type === "impact", "kill impact shot");
  const push = moves.filter((m) => m.push);
  assert.equal(push.length, 1, "exactly one push-in");
  assert.equal(push[0].ms, DEFAULTS.killPushMs);
  const after = moves.filter((m) => m.t > push[0].t);
  assert.equal(after.length, 0, "no moves after the push-in while the kill shot holds");
});

test("a walk is framed with its start for a moment (start and destination in one frame)", () => {
  const p = table(), v = V(1000, 1000, 1);
  run(p, v, 0, 3000);
  p.setTokens([...p.tokens.values()].map((q) => (q.id === "a" ? { ...q, x: 2200, y: 1600 } : q)));
  p.note({ kind: "move", tokens: ["a"], dist: 13, from: { x: 1000, y: 1000 } }, 3200);
  const s = p.subjects.get("move:a");
  const b = p.boxOf(s);
  assert.ok(b.x0 <= 1000 && b.x1 >= 2200, "the box spans start and end");
  p.tick(3200 + DEFAULTS.fromMs + 200, v);
  const b2 = p.boxOf(s);
  assert.ok(b2.x0 > 1000, "later only the walker");
});

test("late in a quiet turn the frame leans toward the next combatant, the active one stays in view", () => {
  const p = table(), v = V();
  p.setCombat({ turnToken: "a", nextToken: "c", round: 1 }, 0);
  run(p, v, 0, 2000);
  const early = p.baselines(2000).find((b) => b.kind === "turnBase");
  assert.ok(!early.place, "no lean early in the turn");
  const late = p.baselines(DEFAULTS.leanAfter + 6000).find((b) => b.kind === "turnBase");
  assert.ok(late.place && late.lean === "c", "leans to the next");
  assert.ok(late.place.x0 > 1000 && late.place.x0 < 2000, "a part of the way only");
  // a new turn restarts the clock
  p.setCombat({ turnToken: "c", nextToken: "a", round: 1 }, DEFAULTS.leanAfter + 6000);
  assert.ok(!p.baselines(DEFAULTS.leanAfter + 6500).find((b) => b.kind === "turnBase").place);
});

test("no jitter: 90 s of noisy weak signals - shots last >= minShot (except urgent), moves stay few", () => {
  const p = table(), v = V();
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const ids = ["a", "b", "c", "n1", "n2"], kinds = ["chat", "move", "roll", "door", "note", "speak"];
  const at = {};
  for (let t = 400; t < 90000; t += 600) at[t] = (tt) => {
    const id = ids[Math.floor(rnd() * ids.length)], k = kinds[Math.floor(rnd() * kinds.length)];
    if (k === "move") { const q = p.tokens.get(id); p.setTokens([...p.tokens.values()].map((x) => (x.id === id ? { ...x, x: q.x + (rnd() - 0.5) * 60, y: q.y + (rnd() - 0.5) * 60 } : x))); p.note({ kind: "move", tokens: [id], dist: 0.5 }, tt); }
    else p.note({ kind: k, tokens: [id], weight: 0.4 + rnd() * 0.3 }, tt);
  };
  const { changes, moves } = run(p, v, 0, 90000, at);
  for (let i = 1; i < changes.length; i++) assert.ok(changes[i].t - changes[i - 1].t >= DEFAULTS.minShot || changes[i].why === "urgent", `shot ${i} after ${changes[i].t - changes[i - 1].t} ms`);
  assert.ok(changes.length <= 90000 / DEFAULTS.minShot, `${changes.length} shot changes`);
  assert.ok(moves.length < 60, `${moves.length} camera moves in 90 s`);
  // consecutive moves never reverse a tiny step (the dead zone holds against noise of +-0.3 squares)
  const tiny = moves.filter((m, i) => i && Math.hypot(m.x - moves[i - 1].x, m.y - moves[i - 1].y) < G * 0.3 && m.scale === moves[i - 1].scale && !m.drift);
  assert.equal(tiny.length, 0, "no sub-0.3-square nudges");
});

test("baseTarget: the planner's frame for moinen-maps to return to (null before any shot)", () => {
  const p = table(), v = V();
  assert.equal(p.baseTarget(v), null);
  run(p, v, 0, 600);
  const t = p.baseTarget(v);
  assert.ok(t && Number.isFinite(t.x) && Number.isFinite(t.scale));
  const r = viewRect({ ...v, ...t });
  for (const id of ["a", "b", "c"]) { const q = p.tokens.get(id); assert.ok(q.x > r.x0 && q.x < r.x1, `${id} in the base frame`); }
});

/* ------------------------------------------------------------------ OBS scenes per state */

test("scene state priority and name fallback", () => {
  assert.equal(sceneState({}), "explore");
  assert.equal(sceneState({ combat: true }), "combat");
  assert.equal(sceneState({ combat: true, reveal: true }), "reveal");
  assert.equal(sceneState({ show: true, reveal: true }), "spectacle");
  assert.equal(sceneState({ breakOn: true, spectacle: true }), "break");
  const names = { explore: "Kamera", combat: "", spectacle: "Spektakl", reveal: "", break: "Przerwa" };
  assert.equal(sceneFor("combat", names), "Kamera");
  assert.equal(sceneFor("reveal", names), "Kamera");
  assert.equal(sceneFor("spectacle", names), "Spektakl");
  assert.equal(sceneFor("explore", {}), "");
});

test("scene switcher: urgent states switch at once, others after the dwell; never the same name twice; GM pin wins", () => {
  const sw = new SceneSwitcher({ dwell: 1500 }), names = { explore: "Kamera", combat: "Walka", spectacle: "Spektakl", break: "Przerwa" };
  assert.deepEqual(sw.step("explore", names, 0), { name: "Kamera", state: "explore" });
  assert.equal(sw.step("explore", names, 500), null);
  assert.equal(sw.step("combat", names, 1000), null, "combat waits for the dwell");
  assert.equal(sw.step("combat", names, 2000), null);
  assert.deepEqual(sw.step("combat", names, 2600), { name: "Walka", state: "combat" });
  // a flicker shorter than the dwell never reaches OBS
  assert.equal(sw.step("explore", names, 3000), null); assert.equal(sw.step("combat", names, 3400), null); assert.equal(sw.step("combat", names, 6000), null);
  assert.deepEqual(sw.step("spectacle", names, 6200), { name: "Spektakl", state: "spectacle" }, "spectacle at once");
  assert.equal(sw.step("combat", names, 6400), null, "back after the dwell");
  assert.deepEqual(sw.step("combat", names, 8000), { name: "Walka", state: "combat" });
  assert.deepEqual(sw.step("break", names, 8100), { name: "Przerwa", state: "break" });
  sw.setPin("Spektakl");
  assert.deepEqual(sw.step("break", names, 8200), { name: "Spektakl", state: "pin" });
  sw.setPin(null);
  assert.deepEqual(sw.step("break", names, 8300), { name: "Przerwa", state: "break" });
  // OBS already on the scene: nothing is sent
  const s2 = new SceneSwitcher();
  assert.equal(s2.step("explore", names, 0, "Kamera"), null);
  // no names at all: nothing
  assert.equal(new SceneSwitcher().step("combat", {}, 0), null);
});

test("replay planner: one save a few seconds after the moment, moments join it, then a gap", () => {
  const r = new ReplayPlanner({ delay: 3000, gap: 20000 });
  assert.equal(r.moment("kill", 0), true);
  assert.equal(r.moment("destruction", 1000), true, "joins");
  assert.equal(r.take(2999), null);
  assert.deepEqual(r.take(3000), { why: ["kill", "destruction"] });
  assert.equal(r.take(3200), null);
  assert.equal(r.moment("kill", 10000), false, "inside the gap");
  assert.equal(r.moment("kill", 23500), true);
  assert.deepEqual(r.take(26500), { why: ["kill"] });
});

test("automatic recording: players mode starts with a GM and a player, stops when the table is empty, a manual stop disarms", () => {
  const a = new AutoRec({ emptyMs: 1000 });
  const s = (o) => ({ mode: "players", gm: true, players: 1, combat: false, recording: false, ready: true, ...o });
  assert.equal(a.step(s({ players: 0 }), 0), null);
  assert.equal(a.step(s({ gm: false }), 10), null);
  assert.equal(a.step(s({}), 20), "start");
  assert.equal(a.step(s({ recording: true }), 30), null);
  assert.equal(a.step(s({ recording: true, players: 0 }), 40), null);
  assert.equal(a.step(s({ recording: true, players: 0 }), 1100), "stop");
  assert.equal(a.step(s({ recording: false, players: 0 }), 1200), null, "empty table: re-armed, nobody to start for");
  assert.equal(a.step(s({}), 1300), "start", "the next evening starts by itself");
  a.manual();
  assert.equal(a.step(s({}), 1400), null, "manual stop: no automatic restart");
  assert.equal(a.step(s({ players: 0 }), 1500), null);
  assert.equal(a.step(s({ players: 0 }), 2600), null);
  assert.equal(a.step(s({}), 2700), "start", "after the table emptied");
  const c = new AutoRec();
  assert.equal(c.step({ mode: "combat", gm: true, players: 2, combat: false, recording: false, ready: true }, 0), null);
  assert.equal(c.step({ mode: "combat", gm: true, players: 2, combat: true, recording: false, ready: true }, 10), "start");
  assert.equal(new AutoRec().step({ mode: "off", gm: true, players: 3, ready: true }, 0), null);
  assert.equal(c.sessionEnd("combat", true), "stop"); assert.equal(c.sessionEnd("off", true), null); assert.equal(c.sessionEnd("players", false), null);
});

/* ------------------------------------------------------------------ signal maps */

test("plus-ultra: broken / healthSet broken = kill (big), crit = big hit", () => {
  const r = (id) => `tok-${id}`;
  assert.deepEqual(mapTactics({ type: "broken", target: "c1" }, r).sig.kind, "kill");
  assert.equal(mapTactics({ type: "broken", target: "c1" }, r).big, true);
  assert.equal(mapTactics({ type: "healthSet", target: "c1", out: "broken" }, r).sig.kind, "kill");
  assert.equal(mapTactics({ type: "healthSet", target: "c1", out: "ok" }, r).sig, null);
  assert.equal(mapTactics({ type: "crit", target: "c1" }, r).sig.kind, "hit");
  assert.ok(!mapTactics({ type: "outcome", target: "c1", hit: true }, r).big);
});

test("soundpads: only a soundscape switched ON counts (not Stop All, not a position save)", () => {
  const docs = { s1: { name: "Burza", flags: { [PADS]: { type: "soundscape" } } }, s2: { name: "Muzyka", flags: { [PADS]: { type: "music" } } }, s3: { name: "Las", flags: { [PADS]: { type: "soundscape" } } } };
  const get = (id) => docs[id];
  assert.deepEqual(soundscapeStarts([{ _id: "s1", playing: false, pausedTime: null }, { _id: "s3", playing: true }], get), ["Las"]);
  assert.deepEqual(soundscapeStarts([{ _id: "s1", playing: false }, { _id: "s2", playing: false }], get), [], "stop all");
  assert.deepEqual(soundscapeStarts([{ _id: "s1", pausedTime: 12.5 }], get), [], "position saver");
  assert.deepEqual(soundscapeStarts([{ _id: "s2", playing: true }], get), [], "music is not a soundscape");
  assert.deepEqual(soundscapeStarts(undefined, get), []);
  // sounds made before SoundPad's 1.0.0 rename carry the old flag scope; the new scope wins when both are there
  const old = { o1: { name: "Stara burza", flags: { [PADS_OLD]: { type: "soundscape" } } }, o2: { name: "Mieszana", flags: { [PADS_OLD]: { type: "soundscape" }, [PADS]: { type: "music" } } } };
  assert.deepEqual(soundscapeStarts([{ _id: "o1", playing: true }, { _id: "o2", playing: true }], (id) => old[id] ?? null), ["Stara burza"]);
  assert.equal(padsFlag({ flags: { [PADS_OLD]: { managed: true } } }, "managed"), true);
  assert.equal(padsFlag(null, "managed"), undefined);
});

test("talking-heads voice: entry ids resolve through the stage; old shapes still work", () => {
  const entries = { e1: { id: "e1", name: "Mark" }, e2: { id: "e2", name: "Nolan" } };
  assert.deepEqual(voiceEntries(["e2", "zz"], entries).map((e) => e.name), ["Nolan"]);
  assert.deepEqual(voiceEntries([{ name: "X" }], entries).map((e) => e.name), ["X"]);
  assert.deepEqual(voiceEntries({ speakers: ["e1"] }, entries).map((e) => e.name), ["Mark"]);
  assert.deepEqual(voiceEntries([], entries), []);
});

test("pixel-vfx plays -> vfx signals (caster + target pair); ongoing replays on load are no event", () => {
  const s = mapPixelVfx({ preset: "kid-thor-bolt", key: "k1", from: "t1", to: "t2", toPoint: { x: 5, y: 6 }, ms: 2400, level: "3", power: "Grom" });
  assert.equal(s.kind, "vfx"); assert.deepEqual(s.tokens, ["t1", "t2"]); assert.ok(s.weight >= 0.9); assert.equal(s.caption, "Grom");
  assert.equal(mapPixelVfx({ preset: "x", from: "t1", to: "t1", ongoing: true, resume: true }), null);
  assert.equal(mapPixelVfx({ preset: "x", from: "t1", to: "t1", ongoing: true }).weight, 0.5);
  assert.deepEqual(mapPixelVfx({ preset: "x", from: "t1", to: "t1" }).tokens, ["t1"]);
  assert.equal(mapPixelVfx({ preset: "x" }), null);
  const pt = mapPixelVfx({ preset: "x", toPoint: { x: 1, y: 2 } });
  assert.equal(pt.x, 1); assert.equal(pt.tokens, undefined);
});
