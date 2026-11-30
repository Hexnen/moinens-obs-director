/**
 * THE EVENT LOG (pure): what happened during one recording, timed on the RECORDING's clock (paused time left out, like OBS's own
 * timecode), plus the chapters. Saved as JSON next to the recording (the GM uploads it), and kept in the Kamera's localStorage while
 * recording so a reload (e.g. the technical-break unlock reloads players' pages) or a crash loses nothing.
 * Hybrid MP4 chapters are written by OBS only when the file is closed and are lost on a crash: this log is the durable copy.
 *   log.begin(meta, now) / pause(now) / resume(now) / end(now, extra) / add(kind, data, now) / chapter(name, now, via)
 * `now` = ms on any monotonic clock (Date.now() in the module, so a restored log continues across a reload).
 */
export const LOG_VERSION = 1;
const MAX_ENTRIES = 20000;

export class EventLog {
  constructor() { this.reset(); }
  reset() { this.data = null; }
  get open() { return !!this.data && this.data.endedAt === null; }
  get paused() { return !!this.data?.pausedAt; }

  begin(meta = {}, now = Date.now()) {
    this.data = { v: LOG_VERSION, id: `rec-${new Date(now).toISOString().replace(/[:.]/g, "-")}`, startedAt: now, endedAt: null, pausedAt: null, pausedMs: 0,
      pauses: [], meta: { ...meta }, chapters: [], entries: [], dropped: 0 };
    this.add("recStart", {}, now);
    return this.data.id;
  }
  /** ms of RECORDED time at `now` (paused spans excluded). */
  recMs(now = Date.now()) {
    const d = this.data; if (!d) return null;
    const until = d.pausedAt ?? (d.endedAt ?? now);
    return Math.max(0, Math.round(Math.min(until, now) - d.startedAt - d.pausedMs));
  }
  add(kind, data = {}, now = Date.now()) {
    const d = this.data; if (!d || d.endedAt !== null) return null;
    if (d.entries.length >= MAX_ENTRIES) { d.dropped++; return null; }
    const e = { t: this.recMs(now), at: new Date(now).toISOString(), ...data, kind, ...(d.pausedAt ? { paused: true } : {}) };   // (`kind` always the entry's own)
    d.entries.push(e);
    return e;
  }
  pause(now = Date.now(), why = "") {
    const d = this.data; if (!d || d.pausedAt || d.endedAt !== null) return false;
    this.add("pause", { why }, now); d.pausedAt = now; d.pauses.push({ from: this.recMs(now), why, at: new Date(now).toISOString() }); return true;
  }
  resume(now = Date.now(), why = "") {
    const d = this.data; if (!d || !d.pausedAt) return false;
    d.pausedMs += now - d.pausedAt; d.pausedAt = null; d.pauses.at(-1).ms = now - Date.parse(d.pauses.at(-1).at);
    this.add("resume", { why }, now); return true;
  }
  chapter(name, now = Date.now(), via = null) {
    const d = this.data; if (!d || d.endedAt !== null) return null;
    const c = { t: this.recMs(now), name: String(name ?? "").slice(0, 120), at: new Date(now).toISOString(), ...(via ? { obs: via } : {}) };
    d.chapters.push(c); this.add("chapter", { name: c.name }, now);
    return c;
  }
  end(now = Date.now(), extra = {}) {
    const d = this.data; if (!d || d.endedAt !== null) return null;
    if (d.pausedAt) this.resume(now, "end");
    this.add("recStop", extra, now); d.endedAt = now; Object.assign(d.meta, extra);
    return this.toJSON();
  }
  toJSON() { return this.data ? structuredClone(this.data) : null; }
  /** Restores an open log (a reload mid-recording). */
  restore(json) { if (json?.v === LOG_VERSION && Array.isArray(json.entries)) { this.data = json; return true; } return false; }
  /** "HH:MM:SS" of a recording time, for chapter lists. */
  static tc(ms) { const s = Math.floor((ms ?? 0) / 1000); return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n) => String(n).padStart(2, "0")).join(":"); }
}
