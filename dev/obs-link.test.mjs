// node dev/obs-link.test.mjs - the obs-websocket client and the OBS link against a MOCK obs-websocket server and a window.obsstudio stub.
// No real OBS is touched. Uses only node built-ins (node 22: global WebSocket, crypto.subtle).
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { startMockObs } from "./mock-obs.mjs";
import { ObsWs, authString } from "../scripts/obs-ws.mjs";
import { ObsLink } from "../scripts/obs-link.mjs";

const PW = "test-" + crypto.randomBytes(6).toString("hex");      // a throwaway password for the mock only
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 2000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await sleep(10); } return false; };

/** A window.obsstudio stub (obs-browser API): callbacks, control level, record functions, window events. */
function studioWindow(level = 5) {
  const listeners = new Map(), calls = [];
  const fire = (name, detail = {}) => { for (const fn of listeners.get(name) ?? []) fn({ type: name, detail }); };
  const st = { recording: false, paused: false };
  const obsstudio = {
    pluginVersion: "2.24.0",
    getControlLevel: (cb) => cb(level),
    getStatus: (cb) => cb({ recording: st.recording, paused: st.paused, replaybuffer: false, streaming: false, virtualcam: false }),
    startRecording: () => { calls.push("start"); st.recording = true; setTimeout(() => fire("obsRecordingStarted"), 5); },
    stopRecording: () => { calls.push("stop"); st.recording = false; setTimeout(() => fire("obsRecordingStopped"), 5); },
    pauseRecording: () => { calls.push("pause"); st.paused = true; setTimeout(() => fire("obsRecordingPaused"), 5); },
    unpauseRecording: () => { calls.push("unpause"); st.paused = false; setTimeout(() => fire("obsRecordingUnpaused"), 5); },
    setCurrentScene: (n) => { calls.push(`scene:${n}`); setTimeout(() => fire("obsSceneChanged", { name: n }), 5); }
  };
  return { win: { obsstudio, addEventListener: (n, fn) => (listeners.get(n) ?? listeners.set(n, []).get(n)).push(fn), removeEventListener: (n, fn) => listeners.set(n, (listeners.get(n) ?? []).filter((f) => f !== fn)) }, calls, st };
}

test("auth string matches the obs-websocket formula", async () => {
  const salt = "lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=", challenge = "+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeYcTNS3PDaeY=";
  const want = crypto.createHash("sha256").update(crypto.createHash("sha256").update("supersecretpassword" + salt).digest("base64") + challenge).digest("base64");
  assert.equal(await authString("supersecretpassword", salt, challenge), want);
});

test("ObsWs: identify with auth, requests, events", async () => {
  const m = await startMockObs({ port: 0, password: PW });
  const events = [];
  const ws = new ObsWs({ url: m.url, password: PW, onEvent: (t, d) => events.push([t, d]) });
  await ws.connect();
  assert.equal(ws.state, "identified"); assert.equal(ws.version, "5.6.0");
  const st = await ws.request("GetRecordStatus"); assert.equal(st.outputActive, false);
  await ws.request("StartRecord");
  assert.ok(await until(() => events.some(([t, d]) => t === "RecordStateChanged" && d.outputState.endsWith("STARTED"))));
  await assert.rejects(ws.request("StartRecord"), (e) => e.code === 500);
  await ws.request("CreateRecordChapter", { chapterName: "Runda 1" });
  assert.deepEqual(m.state.chapters, ["Runda 1"]);
  const stop = await ws.request("StopRecord"); assert.match(stop.outputPath, /rec-1\.mp4$/);
  ws.close(); await m.close();
});

test("ObsWs: wrong password -> auth error (close 4009), no password when required -> auth error", async () => {
  const m = await startMockObs({ port: 0, password: PW });
  await assert.rejects(new ObsWs({ url: m.url, password: "wrong" }).connect(), (e) => e.code === "auth");
  await assert.rejects(new ObsWs({ url: m.url, password: "" }).connect(), (e) => e.code === "auth");
  await m.close();
});

