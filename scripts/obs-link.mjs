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

export class ObsLink {
  constructor({ win = globalThis.window, mode = "auto", url = "ws://127.0.0.1:4455", password = "", WebSocketImpl = globalThis.WebSocket, subtle = globalThis.crypto?.subtle,
    onChange = null, retryMs = 2000, retryMax = 30000, timeout = 6000, timers = globalThis } = {}) {
    this.win = win; this.mode = mode; this.url = url; this.WS = WebSocketImpl; this.subtle = subtle;
    this.onChange = onChange; this.retryMs = retryMs; this.retryMax = retryMax; this.timeout = timeout; this.timers = timers;
    this.studio = { present: false, level: null, version: null };
    this.rec = { active: false, paused: false, path: null, changedAt: null };
    this.scene = null;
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
      const st = await this.#studioCall("getStatus", 1500);
      if (st && typeof st === "object") { this.rec.active = !!st.recording; this.rec.paused = !!st.recordingPaused || !!st.paused; }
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
      onState: (state) => { this.#changed("ws"); if (state === "closed" && this.ws === ws && !this.closed) this.#retry(); } });
    try {
      await ws.connect();
      this.wsTry = 0;
      try { const r = await ws.request("GetRecordStatus"); this.rec.active = !!r.outputActive; this.rec.paused = !!r.outputPaused; } catch { /* old OBS */ }
      try { const r = await ws.request("GetCurrentProgramScene"); this.scene = r.sceneName ?? r.currentProgramSceneName ?? this.scene; } catch { /* */ }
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
      rec: { ...this.rec }, scene: this.scene,
      can: { record: this.canRecordStudio || this.wsReady, chapter: this.wsReady }
    };
  }
  close() {
    this.closed = true; this.timers.clearTimeout(this.wsTimer);
    for (const [ev, fn] of this.listeners) this.win?.removeEventListener?.(ev, fn);
    this.listeners = []; this.ws?.close();
  }
}
