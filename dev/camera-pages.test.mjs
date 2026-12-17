// node dev/camera-pages.test.mjs - camera.mjs (the Kamera client) loaded as real page instances against a stubbed Foundry
// (bughunt6). No OBS, no Foundry: every page is a fresh import of camera.mjs, the module socket is one shared fake bus.
//  OD-1: two pages of the Kamera user (two OBS Browser Sources, OBS + a Chrome window) both obeyed every GM command: two OBS
//        starts, two event logs, two log files. Only the ACTING page (moinen-sync page election) drives OBS and the log.
//  OD-2: a final log sent while no GM page was online (automatic stop after the table emptied) was lost for good: the Kamera
//        dropped its local copy at once. It now stays in an outbox until a GM page confirms the upload.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LogOutbox } from "../scripts/broadcast-core.mjs";
import { ObsLink } from "../scripts/obs-link.mjs";

const CAM = "cam00000000000001", GM = "gm000000000000001";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function memStore() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; }

/** A stubbed Foundry for the Kamera user; `bus` = every handler of the module channel on every page. */
function world() {
  const bus = [], sent = [];
  const settings = { enabled: true, cameraUser: CAM, style: "standard", pauseOnBreak: true, chapters: true, logFolder: "x", hideUi: true,
    autoRec: "off", obsScenes: false, replay: false, replayStart: false, linkMode: "off", wsUrl: "", wsPassword: "", plannerOn: false };
  const users = new Map([[CAM, { id: CAM, name: "Kamera", isGM: false, active: true, getFlag: () => true }], [GM, { id: GM, name: "GM", isGM: true, active: true, getFlag: () => undefined }]]);
  const userList = Object.assign([...users.values()], { get: (id) => users.get(id), find: (f) => [...users.values()].find(f), filter: (f) => [...users.values()].filter(f) });
  Object.defineProperty(userList, "activeGM", { get: () => [...users.values()].find((u) => u.isGM && u.active) ?? null });
  globalThis.game = {
    user: users.get(CAM), users: userList, world: { id: "w" }, combat: null,
    settings: { get: (mod, k) => { if (mod !== "moinens-obs-director") throw new Error("no"); return settings[k]; }, settings: new Map() },
    modules: { get: (id) => (id === "moinens-obs-director" ? { id, version: "t", active: true } : undefined) },
    i18n: { localize: (k) => k, format: (k) => k },
    socket: { on: () => {}, emit: () => {} }
  };
  globalThis.Hooks = { on: () => 0, once: () => 0, off: () => {}, callAll: () => {} };
  globalThis.canvas = { ready: false, scene: { id: "s", name: "S" } };
  globalThis.ui = { notifications: { warn: () => {}, info: () => {}, error: () => {} } };
  globalThis.window = { addEventListener: () => {} };
  globalThis.document = { body: { classList: { contains: () => false, toggle: () => {} } } };
  globalThis.localStorage = memStore();
  return { bus, sent, settings, users };
}

let n = 0;
// every OBS start of any page's link (obs-link.mjs is one module for all page instances); a link is tagged with its page
const starts = [], pages = [];
const origStart = ObsLink.prototype.start;
ObsLink.prototype.start = async function (...a) {
  this.page ??= pages.find((p) => p.cam.link === this)?.mine;
  starts.push(this);
  return origStart.apply(this, a);
};
/** One page: a fresh camera.mjs with its own socket handlers on the shared bus; `page` = a fake moinen-sync page. */
async function openPage(w, page) {
  const mine = [];
  game.socket = {
    on: (ch, fn) => { mine.push(fn); w.bus.push({ fn, page: mine }); },
    emit: (ch, msg) => { w.sent.push({ from: mine, msg }); for (const b of w.bus) if (b.page !== mine) b.fn(msg, CAM); }
  };
  const real = setInterval;
  globalThis.setInterval = (fn, ms) => { const t = real(fn, ms); t.unref?.(); return t; };
  const cam = await import(`../scripts/camera.mjs?page=${++n}`);
  await cam.startCamera({ page });
  globalThis.setInterval = real;
  const calls = { get start() { return starts.filter((l) => l.page === mine).length; } };
  pages.push({ cam, mine });
  return { cam, calls, handlers: mine };
}
/** The GM page sends a command (as module.mjs command() does). */
const gmSend = (w, msg) => { for (const b of w.bus) b.fn(msg, GM); };
const fakePage = (acting) => { const fns = new Set(); const p = { acting: async () => p.on, actingNow: () => p.on, on: acting, onChange: (fn) => { fns.add(fn); return () => fns.delete(fn); }, flip(v) { p.on = v; for (const f of fns) f({ acting: v, peers: [] }); } }; return p; };