test("ObsWs: no server -> unreachable, not a hang", async () => {
  const m = await startMockObs({ port: 0 }); const url = m.url; await m.close();
  await assert.rejects(new ObsWs({ url, timeout: 1500 }).connect(), (e) => e.code === "unreachable" || e.code === "closed");
});

test("ObsLink websocket mode: start/pause/resume/chapter/stop and the recording state from events", async () => {
  const m = await startMockObs({ port: 0, password: PW });
  const changes = [];
  const link = new ObsLink({ win: {}, mode: "auto", url: m.url, password: PW, onChange: (w) => changes.push(w) });
  await link.init();
  let s = link.status();
  assert.equal(s.dry, false); assert.equal(s.ws.state, "identified"); assert.equal(s.studio.present, false); assert.equal(s.can.chapter, true);
  assert.equal(JSON.stringify(s).includes(PW), false, "status never carries the password");
  assert.deepEqual((await link.start()).via, "websocket");
  assert.ok(await until(() => link.status().rec.active));
  assert.equal((await link.chapter("Początek walki")).ok, true);
  assert.equal((await link.pause()).ok, true); assert.ok(await until(() => link.status().rec.paused));
  assert.equal((await link.resume()).ok, true); assert.ok(await until(() => !link.status().rec.paused));
  const stop = await link.stop(); assert.equal(stop.ok, true); assert.match(stop.data.outputPath, /\.mp4$/);
  assert.ok(await until(() => !link.status().rec.active));
  assert.deepEqual(m.state.requests.map((r) => r.t).filter((t) => !t.startsWith("Get")), ["StartRecord", "CreateRecordChapter", "PauseRecord", "ResumeRecord", "StopRecord"]);
  link.close(); await m.close();
});

test("ObsLink: chapters fail cleanly without Hybrid MP4", async () => {
  const m = await startMockObs({ port: 0, hybrid: false });
  const link = new ObsLink({ win: {}, url: m.url }); await link.init();
  await link.start();
  const r = await link.chapter("x"); assert.equal(r.ok, false); assert.equal(r.code, 702);
  link.close(); await m.close();
});

test("ObsLink: reconnects after OBS drops the connection", async () => {
  const m = await startMockObs({ port: 0 });
  const link = new ObsLink({ win: {}, url: m.url, retryMs: 50 }); await link.init();
  assert.equal(link.status().ws.state, "identified");
  m.kick();
  assert.ok(await until(() => link.status().ws.state !== "identified", 1000));
  assert.ok(await until(() => link.status().ws.state === "identified", 3000), "reconnected");
  link.close(); await m.close();
});

test("ObsLink obsstudio (level 5): recording through window.obsstudio, chapters through the websocket", async () => {
  const m = await startMockObs({ port: 0 });
  const { win, calls } = studioWindow(5);
  const link = new ObsLink({ win, url: m.url }); await link.init();
  const s = link.status(); assert.equal(s.studio.present, true); assert.equal(s.studio.level, 5);
  assert.equal((await link.start()).via, "obsstudio"); assert.ok(await until(() => link.status().rec.active));
  assert.equal((await link.pause()).via, "obsstudio"); assert.ok(await until(() => link.status().rec.paused));
  assert.equal((await link.resume()).via, "obsstudio");
  m.state.active = true;                                   // (the mock does not see obsstudio's recording: pretend OBS is recording)
  assert.equal((await link.chapter("Runda 2")).via, "websocket");
  assert.equal((await link.stop()).via, "obsstudio");
  assert.deepEqual(calls, ["start", "pause", "unpause", "stop"]);
  assert.equal(m.state.requests.some((r) => r.t === "StartRecord"), false, "the websocket did not also start a recording");
  link.close(); await m.close();
});

test("ObsLink obsstudio below level 5 without websocket: refuses with studioLevel; mode off = dry", async () => {
  const { win, calls } = studioWindow(2);
  const link = new ObsLink({ win, mode: "obsstudio", url: "" }); await link.init();
  const r = await link.start(); assert.equal(r.ok, false); assert.equal(r.why, "studioLevel"); assert.deepEqual(calls, []);
  assert.equal(link.status().dry, true);
  const off = new ObsLink({ win, mode: "off" }); await off.init();
  assert.equal((await off.start()).why, "noObs");
  link.close(); off.close();
});

