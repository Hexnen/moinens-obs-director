import { ObsWs } from "./obs-ws.mjs";

/**
 * THE OBS LINK (runs only on the Kamera client). Two ways to OBS on this PC:
 *  (a) window.obsstudio - the page runs as an OBS Browser Source. Record start/stop/pause need the source's "Page permissions" =
 *      Full access (control level 5); no password, no network. No chapters, no source toggling.
 *  (b) obs-websocket v5 on ws://127.0.0.1:4455 (password in a CLIENT setting of the Kamera). Everything incl. chapters (Hybrid MP4).
 * mode: "auto" (studio for recording when level >= 5, websocket for the rest and as fallback), "obsstudio", "websocket", "off".
 * Without either the link is "dry": commands answer { ok: false, why: "noObs" } and the module still keeps its event log.
 * Pure of Foundry: the window, the WebSocket class and crypto.subtle are injected (tests use a stub and a mock server).
 */
export const LEVEL_RECORD = 5;
const STUDIO_EVENTS = {
  obsRecordingStarted: { active: true, paused: false }, obsRecordingStopped: { active: false, paused: false },
  obsRecordingPaused: { paused: true }, obsRecordingUnpaused: { paused: false }
};
/** obsstudio control levels (obs-browser README): 2 read scenes, 3 save the replay buffer, 4 start/stop it and switch scenes. */
export const LEVEL_SCENES_READ = 2, LEVEL_REPLAY_SAVE = 3, LEVEL_CONTROL = 4;

export class ObsLink {
  constructor({ win = globalThis.window, mode = "auto", url = "ws://127.0.0.1:4455", password = "", WebSocketImpl = globalThis.WebSocket, subtle = globalThis.crypto?.subtle,
    onChange = null, retryMs = 2000, retryMax = 30000, timeout = 6000, timers = globalThis } = {}) {
    this.win = win; this.mode = mode; this.url = url; this.WS = WebSocketImpl; this.subtle = subtle;
    this.onChange = onChange; this.retryMs = retryMs; this.retryMax = retryMax; this.timeout = timeout; this.timers = timers;
    this.studio = { present: false, level: null, version: null };
    this.rec = { active: false, paused: false, path: null, changedAt: null };
    this.scene = null;
    this.replay = { active: false, last: null, savedAt: null, phase: null };
    this.ws = null; this.wsTry = 0; this.wsTimer = 0; this.closed = false;
    this.#password = password ?? "";
    this.listeners = [];
  }
  #password;

  get useStudio() { return this.mode !== "websocket" && this.mode !== "off" && this.studio.present; }
  get useWs() { return this.mode === "websocket" || this.mode === "auto"; }
  get wsReady() { return !!this.ws?.identified; }
  get canRecordStudio() { return this.useStudio && (this.studio.level ?? 0) >= LEVEL_RECORD; }
  get dry() { return !this.canRecordStudio && !this.wsReady; }

  #changed(what) { try { this.onChange?.(what, this.status()); } catch { /* listener */ } }

