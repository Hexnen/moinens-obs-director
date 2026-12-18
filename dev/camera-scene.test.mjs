// node dev/camera-scene.test.mjs - camera.mjs against a stubbed Foundry: state across scene switches, and only what a PLAYER may see
// reaches the recording (bughunt8, wave 2).
import { test } from "node:test";
import assert from "node:assert/strict";

const CAM = "cam00000000000001";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const settings = { enabled: true, cameraUser: CAM, style: "standard", pauseOnBreak: true, chapters: true, hideUi: true, autoRec: "off",
  obsScenes: false, replay: false, replayStart: false, linkMode: "off", wsUrl: "", wsPassword: "", plannerOn: false };
const hooks = new Map();
const fire = (name, ...a) => { for (const f of hooks.get(name) ?? []) f(...a); };
const store = new Map();
const scenes = { a: { id: "a", name: "A" }, b: { id: "b", name: "B" } };
const combat = { id: "c1", scene: scenes.a, started: true, round: 1, turn: 0, turns: [], combatant: { tokenId: "t1" }, combatants: [{ tokenId: "t1" }] };
const token = { id: "t1", x: 0, y: 0, w: 100, h: 100, visible: true, name: "T", actor: null, document: { x: 0, y: 0, hidden: false } };
const placeables = [token];

const me = { id: CAM, name: "Kamera", isGM: false, active: true, getFlag: () => true };
globalThis.game = {
  user: me, users: Object.assign([me], { get: () => me, activeGM: null }), world: { id: "w" }, combat,
  combats: { get: (id) => (id === combat.id ? combat : null) },
  settings: { get: (mod, k) => { if (mod !== "moinens-obs-director") throw new Error("no"); return settings[k]; }, settings: new Map() },
  modules: { get: (id) => (id === "moinens-obs-director" ? { id, version: "t", active: true } : undefined) },
  i18n: { localize: (k) => k, format: (k) => k }, socket: { on: () => {}, emit: () => {} }
};
globalThis.Hooks = { on: (n, f) => { hooks.set(n, [...(hooks.get(n) ?? []), f]); return 0; }, once: () => 0, off: () => {}, callAll: () => {} };
globalThis.canvas = { ready: true, scene: scenes.a, grid: { size: 100 }, dimensions: { sceneRect: { x: 0, y: 0, width: 1000, height: 1000 } },
  tokens: { placeables, get: (id) => placeables.find((t) => t.id === id) } };
globalThis.CONST = { CHAT_MESSAGE_STYLES: { IC: 2 }, WALL_DOOR_STATES: { CLOSED: 0, OPEN: 1, LOCKED: 2 } };
globalThis.ui = { notifications: { warn: () => {}, info: () => {}, error: () => {} } };
globalThis.window = { addEventListener: () => {} };
globalThis.document = { body: { classList: { contains: () => false, toggle: () => {} } }, querySelectorAll: () => [] };
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };

const real = setInterval;
globalThis.setInterval = (fn, ms) => { const t = real(fn, ms); t.unref?.(); return t; };
const cam = await import("../scripts/camera.mjs");
await cam.startCamera({ page: { acting: async () => true, onChange: () => () => {} } });
await cam.local("start");
const entries = (kind) => cam.log.data.entries.filter((e) => e.kind === kind);

test("the fight of another scene is not the state of the picture (OBS scene 'combat' stuck after a scene switch)", async () => {
  await sleep(600);
  assert.equal(cam.debug().bc.state, "combat");
  canvas.scene = scenes.b; game.combat = null; fire("canvasReady");
  await sleep(600);
  assert.equal(cam.debug().bc.state, "explore");
  canvas.scene = scenes.a; game.combat = combat; fire("canvasReady");
  await sleep(600);
  assert.equal(cam.debug().bc.state, "combat", "picked up again on the way back");
});

test("a private roll whose content the Kamera may not see gives no total in the log and no signal", () => {
  const roll = (isContentVisible) => ({ visible: true, isContentVisible, speaker: { token: "t1", scene: "a", alias: "T" }, rolls: [{ total: 17 }], flavor: "" });
  const n = entries("chat").length;
  fire("createChatMessage", roll(false));
  assert.equal(entries("chat").length, n);
  fire("createChatMessage", roll(true));
  assert.equal(entries("chat").length, n + 1);
});

test("a map note the players do not see does not move the camera", () => {
  const note = (isVisible) => ({ parent: scenes.a, x: 500, y: 500, object: { isVisible } });
  const n = entries("signal").length;
  fire("createNote", note(false));
  assert.equal(entries("signal").length, n);
  fire("createNote", note(true));
  assert.equal(entries("signal").length, n + 1);
});

test("locking a closed (secret) door does not move the camera; opening and closing it does", () => {
  const n = entries("signal").length;
  const door = (ds) => fire("updateWall", { id: "w1", door: 2, ds, parent: scenes.a, c: [400, 400, 500, 400] }, { ds });
  door(2); door(0);
  assert.equal(entries("signal").length, n, "lock / unlock");
  door(1); door(0);
  assert.equal(entries("signal").length, n + 2, "open and close");
});

test("a resume asked while the pause is still on its way wins (the break ends at once; a double press of Pause)", async () => {
  const toggle = [cam.local("pauseToggle"), cam.local("pauseToggle")];
  await Promise.all(toggle);
  assert.equal(cam.log.paused, false, "double press");
  settings.pauseOnBreak = true;
  fire("updateSetting", { key: "moinens-technical-break.active", value: true });
  fire("updateSetting", { key: "moinens-technical-break.active", value: false });
  await sleep(100);
  assert.equal(cam.log.paused, false, "break on and off");
  assert.deepEqual(cam.log.data.entries.filter((e) => e.kind === "pause" || e.kind === "resume").map((e) => e.kind), ["pause", "resume", "pause", "resume"]);
});

test("leaving the scene mid destruction show: maps says no 'end', the show must not hold the picture or the camera", async () => {
  canvas.scene = scenes.b; game.combat = null; fire("canvasReady");
  fire("moinenMapsCinematic", "start", {});
  await sleep(600);
  assert.equal(cam.debug().bc.state, "spectacle");
  fire("canvasTearDown", canvas);      // (moinen-maps drops its show here: stopRun(false), no "end" hook)
  canvas.scene = scenes.a; game.combat = combat; fire("canvasReady");
  await sleep(600);
  assert.equal(cam.debug().bc.state, "combat");
});
