/**
 * A MOCK obs-websocket v5 server (node built-ins only: a minimal RFC 6455 server over node:http). For the Node tests and for the live
 * lane test (the Kamera page connects to it instead of a real OBS). It never touches a real OBS.
 *   node dev/mock-obs.mjs [port=44555] [password]          run until Ctrl+C; prints every request it gets
 *   import { startMockObs } from "./mock-obs.mjs"; const m = await startMockObs({ port: 0, password: "x" }); ... await m.close();
 * Supports: Hello/Identify (with or without auth), StartRecord, StopRecord, PauseRecord, ResumeRecord, GetRecordStatus,
 * CreateRecordChapter (fails with 501-like code when `hybrid: false`), GetCurrentProgramScene, SetCurrentProgramScene (600 for a scene it
 * does not have), GetSceneList, GetReplayBufferStatus, StartReplayBuffer, StopReplayBuffer, SaveReplayBuffer (501 when the buffer is off),
 * GetLastReplayBufferReplay, and emits RecordStateChanged / CurrentProgramSceneChanged / ReplayBufferStateChanged / ReplayBufferSaved
 * events to identified clients that subscribed to them.
 * Options: { scenes: [names] (default Kamera, Walka, Przerwa, Spektakl, Odsłona), replay: true = the buffer runs from the start, replayStopMs: the buffer's
 * STOPPING -> STOPPED delay }. `state.warnings` collects what would raise OBS's modal "cannot save replays while the recording is paused"
 * (a PauseRecord while the buffer is not yet STOPPED, a StartReplayBuffer while the recording is paused).
 */
import http from "node:http";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const sha256b64 = (s) => crypto.createHash("sha256").update(s).digest("base64");

function encode(text, opcode = 1) {
  const p = Buffer.from(text);
  const len = p.length;
  const head = len < 126 ? Buffer.from([0x80 | opcode, len]) : len < 65536 ? Buffer.from([0x80 | opcode, 126, len >> 8, len & 255]) : (() => { const b = Buffer.alloc(10); b[0] = 0x80 | opcode; b[1] = 127; b.writeBigUInt64BE(BigInt(len), 2); return b; })();
  return Buffer.concat([head, p]);
}
/** Parses complete frames out of `buf` -> { frames: [{ op, data }], rest }. */
function decode(buf) {
  const frames = [];
  let o = 0;
  while (buf.length - o >= 2) {
    const op = buf[o] & 15, masked = !!(buf[o + 1] & 128);
    let len = buf[o + 1] & 127, h = 2;
    if (len === 126) { if (buf.length - o < 4) break; len = buf.readUInt16BE(o + 2); h = 4; }
    else if (len === 127) { if (buf.length - o < 10) break; len = Number(buf.readBigUInt64BE(o + 2)); h = 10; }
    const mk = masked ? 4 : 0;
    if (buf.length - o < h + mk + len) break;
    const mask = masked ? buf.subarray(o + h, o + h + 4) : null;
    const data = Buffer.from(buf.subarray(o + h + mk, o + h + mk + len));
    if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
    frames.push({ op, data });
    o += h + mk + len;
  }
  return { frames, rest: buf.subarray(o) };
}

