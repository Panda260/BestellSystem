// Durchsagen: Geräteregister, Countdown je Bestellung und Ansagetext.
// Das Audio erzeugt Piper (piper.js); die Geräte spielen es nur ab (public/announce.js).
// Ist Piper nicht erreichbar, sprechen sie den Text mit der Browser-Stimme (Web Speech API).
// Dieses Modul darf den Bestellablauf nie stören: Fehler werden abgefangen und nur geloggt.
const crypto = require("crypto");

const DEFAULTS = {
  soundEnabled: "1",
  announceCountdown: "10",
  announceText: "{name}, deine Bestellung {id} ist fertig.",
  announceRate: "1",
  announceVolumeDb: "0",
  announceVoice: "de_DE-thorsten-medium"
};
const DEVICE_KINDS = new Set(["ipad", "fire", "iphone", "android", "desktop"]);

function cleanString(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

// Gleiche Namen zusammenzählen: ["Brezel","Brezel","Pizza Salami"] → "2 Brezel und Pizza Salami"
function formatProducts(names, withCount = true) {
  const counts = new Map();
  (names || []).forEach((n) => {
    const name = String(n ?? "").trim();
    if (name) counts.set(name, (counts.get(name) || 0) + 1);
  });
  const parts = Array.from(counts, ([name, count]) => (withCount && count > 1 ? `${count} ${name}` : name));
  if (parts.length <= 1) return parts[0] || "";
  return `${parts.slice(0, -1).join(", ")} und ${parts[parts.length - 1]}`;
}

// ["123"] → "123", ["123","456"] → "123 und 456", drei → "1, 2 und 3"
function joinList(items) {
  const parts = (items || []).filter(Boolean);
  if (parts.length <= 1) return parts[0] || "";
  return `${parts.slice(0, -1).join(", ")} und ${parts[parts.length - 1]}`;
}

// Platzhalter {name}, {id}/{bestellung}, {produkt}/{produkte} (mit Anzahl), {produktname} (ohne Anzahl) – Groß/Klein egal
function renderTemplate(template, { name, id, products }) {
  const values = {
    name: String(name ?? "").trim(),
    id: String(id ?? "").trim(),
    produkt: formatProducts(products),
    produktname: formatProducts(products, false)
  };
  values.bestellung = values.id;
  values.produkte = values.produkt;
  const tpl = typeof template === "string" && template.trim() ? template : DEFAULTS.announceText;
  return tpl
    .replace(/\{\s*(name|id|bestellung|produktname|produkte?)\s*\}/gi, (_, key) => values[key.toLowerCase()])
    .replace(/\s+/g, " ")
    .replace(/\s+([,.!?;:])/g, "$1")
    .replace(/^[\s,.;:]+/, "")
    .trim();
}

function parseSettings(raw = {}) {
  const countdown = Number.parseInt(raw.announceCountdown ?? DEFAULTS.announceCountdown, 10);
  const rate = Number.parseFloat(raw.announceRate ?? DEFAULTS.announceRate);
  const volumeDb = Number.parseFloat(raw.announceVolumeDb ?? DEFAULTS.announceVolumeDb);
  const text = typeof raw.announceText === "string" && raw.announceText.trim() ? raw.announceText : DEFAULTS.announceText;
  return {
    enabled: String(raw.soundEnabled ?? DEFAULTS.soundEnabled) !== "0",
    countdown: Number.isFinite(countdown) ? Math.min(120, Math.max(0, countdown)) : 10,
    rate: Number.isFinite(rate) ? Math.min(1.3, Math.max(0.7, rate)) : 1,
    volumeDb: Number.isFinite(volumeDb) ? Math.min(20, Math.max(-30, Math.round(volumeDb))) : 0,
    voice: /^[\w.-]{1,80}$/.test(String(raw.announceVoice ?? "")) ? String(raw.announceVoice) : DEFAULTS.announceVoice,
    text
  };
}

const { log: logLine, summarizeItems } = require("./logger");

function createAnnouncer({ io, db, getOrder, listOrders, tts }) {
  const devices = new Map(); // socket.id → { socket, deviceId, kind, label, page, audioReady, sessionId, connectedAt }
  const sessionDebug = new Map(); // sessionID → boolean
  const pending = new Map(); // groupKey (Person) → { timer, endsAt, orders: Map<orderId, Set<index>>, sessionId }

  const log = (msg, err) => console.error(`Durchsage: ${msg}`, err || "");

  // Erzeugte Audiodateien, kurz aufbewahrt, bis die Geräte sie abgeholt haben
  const audioStore = new Map(); // id → { buffer, expires }
  function storeAudio(id, buffer) {
    const now = Date.now();
    for (const [key, entry] of audioStore) if (entry.expires < now) audioStore.delete(key);
    audioStore.set(id, { buffer, expires: now + 5 * 60 * 1000 });
  }
  function getAudio(id) {
    const entry = audioStore.get(String(id));
    return entry && entry.expires > Date.now() ? entry.buffer : null;
  }

  async function loadSettings() {
    try {
      return parseSettings(await db.getTvSettings());
    } catch (err) {
      log("Einstellungen konnten nicht gelesen werden, nutze Standardwerte.", err);
      return parseSettings({});
    }
  }

  function lookupOrder(orderId) {
    try {
      return getOrder ? getOrder(String(orderId)) : null;
    } catch (err) {
      log("Bestellung konnte nicht gelesen werden.", err);
      return null;
    }
  }

  // ---------- Geräte ----------

  function isDebug(sessionId) {
    return !!(sessionId && sessionDebug.get(sessionId));
  }

  function getDevices() {
    const byId = new Map();
    for (const entry of devices.values()) {
      let dev = byId.get(entry.deviceId);
      if (!dev) {
        dev = { deviceId: entry.deviceId, kind: entry.kind, label: entry.label, pages: [], audioReady: false,
          announcer: false, debug: false, connectedSince: entry.connectedAt, _newest: entry.connectedAt };
        byId.set(entry.deviceId, dev);
      }
      if (entry.connectedAt > dev._newest) {
        // Art und Name vom zuletzt verbundenen Tab übernehmen
        dev._newest = entry.connectedAt;
        dev.kind = entry.kind;
        dev.label = entry.label;
      }
      if (entry.connectedAt < dev.connectedSince) dev.connectedSince = entry.connectedAt;
      if (entry.page && !dev.pages.includes(entry.page)) dev.pages.push(entry.page);
      if (entry.audioReady) dev.audioReady = true;
      if (isDebug(entry.sessionId)) dev.debug = true;
    }
    return Array.from(byId.values())
      .map(({ _newest, connectedSince, ...dev }) => ({
        ...dev,
        announcer: dev.kind === "ipad",
        connectedSince: new Date(connectedSince).toISOString()
      }))
      .sort((a, b) => (b.announcer - a.announcer) || a.connectedSince.localeCompare(b.connectedSince));
  }

  let devicesTimer = null;
  function broadcastDevices() {
    // Kurz sammeln, damit z. B. nach einem Server-Neustart nicht jedes Gerät einzeln eine Liste auslöst
    if (devicesTimer) return;
    devicesTimer = setTimeout(() => {
      devicesTimer = null;
      try {
        io.to("devices").emit("devices:update", getDevices());
      } catch (err) {
        log("Geräteliste konnte nicht gesendet werden.", err);
      }
    }, 100);
    devicesTimer.unref?.();
  }

  function attach(socket) {
    const session = socket.request?.session;
    const sessionId = socket.request?.sessionID || null;
    if (sessionId && typeof session?.soundDebug === "boolean" && !sessionDebug.has(sessionId)) {
      sessionDebug.set(sessionId, session.soundDebug);
    }

    socket.on("device:hello", (payload) => {
      try {
        if (!socket.request?.session?.isAuthenticated) return;
        const data = payload && typeof payload === "object" ? payload : {};
        const deviceId = cleanString(data.deviceId, 64);
        if (!deviceId) return;
        const kind = DEVICE_KINDS.has(data.kind) ? data.kind : "desktop";
        const prev = devices.get(socket.id);
        if (!prev) {
          logLine("Gerät", `verbunden: ${cleanString(data.label, 80) || kind} (${deviceId.slice(0, 8)}) auf ${cleanString(data.page, 200) || "/"}${kind === "ipad" ? " – spielt Durchsagen" : ""}`);
        }
        devices.set(socket.id, {
          socket,
          deviceId,
          kind,
          label: cleanString(data.label, 80) || kind,
          page: cleanString(data.page, 200) || "/",
          audioReady: data.audioReady === true || !!prev?.audioReady,
          sessionId,
          connectedAt: prev?.connectedAt || Date.now()
        });
        socket.join("devices");
        broadcastDevices();
      } catch (err) {
        log("device:hello fehlgeschlagen.", err);
      }
    });

    socket.on("device:audio-ready", (payload) => {
      try {
        const entry = devices.get(socket.id);
        if (!entry) return;
        const ready = !(payload && payload.audioReady === false);
        if (entry.audioReady !== ready) {
          entry.audioReady = ready;
          logLine("Gerät", `${entry.label} (${entry.deviceId.slice(0, 8)}): Sprachausgabe ${ready ? "freigeschaltet" : "gesperrt"}`);
          broadcastDevices();
        }
      } catch (err) {
        log("device:audio-ready fehlgeschlagen.", err);
      }
    });

    // Meldungen der Geräte (Stimmen, Fehler der Sprachausgabe) ins Server-Log, gedrosselt
    let logCount = 0;
    let logWindow = Date.now();
    socket.on("device:log", (payload) => {
      try {
        const entry = devices.get(socket.id);
        if (!entry) return;
        if (Date.now() - logWindow > 60000) { logWindow = Date.now(); logCount = 0; }
        if (++logCount > 30) return;
        const msg = cleanString(payload && payload.message, 300);
        if (msg) logLine(`Gerät ${entry.label}`, msg);
      } catch (_) { /* nichts */ }
    });

    socket.on("disconnect", () => {
      const entry = devices.get(socket.id);
      if (devices.delete(socket.id)) {
        logLine("Gerät", `getrennt: ${entry.label} (${entry.deviceId.slice(0, 8)}) von ${entry.page}`);
        broadcastDevices();
      }
    });
  }

  function setSessionDebug(sessionId, debug) {
    if (!sessionId) return;
    const before = !!sessionDebug.get(sessionId);
    sessionDebug.set(sessionId, !!debug);
    if (before !== !!debug) logLine("Durchsage", `Debug ${debug ? "an" : "aus"} für Sitzung ${String(sessionId).slice(0, 8)}`);
    broadcastDevices();
  }

  // ---------- Abspielen ----------

  // Aus mehreren Tabs eines Geräts einen wählen: freigeschaltete Sprachausgabe bevorzugt, sonst der neueste
  function pickPerDevice(entries) {
    const best = new Map();
    for (const e of entries) {
      const cur = best.get(e.deviceId);
      if (!cur || (e.audioReady && !cur.audioReady) || (e.audioReady === cur.audioReady && e.connectedAt > cur.connectedAt)) {
        best.set(e.deviceId, e);
      }
    }
    return best;
  }

  async function play(text, rate, sessionId, volumeDb = 0, voice = DEFAULTS.announceVoice) {
    const all = Array.from(devices.values());
    const ipads = all.filter((e) => e.kind === "ipad");
    const targets = pickPerDevice(ipads);
    const noAnnouncer = targets.size === 0;
    const announcerNotReady = !noAnnouncer && !ipads.some((e) => e.audioReady);

    if (isDebug(sessionId)) {
      const own = pickPerDevice(all.filter((e) => e.sessionId === sessionId));
      for (const [deviceId, entry] of own) {
        if (!targets.has(deviceId)) targets.set(deviceId, entry);
      }
    }

    const payload = { text, rate, volumeDb, id: crypto.randomUUID() };
    let engine = "browser";
    let synthInfo = "";
    if (targets.size && tts && tts.configured) {
      try {
        const out = await tts.synth(text, { voice, rate });
        storeAudio(payload.id, out.buffer);
        payload.audioUrl = `/api/announce/audio/${payload.id}`;
        engine = "piper";
        synthInfo = out.cached ? `Piper ${voice}, aus dem Zwischenspeicher` : `Piper ${voice}, ${out.ms} ms`;
      } catch (err) {
        synthInfo = `Piper fehlgeschlagen (${err.message}) → Browser-Stimme`;
      }
    }
    let played = 0;
    const names = [];
    for (const entry of targets.values()) {
      try {
        entry.socket.emit("announce:play", payload);
        played++;
        names.push(`${entry.label}${entry.kind === "ipad" ? "" : " (Debug)"}${entry.audioReady ? "" : " [nicht freigeschaltet]"}`);
      } catch (err) {
        log("announce:play konnte nicht gesendet werden.", err);
      }
    }
    logLine("Durchsage", `„${text}“ → ${names.length ? names.join(", ") : "niemand"}${noAnnouncer ? " – kein iPad verbunden" : announcerNotReady ? " – iPad nicht freigeschaltet (einmal tippen)" : ""} (Tempo ${rate}, ${volumeDb} dB${synthInfo ? `, ${synthInfo}` : ""})`);
    return { played, noAnnouncer, announcerNotReady, engine };
  }

  function emitResult(orderId, text, result) {
    try {
      io.to("staff").emit("announce:result", { orderId: orderId ?? null, text, ...result });
    } catch (err) {
      log("announce:result konnte nicht gesendet werden.", err);
    }
  }

  async function playAnnouncement({ orderId, name, id, products, sessionId }) {
    const settings = await loadSettings();
    const text = renderTemplate(settings.text, { name, id, products });
    const result = await play(text, settings.rate, sessionId, settings.volumeDb, settings.voice);
    emitResult(orderId, text, result);
    return { ...result, text };
  }

  // ---------- Countdown (pro Person) ----------
  // Hat jemand mehrere Bestellungen, läuft nur EIN Countdown für alle; am Ende kommt eine
  // einzige Durchsage. Gruppe = Kundenname (Groß/Klein egal); ohne Namen = die Bestellung selbst.
  // pending: groupKey → { timer, endsAt, orders: Map<orderId, Set<index>>, sessionId }

  // Für das Log: Name so, wie er in der ersten Bestellung der Gruppe steht
  function groupLabel(key) {
    if (!key.startsWith("name:")) return `Bestellung #${key.slice(6)}`;
    const firstId = pending.get(key)?.orders.keys().next().value;
    const name = String(lookupOrder(firstId)?.customerName ?? key.slice(5)).trim();
    return `„${name}“`;
  }

  function groupKeyOf(order) {
    const name = String(order?.customerName ?? "").trim().toLowerCase();
    return name ? `name:${name}` : `order:${order?.id}`;
  }

  function groupOfOrder(orderId) {
    const id = String(orderId);
    for (const [key, entry] of pending) {
      if (entry.orders.has(id)) return key;
    }
    return null;
  }

  function openItemNames(order, indices) {
    if (!order || order.pickedUp || !Array.isArray(order.items)) return [];
    return Array.from(indices)
      .sort((a, b) => a - b)
      .map((i) => order.items[i])
      .filter((item) => item && item.done && !item.pickedUp)
      .map((item) => item.name);
  }

  // Bestellungen einer Gruppe mit ihren noch offenen, fertigen Artikeln
  function collectGroup(entry) {
    const result = [];
    for (const [orderId, indices] of entry.orders) {
      const order = lookupOrder(orderId);
      const products = openItemNames(order, indices);
      if (products.length) result.push({ order, products });
    }
    return result;
  }

  function buildState() {
    const out = {};
    for (const entry of pending.values()) {
      for (const [orderId, indices] of entry.orders) {
        out[orderId] = { endsAt: entry.endsAt, products: openItemNames(lookupOrder(orderId), indices) };
      }
    }
    return { serverNow: Date.now(), pending: out };
  }

  function emitState() {
    try {
      io.to("staff").emit("announce:state", buildState());
    } catch (err) {
      log("announce:state konnte nicht gesendet werden.", err);
    }
  }

  function sendStateTo(socket) {
    try {
      socket.emit("announce:state", buildState());
    } catch (err) {
      log("announce:state konnte nicht gesendet werden.", err);
    }
  }

  // Eine Durchsage für mehrere Bestellungen derselben Person
  // Vorwärmen: Audio schon während des Countdowns erzeugen, damit es bei 0 sofort da ist.
  // Der Text muss exakt dem entsprechen, den fire() später baut (gleicher Zwischenspeicher-Schlüssel).
  async function prewarm(groupKey) {
    try {
      if (!tts || !tts.configured) return;
      const entry = pending.get(groupKey);
      if (!entry) return;
      const parts = collectGroup(entry);
      if (!parts.length) return;
      const settings = await loadSettings();
      const first = parts[0].order;
      const text = renderTemplate(settings.text, {
        name: first.customerName,
        id: joinList(parts.map((p) => String(p.order.id))),
        products: parts.flatMap((p) => p.products)
      });
      const out = await tts.synth(text, { voice: settings.voice, rate: settings.rate });
      if (!out.cached) logLine("Piper", `vorab erzeugt: „${text}“ (${out.ms} ms, ${settings.voice})`);
    } catch (err) {
      // Nur Vorwärmen – bei der Durchsage selbst wird es erneut versucht
    }
  }

  function playForGroup(parts, sessionId) {
    if (!parts.length) return null;
    const first = parts[0].order;
    return playAnnouncement({
      orderId: String(first.id),
      name: first.customerName,
      id: joinList(parts.map((p) => String(p.order.id))),
      products: parts.flatMap((p) => p.products),
      sessionId
    });
  }

  async function fire(groupKey) {
    const entry = pending.get(groupKey);
    if (!entry) return;
    const label = groupLabel(groupKey);
    clearTimeout(entry.timer);
    pending.delete(groupKey);
    emitState();

    const parts = collectGroup(entry);
    if (!parts.length) {
      logLine("Countdown", `${label} abgelaufen – nichts mehr fertig, keine Durchsage`);
      return;
    }
    const settings = await loadSettings();
    if (!settings.enabled) {
      logLine("Countdown", `${label} abgelaufen – Durchsagen sind ausgeschaltet`);
      return;
    }
    logLine("Countdown", `${label} abgelaufen – ${parts.map((p) => `#${p.order.id} (${summarizeItems(p.products)})`).join(", ")}`);
    await playForGroup(parts, entry.sessionId);
  }

  function schedule(groupKey, entry) {
    const delay = Math.max(0, entry.endsAt - Date.now());
    entry.timer = setTimeout(() => {
      fire(groupKey).catch((err) => log(`Countdown für ${groupKey} fehlgeschlagen.`, err));
    }, delay);
    entry.timer.unref?.();
  }

  // Artikel wurde „Fertig“ gesetzt. Kehrt sofort zurück, Fehler werden nur geloggt.
  async function itemDone(order, index, sessionId) {
    try {
      const orderId = String(order?.id ?? "");
      if (!orderId) return;
      const settings = await loadSettings();
      if (!settings.enabled) {
        logLine("Countdown", `#${orderId} fertig – Durchsagen sind ausgeschaltet`);
        return;
      }
      // Zustand nach dem Lesen der Einstellungen erneut prüfen (es kann inzwischen zurückgesetzt worden sein)
      const current = lookupOrder(orderId) || order;
      const item = current?.items?.[index];
      if (!item || !item.done || item.pickedUp || current.pickedUp) return;

      const key = groupKeyOf(current);
      const existing = pending.get(key);
      if (existing) {
        // Countdown dieser Person läuft schon: Artikel dazunehmen, nicht verlängern
        if (!existing.orders.has(orderId)) existing.orders.set(orderId, new Set());
        existing.orders.get(orderId).add(index);
        prewarm(key); // Text hat sich geändert
        if (sessionId) existing.sessionId = sessionId;
        logLine("Countdown", `${groupLabel(key)}: #${orderId} ${item.name} kommt dazu (noch ${Math.max(0, Math.round((existing.endsAt - Date.now()) / 1000))} s)`);
        emitState();
        return;
      }
      const entry = {
        timer: null,
        endsAt: Date.now() + settings.countdown * 1000,
        orders: new Map([[orderId, new Set([index])]]),
        sessionId
      };
      pending.set(key, entry);
      logLine("Countdown", `${groupLabel(key)}: ${settings.countdown} s für #${orderId} ${item.name}`);
      if (settings.countdown === 0) {
        await fire(key);
        return;
      }
      schedule(key, entry);
      prewarm(key);
      emitState();
    } catch (err) {
      log("Countdown konnte nicht gestartet werden.", err);
    }
  }

  function removeIndex(orderId, index) {
    try {
      const key = groupOfOrder(orderId);
      if (!key) return;
      const entry = pending.get(key);
      const label = groupLabel(key);
      const indices = entry.orders.get(String(orderId));
      indices.delete(Number(index));
      if (!indices.size) entry.orders.delete(String(orderId));
      if (!entry.orders.size) {
        clearTimeout(entry.timer);
        pending.delete(key);
        logLine("Countdown", `${label}: nichts mehr fertig – Countdown entfällt`);
      }
      emitState();
    } catch (err) {
      log("Artikel konnte nicht aus dem Countdown entfernt werden.", err);
    }
  }

  const itemUndone = removeIndex;
  const itemPickedUp = removeIndex;

  // Bestellung ganz abgeholt oder wieder geöffnet: nur diese Bestellung aus dem Countdown nehmen
  function dropOrder(orderId) {
    try {
      const key = groupOfOrder(orderId);
      if (!key) return false;
      const entry = pending.get(key);
      entry.orders.delete(String(orderId));
      if (!entry.orders.size) {
        clearTimeout(entry.timer);
        pending.delete(key);
      }
      emitState();
      return true;
    } catch (err) {
      log("Bestellung konnte nicht aus dem Countdown entfernt werden.", err);
      return false;
    }
  }

  // Countdown antippen: die ganze Durchsage dieser Person abbrechen
  function cancel(orderId) {
    try {
      const key = groupOfOrder(orderId);
      if (!key) return false;
      const label = groupLabel(key);
      clearTimeout(pending.get(key).timer);
      pending.delete(key);
      logLine("Countdown", `${label}: abgebrochen`);
      emitState();
      return true;
    } catch (err) {
      log("Countdown konnte nicht abgebrochen werden.", err);
      return false;
    }
  }

  // 🔊: Durchsage sofort, {produkt} = nur dieser Artikel. Ein laufender Countdown verliert diesen Artikel.
  async function announceItem(order, index, sessionId) {
    const item = order?.items?.[index];
    removeIndex(order?.id, index);
    return playAnnouncement({
      orderId: String(order?.id ?? ""),
      name: order?.customerName,
      id: order?.id,
      products: item ? [item.name] : [],
      sessionId
    });
  }

  // 🔊 im Kartenkopf: eine Durchsage für alle fertigen, noch nicht abgeholten Artikel
  // aller Bestellungen dieser Person. Ihr laufender Countdown entfällt (sonst doppelt).
  async function announceOrder(order, sessionId) {
    const key = groupKeyOf(order);
    const sameGroup = (listOrders ? listOrders() : [order])
      .filter((o) => o && !o.pickedUp && groupKeyOf(o) === key);
    if (!sameGroup.some((o) => String(o.id) === String(order?.id))) sameGroup.unshift(order);
    const parts = sameGroup
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      .map((o) => ({ order: o, products: (o.items || []).filter((i) => i && i.done && !i.pickedUp).map((i) => i.name) }))
      .filter((p) => p.products.length);
    if (pending.has(key)) {
      clearTimeout(pending.get(key).timer);
      pending.delete(key);
      emitState();
    }
    return (await playForGroup(parts, sessionId)) || { played: 0, noAnnouncer: false, announcerNotReady: false, text: "" };
  }

  async function announceTest(sessionId) {
    return playAnnouncement({ orderId: null, name: "Max", id: "123", products: ["Pizza Salami"], sessionId });
  }

  return {
    attach,
    getDevices,
    setSessionDebug,
    sendStateTo,
    itemDone,
    itemUndone,
    itemPickedUp,
    dropOrder,
    cancel,
    announceItem,
    announceOrder,
    getAudio,
    parseSettings: loadSettings,
    announceTest
  };
}

module.exports = { createAnnouncer, renderTemplate, formatProducts, parseSettings, DEFAULTS };