test("ObsLink obsstudio level 5 falls back to the websocket when obsstudio throws", async () => {
  const m = await startMockObs({ port: 0 });
  const { win } = studioWindow(5); win.obsstudio.startRecording = () => { throw new Error("CEF says no"); };
  const link = new ObsLink({ win, url: m.url }); await link.init();
  const r = await link.start(); assert.equal(r.ok, true); assert.equal(r.via, "websocket");
  link.close(); await m.close();
});

test("stage 3: OBS scenes and the replay buffer over obs-websocket (mock)", async () => {
  const m = await startMockObs({ port: 0, password: PW });
  const link = new ObsLink({ win: {}, url: m.url, password: PW }); await link.init();
  assert.deepEqual(await link.sceneNames(), ["Kamera", "Walka", "Przerwa", "Spektakl", "Odsłona"]);
  assert.equal(link.status().can.scene, true); assert.equal(link.status().can.replay, true);
  let r = await link.setScene("Walka"); assert.equal(r.ok, true);
  assert.ok(await until(() => link.scene === "Walka"), "the scene event updates the link");
  r = await link.setScene("Nie ma takiej"); assert.equal(r.ok, false); assert.match(r.why, /No source/);
  // replay: off -> a save says so; start it; save -> the saved path arrives as an event
  assert.equal(link.status().replay.active, false);
  r = await link.saveReplay(); assert.equal(r.ok, false); assert.equal(r.why, "replayOff");
  r = await link.startReplay(); assert.equal(r.ok, true);
  assert.equal((await link.startReplay()).already, true, "a second start is a no-op");
  r = await link.saveReplay(); assert.equal(r.ok, true);
  assert.ok(await until(() => link.status().replay.last === "C:/mock/replay-1.mp4"), "ReplayBufferSaved path");
  assert.deepEqual(m.state.sceneLog, ["Walka"]);
  link.close(); await m.close();
});

test("stage 3: the replay buffer state is read at connect; obsstudio level 3 saves, level 4 starts and switches scenes", async () => {
  const m = await startMockObs({ port: 0, replay: true });
  const l1 = new ObsLink({ win: {}, url: m.url }); await l1.init();
  assert.equal(l1.status().replay.active, true);
  l1.close(); await m.close();
  const { win, calls } = studioWindow(4);
  win.obsstudio.getStatus = (cb) => cb({ recording: false, paused: false, replaybuffer: false });
  win.obsstudio.getCurrentScene = (cb) => cb({ name: "Kamera" });
  win.obsstudio.startReplayBuffer = () => calls.push("replayStart");
  win.obsstudio.saveReplayBuffer = () => calls.push("replaySave");
  const link = new ObsLink({ win, mode: "obsstudio", url: "" }); await link.init();
  assert.equal(link.scene, "Kamera");
  assert.equal((await link.saveReplay()).why, "replayOff");
  assert.equal((await link.startReplay()).via, "obsstudio");
  assert.equal((await link.saveReplay()).via, "obsstudio");
  assert.equal((await link.setScene("Walka")).via, "obsstudio");
  assert.deepEqual(calls.filter((c) => /replay|scene/.test(c)), ["replayStart", "replaySave", "scene:Walka"]);
  link.close();
  const low = studioWindow(2); const l2 = new ObsLink({ win: low.win, mode: "obsstudio", url: "" }); await l2.init();
  assert.equal((await l2.setScene("Walka")).ok, false, "level 2 cannot switch");
  l2.close();
});

test("ObsLink: a password OBS asks for and we do not have is not retried in a loop", async () => {
  const m = await startMockObs({ port: 0, password: PW });
  let tries = 0;
  class Counting extends WebSocket { constructor(u) { super(u); tries++; } }
  const link = new ObsLink({ win: {}, url: m.url, password: "", retryMs: 30, WebSocketImpl: Counting }); await link.init();
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(tries, 1);
  link.close(); await m.close();
});
