// node dev/pause-replay.test.mjs - P10 / D245: pausing the recording must never raise OBS's modal "cannot save replays while the
// recording is paused". The replay buffer is stopped (and seen STOPPED) before the pause and started again only after the recording runs.
// Against the MOCK obs-websocket (state.warnings = what would raise the modal in real OBS) and a window.obsstudio stub. No real OBS.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { startMockObs } from "./mock-obs.mjs";
import { ObsLink } from "../scripts/obs-link.mjs";
import { ReplayPlanner } from "../scripts/broadcast-core.mjs";

const PW = "test-" + crypto.randomBytes(6).toString("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 2000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await sleep(10); } return false; };
const reqs = (m) => m.state.requests.map((r) => r.t).filter((t) => !t.startsWith("Get"));

async function recording(opts = {}) {
  const m = await startMockObs({ port: 0, password: PW, replay: true, replayStopMs: 300, ...opts });
  const link = new ObsLink({ win: {}, url: m.url, password: PW, retryMs: 50 }); await link.init();
  await link.start(); assert.ok(await until(() => link.status().rec.active));
  return { m, link };
}

test("mock check: a plain pause with the buffer running raises the OBS warning (the P10 bug)", async () => {
  const { m, link } = await recording();
  await link.pause();
  assert.deepEqual(m.state.warnings, ["pause"]);
  link.close(); await m.close();
});

test("pauseQuiet / resumeQuiet (websocket): buffer stopped and seen STOPPED before the pause, restarted after the resume; no warning", async () => {
  const { m, link } = await recording();
  assert.equal(link.status().replay.active, true);
  const p = await link.pauseQuiet();
  assert.equal(p.replayWasOn, true); assert.equal(p.replay.stopped, true); assert.equal(p.rec.ok, true);
  assert.ok(await until(() => link.status().rec.paused));
  assert.equal(m.state.replay, false); assert.equal(link.status().replay.active, false);
  // nothing may start the buffer during the pause
  const early = await link.startReplay(); assert.equal(early.ok, false); assert.equal(early.why, "recPaused");
  const r = await link.resumeQuiet({ restartReplay: p.replayWasOn });
  assert.equal(r.rec.ok, true); assert.equal(r.replay.ok, true);
  assert.equal(m.state.replay, true); assert.equal(m.state.paused, false);
  assert.deepEqual(m.state.warnings, [], "no OBS warning");
  assert.deepEqual(reqs(m), ["StartRecord", "StopReplayBuffer", "PauseRecord", "ResumeRecord", "StartReplayBuffer"]);
  // and a save works again
  assert.equal((await link.saveReplay()).ok, true);
  link.close(); await m.close();
});

test("a buffer that was NOT running before the pause is not started after it", async () => {
  const { m, link } = await recording({ replay: false });
  const p = await link.pauseQuiet();
  assert.equal(p.replayWasOn, false); assert.equal(p.replay, null);
  const r = await link.resumeQuiet({ restartReplay: p.replayWasOn });
  assert.equal(r.replay, null);
  assert.equal(m.state.replay, false);
  assert.equal(reqs(m).includes("StartReplayBuffer") || reqs(m).includes("StopReplayBuffer"), false);
  assert.deepEqual(m.state.warnings, []);
  link.close(); await m.close();
});

test("the Kamera reloads during the break: a NEW link resumes and restarts the remembered buffer", async () => {
  const { m, link } = await recording();
  const p = await link.pauseQuiet(); link.close();          // (the page goes away; replayWasOn is kept in the log's meta in localStorage)
  const fresh = new ObsLink({ win: {}, url: m.url, password: PW }); await fresh.init();
  assert.equal(fresh.status().rec.paused, true); assert.equal(fresh.status().replay.active, false, "state read at connect");
  const r = await fresh.resumeQuiet({ restartReplay: p.replayWasOn });
  assert.equal(r.replay.ok, true); assert.equal(m.state.replay, true);
  assert.deepEqual(m.state.warnings, []);
  fresh.close(); await m.close();
});

test("an OBS reconnect during the pause: resume while disconnected fails cleanly, the restart works after the link is back", async () => {
  const { m, link } = await recording();
  const p = await link.pauseQuiet();
  m.kick();
  assert.ok(await until(() => link.status().ws.state !== "identified", 1000));
  const r = await link.resumeQuiet({ restartReplay: p.replayWasOn, waitMs: 200 });
  assert.equal(r.rec.ok, false);
  assert.equal(r.replay.ok, false);
  assert.equal(m.state.replay, false, "no buffer started while the recording is still paused");
  assert.ok(await until(() => link.status().ws.state === "identified", 3000), "reconnected");
  assert.equal((await link.resumeQuiet({ restartReplay: true })).replay.ok, true);
  assert.equal(m.state.paused, false); assert.equal(m.state.replay, true);
  assert.deepEqual(m.state.warnings, []);
  link.close(); await m.close();
});

test("OBS stopped recording during the pause: the buffer is not restarted (recNotRunning)", async () => {
  const { m, link } = await recording();
  await link.pauseQuiet();
  await link.stop(); assert.ok(await until(() => !link.status().rec.active));
  const r = await link.replayAfterResume({ waitMs: 200 });
  assert.equal(r.ok, false); assert.equal(r.why, "recNotRunning");
  assert.equal(m.state.replay, false);
  link.close(); await m.close();
});

test("obsstudio (level 5): stop buffer -> wait for its Stopped event -> pause; unpause -> wait for Unpaused -> start buffer", async () => {
  const listeners = new Map(), calls = [];
  const fire = (name) => { for (const fn of listeners.get(name) ?? []) fn({ type: name, detail: {} }); };
  const st = { recording: false, paused: false, replay: true, warnings: [] };
  const obsstudio = {
    getControlLevel: (cb) => cb(5),
    getStatus: (cb) => cb({ recording: st.recording, paused: st.paused, replaybuffer: st.replay }),
    startRecording: () => { calls.push("start"); st.recording = true; setTimeout(() => fire("obsRecordingStarted"), 5); },
    pauseRecording: () => { calls.push("pause"); if (st.replay) st.warnings.push("pause"); st.paused = true; setTimeout(() => fire("obsRecordingPaused"), 5); },
    unpauseRecording: () => { calls.push("unpause"); setTimeout(() => { st.paused = false; fire("obsRecordingUnpaused"); }, 150); },
    stopReplayBuffer: () => { calls.push("replayStop"); setTimeout(() => fire("obsReplaybufferStopping"), 5); setTimeout(() => { st.replay = false; fire("obsReplaybufferStopped"); }, 250); },
    startReplayBuffer: () => { calls.push("replayStart"); if (st.paused) st.warnings.push("replayStart"); st.replay = true; setTimeout(() => fire("obsReplaybufferStarted"), 5); }
  };
  const win = { obsstudio, addEventListener: (n, fn) => (listeners.get(n) ?? listeners.set(n, []).get(n)).push(fn), removeEventListener: () => {} };
  const link = new ObsLink({ win, mode: "obsstudio", url: "" }); await link.init();
  assert.equal(link.status().replay.active, true);
  await link.start(); assert.ok(await until(() => link.status().rec.active));
  const p = await link.pauseQuiet();
  assert.equal(p.replayWasOn, true); assert.equal(p.replay.via, "obsstudio"); assert.equal(p.replay.stopped, true);
  const r = await link.resumeQuiet({ restartReplay: true });
  assert.equal(r.replay.ok, true);
  assert.deepEqual(calls, ["start", "replayStop", "pause", "unpause", "replayStart"]);
  assert.deepEqual(st.warnings, [], "no OBS warning");
  link.close();
});

test("ReplayPlanner.cancel drops a pending save (a pause stops the buffer)", () => {
  const rp = new ReplayPlanner({ delay: 3000, gap: 20000 });
  assert.equal(rp.moment("kill", 0), true);
  assert.equal(rp.cancel(), true);
  assert.equal(rp.take(5000), null);
  assert.equal(rp.cancel(), false);
});
