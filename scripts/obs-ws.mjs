/**
 * A small obs-websocket v5 client (no dependency; protocol: github.com/obsproject/obs-websocket docs/generated/protocol.md).
 * Runs in the browser and in Node 22 (global WebSocket + crypto.subtle). The password is only used to answer the challenge;
 * it is never logged, stored here or sent anywhere but as the hashed `authentication` string.
 *
 *   const ws = new ObsWs({ url: "ws://127.0.0.1:4455", password, WebSocketImpl, onEvent, onState });
 *   await ws.connect();  await ws.request("StartRecord");  ws.close();
 * Ops: 0 Hello, 1 Identify, 2 Identified, 5 Event, 6 Request, 7 RequestResponse.
 */
export const OP = Object.freeze({ Hello: 0, Identify: 1, Identified: 2, Reidentify: 3, Event: 5, Request: 6, RequestResponse: 7, RequestBatch: 8, RequestBatchResponse: 9 });
/** Event subscription bits we need: General (1) | Config (2) | Scenes (4) | Outputs (64). */
export const SUBS = 1 | 2 | 4 | 64;

const b64 = (buf) => {
  const bytes = new Uint8Array(buf);
  let s = ""; for (const b of bytes) s += String.fromCharCode(b);
  return globalThis.btoa(s);          // (browsers and Node 16+ both have btoa)
};
async function sha256b64(text, subtle) { return b64(await subtle.digest("SHA-256", new TextEncoder().encode(text))); }
/** obs-websocket auth: base64(sha256(base64(sha256(password + salt)) + challenge)). */
export async function authString(password, salt, challenge, subtle = globalThis.crypto?.subtle) {
  const secret = await sha256b64(password + salt, subtle);
  return sha256b64(secret + challenge, subtle);
}

export class ObsWs {
  constructor({ url = "ws://127.0.0.1:4455", password = "", WebSocketImpl = globalThis.WebSocket, subtle = globalThis.crypto?.subtle, onEvent = null, onState = null, timeout = 6000 } = {}) {
    this.url = url; this.#password = password ?? ""; this.WS = WebSocketImpl; this.subtle = subtle;
    this.onEvent = onEvent; this.onState = onState; this.timeout = timeout;
    this.ws = null; this.state = "closed"; this.error = null; this.version = null; this.rpc = null;
    this.pending = new Map(); this.nextId = 1;
  }
  #password;
  setPassword(p) { this.#password = p ?? ""; }
  get identified() { return this.state === "identified"; }
  #set(state, error = null) { this.state = state; this.error = error; try { this.onState?.(state, error); } catch { /* listener */ } }

  /** Opens and identifies. Resolves true, or rejects with an Error whose .code is "auth" | "closed" | "timeout" | "unreachable". */
  connect() {
    if (this.ws && (this.state === "identified" || this.state === "connecting")) return this.ready ?? Promise.resolve(true);
    this.#set("connecting");
    this.ready = new Promise((resolve, reject) => {
      let done = false;
      const fail = (code, msg) => { if (done) return; done = true; clearTimeout(tm); const e = new Error(msg); e.code = code; this.#set("error", code); try { ws.close(); } catch { /* */ } reject(e); };
      const tm = setTimeout(() => fail("timeout", "obs-websocket: no Hello/Identified in time"), this.timeout);
      let ws;
      try { ws = new this.WS(this.url); } catch (e) { clearTimeout(tm); done = true; this.#set("error", "unreachable"); const er = new Error(String(e?.message ?? e)); er.code = "unreachable"; reject(er); return; }
      this.ws = ws;
      ws.onerror = () => fail("unreachable", "obs-websocket: connection error");
      ws.onclose = (ev) => {
        for (const [, p] of this.pending) p.reject(Object.assign(new Error("obs-websocket closed"), { code: "closed" }));
        this.pending.clear();
        if (!done) fail(ev?.code === 4009 ? "auth" : "closed", `obs-websocket closed (${ev?.code ?? "?"})`);
        else if (this.ws === ws) { this.ws = null; this.#set("closed", ev?.code === 4009 || this.error === "auth" ? "auth" : null); }   // (a refusal of our own keeps its reason)
      };
      ws.onmessage = async (m) => {
        let msg; try { msg = JSON.parse(typeof m.data === "string" ? m.data : new TextDecoder().decode(m.data)); } catch { return; }
        const d = msg?.d ?? {};
        if (msg.op === OP.Hello) {
          this.version = d.obsWebSocketVersion ?? null; this.rpc = d.rpcVersion ?? 1;
          const id = { rpcVersion: 1, eventSubscriptions: SUBS };
          if (d.authentication) {
            if (!this.#password) return fail("auth", "obs-websocket: a password is required");
            try { id.authentication = await authString(this.#password, d.authentication.salt, d.authentication.challenge, this.subtle); }
            catch { return fail("auth", "obs-websocket: hashing failed"); }
          }
          ws.send(JSON.stringify({ op: OP.Identify, d: id }));
        } else if (msg.op === OP.Identified) {
          if (done) return; done = true; clearTimeout(tm); this.rpc = d.negotiatedRpcVersion ?? this.rpc; this.#set("identified"); resolve(true);
        } else if (msg.op === OP.Event) {
          try { this.onEvent?.(d.eventType, d.eventData ?? {}); } catch { /* listener */ }
        } else if (msg.op === OP.RequestResponse) {
          const p = this.pending.get(d.requestId); if (!p) return;
          this.pending.delete(d.requestId); clearTimeout(p.tm);
          const st = d.requestStatus ?? {};
          if (st.result) p.resolve(d.responseData ?? {});
          else p.reject(Object.assign(new Error(`${d.requestType}: ${st.comment ?? "failed"} (${st.code ?? "?"})`), { code: st.code ?? 0, request: d.requestType }));
        }
      };
    });
    return this.ready;
  }

  /** One request -> responseData (rejects with .code = the obs-websocket status code). */
  request(requestType, requestData = undefined) {
    if (!this.ws || this.state !== "identified") return Promise.reject(Object.assign(new Error("obs-websocket not connected"), { code: "closed" }));
    const requestId = `r${this.nextId++}`;
    return new Promise((resolve, reject) => {
      const tm = setTimeout(() => { this.pending.delete(requestId); reject(Object.assign(new Error(`${requestType}: timeout`), { code: "timeout" })); }, this.timeout);
      this.pending.set(requestId, { resolve, reject, tm });
      this.ws.send(JSON.stringify({ op: OP.Request, d: { requestType, requestId, ...(requestData ? { requestData } : {}) } }));
    });
  }
  close() { const ws = this.ws; this.ws = null; try { ws?.close(1000); } catch { /* */ } this.#set("closed"); }
}