  async init() {
    if (this.mode === "off") return this.status();
    const o = this.win?.obsstudio;
    if (o && this.mode !== "websocket") {
      this.studio.present = true; this.studio.version = o.pluginVersion ?? null;
      this.studio.level = await this.#studioCall("getControlLevel", 1500);
      for (const [ev, patch] of Object.entries(STUDIO_EVENTS)) {
        const fn = () => { Object.assign(this.rec, patch, { changedAt: Date.now() }); this.#changed("rec"); };
        this.win.addEventListener?.(ev, fn); this.listeners.push([ev, fn]);
      }
      const sc = (e) => { this.scene = e?.detail?.name ?? this.scene; this.#changed("scene"); };
      this.win.addEventListener?.("obsSceneChanged", sc); this.listeners.push(["obsSceneChanged", sc]);
      const rb = { obsReplaybufferStarted: () => { this.replay.active = true; this.replay.phase = "STARTED"; },
        obsReplaybufferStopping: () => { this.replay.phase = "STOPPING"; },
        obsReplaybufferStopped: () => { this.replay.active = false; this.replay.phase = "STOPPED"; },
        obsReplaybufferSaved: () => { this.replay.savedAt = Date.now(); } };
      for (const [ev, f] of Object.entries(rb)) { const fn = () => { f(); this.#changed("replay"); }; this.win.addEventListener?.(ev, fn); this.listeners.push([ev, fn]); }
      const st = await this.#studioCall("getStatus", 1500);
      if (st && typeof st === "object") { this.rec.active = !!st.recording; this.rec.paused = !!st.recordingPaused || !!st.paused; this.replay.active = !!st.replaybuffer; }
      if ((this.studio.level ?? 0) >= LEVEL_SCENES_READ) { const cs = await this.#studioCall("getCurrentScene", 1500); if (cs?.name) this.scene = cs.name; }
    }
    if (this.useWs && this.url) await this.#connectWs();
    this.#changed("init");
    return this.status();
  }

  /** obsstudio uses callbacks; -> a promise with a timeout (null on timeout / missing function). */
  #studioCall(name, ms = 1500, ...args) {
    const o = this.win?.obsstudio;
    if (typeof o?.[name] !== "function") return Promise.resolve(null);
    return new Promise((resolve) => {
      const tm = this.timers.setTimeout(() => resolve(null), ms);
      try { o[name]((v) => { this.timers.clearTimeout(tm); resolve(v ?? null); }, ...args); } catch { this.timers.clearTimeout(tm); resolve(null); }
    });
  }

  async #connectWs() {
    if (this.closed || !this.useWs) return false;
    this.ws?.close();
    const ws = this.ws = new ObsWs({ url: this.url, password: this.#password, WebSocketImpl: this.WS, subtle: this.subtle, timeout: this.timeout,
      onEvent: (type, data) => this.#onWsEvent(type, data),
      onState: (state, error) => { this.#changed("ws"); if (state === "closed" && error !== "auth" && this.ws === ws && !this.closed) this.#retry(); } });
    try {
      await ws.connect();
      this.wsTry = 0;
      try { const r = await ws.request("GetRecordStatus"); this.rec.active = !!r.outputActive; this.rec.paused = !!r.outputPaused; } catch { /* old OBS */ }
      try { const r = await ws.request("GetCurrentProgramScene"); this.scene = r.sceneName ?? r.currentProgramSceneName ?? this.scene; } catch { /* */ }
      try { const r = await ws.request("GetReplayBufferStatus"); this.replay.active = !!r.outputActive; } catch { /* no replay buffer configured */ }
      this.#changed("ws");
      return true;
    } catch (e) {
      if (e.code !== "auth") this.#retry();       // a wrong password does not hammer OBS: it waits for setPassword / reconnect
      this.#changed("ws");
      return false;
    }
  }
  #retry() {
    if (this.closed || this.wsTimer) return;
    const ms = Math.min(this.retryMax, this.retryMs * 2 ** Math.min(6, this.wsTry++));
    this.wsTimer = this.timers.setTimeout(() => { this.wsTimer = 0; this.#connectWs(); }, ms);
  }
  reconnect({ url, password, mode } = {}) {
    if (url !== undefined) this.url = url;
    if (password !== undefined) this.#password = password ?? "";
    if (mode !== undefined) this.mode = mode;
    this.timers.clearTimeout(this.wsTimer); this.wsTimer = 0; this.wsTry = 0;
    return this.#connectWs();
  }
  #onWsEvent(type, d) {
    if (type === "RecordStateChanged") {
      const s = d.outputState ?? "";
      if (s.endsWith("STARTED")) Object.assign(this.rec, { active: true, paused: false, path: d.outputPath ?? this.rec.path });
      else if (s.endsWith("STOPPED")) Object.assign(this.rec, { active: false, paused: false, path: d.outputPath ?? this.rec.path });
      else if (s.endsWith("PAUSED")) this.rec.paused = true;
      else if (s.endsWith("RESUMED")) this.rec.paused = false;
      else return;
      this.rec.changedAt = Date.now(); this.#changed("rec");
    } else if (type === "RecordFileChanged") { this.rec.path = d.newOutputPath ?? this.rec.path; this.#changed("rec"); }
    else if (type === "CurrentProgramSceneChanged") { this.scene = d.sceneName ?? this.scene; this.#changed("scene"); }
    else if (type === "ReplayBufferStateChanged") {
      // (obs-websocket sends outputActive false already for STARTING / STOPPING: the buffer counts as stopped only on STOPPED, as OBS's own
      //  "replay buffer active" flag that decides the pause warning is cleared only then)
      const s = String(d.outputState ?? "").replace(/^OBS_WEBSOCKET_OUTPUT_/, "");
      this.replay.phase = s || null;
      if (s === "STARTED") this.replay.active = true;
      else if (s === "STOPPED") this.replay.active = false;
      else if (!s) this.replay.active = !!d.outputActive;
      this.#changed("replay");
    }
    else if (type === "ReplayBufferSaved") { this.replay.last = d.savedReplayPath ?? this.replay.last; this.replay.savedAt = Date.now(); this.#changed("replay"); }
    else if (type === "ExitStarted") { this.#changed("exit"); }
  }

  async #record(studioFn, wsReq) {
    if (this.canRecordStudio) {
      try { this.win.obsstudio[studioFn](); return { ok: true, via: "obsstudio" }; } catch (e) { if (!this.wsReady) return { ok: false, via: "obsstudio", why: String(e?.message ?? e) }; }
    }
    if (this.wsReady) {
      try { const r = await this.ws.request(wsReq); if (r?.outputPath) this.rec.path = r.outputPath; return { ok: true, via: "websocket", data: r }; }
      catch (e) { return { ok: false, via: "websocket", why: e.message, code: e.code }; }
    }
    return { ok: false, via: null, why: this.studio.present ? "studioLevel" : "noObs" };
  }
  start() { return this.#record("startRecording", "StartRecord"); }
  stop() { return this.#record("stopRecording", "StopRecord"); }
  pause() { return this.#record("pauseRecording", "PauseRecord"); }
  resume() { return this.#record("unpauseRecording", "ResumeRecord"); }

  /** A chapter marker in the recording (obs-websocket 5.5+, Hybrid MP4 only). The event log keeps it either way. */
  async chapter(name) {
    if (!this.wsReady) return { ok: false, via: null, why: "noWebsocket" };
    try { await this.ws.request("CreateRecordChapter", { chapterName: String(name ?? "").slice(0, 120) }); return { ok: true, via: "websocket" }; }
    catch (e) { return { ok: false, via: "websocket", why: e.message, code: e.code }; }
  }
  async setScene(name) {
    if (this.useStudio && (this.studio.level ?? 0) >= 4 && typeof this.win.obsstudio.setCurrentScene === "function") { try { this.win.obsstudio.setCurrentScene(name); return { ok: true, via: "obsstudio" }; } catch { /* */ } }
    if (this.wsReady) { try { await this.ws.request("SetCurrentProgramScene", { sceneName: name }); return { ok: true, via: "websocket" }; } catch (e) { return { ok: false, via: "websocket", why: e.message }; } }
    return { ok: false, via: null, why: "noObs" };
  }
  /** The replay buffer: start it (if OBS has one configured) / save it now. { ok, via, why? }; why "replayOff" = the buffer is not running. */
  async startReplay() {
    if (this.replay.active) return { ok: true, via: null, already: true };
    // (OBS shows a modal "cannot save replays while the recording is paused" when the buffer runs during a pause: never start it then)
    if (this.rec.active && this.rec.paused) return { ok: false, via: null, why: "recPaused" };
    if (this.useStudio && (this.studio.level ?? 0) >= LEVEL_CONTROL && typeof this.win.obsstudio.startReplayBuffer === "function") {
      try { this.win.obsstudio.startReplayBuffer(); this.replay.active = true; return { ok: true, via: "obsstudio" }; } catch { /* websocket next */ }
    }
    if (this.wsReady) {
      try { await this.ws.request("StartReplayBuffer"); this.replay.active = true; return { ok: true, via: "websocket" }; }
      catch (e) { return { ok: false, via: "websocket", why: e.message, code: e.code }; }
    }
    return { ok: false, via: null, why: "noObs" };
  }
  async saveReplay() {
    if (this.wsReady) {
      try { await this.ws.request("SaveReplayBuffer"); return { ok: true, via: "websocket" }; }
      catch (e) { if (!this.replay.active || /not active/i.test(e.message)) return { ok: false, via: "websocket", why: "replayOff", code: e.code }; return { ok: false, via: "websocket", why: e.message, code: e.code }; }
    }
    if (this.useStudio && (this.studio.level ?? 0) >= LEVEL_REPLAY_SAVE && typeof this.win.obsstudio.saveReplayBuffer === "function") {
      if (!this.replay.active) return { ok: false, via: "obsstudio", why: "replayOff" };
      try { this.win.obsstudio.saveReplayBuffer(); return { ok: true, via: "obsstudio" }; } catch (e) { return { ok: false, via: "obsstudio", why: String(e?.message ?? e) }; }
    }
    return { ok: false, via: null, why: "noObs" };
  }
  /**
   * Stop the replay buffer and wait (at most `waitMs`) until OBS reports it STOPPED: OBS's pause warning looks at that flag, so a pause
   * sent while the buffer is still stopping would still raise the modal. { ok, via, already?, stopped (the buffer is off now) }.
   */
  async stopReplay({ waitMs = 4000 } = {}) {
    if (!this.replay.active) return { ok: true, via: null, already: true, stopped: true };
    let r = null;
    if (this.useStudio && (this.studio.level ?? 0) >= LEVEL_CONTROL && typeof this.win.obsstudio.stopReplayBuffer === "function") {
      try { this.win.obsstudio.stopReplayBuffer(); r = { ok: true, via: "obsstudio" }; } catch { /* websocket next */ }
    }
    if (!r && this.wsReady) {
      try { await this.ws.request("StopReplayBuffer"); r = { ok: true, via: "websocket" }; }
      catch (e) {
        if (/not active/i.test(e.message)) { this.replay.active = false; return { ok: true, via: "websocket", already: true, stopped: true }; }
        return { ok: false, via: "websocket", why: e.message, code: e.code, stopped: false };
      }
    }
    if (!r) return { ok: false, via: null, why: this.studio.present ? "studioLevel" : "noObs", stopped: false };
    if (!(await this.#until(() => !this.replay.active, waitMs))) await this.refreshReplay();   // (no event came: ask OBS)
    return { ...r, stopped: !this.replay.active };
  }
  /** Re-read whether the replay buffer runs. */
  async refreshReplay() {
    if (this.wsReady) { try { const r = await this.ws.request("GetReplayBufferStatus"); this.replay.active = !!r.outputActive; } catch { /* no buffer configured */ } }
    else if (this.useStudio) { const st = await this.#studioCall("getStatus", 1500); if (st && typeof st === "object") this.replay.active = !!st.replaybuffer; }
    return this.replay.active;
  }
  /** Resolves true as soon as `fn()` holds (checked every 50 ms), false after `ms`. */
  async #until(fn, ms) {
    const t0 = Date.now();
    while (!fn()) { if (Date.now() - t0 >= ms) return false; await new Promise((res) => this.timers.setTimeout(res, 50)); }
    return true;
  }

  /**
   * P10 / D245: pause the recording WITHOUT OBS's modal "cannot save replays while the recording is paused" (one per pause, they pile
   * up and block closing OBS). A running replay buffer is stopped first (its content is lost: accepted by the owner), then the
   * recording pauses. -> { rec: the pause result, replayWasOn, replay: the stop result or null }. The caller remembers `replayWasOn`
   * (across a reload) and passes it to resumeQuiet().
   */
  async pauseQuiet() {
    const replayWasOn = !!this.replay.active;
    const replay = replayWasOn ? await this.stopReplay() : null;
    const rec = await this.pause();
    // (obsstudio's pause returns before OBS pauses: wait for the state, so a quick resume cannot read a stale "running" and skip a step)
    if (rec.ok && !(await this.#until(() => this.rec.paused, 2000))) await this.refresh();
    return { rec, replayWasOn, replay };
  }
  /**
   * Resume the recording; when `restartReplay` (the buffer ran before the pause) start the buffer again, but only once OBS reports the
   * recording active and not paused (at most `waitMs`). -> { rec, replay: the start result | { ok: false, why } | null }.
   */
  async resumeQuiet({ restartReplay = false, waitMs = 4000 } = {}) {
    const rec = await this.resume();
    return { rec, replay: restartReplay ? await this.replayAfterResume({ waitMs }) : null };
  }
  /** Start the replay buffer again after a pause, once the recording runs (not paused). { ok, why: "recNotRunning" when it does not }. */
  async replayAfterResume({ waitMs = 4000 } = {}) {
    const running = () => this.rec.active && !this.rec.paused;
    if (!(await this.#until(running, waitMs))) await this.refresh();
    if (!running()) return { ok: false, via: null, why: "recNotRunning" };
    return this.startReplay();
  }
  /** OBS's scene names (for the GM's settings check), or null when OBS cannot tell. */
  async sceneNames() {
    if (this.wsReady) { try { const r = await this.ws.request("GetSceneList"); return (r.scenes ?? []).map((x) => x.sceneName).filter(Boolean).reverse(); } catch { /* */ } }
    if (this.useStudio && (this.studio.level ?? 0) >= LEVEL_SCENES_READ) { const r = await this.#studioCall("getScenes", 1500); if (Array.isArray(r)) return r.map(String); }
    return null;
  }

  /** Re-read the recording state from OBS (after a reload of the Kamera page). */
  async refresh() {
    if (this.wsReady) { try { const r = await this.ws.request("GetRecordStatus"); this.rec.active = !!r.outputActive; this.rec.paused = !!r.outputPaused; } catch { /* */ } }
    else if (this.useStudio) { const st = await this.#studioCall("getStatus", 1500); if (st) { this.rec.active = !!st.recording; this.rec.paused = !!st.recordingPaused || !!st.paused; } }
    return this.status();
  }

  status() {
    return {
      mode: this.mode, dry: this.dry,
      studio: { ...this.studio },
      ws: { state: this.ws?.state ?? "closed", error: this.ws?.error ?? null, version: this.ws?.version ?? null, url: this.url },
      rec: { ...this.rec }, scene: this.scene, replay: { ...this.replay },
      can: { record: this.canRecordStudio || this.wsReady, chapter: this.wsReady,
        scene: this.wsReady || (this.useStudio && (this.studio.level ?? 0) >= LEVEL_CONTROL),
        replay: this.wsReady || (this.useStudio && (this.studio.level ?? 0) >= LEVEL_REPLAY_SAVE) }
    };
  }
  close() {
    this.closed = true; this.timers.clearTimeout(this.wsTimer);
    for (const [ev, fn] of this.listeners) this.win?.removeEventListener?.(ev, fn);
    this.listeners = []; this.ws?.close();
  }
}
