// Eigener, schlanker Client für die (inoffizielle) Bring!-API plus Abgleich
// des Vorrats mit der Einkaufsliste. Keine zusätzlichen Pakete: nutzt fetch aus Node.
//
// Endpunkte (wie die Bring-Apps sie verwenden):
//   POST v2/bringauth                      Login (E-Mail/Passwort, form-urlencoded)
//   GET  bringusers/<userUuid>/lists       Listen des Kontos
//   GET  v2/bringlists/<listUuid>          Einträge: items.purchase / items.recently
//   PUT  v2/bringlists/<listUuid>/items    Änderungen: TO_PURCHASE, TO_RECENTLY, REMOVE
//
// Zugangsdaten richtet man auf der Bring-Seite ein; sie liegen AES-verschlüsselt in
// app_config (Schlüssel aus SESSION_SECRET, siehe secretbox.js).
//
// Der Abgleich läuft immer im Hintergrund (scheduleSync). Eine Bestellung wartet
// nie auf Bring: Fehler oder Zeitüberschreitungen landen nur im Status der Bring-Seite.

const { log: logLine } = require("./logger");
const crypto = require("crypto");
const { encrypt, decrypt } = require("./secretbox");

const API_BASE = (process.env.BRING_API_BASE || "https://api.getbring.com/rest/").replace(/\/?$/, "/");
// Fester, öffentlicher Schlüssel der Bring-Apps (kein Geheimnis des Nutzers)
const API_KEY = "cof4Nc6D8saplXjE3h3HXqHH8m7VU2i1Gs0g85Sp";
const REQUEST_TIMEOUT_MS = 10000;
const SYNC_DELAY_MS = 2000; // mehrere Bestellungen kurz hintereinander -> ein Abgleich
const SYNC_INTERVAL_MS = 5 * 60 * 1000; // regelmäßig prüfen, ob in Bring etwas abgehakt wurde
const SPEC_UNIT = "Stück";

class BringError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

class BringClient {
  constructor(email, password) {
    this.email = email;
    this.password = password;
    this.auth = null; // { uuid, publicUuid, token, defaultListUuid, expiresAt }
  }

  async login() {
    const res = await fetch(API_BASE + "v2/bringauth", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email: this.email, password: this.password }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    if (res.status === 401 || res.status === 400) {
      throw new BringError("Bring-Login fehlgeschlagen: E-Mail oder Passwort falsch.", res.status);
    }
    if (!res.ok) throw new BringError(`Bring-Login fehlgeschlagen (HTTP ${res.status}).`, res.status);
    const data = await res.json();
    this.auth = {
      uuid: data.uuid,
      publicUuid: data.publicUuid,
      token: `${data.token_type || "Bearer"} ${data.access_token}`,
      defaultListUuid: data.bringListUUID,
      // etwas Puffer vor dem echten Ablauf
      expiresAt: Date.now() + Math.max(60, (Number(data.expires_in) || 3600) - 60) * 1000
    };
    return this.auth;
  }

  headers() {
    return {
      Authorization: this.auth.token,
      "X-BRING-API-KEY": API_KEY,
      "X-BRING-CLIENT": "android",
      "X-BRING-APPLICATION": "bring",
      "X-BRING-COUNTRY": "DE",
      "X-BRING-USER-UUID": this.auth.uuid,
      "X-BRING-PUBLIC-USER-UUID": this.auth.publicUuid || ""
    };
  }

