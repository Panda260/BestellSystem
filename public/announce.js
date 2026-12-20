// Durchsagen: meldet dieses Gerät beim Server an und spricht Durchsagen per Sprachausgabe.
// Wird in jede Seite nach connection.js eingebunden. Ohne Login (Kundenseiten, TV) passiert nichts.
// Globale API: window.bsAnnounce (siehe unten).
(function () {
  "use strict";

  const STORAGE_KEY = "bs-device-id";
  const CAPTION_MS = 6000; // wie lange der gesprochene Text eingeblendet bleibt

  const AudioCtor = window.AudioContext || window.webkitAudioContext || null;

  const synth = (() => {
    try {
      return "speechSynthesis" in window && typeof window.SpeechSynthesisUtterance === "function"
        ? window.speechSynthesis
        : null;
    } catch (_) {
      return null;
    }
  })();

  // ---- Geräte-ID und -Erkennung ----
  function makeId() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
    } catch (_) { /* unsicherer Kontext (http) – Fallback */ }
    return "d-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);
  }

  function getDeviceId() {
    let id = null;
    try { id = localStorage.getItem(STORAGE_KEY); } catch (_) { /* privater Modus */ }
    if (!id) {
      id = makeId();
      try { localStorage.setItem(STORAGE_KEY, id); } catch (_) { /* dann eben nur für diese Seite */ }
    }
    return id;
  }

  function detectKind(ua) {
    const touch = (navigator.maxTouchPoints || 0) > 1;
    if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touch)) return "ipad";
    if (/Silk|KF[A-Z]{2,}/.test(ua)) return "fire";
    if (/iPhone|iPod/.test(ua)) return "iphone";
    if (/Android/.test(ua)) return "android";
    return "desktop";
  }

  function detectBrowser(ua) {
    if (/Silk/.test(ua)) return "Silk";
    if (/EdgA?\/|EdgiOS/.test(ua)) return "Edge";
    if (/SamsungBrowser/.test(ua)) return "Samsung Internet";
    if (/OPR\/|OPiOS/.test(ua)) return "Opera";
    if (/Firefox|FxiOS/.test(ua)) return "Firefox";
    if (/CriOS|Chrome|Chromium/.test(ua)) return "Chrome";
    if (/Safari/.test(ua)) return "Safari";
    return "Browser";
  }

  function detectLabel(kind, ua) {
    let name;
    switch (kind) {
      case "ipad": name = "iPad"; break;
      case "fire": name = "Amazon Fire"; break;
      case "iphone": name = "iPhone"; break;
      case "android": name = /Mobile/.test(ua) ? "Android-Handy" : "Android-Tablet"; break;
      default:
        name = /Windows/.test(ua) ? "Windows-PC" : /Mac/.test(ua) ? "Mac" : /Linux|X11/.test(ua) ? "Linux-PC" : "Computer";
    }
    return name + " · " + detectBrowser(ua);
  }

  const ua = navigator.userAgent || "";
  const deviceId = getDeviceId();
  const kind = detectKind(ua);
  const label = detectLabel(kind, ua);

  let active = false; // erst nach erfolgreicher Login-Prüfung
  let debug = false;
  let audioReady = false;
  let socket = null;
  let lastDevices = [];

  // Meldung ins Server-Log (docker logs) und in die Browser-Konsole
  function report(message) {
    try {
      console.info("[Durchsage] " + message);
      if (socket && socket.connected) socket.emit("device:log", { message: String(message).slice(0, 300) });
    } catch (_) { /* nichts */ }
  }

  function voiceInfo() {
    let all = [];
    try { all = synth ? synth.getVoices() || [] : []; } catch (_) { all = []; }
    const german = all.filter((v) => /^de([-_]|$)/i.test(v.lang || ""));
    return { total: all.length, german: german.length, chosen: voice ? `${voice.name} (${voice.lang})` : null };
  }

  function describeVoices() {
    if (!synth) return "Browser hat keine Sprachausgabe (speechSynthesis fehlt)";
    const v = voiceInfo();
    if (!v.total) return "keine Stimmen installiert – der Browser bleibt stumm (Linux: Paket speech-dispatcher + espeak-ng fehlt)";
    return `${v.total} Stimmen, davon ${v.german} deutsch, genutzt: ${v.chosen || "Standardstimme"}`;
  }

  // ---- Deutsche Stimme ----
  let voice = null;

  function pickVoice() {
    if (!synth) return null;
    let voices = [];
    try { voices = synth.getVoices() || []; } catch (_) { voices = []; }
    const german = voices.filter((v) => /^de([-_]|$)/i.test(v.lang || ""));
    if (!german.length) return null;
    const byName = (re) => german.find((v) => re.test(v.name || ""));
    const deDE = german.filter((v) => /^de[-_]DE$/i.test(v.lang || ""));
    return byName(/Anna/i) || byName(/Premium/i) || byName(/Enhanced|Erweitert/i) || deDE[0] || german[0];
  }

  if (synth) {
    try {
      voice = pickVoice();
      if (typeof synth.addEventListener === "function") {
        synth.addEventListener("voiceschanged", () => { voice = pickVoice(); });
      } else {
        synth.onvoiceschanged = () => { voice = pickVoice(); };
      }
    } catch (_) { /* egal, dann Standardstimme */ }
  }

  function clampRate(rate) {
    const r = Number(rate);
    if (!Number.isFinite(r)) return 1;
    return Math.min(1.3, Math.max(0.7, r));
  }

  // Spricht sofort; eine laufende Ausgabe wird abgebrochen.
  // Lautstärke in dB -> 0..1. Die Browser-Stimme kann nicht über 100 % (0 dB) hinaus.
  function dbToVolume(db) {
    const d = Number(db);
    if (!Number.isFinite(d)) return 1;
    return Math.min(1, Math.max(0, Math.pow(10, d / 20)));
  }

  function speak(text, rate, volumeDb) {
    try {
      const msg = String(text ?? "").trim();
      if (!synth || !msg) return false;
      const wasBusy = synth.speaking || synth.pending;
      synth.cancel();
      const utter = new SpeechSynthesisUtterance(msg);
      utter.lang = "de-DE";
      utter.rate = clampRate(rate);
      utter.volume = dbToVolume(volumeDb);
      if (!voice) voice = pickVoice();
      if (voice) utter.voice = voice;
      const info = voiceInfo();
      if (!info.total) report("Durchsage empfangen, aber " + describeVoices());
      let started = false;
      utter.onstart = () => { started = true; report(`spricht: „${msg}“ (Lautstärke ${Math.round(utter.volume * 100)} %, ${info.chosen || "Standardstimme"})`); };
      utter.onend = () => { if (started) report("Durchsage fertig gesprochen"); };
      utter.onerror = (ev) => report(`Fehler der Sprachausgabe: ${ev && ev.error ? ev.error : "unbekannt"}${ev && ev.error === "not-allowed" ? " – Gerät nicht freigeschaltet, einmal tippen" : ""}`);
      // Startet nichts innerhalb von 4 s, ist die Ausgabe vermutlich blockiert
      setTimeout(() => {
        if (!started) report(`Durchsage nach 4 s nicht gestartet (speaking=${synth.speaking}, pending=${synth.pending}, freigeschaltet=${audioReady}) – ${describeVoices()}`);
      }, 4000);
      const go = () => {
        try {
          if (synth.paused) synth.resume(); // iOS bleibt sonst gelegentlich hängen
          synth.speak(utter);
        } catch (_) { /* nichts */ }
      };
      // Chrome verschluckt manchmal ein speak() direkt nach cancel()
      if (wasBusy) setTimeout(go, 80); else go();
      showCaption(msg);
      return true;
    } catch (_) {
      return false;
    }
  }

  // ---- Audio abspielen (Piper-Datei, mit Verstärkung in dB) ----
  let audioCtx = null;
  let currentSource = null;

  function getCtx() {
    if (!AudioCtor) return null;
    if (!audioCtx) audioCtx = new AudioCtor();
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    return audioCtx;
  }

  function stopAudio() {
    try { if (currentSource) currentSource.stop(); } catch (_) { /* schon beendet */ }
    currentSource = null;
  }

  // Spielt eine fertige Audiodatei; Lautstärke in dB (auch über 0 dB, mit Begrenzer gegen Übersteuern)
  async function playArrayBuffer(arrayBuffer, volumeDb) {
    const ctx = getCtx();
    if (!ctx) throw new Error("Web Audio nicht verfügbar");
    if (ctx.state !== "running") {
      await new Promise((r) => setTimeout(r, 150)); // resume() braucht einen Moment
      if (ctx.state !== "running") throw new Error("Audio gesperrt (Gerät nicht freigeschaltet)");
    }
    const decoded = await new Promise((resolve, reject) => ctx.decodeAudioData(arrayBuffer, resolve, reject));
    stopAudio();
    const db = Number.isFinite(Number(volumeDb)) ? Math.min(20, Math.max(-30, Number(volumeDb))) : 0;
    const gain = ctx.createGain();
    gain.gain.value = Math.pow(10, db / 20);
    const source = ctx.createBufferSource();
    source.buffer = decoded;
    source.connect(gain);
    if (db > 0) {
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -3;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.1;
      gain.connect(limiter);
      limiter.connect(ctx.destination);
    } else {
      gain.connect(ctx.destination);
    }
    currentSource = source;
    await new Promise((resolve) => {
      source.onended = resolve;
      source.start();
      report(`spielt Piper-Audio (${decoded.duration.toFixed(1)} s, ${db > 0 ? "+" : ""}${db} dB)`);
    });
    if (currentSource === source) currentSource = null;
  }

  async function playAudioUrl(url, volumeDb) {
    const res = await fetch(url, { credentials: "same-origin", cache: "no-store" });
    if (!res.ok) throw new Error(`Audio holen: HTTP ${res.status}`);
    await playArrayBuffer(await res.arrayBuffer(), volumeDb);
  }

  // ---- Einblendungen ----
  function getBanner() {
    let el = document.getElementById("announce-banner");
    if (!el && document.body) {
      el = document.createElement("button");
      el.type = "button";
      el.id = "announce-banner";
      el.className = "announce-banner hidden";
      el.textContent = "🔊 Für Durchsagen einmal tippen";
      // Das Tippen selbst schaltet über den globalen Listener frei
      document.body.appendChild(el);
    }
    return el;
  }

  function updateBanner() {
    try {
      const show = active && (!!synth || !!AudioCtor) && !audioReady && (kind === "ipad" || debug);
      const el = show ? getBanner() : document.getElementById("announce-banner");
      if (el) el.classList.toggle("hidden", !show);
    } catch (_) { /* nichts */ }
  }

  let captionTimer = null;
  function showCaption(text) {
    try {
      if (!document.body) return;
      let el = document.getElementById("announce-caption");
      if (!el) {
        el = document.createElement("div");
        el.id = "announce-caption";
        el.className = "announce-caption";
        el.setAttribute("role", "status");
        el.setAttribute("aria-live", "polite");
        el.addEventListener("click", () => el.classList.remove("show"));
        document.body.appendChild(el);
      }
      el.textContent = "🔊 " + text;
      // Neustart der Einblende-Animation
      el.classList.remove("show");
      void el.offsetWidth;
      el.classList.add("show");
      clearTimeout(captionTimer);
      captionTimer = setTimeout(() => el.classList.remove("show"), CAPTION_MS);
    } catch (_) { /* nichts */ }
  }

  // ---- Freischalten der Sprachausgabe (braucht auf iOS/Safari eine Berührung) ----
  const UNLOCK_EVENTS = ["pointerdown", "pointerup", "touchend", "click", "keydown"];

  function unlockAudio(ev) {
    try {
      if (audioReady || (!synth && !AudioCtor)) return;
      // Ein Finger-pointerdown zählt in Safari nicht als Nutzergeste – touchend/pointerup schon
      if (ev && ev.type === "pointerdown" && ev.pointerType && ev.pointerType !== "mouse") return;
      if (synth) {
        const utter = new SpeechSynthesisUtterance(" ");
        utter.volume = 0;
        utter.lang = "de-DE";
        if (synth.paused) synth.resume();
        synth.speak(utter);
      }
      // Web Audio entsperren (stille Datei abspielen), damit Piper-Audio später ohne Berührung läuft
      const ctx = getCtx();
      if (ctx) {
        try {
          const src = ctx.createBufferSource();
          src.buffer = ctx.createBuffer(1, 1, 22050);
          src.connect(ctx.destination);
          src.start(0);
        } catch (_) { /* nichts */ }
      }
      audioReady = true;
      report("Audio freigeschaltet – " + describeVoices() + (ctx ? `, Web Audio: ${ctx.state}` : ", kein Web Audio"));
      UNLOCK_EVENTS.forEach((type) => document.removeEventListener(type, unlockAudio, true));
      updateBanner();
      if (socket && socket.connected) socket.emit("device:audio-ready", { audioReady: true });
    } catch (_) { /* nächste Berührung versucht es erneut */ }
  }

  // ---- Socket ----
  function hello() {
    if (!socket) return;
    try {
      socket.emit("device:hello", {
        deviceId,
        kind,
        label,
        page: location.pathname,
        audioReady
      });
      setTimeout(() => report(`Seite ${location.pathname} geöffnet – ${describeVoices()}`), 1500);
    } catch (_) { /* nichts */ }
  }

  function start() {
    if (typeof window.io !== "function") return;
    active = true;
    socket = window.io();
    socket.on("connect", hello); // auch nach jedem Reconnect
    socket.on("announce:play", (data) => {
      if (!data || !data.text) return;
      if (!data.audioUrl) {
        speak(data.text, data.rate, data.volumeDb);
        return;
      }
      showCaption(data.text);
      playAudioUrl(data.audioUrl, data.volumeDb).catch((err) => {
        report(`Piper-Audio fehlgeschlagen (${err && err.message ? err.message : err}) – spreche mit der Browser-Stimme`);
        speak(data.text, data.rate, data.volumeDb);
      });
    });
    socket.on("devices:update", (list) => {
      lastDevices = Array.isArray(list) ? list : [];
      try {
        window.dispatchEvent(new CustomEvent("bs:devices", { detail: lastDevices }));
      } catch (_) { /* nichts */ }
    });
    if (synth || AudioCtor) {
      UNLOCK_EVENTS.forEach((type) => document.addEventListener(type, unlockAudio, true));
    }
    updateBanner();
  }

  // ---- Globale API (sofort verfügbar, auch vor der Login-Prüfung) ----
  window.bsAnnounce = {
    deviceId,
    kind,
    label,
    isAudioReady: () => audioReady,
    getDebug: () => debug,
    setDebug(value) {
      debug = !!value;
      updateBanner();
    },
    speak,
    playArrayBuffer,
    playAudioUrl,
    stopAudio,
    voiceInfo,
    describeVoices,
    getDevices: () => lastDevices.slice()
  };

  // ---- Login-Prüfung: nur angemeldete Geräte öffnen einen Socket ----
  try {
    fetch("/api/session/sound-debug", { credentials: "same-origin", cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data) return;
        debug = !!data.debug;
        if (document.readyState === "loading") {
          document.addEventListener("DOMContentLoaded", start);
        } else {
          start();
        }
      })
      .catch(() => { /* nicht angemeldet oder offline – nichts tun */ });
  } catch (_) { /* nichts */ }
})();