export async function startMockObs({ port = 44555, host = "127.0.0.1", password = "", hybrid = true, version = "5.6.0", log = null,
  scenes = ["Kamera", "Walka", "Przerwa", "Spektakl", "Odsłona"], replay = false, replayStopMs = 0 } = {}) {
  const state = { active: false, paused: false, scene: scenes[0] ?? "Kamera", scenes: [...scenes], sceneLog: [], replay: !!replay, replays: [],
    replayStopping: false, warnings: [],
    requests: [], chapters: [], clients: new Set(), file: 0 };
  const server = http.createServer((req, res) => { res.writeHead(426); res.end("websocket only"); });
  server.on("upgrade", (req, sock) => {
    const key = req.headers["sec-websocket-key"];
    if (!key) { sock.destroy(); return; }
    const accept = crypto.createHash("sha1").update(key + GUID).digest("base64");
    const proto = String(req.headers["sec-websocket-protocol"] ?? "").split(",").map((s) => s.trim()).find((p) => p === "obswebsocket.json");
    sock.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`, ...(proto ? [`Sec-WebSocket-Protocol: ${proto}`] : []), "", ""].join("\r\n"));
    const c = { sock, identified: false, subs: 0, origin: req.headers.origin ?? null };
    const send = (obj) => { try { sock.write(encode(JSON.stringify(obj))); } catch { /* gone */ } };
    const close = (code, reason = "") => { const b = Buffer.alloc(2 + Buffer.byteLength(reason)); b.writeUInt16BE(code, 0); b.write(reason, 2); try { sock.write(encode(b, 8)); } catch { /* */ } sock.end(); };
    c.send = send;
    state.clients.add(c);
    const salt = crypto.randomBytes(16).toString("base64"), challenge = crypto.randomBytes(16).toString("base64");
    send({ op: 0, d: { obsWebSocketVersion: version, rpcVersion: 1, ...(password ? { authentication: { challenge, salt } } : {}) } });
    let buf = Buffer.alloc(0);
    sock.on("data", (chunk) => {
      const r = decode(Buffer.concat([buf, chunk])); buf = r.rest;
      for (const f of r.frames) {
        if (f.op === 8) { sock.end(); return; }
        if (f.op === 9) { sock.write(encode(f.data, 10)); continue; }
        if (f.op !== 1) continue;
        let msg; try { msg = JSON.parse(f.data.toString("utf8")); } catch { close(4002, "bad json"); return; }
        if (msg.op === 1) {
          if (password) {
            const want = sha256b64(sha256b64(password + salt) + challenge);
            if (msg.d?.authentication !== want) { close(4009, "Authentication failed."); return; }
          }
          c.identified = true; c.subs = msg.d?.eventSubscriptions ?? 0;
          send({ op: 2, d: { negotiatedRpcVersion: 1 } });
        } else if (msg.op === 6) {
          if (!c.identified) { close(4007, "Not identified"); return; }
          handle(c, msg.d);
        }
      }
    });
    sock.on("close", () => state.clients.delete(c));
    sock.on("error", () => state.clients.delete(c));
  });

  const event = (type, data, bit = 64) => { for (const c of state.clients) if (c.identified && (c.subs & bit)) c.send({ op: 5, d: { eventType: type, eventIntent: bit, eventData: data } }); };
  const recEvent = (outputState, outputPath = null) => event("RecordStateChanged", { outputActive: state.active, outputState, outputPath });
  function handle(c, d) {
    const { requestType: t, requestId, requestData = {} } = d ?? {};
    state.requests.push({ t, data: requestData });
    log?.(`request ${t} ${JSON.stringify(requestData)}`);
    const ok = (responseData = {}) => c.send({ op: 7, d: { requestType: t, requestId, requestStatus: { result: true, code: 100 }, responseData } });
    const bad = (code, comment) => c.send({ op: 7, d: { requestType: t, requestId, requestStatus: { result: false, code, comment } } });
    switch (t) {
      case "GetVersion": return ok({ obsVersion: "mock", obsWebSocketVersion: version, rpcVersion: 1 });
      case "GetRecordStatus": return ok({ outputActive: state.active, outputPaused: state.paused, outputTimecode: "00:00:00.000", outputDuration: 0, outputBytes: 0 });
      case "StartRecord":
        if (state.active) return bad(500, "Recording is already active.");
        state.active = true; state.paused = false; ok(); recEvent("OBS_WEBSOCKET_OUTPUT_STARTING"); return recEvent("OBS_WEBSOCKET_OUTPUT_STARTED", `C:/mock/rec-${++state.file}.mp4`);
      case "StopRecord": {
        if (!state.active) return bad(501, "Recording is not active.");
        const path = `C:/mock/rec-${state.file}.mp4`; state.active = false; state.paused = false; ok({ outputPath: path }); return recEvent("OBS_WEBSOCKET_OUTPUT_STOPPED", path);
      }
      case "PauseRecord":
        if (!state.active || state.paused) return bad(501, "Not active or already paused.");
        state.paused = true;
        if (state.replay) state.warnings.push("pause");        // real OBS: the modal "cannot save replays while the recording is paused"
        ok(); return recEvent("OBS_WEBSOCKET_OUTPUT_PAUSED");
      case "ResumeRecord": if (!state.paused) return bad(501, "Not paused."); state.paused = false; ok(); return recEvent("OBS_WEBSOCKET_OUTPUT_RESUMED");
      case "CreateRecordChapter":
        if (!state.active) return bad(501, "Recording is not active.");
        if (!hybrid) return bad(702, "The current recording output does not support chapter markers.");
        state.chapters.push(requestData.chapterName ?? ""); return ok();
      case "GetCurrentProgramScene": return ok({ sceneName: state.scene, currentProgramSceneName: state.scene });
      case "SetCurrentProgramScene":
        if (!state.scenes.includes(requestData.sceneName)) return bad(600, `No source was found by the name of \`${requestData.sceneName}\`.`);
        state.scene = requestData.sceneName; state.sceneLog.push(state.scene); ok(); return event("CurrentProgramSceneChanged", { sceneName: state.scene }, 4);
      case "GetSceneList": return ok({ currentProgramSceneName: state.scene, scenes: state.scenes.map((n, i) => ({ sceneName: n, sceneIndex: state.scenes.length - 1 - i })).reverse() });
      case "GetReplayBufferStatus": return ok({ outputActive: state.replay });
      case "StartReplayBuffer":
        if (state.replay) return bad(500, "Replay buffer is already active.");
        state.replay = true;
        if (state.active && state.paused) state.warnings.push("replayStart");
        ok(); event("ReplayBufferStateChanged", { outputActive: false, outputState: "OBS_WEBSOCKET_OUTPUT_STARTING" });
        return event("ReplayBufferStateChanged", { outputActive: true, outputState: "OBS_WEBSOCKET_OUTPUT_STARTED" });
      case "StopReplayBuffer": {
        if (!state.replay || state.replayStopping) return bad(501, "Replay buffer is not active.");
        // (like OBS: the output stops asynchronously; until STOPPED the buffer still counts as active for the pause warning)
        state.replayStopping = true; ok(); event("ReplayBufferStateChanged", { outputActive: false, outputState: "OBS_WEBSOCKET_OUTPUT_STOPPING" });
        const done = () => { state.replay = false; state.replayStopping = false; event("ReplayBufferStateChanged", { outputActive: false, outputState: "OBS_WEBSOCKET_OUTPUT_STOPPED" }); };
        if (replayStopMs > 0) setTimeout(done, replayStopMs); else done();
        return;
      }
      case "SaveReplayBuffer": {
        if (!state.replay) return bad(501, "Replay buffer is not active.");
        const path = `C:/mock/replay-${state.replays.length + 1}.mp4`; state.replays.push(path); ok(); return event("ReplayBufferSaved", { savedReplayPath: path });
      }
      case "GetLastReplayBufferReplay": return state.replays.length ? ok({ savedReplayPath: state.replays.at(-1) }) : bad(604, "No replay saved yet.");
      default: return bad(204, `Unknown request type ${t}`);
    }
  }

  await new Promise((r) => server.listen(port, host, r));
  const actual = server.address().port;
  return {
    port: actual, url: `ws://${host}:${actual}`, state,
    /** drop every client (as OBS quitting would) */
    kick: () => { for (const c of state.clients) c.sock.destroy(); state.clients.clear(); },
    close: () => new Promise((r) => { for (const c of state.clients) c.sock.destroy(); server.close(() => r()); })
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url).replace(/\\/g, "/").toLowerCase() === process.argv[1].replace(/\\/g, "/").toLowerCase()) {
  const port = Number(process.argv[2] ?? 44555), password = process.argv[3] ?? "";
  const m = await startMockObs({ port, password, log: (s) => console.log(new Date().toISOString().slice(11, 23), s) });
  console.log(`mock obs-websocket on ${m.url} (auth ${password ? "on" : "off"})`);
  process.on("SIGINT", async () => { console.log(JSON.stringify({ requests: m.state.requests.length, chapters: m.state.chapters, scenes: m.state.sceneLog, replays: m.state.replays })); await m.close(); process.exit(0); });
}
