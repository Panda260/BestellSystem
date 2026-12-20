// Sprachausgabe über einen Piper-HTTP-Server (Container "piper", siehe piper/Dockerfile).
// Gibt WAV-Audio zurück. Fällt Piper aus, wirft synth() – der Aufrufer nutzt dann die Browser-Stimme.
const crypto = require("crypto");
const { log: logLine } = require("./logger");

const DEFAULT_VOICE = "de_DE-thorsten-medium";
const TIMEOUT_MS = 8000;
const BACKOFF_MS = 15000; // nach einem Fehler nicht jede Durchsage erneut warten lassen
const CACHE_MAX = 40;

function createPiper({ url = process.env.PIPER_URL, defaultVoice = DEFAULT_VOICE } = {}) {
  const base = url ? String(url).replace(/\/+$/, "") : "";
  const cache = new Map(); // key → Buffer (LRU)
  const inflight = new Map(); // key → Promise (gleiche Anfrage nicht doppelt erzeugen)
  const state = { ok: null, error: null, lastMs: null, failedAt: 0 };
  let voicesCache = { at: 0, list: [] };

  function fail(err) {
    const first = state.ok !== false;
    state.ok = false;
    state.error = err.message || String(err);
    state.failedAt = Date.now();
    if (first) logLine("Piper", `nicht erreichbar: ${state.error} – Geräte sprechen mit der Browser-Stimme`);
  }

  function succeed(ms) {
    if (state.ok === false) logLine("Piper", "wieder erreichbar");
    state.ok = true;
    state.error = null;
    state.lastMs = ms;
  }

  // Tempo 0,7–1,3 (schneller > 1) → length_scale (kleiner = schneller)
  function lengthScale(rate) {
    const r = Number(rate);
    if (!Number.isFinite(r) || r <= 0) return 1;
    return Math.min(1.5, Math.max(0.7, 1 / r));
  }

  async function synth(text, { voice, rate } = {}) {
    if (!base) throw new Error("PIPER_URL nicht gesetzt");
    const msg = String(text ?? "").trim().slice(0, 400);
    if (!msg) throw new Error("kein Text");
    if (state.ok === false && Date.now() - state.failedAt < BACKOFF_MS) {
      throw new Error(`kürzlich ausgefallen (${state.error})`);
    }
    const v = voice || defaultVoice;
    const ls = Math.round(lengthScale(rate) * 100) / 100;
    const key = crypto.createHash("sha1").update(`${v}|${ls}|${msg}`).digest("hex");
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return { buffer: hit, ms: 0, cached: true, voice: v };
    }
    const pendingSynth = inflight.get(key);
    if (pendingSynth) return pendingSynth;
    const job = generate(key, msg, v, ls).finally(() => inflight.delete(key));
    inflight.set(key, job);
    return job;
  }

  async function generate(key, msg, v, ls) {
    const started = Date.now();
    let res;
    try {
      res = await fetch(`${base}/synthesize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: msg, voice: v, length_scale: ls }),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      const e = err.name === "TimeoutError" ? new Error("Zeitüberschreitung") : err.cause?.code ? new Error(err.cause.code) : err;
      fail(e);
      throw e;
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length < 100) {
      const e = new Error("leere Audioantwort");
      fail(e);
      throw e;
    }
    const ms = Date.now() - started;
    succeed(ms);
    cache.set(key, buffer);
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return { buffer, ms, cached: false, voice: v };
  }

  async function voices() {
    if (!base) return [];
    if (Date.now() - voicesCache.at < 60000 && voicesCache.list.length) return voicesCache.list;
    try {
      const res = await fetch(`${base}/voices`, { signal: AbortSignal.timeout(4000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = Object.keys(await res.json()).sort();
      voicesCache = { at: Date.now(), list };
      succeed(state.lastMs);
      return list;
    } catch (err) {
      fail(err.cause?.code ? new Error(err.cause.code) : err);
      return voicesCache.list;
    }
  }

  async function status() {
    const list = await voices();
    return { configured: !!base, ok: state.ok === true, error: state.error, lastMs: state.lastMs, defaultVoice, voices: list };
  }

  return { configured: !!base, defaultVoice, synth, voices, status };
}

module.exports = { createPiper, DEFAULT_VOICE };