test("OD-1: two Kamera pages, a GM Start: only the acting page starts OBS and opens a log", async () => {
  const w = world();
  const a = await openPage(w, fakePage(true));
  const b = await openPage(w, fakePage(false));
  gmSend(w, { t: "cmd", op: "start", args: {}, to: CAM });
  await sleep(50);
  assert.equal(a.calls.start + b.calls.start, 1, "one OBS start in total");
  assert.equal(a.calls.start, 1);
  assert.equal(a.cam.log.open, true);
  assert.equal(b.cam.log.open, false, "the passive page keeps no log of its own");
  // only the acting page reports status (two pages flip the GM panel between two different logs)
  // (one realm: the stub cannot tell which page emitted; the passive page has no log, so a status without the log id is its)
  const k = w.sent.length;
  a.cam.local("status"); b.cam.local("status");
  await sleep(20);
  const after = w.sent.slice(k).filter((s) => s.msg.t === "status");
  assert.equal(after.length, 1, "one status per round");
  assert.equal(after[0].msg.st.log?.id, a.cam.log.data.id);
});

test("OD-1: the passive page takes the OBS duty over when the acting page goes (and continues the open log)", async () => {
  const w = world();
  const pa = fakePage(true), pb = fakePage(false);
  const a = await openPage(w, pa);
  const b = await openPage(w, pb);
  gmSend(w, { t: "cmd", op: "start", args: {}, to: CAM });
  await sleep(50);
  const id = a.cam.log.data.id;
  a.cam.saveNow();
  pa.flip(false); pb.flip(true);          // page A closed: the election hands the role to B
  await sleep(50);
  assert.equal(b.cam.log.open, true, "B restored the open log from the shared storage");
  assert.equal(b.cam.log.data.id, id);
  gmSend(w, { t: "cmd", op: "stop", args: {}, to: CAM });
  await sleep(50);
  assert.equal(b.cam.log.open, false);
  assert.equal(w.sent.filter((s) => s.msg.t === "log" && s.msg.final).length, 1, "one final log, from B");
});

test("OD-1: visual commands (wide) still reach every Kamera page", async () => {
  const w = world();
  const a = await openPage(w, fakePage(true));
  const b = await openPage(w, fakePage(false));
  gmSend(w, { t: "cmd", op: "wide", args: { ms: 5000 }, to: CAM });
  await sleep(20);
  assert.equal(a.cam.planner.override?.type, "wide");
  assert.equal(b.cam.planner.override?.type, "wide");
});

test("OD-2: a final log nobody saved is kept and sent again until a GM confirms it", async () => {
  const w = world();
  const a = await openPage(w, fakePage(true));
  gmSend(w, { t: "cmd", op: "start", args: {}, to: CAM });
  await sleep(30);
  gmSend(w, { t: "cmd", op: "stop", args: {}, to: CAM });
  await sleep(30);
  const id = w.sent.find((s) => s.msg.t === "log").msg.json.id;
  assert.equal(a.cam.outbox.pending().length, 1, "kept until confirmed");
  a.cam.resendLogs(true);
  assert.equal(w.sent.filter((s) => s.msg.t === "log" && s.msg.json.id === id).length, 2, "sent again");
  gmSend(w, { t: "logSaved", id, to: CAM });
  assert.equal(a.cam.outbox.pending().length, 0, "confirmed: dropped");
  // a confirmation from a non-GM sender is ignored
  a.cam.outbox.put({ id: "x", endedAt: 1 });
  for (const b of w.bus) b.fn({ t: "logSaved", id: "x", to: CAM }, CAM);
  assert.equal(a.cam.outbox.pending().length, 1);
});

test("LogOutbox: survives a reload (storage), caps its size, ignores logs without an id", () => {
  const st = memStore();
  const ob = new LogOutbox({ get: (k) => st.getItem(k), set: (k, v) => (v === null ? st.removeItem(k) : st.setItem(k, v)) }, { max: 3 });
  ob.put(null); ob.put({});
  for (let i = 0; i < 5; i++) ob.put({ id: `r${i}` });
  assert.deepEqual(ob.pending().map((j) => j.id), ["r2", "r3", "r4"]);
  const again = new LogOutbox({ get: (k) => st.getItem(k), set: () => {} }, { max: 3 });
  assert.deepEqual(again.pending().map((j) => j.id), ["r2", "r3", "r4"]);
  ob.put({ id: "r3", v: 2 });
  assert.equal(ob.pending().filter((j) => j.id === "r3").length, 1, "same id replaced, not doubled");
  assert.equal(ob.ack("r3"), true); assert.equal(ob.ack("nope"), false);
  assert.deepEqual(ob.pending().map((j) => j.id), ["r2", "r4"]);
});

test("an automatic recording stays automatic after a reload of the Kamera (it still stops when the table empties)", async () => {
  const w = world();
  localStorage.setItem("moinens-obs-director.openLog", JSON.stringify({ v: 1, id: "rec-a", startedAt: 1, endedAt: null, pausedAt: null, pausedMs: 0, pauses: [], meta: { auto: true }, chapters: [], entries: [], dropped: 0 }));
  const a = await openPage(w, fakePage(true));
  await sleep(20);
  assert.equal(a.cam.log.open, true);
  assert.equal(a.cam.debug().auto.auto, true);
  assert.equal(a.cam.debug().auto.armed, false);
});