  async request(method, path, json, retried = false) {
    if (!this.auth || Date.now() >= this.auth.expiresAt) await this.login();
    const headers = this.headers();
    if (json !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(API_BASE + path, {
      method,
      headers,
      body: json !== undefined ? JSON.stringify(json) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    if (res.status === 401 && !retried) {
      this.auth = null; // Token abgelaufen oder widerrufen: einmal neu anmelden
      return this.request(method, path, json, true);
    }
    if (!res.ok) throw new BringError(`Bring-Anfrage fehlgeschlagen: ${method} ${path.split("/")[0]}… (HTTP ${res.status})`, res.status);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  async loadLists() {
    if (!this.auth) await this.login();
    const data = await this.request("GET", `bringusers/${this.auth.uuid}/lists`);
    return (data?.lists || []).map((l) => ({ listUuid: l.listUuid, name: l.name }));
  }

  async getList(listUuid) {
    const data = await this.request("GET", `v2/bringlists/${listUuid}`);
    return {
      purchase: data?.items?.purchase || [],
      recently: data?.items?.recently || []
    };
  }

  async batchUpdate(listUuid, changes) {
    if (!changes.length) return;
    await this.request("PUT", `v2/bringlists/${listUuid}/items`, {
      changes: changes.map((c) => ({
        accuracy: "0.0",
        altitude: "0.0",
        latitude: "0.0",
        longitude: "0.0",
        itemId: c.itemId,
        spec: c.spec || "",
        uuid: c.uuid || crypto.randomUUID(),
        operation: c.operation
      })),
      sender: ""
    });
  }
}

function bringNameOf(product) {
  return (product.bring_name || "").trim() || product.name;
}

function needOf(product) {
  if (product.stock_target === null || product.stock_target === undefined) return 0;
  const current = product.stock_current ?? product.stock_target;
  return Math.max(0, product.stock_target - current);
}

function specFor(qty) {
  return `${qty} ${SPEC_UNIT}`;
}

/**
 * Abgleich Vorrat <-> Bring-Liste.
 * @param {object} opts
 * @param {object} opts.db        database.js
 * @param {function} opts.onChange  wird nach jedem Abgleich aufgerufen (z. B. Socket-Event)
 */
function createBringSync({ db, onChange = () => {} }) {
  const CREDENTIALS_KEY = "bringCredentials";
  const LIST_KEY = "bringListUuid";

  let client = null;
  // Zählt hoch, wenn das Konto verbunden oder getrennt wird: ein noch laufender
  // Abgleich des alten Kontos schreibt dann nichts mehr.
  let generation = 0;

  const state = {
    configured: false,
    email: null,
    setupError: null,
    lastSync: null,
    lastError: null,
    listUuid: null,
    lists: [],
    purchase: []
  };

  let timer = null;
  let running = null;
  let again = false;

  function resetState() {
    Object.assign(state, {
      configured: false,
      email: null,
      setupError: null,
      lastSync: null,
      lastError: null,
      listUuid: null,
      lists: [],
      purchase: []
    });
  }

  function activate(newClient) {
    generation++;
    client = newClient;
    state.configured = true;
    state.email = newClient.email;
    state.setupError = null;
  }

  async function currentListUuid(c) {
    const saved = await db.getConfig(LIST_KEY);
    if (saved) return saved;
    if (!c.auth) await c.login();
    return c.auth.defaultListUuid;
  }

  async function runSync() {
    const c = client;
    const gen = generation;
    if (!c) return;
    const stale = () => gen !== generation;

    const listUuid = await currentListUuid(c);
    if (!state.lists.length) state.lists = await c.loadLists();
    if (stale()) return;
    state.listUuid = listUuid;

    const list = await c.getList(listUuid);
    if (stale()) return;
    const inPurchase = new Map(list.purchase.map((i) => [i.itemId, i]));
    const inRecently = new Set(list.recently.map((i) => i.itemId));

    let products = await db.getStockItems();

    // 1) Was das System zuletzt eingetragen hat und nicht mehr offen ist:
    //    abgehakt (steht unter "zuletzt verwendet") -> Menge dem Ist-Bestand gutschreiben,
    //    ganz gelöscht -> nur vergessen (wird bei Bedarf neu eingetragen).
    let restocked = false;
    for (const p of products) {
      if (!p.bring_listed_name || !(p.bring_listed_qty > 0)) continue;
      if (inPurchase.has(p.bring_listed_name)) continue;
      if (inRecently.has(p.bring_listed_name)) {
        await db.restockFromBring(p.id, p.bring_listed_qty);
        logLine("Bring", `${p.bring_listed_name} abgehakt → Vorrat +${p.bring_listed_qty}`);
      } else {
        await db.setBringListed(p.id, null, 0);
      }
      restocked = true;
    }
    if (restocked) products = await db.getStockItems();

    // 2) Sollmenge je Bring-Artikel (mehrere Produkte können denselben Bring-Namen haben)
    const wanted = new Map(); // bringName -> Summe Nachkauf
    for (const p of products) {
      const need = p.active ? needOf(p) : 0;
      if (need > 0) wanted.set(bringNameOf(p), (wanted.get(bringNameOf(p)) || 0) + need);
    }

    // 3) Änderungen an der Liste bestimmen
    const changes = [];
    for (const [itemId, qty] of wanted) {
      const existing = inPurchase.get(itemId);
      if (existing && existing.specification === specFor(qty)) continue;
      changes.push({ itemId, spec: specFor(qty), uuid: existing?.uuid, operation: "TO_PURCHASE" });
    }
    // Eigene Einträge, die nicht mehr gebraucht werden (aufgefüllt, Sollbestand entfernt, umbenannt)
    const ownNames = new Set(
      products.filter((p) => p.bring_listed_name && p.bring_listed_qty > 0).map((p) => p.bring_listed_name)
    );
    for (const itemId of ownNames) {
      if (wanted.has(itemId)) continue;
      const existing = inPurchase.get(itemId);
      if (existing) changes.push({ itemId, spec: "", uuid: existing.uuid, operation: "REMOVE" });
    }

    if (stale()) return;
    await c.batchUpdate(listUuid, changes);
    if (stale()) return;
    if (changes.length) {
      logLine("Bring", `Liste aktualisiert: ${changes.map((ch) => (ch.operation === "REMOVE" ? `${ch.itemId} entfernt` : `${ch.itemId} ${ch.spec}`)).join(", ")}`);
    }

    // 4) Merken, was jetzt auf der Liste steht (pro Produkt der eigene Anteil)
    for (const p of products) {
      const need = p.active ? needOf(p) : 0;
      const name = need > 0 ? bringNameOf(p) : null;
      if (p.bring_listed_name !== name || (p.bring_listed_qty || 0) !== need) {
        await db.setBringListed(p.id, name, need);
      }
    }

    const purchase = changes.length ? (await c.getList(listUuid)).purchase : list.purchase;
    if (!stale()) state.purchase = purchase;
  }

  async function syncNow() {
    if (!client) return state;
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        let gen;
        do {
          again = false;
          gen = generation;
          await runSync();
        } while (again);
        if (gen === generation && client) {
          state.lastError = null;
          state.lastSync = new Date().toISOString();
        }
      } catch (err) {
        let message;
        if (err.name === "TimeoutError") message = "Bring antwortet nicht (Zeitüberschreitung).";
        else if (err instanceof BringError) message = err.message;
        else if (err instanceof SyntaxError) message = "Bring hat eine unerwartete Antwort geschickt (API geändert oder Wartung?).";
        else message = "Bring nicht erreichbar (Netzwerkfehler).";
        if (client) state.lastError = message;
        console.error("Bring-Abgleich fehlgeschlagen:", message);
      } finally {
        running = null;
        try { onChange(); } catch (_) {}
      }
      return state;
    })();
    return running;
  }

  // Nur einen Timer setzen, nie warten: ruft man das direkt nach einer Bestellung auf,
  // kostet es praktisch keine Zeit.
  function scheduleSync(delay = SYNC_DELAY_MS) {
    if (!client || timer) return;
    timer = setTimeout(() => {
      timer = null;
      syncNow().catch(() => {});
    }, delay);
    timer.unref?.();
  }

  // Gespeicherte (verschlüsselte) Zugangsdaten laden
  async function start() {
    setInterval(() => scheduleSync(0), SYNC_INTERVAL_MS).unref();
    const blob = await db.getConfig(CREDENTIALS_KEY);
    if (!blob) {
      console.log("Bring!: noch nicht eingerichtet (Seite /bring).");
      return;
    }
    try {
      const { email, password } = JSON.parse(decrypt(blob));
      activate(new BringClient(email, password));
      scheduleSync(1000);
    } catch (_) {
      state.setupError = "Die gespeicherten Bring-Zugangsdaten lassen sich nicht entschlüsseln (wurde SESSION_SECRET geändert?). Bitte neu einrichten.";
      console.error("Bring!: Zugangsdaten nicht entschlüsselbar – Einrichtung nötig.");
    }
  }

  // Einrichtung über die Bring-Seite: erst anmelden, nur bei Erfolg verschlüsselt speichern
  async function setup(email, password) {
    if (client) throw new BringError("Bring ist bereits eingerichtet.", 409);
    const candidate = new BringClient(email, password);
    await candidate.login();
    const lists = await candidate.loadLists();
    await db.setConfig(CREDENTIALS_KEY, encrypt(JSON.stringify({ email, password })));
    await db.deleteConfig(LIST_KEY);
    await db.clearBringListed();
    resetState();
    activate(candidate);
    state.lists = lists;
    await syncNow();
    return state;
  }

  async function disconnect() {
    generation++;
    client = null;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    await db.deleteConfig(CREDENTIALS_KEY);
    await db.deleteConfig(LIST_KEY);
    await db.clearBringListed();
    resetState();
    try { onChange(); } catch (_) {}
  }

  async function setList(listUuid) {
    if (!client) throw new BringError("Bring ist nicht eingerichtet.", 400);
    if (state.lists.length && !state.lists.some((l) => l.listUuid === listUuid)) {
      throw new BringError("Unbekannte Liste.", 400);
    }
    await db.setConfig(LIST_KEY, listUuid);
    await db.clearBringListed(); // Einträge der alten Liste nicht als "abgehakt" werten
    state.purchase = [];
    await syncNow();
    return state;
  }

  // Einträge von Hand über die Bring-Seite ändern. Danach immer ein Abgleich:
  // Abhaken eines Vorrat-Artikels schreibt so sofort die Menge gut.
  const ITEM_OPERATIONS = { add: "TO_PURCHASE", complete: "TO_RECENTLY", remove: "REMOVE" };

  async function changeItem(action, name, spec = "") {
    const operation = ITEM_OPERATIONS[action];
    if (!operation) throw new BringError("Unbekannte Aktion.", 400);
    const c = client;
    if (!c) throw new BringError("Bring ist nicht eingerichtet.", 400);
    const listUuid = await currentListUuid(c);
    const list = await c.getList(listUuid);
    const existing = list.purchase.find((i) => i.itemId === name);
    if (action !== "add" && !existing) {
      throw new BringError("Der Artikel steht nicht mehr auf der Liste.", 404);
    }
    await c.batchUpdate(listUuid, [{
      itemId: name,
      spec: action === "add" ? spec : existing.specification || "",
      uuid: existing?.uuid,
      operation
    }]);
    await syncNow();
    return state;
  }

  return { state, scheduleSync, syncNow, start, setup, disconnect, setList, changeItem, needOf, bringNameOf, specFor };
}

module.exports = { createBringSync, BringClient, BringError };
