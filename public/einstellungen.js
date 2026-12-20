document.querySelectorAll(".toggle-row input[type=checkbox]").forEach((input) => {
  input.addEventListener("change", async () => {
    const key = input.dataset.key;
    const value = input.checked ? "1" : "0";
    input.disabled = true;
    try {
      const res = await fetch("/api/tv-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, value }),
      });
      if (!res.ok) throw new Error("save failed");
      showSaved("Gespeichert!");
    } catch (_) {
      input.checked = !input.checked; // Zustand zurücksetzen, wenn nicht gespeichert
      showSaved("Speichern fehlgeschlagen");
    } finally {
      input.disabled = false;
    }
  });
});

function showSaved(text) {
  const el = document.getElementById("settings-saved");
  if (!el) return;
  el.textContent = text;
  el.style.opacity = "1";
  clearTimeout(showSaved._t);
  showSaved._t = setTimeout(() => { el.style.opacity = "0"; }, 1500);
}

// ============================================================
// Sound & Durchsagen (Container #sound-settings legt der Server an)
// ============================================================
(function () {
  const root = document.getElementById("sound-settings");
  if (!root) return;

  const DEFAULTS = {
    soundEnabled: "1",
    announceCountdown: "10",
    announceText: "{name}, deine Bestellung {id} ist fertig.",
    announceRate: "1",
    announceVolumeDb: "0",
    announceVoice: "de_DE-thorsten-medium"
  };
  const SAMPLE = { name: "Max", id: "123", produkt: "2 Brezel und Pizza Salami", produktname: "Brezel und Pizza Salami" };
  const PLACEHOLDERS = ["{name}", "{id}", "{produkt}", "{produktname}"];

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // Wie auf dem Server: {name}, {id}/{bestellung}, {produkt}/{produkte}, Groß/Klein egal
  function fillTemplate(template, data) {
    return String(template || "").replace(/\{(name|id|bestellung|produktname|produkte?)\}/gi, (_, key) => {
      const k = key.toLowerCase();
      if (k === "name") return data.name;
      if (k === "id" || k === "bestellung") return data.id;
      if (k === "produktname") return data.produktname;
      return data.produkt;
    });
  }

  function clampCountdown(value) {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return Number(DEFAULTS.announceCountdown);
    return Math.min(120, Math.max(0, n));
  }

  function clampRate(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 1;
    return Math.min(1.3, Math.max(0.7, n));
  }

  function formatRate(rate) {
    return clampRate(rate).toFixed(2).replace(/0$/, "").replace(".", ",") + "×";
  }

  root.innerHTML = `
    <h2>Sound &amp; Durchsagen</h2>
    <p class="hint">Durchsagen spielt nur das iPad (per Bluetooth an der Anlage) – egal, auf welchem Gerät „Fertig“ gedrückt wird.</p>

    <label class="toggle-row">
      <span>
        <strong>Durchsagen aktiv</strong>
        <small class="hint">Nach „Fertig“ läuft in der Bestellübersicht ein Countdown, danach wird der Name durchgesagt.</small>
      </span>
      <input type="checkbox" id="sound-enabled" />
    </label>

    <div class="sound-field">
      <label for="sound-countdown">Countdown (Sekunden)
        <span class="sound-number">
          <input type="number" id="sound-countdown" min="0" max="120" step="1" inputmode="numeric" />
        </span>
      </label>
      <p class="hint">0 = sofort durchsagen. Den Countdown in der Bestellübersicht antippen bricht ihn ab.</p>
    </div>

    <div class="sound-field">
      <label for="sound-text">Ansagetext</label>
      <p class="sound-chip-hint">Platzhalter antippen, um ihn an der Cursorposition einzufügen:</p>
      <div class="sound-chips">
        ${PLACEHOLDERS.map((p) => `<button type="button" class="sound-chip" data-placeholder="${esc(p)}">${esc(p)}</button>`).join("")}
      </div>
      <textarea id="sound-text" rows="3" maxlength="300" autocomplete="off" spellcheck="true"></textarea>
      <p id="sound-text-warning" class="hint sound-warning sound-hidden">Der Ansagetext darf nicht leer sein – leere Vorlage wird nicht gespeichert.</p>
      <p class="sound-preview-label">Vorschau (Beispiel: Max, Bestellung 123, 2 Brezel und Pizza Salami)</p>
      <div id="sound-preview" class="sound-preview"></div>
      <p class="hint">{name} = Kundenname, {id} = Bestellnummer, {produkt} = fertige Artikel mit Anzahl („2 Brezel“), {produktname} = ohne Anzahl („Brezel“).</p>
    </div>

    <div class="sound-field">
      <label for="sound-voice">Stimme (Piper)</label>
      <select id="sound-voice"></select>
      <p id="sound-engine" class="hint"></p>
    </div>

    <div class="sound-field">
      <label for="sound-rate">Sprechtempo</label>
      <div class="sound-rate">
        <input type="range" id="sound-rate" min="0.7" max="1.3" step="0.05" />
        <output id="sound-rate-value" for="sound-rate"></output>
      </div>
    </div>

    <div class="sound-field">
      <label for="sound-volume">Lautstärke (dB)</label>
      <div class="sound-rate">
        <input type="range" id="sound-volume" min="-30" max="20" step="1" />
        <output id="sound-volume-value" for="sound-volume"></output>
      </div>
      <p id="sound-volume-hint" class="hint sound-warning sound-hidden">Über 0 dB: Piper ist gerade nicht erreichbar. Die Browser-Stimme spielt höchstens mit 100 % der iPad-Lautstärke, lauter geht dann nur über das iPad bzw. die Anlage.</p>
    </div>

    <div class="sound-actions">
      <button type="button" id="sound-test" class="button">🔊 Testdurchsage (iPad)</button>
      <button type="button" id="sound-local" class="button secondary">Auf diesem Gerät anhören</button>
    </div>
    <p id="sound-result" class="sound-result" role="status" aria-live="polite"></p>

    <label class="toggle-row">
      <span>
        <strong>Debug: Durchsagen auch auf diesem Gerät abspielen (nur diese Sitzung)</strong>
        <small class="hint">Gilt bis zur nächsten Anmeldung und nur für Durchsagen, die dieses Gerät auslöst (Fertig, 🔊, Test).</small>
      </span>
      <input type="checkbox" id="sound-debug" />
    </label>

    <div class="sound-devices-head">
      <h3>Angemeldete Geräte</h3>
      <span id="sound-devices-count" class="hint"></span>
    </div>
    <p id="sound-devices-notice" class="sound-notice hidden"></p>
    <ul id="sound-devices" class="sound-devices"></ul>

    <p id="sound-saved" class="hint sound-saved" style="opacity:0;">Gespeichert!</p>
  `;

  const els = {
    enabled: root.querySelector("#sound-enabled"),
    countdown: root.querySelector("#sound-countdown"),
    text: root.querySelector("#sound-text"),
    textWarning: root.querySelector("#sound-text-warning"),
    preview: root.querySelector("#sound-preview"),
    rate: root.querySelector("#sound-rate"),
    rateValue: root.querySelector("#sound-rate-value"),
    volume: root.querySelector("#sound-volume"),
    volumeValue: root.querySelector("#sound-volume-value"),
    volumeHint: root.querySelector("#sound-volume-hint"),
    voice: root.querySelector("#sound-voice"),
    engine: root.querySelector("#sound-engine"),
    test: root.querySelector("#sound-test"),
    local: root.querySelector("#sound-local"),
    result: root.querySelector("#sound-result"),
    debug: root.querySelector("#sound-debug"),
    devices: root.querySelector("#sound-devices"),
    devicesCount: root.querySelector("#sound-devices-count"),
    devicesNotice: root.querySelector("#sound-devices-notice"),
    saved: root.querySelector("#sound-saved")
  };

  function showSoundSaved(text) {
    const el = els.saved;
    el.textContent = text;
    el.style.opacity = "1";
    clearTimeout(showSoundSaved._t);
    showSoundSaved._t = setTimeout(() => { el.style.opacity = "0"; }, 1500);
  }

  async function saveSetting(key, value) {
    try {
      const res = await fetch("/api/tv-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, value: String(value) }),
      });
      if (!res.ok) throw new Error("save failed");
      showSoundSaved("Gespeichert!");
      return true;
    } catch (_) {
      showSoundSaved("Speichern fehlgeschlagen");
      return false;
    }
  }

  function setResult(text, type) {
    els.result.textContent = text || "";
    els.result.className = "sound-result" + (type ? " " + type : "");
  }

  // ---- Vorschau ----
  function previewText() {
    return fillTemplate(els.text.value.trim() || DEFAULTS.announceText, SAMPLE);
  }

  function renderPreview() {
    els.preview.textContent = previewText();
    els.textWarning.classList.toggle("sound-hidden", els.text.value.trim() !== "");
  }

  function renderRate() {
    els.rateValue.textContent = formatRate(els.rate.value);
  }

  function clampVolume(value) {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return 0;
    return Math.min(20, Math.max(-30, n));
  }

  function renderVolume() {
    const db = clampVolume(els.volume.value);
    els.volumeValue.textContent = `${db > 0 ? "+" : ""}${db} dB${db <= 0 ? ` (${Math.round(Math.pow(10, db / 20) * 100)} %)` : ""}`;
    // Über 0 dB nur mit Piper möglich; sonst Hinweis
    els.volumeHint.classList.toggle("sound-hidden", db <= 0 || engineOk);
  }

  // ---- Piper: Zustand und Stimmen ----
  let engineOk = false;
  let savedVoice = DEFAULTS.announceVoice;

  async function loadEngine() {
    try {
      const res = await fetch("/api/announce/engine", { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const st = await res.json();
      engineOk = !!st.ok;
      const voices = st.voices && st.voices.length ? st.voices : [savedVoice];
      els.voice.innerHTML = "";
      voices.forEach((v) => {
        const opt = document.createElement("option");
        opt.value = v;
        opt.textContent = v.replace(/^de_DE-/, "");
        els.voice.appendChild(opt);
      });
      els.voice.value = voices.includes(savedVoice) ? savedVoice : st.defaultVoice;
      els.voice.disabled = !st.ok;
      if (!st.configured) els.engine.textContent = "Piper ist nicht eingerichtet (PIPER_URL fehlt). Die Geräte sprechen mit der Browser-Stimme.";
      else if (st.ok) els.engine.textContent = `Piper läuft${st.lastMs ? ` (letzte Erzeugung ${st.lastMs} ms)` : ""}. Die Durchsage kommt als Audiodatei auf das iPad.`;
      else els.engine.textContent = `Piper ist nicht erreichbar${st.error ? " (" + st.error + ")" : ""}. Die Geräte sprechen mit der Browser-Stimme.`;
    } catch (_) {
      engineOk = false;
      els.engine.textContent = "Piper-Status nicht lesbar.";
    }
    renderVolume();
  }

  els.voice.addEventListener("change", () => {
    savedVoice = els.voice.value;
    saveSetting("announceVoice", savedVoice);
  });

  // ---- Werte laden ----
  async function loadSettings() {
    let settings = {};
    try {
      const res = await fetch("/api/tv-settings", { cache: "no-store" });
      if (res.ok) settings = await res.json();
    } catch (_) { /* Standardwerte */ }
    const get = (key) => (settings && settings[key] != null && settings[key] !== "" ? String(settings[key]) : DEFAULTS[key]);
    els.enabled.checked = get("soundEnabled") !== "0";
    els.countdown.value = String(clampCountdown(get("announceCountdown")));
    els.text.value = get("announceText");
    els.rate.value = String(clampRate(get("announceRate")));
    els.volume.value = String(clampVolume(get("announceVolumeDb")));
    savedVoice = get("announceVoice");
    renderPreview();
    renderRate();
    renderVolume();
  }

  // ---- Schalter: Durchsagen aktiv ----
  els.enabled.addEventListener("change", async () => {
    els.enabled.disabled = true;
    const ok = await saveSetting("soundEnabled", els.enabled.checked ? "1" : "0");
    if (!ok) els.enabled.checked = !els.enabled.checked;
    els.enabled.disabled = false;
  });

  // ---- Countdown ----
  let lastCountdown = null;
  function saveCountdown() {
    const value = clampCountdown(els.countdown.value);
    els.countdown.value = String(value);
    if (value === lastCountdown) return;
    lastCountdown = value;
    saveSetting("announceCountdown", String(value));
  }
  els.countdown.addEventListener("change", saveCountdown);
  els.countdown.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); els.countdown.blur(); saveCountdown(); }
  });

  // ---- Ansagetext (entprellt) ----
  let textTimer = null;
  let lastSavedText = null;
  function saveText() {
    clearTimeout(textTimer);
    textTimer = null;
    const value = els.text.value.trim();
    if (!value) return; // leere Vorlage nicht speichern, Hinweis ist sichtbar
    if (value === lastSavedText) return;
    lastSavedText = value;
    saveSetting("announceText", value);
  }
  els.text.addEventListener("input", () => {
    renderPreview();
    clearTimeout(textTimer);
    textTimer = setTimeout(saveText, 600);
  });
  els.text.addEventListener("blur", saveText);

  // Cursorposition merken: auf dem iPad verliert das Textfeld beim Tippen auf einen Chip den Fokus
  let caret = null;
  function rememberCaret() {
    caret = { start: els.text.selectionStart, end: els.text.selectionEnd };
  }
  ["keyup", "click", "select", "input", "blur"].forEach((type) => els.text.addEventListener(type, rememberCaret));

  root.querySelectorAll(".sound-chip").forEach((chip) => {
    // Fokus im Textfeld lassen (Desktop); Auswahl bleibt so erhalten
    chip.addEventListener("mousedown", (e) => e.preventDefault());
    chip.addEventListener("click", () => {
      const insert = chip.dataset.placeholder || "";
      const value = els.text.value;
      const hasFocus = document.activeElement === els.text;
      let start = hasFocus ? els.text.selectionStart : caret?.start;
      let end = hasFocus ? els.text.selectionEnd : caret?.end;
      if (start == null || end == null) { start = end = value.length; }
      // Leerzeichen ergänzen, damit der Platzhalter nicht am Nachbarwort klebt
      const before = value.slice(0, start);
      const after = value.slice(end);
      const pre = before && !/\s$/.test(before) ? " " : "";
      const post = after && !/^[\s.,!?;:]/.test(after) ? " " : "";
      els.text.value = before + pre + insert + post + after;
      const pos = before.length + pre.length + insert.length;
      try { els.text.setSelectionRange(pos, pos); } catch (_) { /* nichts */ }
      caret = { start: pos, end: pos };
      if (hasFocus) els.text.focus();
      renderPreview();
      clearTimeout(textTimer);
      textTimer = setTimeout(saveText, 600);
    });
  });

  // ---- Sprechtempo ----
  els.rate.addEventListener("input", renderRate);
  els.rate.addEventListener("change", () => {
    renderRate();
    saveSetting("announceRate", String(clampRate(els.rate.value)));
  });

  // ---- Lautstärke ----
  els.volume.addEventListener("input", renderVolume);
  els.volume.addEventListener("change", () => {
    renderVolume();
    saveSetting("announceVolumeDb", String(clampVolume(els.volume.value)));
  });

  // ---- Testdurchsage über das iPad ----
  els.test.addEventListener("click", async () => {
    els.test.disabled = true;
    setResult("Sende Testdurchsage …");
    try {
      const res = await fetch("/api/announce/test", { method: "POST" });
      if (res.status === 401) throw new Error("Nicht angemeldet – bitte neu anmelden.");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Testdurchsage fehlgeschlagen");
      const played = Number(data.played) || 0;
      const local = played > 0 && els.debug.checked ? " (abgespielt auf diesem Gerät – Debug)" : "";
      if (data.noAnnouncer) {
        setResult("Kein iPad verbunden" + local, "warn");
      } else if (data.announcerNotReady) {
        setResult("iPad verbunden, aber noch nicht freigeschaltet – dort einmal tippen", "warn");
      } else if (played > 0) {
        setResult(`Abgespielt: „${data.text || previewText()}“`, "ok");
      } else {
        setResult("Durchsage wurde nicht abgespielt", "warn");
      }
    } catch (err) {
      setResult(err.message || "Testdurchsage fehlgeschlagen", "error");
    } finally {
      els.test.disabled = false;
    }
  });

  // ---- Auf diesem Gerät anhören ----
  els.local.addEventListener("click", async () => {
    const api = window.bsAnnounce;
    if (engineOk && api && typeof api.playArrayBuffer === "function") {
      setResult("Erzeuge Vorschau mit Piper …");
      try {
        const res = await fetch("/api/announce/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: previewText(), voice: els.voice.value, rate: clampRate(els.rate.value) })
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).message || "HTTP " + res.status);
        setResult("Spiele Vorschau auf diesem Gerät ab (Piper) …", "ok");
        await api.playArrayBuffer(await res.arrayBuffer(), clampVolume(els.volume.value));
        return;
      } catch (err) {
        setResult(`Piper-Vorschau fehlgeschlagen: ${err.message}. Versuche die Browser-Stimme …`, "error");
      }
    }
    const ok = api && typeof api.speak === "function" && api.speak(previewText(), clampRate(els.rate.value), clampVolume(els.volume.value));
    const voices = api && typeof api.voiceInfo === "function" ? api.voiceInfo() : null;
    if (ok && voices && voices.total === 0) {
      setResult("Dieser Browser hat keine Stimmen installiert und bleibt stumm. Unter Linux fehlt meist speech-dispatcher; das iPad hat Stimmen.", "error");
    } else if (ok) setResult(`Spiele Vorschau auf diesem Gerät ab … (${voices && voices.chosen ? voices.chosen : "Standardstimme"})`, "ok");
    else setResult("Dieser Browser unterstützt keine Sprachausgabe.", "error");
  });

  // ---- Debug nur für diese Sitzung ----
  async function loadDebug() {
    try {
      const res = await fetch("/api/session/sound-debug", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      els.debug.checked = !!data.debug;
      window.bsAnnounce?.setDebug?.(!!data.debug);
    } catch (_) { /* nichts */ }
  }

  els.debug.addEventListener("change", async () => {
    const wanted = els.debug.checked;
    els.debug.disabled = true;
    try {
      const res = await fetch("/api/session/sound-debug", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ debug: wanted }),
      });
      if (!res.ok) throw new Error("save failed");
      const data = await res.json().catch(() => ({ debug: wanted }));
      const debug = typeof data.debug === "boolean" ? data.debug : wanted;
      els.debug.checked = debug;
      window.bsAnnounce?.setDebug?.(debug);
      showSoundSaved(debug ? "Debug an (nur diese Sitzung)" : "Debug aus");
    } catch (_) {
      els.debug.checked = !wanted;
      showSoundSaved("Speichern fehlgeschlagen");
    } finally {
      els.debug.disabled = false;
    }
  });

  // ---- Geräteliste ----
  function formatSince(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }) + " Uhr";
  }

  const PAGE_NAMES = {
    "/": "Bestellübersicht",
    "/einstellungen": "Einstellungen",
    "/tv-einstellungen": "TV-Einstellungen",
    "/admin": "Produkte",
    "/verlauf": "Verlauf",
    "/statistik": "Statistik",
    "/namen": "Namen",
    "/bring": "Bring"
  };
  function pageName(path) {
    return PAGE_NAMES[path] || path;
  }

  function renderDevices(list) {
    const devices = Array.isArray(list) ? list.slice() : [];
    const selfId = window.bsAnnounce?.deviceId;
    // iPad zuerst, dann dieses Gerät, dann nach Verbindungszeit
    devices.sort((a, b) =>
      (b.announcer ? 1 : 0) - (a.announcer ? 1 : 0) ||
      (b.deviceId === selfId ? 1 : 0) - (a.deviceId === selfId ? 1 : 0) ||
      String(a.connectedSince || "").localeCompare(String(b.connectedSince || ""))
    );

    els.devicesCount.textContent = devices.length === 1 ? "1 Gerät" : `${devices.length} Geräte`;

    const announcers = devices.filter((d) => d.announcer);
    let notice = "";
    if (!announcers.length) {
      notice = "Kein iPad verbunden – Durchsagen werden gerade nicht abgespielt. Auf dem iPad die Bestellübersicht öffnen.";
    } else if (!announcers.some((d) => d.audioReady)) {
      notice = "iPad verbunden, aber noch nicht freigeschaltet – dort einmal auf den Bildschirm tippen.";
    }
    els.devicesNotice.textContent = notice;
    els.devicesNotice.classList.toggle("hidden", !notice);

    if (!devices.length) {
      els.devices.innerHTML = `<li class="sound-device"><span class="sound-device-meta">Keine angemeldeten Geräte verbunden.</span></li>`;
      return;
    }

    els.devices.innerHTML = devices.map((d) => {
      const badges = [];
      if (d.announcer && d.audioReady) badges.push(`<span class="sound-badge play">🔊 spielt Durchsagen</span>`);
      if (d.announcer && !d.audioReady) badges.push(`<span class="sound-badge wait">iPad – noch nicht freigeschaltet</span>`);
      if (d.debug) badges.push(`<span class="sound-badge debug">Debug</span>`);
      if (selfId && d.deviceId === selfId) badges.push(`<span class="sound-badge self">Dieses Gerät</span>`);
      const pages = (Array.isArray(d.pages) ? d.pages : []).map(pageName);
      const since = formatSince(d.connectedSince);
      const meta = [
        pages.length ? `Seite${pages.length > 1 ? "n" : ""}: ${pages.join(", ")}` : "",
        since ? `verbunden seit ${since}` : ""
      ].filter(Boolean).join(" · ");
      const cls = ["sound-device"];
      if (d.announcer) cls.push("is-announcer");
      if (d.announcer && !d.audioReady) cls.push("not-ready");
      return `<li class="${cls.join(" ")}">
        <span class="sound-device-name">${esc(d.label || d.kind || "Unbekanntes Gerät")}</span>
        ${meta ? `<span class="sound-device-meta">${esc(meta)}</span>` : ""}
        ${badges.length ? `<span class="sound-badges">${badges.join("")}</span>` : ""}
      </li>`;
    }).join("");
  }

  let gotLiveList = false;
  window.addEventListener("bs:devices", (e) => {
    gotLiveList = true;
    renderDevices(e.detail);
  });

  async function loadDevices() {
    try {
      const res = await fetch("/api/announce/devices", { cache: "no-store" });
      if (!res.ok) return;
      const list = await res.json();
      if (!gotLiveList) renderDevices(list); // Live-Liste nicht mit älterem Stand überschreiben
    } catch (_) { /* nichts */ }
  }

  els.devices.innerHTML = `<li class="sound-device"><span class="sound-device-meta">Lade Geräte …</span></li>`;

  loadSettings().then(() => {
    lastCountdown = clampCountdown(els.countdown.value);
    lastSavedText = els.text.value.trim();
  });
  loadDebug();
  loadDevices();
  loadEngine();
})();
