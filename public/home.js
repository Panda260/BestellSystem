const socket = io({
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 5000,
});
const staffOrders = document.getElementById("staff-orders");
const itemSummary = document.getElementById("item-summary");

let allOrders = [];
let searchQuery = "";

watchConnection(socket);
socket.emit("join", { role: "staff" });

socket.on("connect", () => {
  socket.emit("join", { role: "staff" });
});

socket.on("orders:update", (orders) => {
  allOrders = orders;
  renderOrders(orders);
  renderItemSummary(orders);
});

// Anzahl offener (noch nicht abgeholter) Artikel je Sorte im Header
function renderItemSummary(orders) {
  if (!itemSummary) return;
  const counts = new Map();
  orders.forEach((order) => {
    order.items.forEach((item) => {
      if (item.pickedUp) return;
      counts.set(item.name, (counts.get(item.name) || 0) + 1);
    });
  });
  if (!counts.size) {
    itemSummary.innerHTML = '<span class="item-summary-empty">Keine offenen Artikel</span>';
    return;
  }
  itemSummary.innerHTML = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "de"))
    .map(([name, count]) =>
      `<span class="item-chip"><span class="item-chip-name">${escapeHtml(name)}:</span> <strong>${count}</strong></span>`
    )
    .join("");
}

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

// ---- Search ----
const searchBtn = document.getElementById("search-btn");
const searchBar = document.getElementById("search-bar");
const searchInput = document.getElementById("order-search");
const searchClose = document.getElementById("search-close");

searchBtn.addEventListener("click", () => {
  searchBar.classList.toggle("hidden");
  if (!searchBar.classList.contains("hidden")) {
    searchInput.focus();
  }
});

searchClose.addEventListener("click", () => {
  searchBar.classList.add("hidden");
  searchInput.value = "";
  searchQuery = "";
  renderOrders(allOrders);
});

searchInput.addEventListener("input", () => {
  searchQuery = searchInput.value.trim().toLowerCase();
  renderOrders(allOrders);
});

function matchesSearch(order) {
  if (!searchQuery) return true;
  const name = (order.customerName || "").toLowerCase();
  const id = String(order.id);
  return name.includes(searchQuery) || id.includes(searchQuery);
}

function renderOrders(orders) {
  const filtered = orders.filter(matchesSearch);
  const sorted = [...filtered].sort(
    (a, b) => new Date(a.createdAt) - new Date(b.createdAt)
  );
  if (!sorted.length) {
    staffOrders.innerHTML = searchQuery
      ? '<div class="empty-state">Keine Treffer für Suche.</div>'
      : '<div class="empty-state">Keine offenen Bestellungen.</div>';
    return;
  }

  staffOrders.innerHTML = sorted
    .map((order) => {
      const allDone = order.items.length > 0 && order.items.every((i) => i.done);
      const cardClass = allDone ? "order-card ready" : "order-card";

      const itemsHtml = order.items
        .map((item, index) => {
          if (item.pickedUp) return "";
          const ovenBtn = item.done ? "" : `<button class="oven-toggle small ${item.inOven ? "in-oven" : "not-in-oven"}" onclick="toggleItemOven('${order.id}', ${index})">${item.inOven ? "🔥 Im Ofen" : "Nicht im Ofen"}</button>`;
          return `
          <li>
            <span class="item-label ${item.done ? "item-done" : ""}">${escapeHtml(item.name)}</span>
            <div class="item-actions">
              ${ovenBtn}
              ${item.done
                ? `<button class="pickup-btn-small" onclick="pickupItem('${order.id}', ${index})">Abgeholt</button>`
                : `<button class="button success small done-btn" data-order="${order.id}" data-index="${index}">Fertig</button>`
              }
            </div>
          </li>`;
        })
        .join("");

      const countdownHtml = announceCountdownHtml(order.id);
      // 🔊 nur, wenn mindestens ein Artikel fertig und noch nicht abgeholt ist
      const hasReady = order.items.some((i) => i.done && !i.pickedUp);
      const speakerHtml = soundEnabled && hasReady
        ? `<button class="announce-btn" data-order="${escapeHtml(order.id)}" aria-label="Durchsage abspielen" title="Durchsage abspielen">🔊</button>`
        : "";
      return `
      <div class="${cardClass}">
        <div class="order-card-header${countdownHtml ? " has-announce" : ""}">
          <div class="order-id-row">
            <span class="order-number">#${order.id}</span>
            ${order.customerName ? `<span class="order-name">${escapeHtml(order.customerName)}</span>` : ""}
          </div>
          <div class="order-card-actions">
            ${countdownHtml}
            ${speakerHtml}
            ${showQr ? `<button class="qr-small-btn" onclick="showQR('${order.id}')" aria-label="QR-Code">QR</button>` : ""}
          </div>
        </div>

        <ul class="status-list">${itemsHtml}</ul>
      </div>
    `;
    })
    .join("");

  staffOrders.querySelectorAll(".done-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await fetch(`/api/orders/${btn.dataset.order}/items/${btn.dataset.index}/toggle`, {
        method: "POST",
      });
    });
  });
}

window.toggleItemOven = async (orderId, index) => {
  await fetch(`/api/orders/${orderId}/items/${index}/toggle-oven`, { method: "POST" });
};

window.toggleOven = async (orderId) => {
  await fetch(`/api/orders/${orderId}/toggle-oven`, { method: "POST" });
};

window.showQR = async (orderId) => {
  const res = await fetch(`/api/orders/${orderId}/qr`);
  if (!res.ok) return;
  const { qrCodeDataUrl } = await res.json();
  const modal = document.createElement("div");
  modal.className = "qr-modal";
  modal.innerHTML = `
    <div class="qr-modal-content">
      <button class="qr-modal-close" onclick="this.closest('.qr-modal').remove()">&times;</button>
      <h2>Bestellung #${orderId}</h2>
      <img src="${qrCodeDataUrl}" alt="QR-Code" />
      <p class="hint">QR-Code scannen für Status</p>
    </div>`;
  modal.onclick = (e) => {
    if (e.target === modal) modal.remove();
  };
  document.body.appendChild(modal);
};

window.pickupItem = async (orderId, index) => {
  try {
    await fetch(`/api/orders/${orderId}/items/${index}/pickup`, { method: "POST" });
  } catch (e) { console.error("Pickup failed:", e); }
};

// ---- Durchsagen (Countdown, 🔊-Knopf, Rückmeldung) ----
// Schalter aus den Einstellungen: "Durchsagen aktiv" blendet 🔊 aus,
// "QR-Code nach Bestellung anzeigen" blendet den QR-Knopf aus (unabhängig voneinander)
let soundEnabled = true;
let showQr = true;

async function loadSoundEnabled() {
  try {
    const res = await fetch("/api/tv-settings", { cache: "no-store" });
    if (!res.ok) return;
    const settings = await res.json();
    const nextSound = String(settings.soundEnabled ?? "1") !== "0";
    const nextQr = String(settings.orderShowQr ?? "1") !== "0";
    if (nextSound !== soundEnabled || nextQr !== showQr) {
      soundEnabled = nextSound;
      showQr = nextQr;
      renderOrders(allOrders);
    }
  } catch (_) { /* Zustand bleibt */ }
}
loadSoundEnabled();
socket.on("tv-settings:update", loadSoundEnabled);
socket.on("connect", loadSoundEnabled);

// Map orderId → { endsAt (lokale Uhr), total (ms), products }
const announcePending = new Map();
let announceClockOffset = 0; // serverNow − Date.now()
let announceTimer = null;
// Nach Ablauf ohne neuen Server-Stand die Pille spätestens so lange stehen lassen
const ANNOUNCE_STALE_MS = 8000;

socket.on("announce:state", (state) => {
  if (!state || typeof state !== "object") return;
  if (Number.isFinite(state.serverNow)) {
    announceClockOffset = state.serverNow - Date.now();
  }
  const pending = state.pending && typeof state.pending === "object" ? state.pending : {};
  const now = Date.now();
  const next = new Map();
  Object.entries(pending).forEach(([orderId, entry]) => {
    if (!entry || !Number.isFinite(entry.endsAt)) return;
    const endsAt = entry.endsAt - announceClockOffset;
    const prev = announcePending.get(String(orderId));
    // Gleicher Countdown (gleiches Ende) → ursprüngliche Gesamtdauer behalten
    const total = prev && prev.endsAt === endsAt ? prev.total : Math.max(0, endsAt - now);
    next.set(String(orderId), {
      endsAt,
      total,
      products: Array.isArray(entry.products) ? entry.products : [],
    });
  });
  announcePending.clear();
  next.forEach((v, k) => announcePending.set(k, v));
  renderOrders(allOrders);
  syncAnnounceTimer();
});

socket.on("announce:result", (result) => {
  showAnnounceResult(result);
});

function announceRemainingMs(entry) {
  return entry.endsAt - Date.now();
}

function announceCountdownLabel(remaining) {
  if (remaining <= 0) return "🔊 Durchsage …";
  return `🔊 Durchsage in ${Math.ceil(remaining / 1000)} s`;
}

function announceProgress(entry, remaining) {
  if (remaining <= 0 || !entry.total) return 0;
  return Math.max(0, Math.min(100, (remaining / entry.total) * 100));
}

function announceCountdownHtml(orderId) {
  const entry = announcePending.get(String(orderId));
  if (!entry) return "";
  const remaining = announceRemainingMs(entry);
  const expired = remaining <= 0;
  const products = entry.products.length ? `: ${entry.products.join(", ")}` : "";
  const title = expired
    ? "Durchsage wird abgespielt"
    : `Antippen zum Abbrechen${products}`;
  return `
    <button type="button" class="announce-countdown${expired ? " expired" : ""}" data-order="${escapeHtml(orderId)}"
      aria-label="${escapeHtml(expired ? "Durchsage wird abgespielt" : "Durchsage-Countdown abbrechen")}" title="${escapeHtml(title)}"${expired ? " disabled" : ""}>
      <span class="announce-countdown-row">
        <span class="announce-countdown-text">${escapeHtml(announceCountdownLabel(remaining))}</span>
        <span class="announce-countdown-x" aria-hidden="true">✕</span>
      </span>
      <span class="announce-countdown-bar" aria-hidden="true"><span class="announce-countdown-fill" style="width: ${announceProgress(entry, remaining).toFixed(1)}%"></span></span>
    </button>`;
}

// Aktualisiert nur Text und Balken der vorhandenen Pillen (kein Neuzeichnen der Liste)
function tickAnnounceCountdowns() {
  let running = false;
  let stale = false;
  const now = Date.now();
  announcePending.forEach((entry, orderId) => {
    const remaining = entry.endsAt - now;
    if (remaining > 0) running = true;
    if (remaining < -ANNOUNCE_STALE_MS) {
      announcePending.delete(orderId);
      stale = true;
    }
  });
  staffOrders.querySelectorAll(".announce-countdown[data-order]").forEach((pill) => {
    const entry = announcePending.get(pill.dataset.order);
    if (!entry) return;
    const remaining = announceRemainingMs(entry);
    const text = pill.querySelector(".announce-countdown-text");
    const fill = pill.querySelector(".announce-countdown-fill");
    const label = announceCountdownLabel(remaining);
    if (text && text.textContent !== label) text.textContent = label;
    if (fill) fill.style.width = `${announceProgress(entry, remaining).toFixed(1)}%`;
    if (remaining <= 0 && !pill.classList.contains("expired")) {
      pill.classList.add("expired");
      pill.disabled = true;
      pill.title = "Durchsage wird abgespielt";
      pill.setAttribute("aria-label", "Durchsage wird abgespielt");
    }
  });
  if (stale) renderOrders(allOrders);
  // Weiterlaufen, solange gezählt wird oder abgelaufene Einträge noch auf den Server warten
  if (!running && !announcePending.size) stopAnnounceTimer();
  return running;
}

function syncAnnounceTimer() {
  if (!announcePending.size) {
    stopAnnounceTimer();
    return;
  }
  if (!announceTimer) announceTimer = setInterval(tickAnnounceCountdowns, 250);
  tickAnnounceCountdowns();
}

function stopAnnounceTimer() {
  if (announceTimer) {
    clearInterval(announceTimer);
    announceTimer = null;
  }
}

// Klicks auf Countdown-Pille und 🔊-Knopf (Delegation, überlebt Neuzeichnen)
staffOrders.addEventListener("click", (e) => {
  const pill = e.target.closest(".announce-countdown");
  if (pill && staffOrders.contains(pill)) {
    cancelAnnounceCountdown(pill.dataset.order);
    return;
  }
  const btn = e.target.closest(".announce-btn");
  if (btn && staffOrders.contains(btn)) {
    playOrderAnnouncement(btn);
  }
});

async function cancelAnnounceCountdown(orderId) {
  const entry = announcePending.get(orderId);
  if (!entry || announceRemainingMs(entry) <= 0) return;
  // Sofort ausblenden; der Server bestätigt per announce:state
  announcePending.delete(orderId);
  renderOrders(allOrders);
  syncAnnounceTimer();
  try {
    const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/announce/cancel`, { method: "POST" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    showAnnounceToast("Durchsage abgebrochen", "info");
  } catch (err) {
    console.error("Durchsage abbrechen fehlgeschlagen:", err);
    showAnnounceToast("Abbrechen fehlgeschlagen", "error");
  }
}

async function playOrderAnnouncement(btn) {
  const { order } = btn.dataset;
  if (btn.classList.contains("busy")) return;
  btn.classList.add("busy");
  setTimeout(() => btn.classList.remove("busy"), 1000);
  try {
    const res = await fetch(
      `/api/orders/${encodeURIComponent(order)}/announce`,
      { method: "POST" }
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    showAnnounceResult(await res.json());
  } catch (err) {
    console.error("Durchsage fehlgeschlagen:", err);
    showAnnounceToast("Durchsage fehlgeschlagen", "error");
  }
}

// Gleiche Meldung (z. B. HTTP-Antwort + announce:result zur selben Durchsage) nur einmal zeigen
const ANNOUNCE_DEDUP_MS = 3000;
let lastAnnounceToast = { key: "", at: 0 };

function showAnnounceResult(result) {
  if (!result || typeof result !== "object") return;
  let message;
  let kind;
  if (result.noAnnouncer) {
    message = "Kein iPad verbunden – Durchsage nicht abgespielt";
    kind = "error";
  } else if (result.announcerNotReady) {
    message = "iPad noch nicht freigeschaltet – dort einmal tippen";
    kind = "warn";
  } else if (result.text) {
    message = `🔊 „${result.text}“`;
    kind = "success";
  } else {
    return;
  }
  const key = `${message}|${result.text || ""}`;
  const now = Date.now();
  if (key === lastAnnounceToast.key && now - lastAnnounceToast.at < ANNOUNCE_DEDUP_MS) return;
  lastAnnounceToast = { key, at: now };
  showAnnounceToast(message, kind);
}

let announceToastEl = null;
let announceToastTimer = null;

function showAnnounceToast(message, kind = "info") {
  if (!announceToastEl) {
    announceToastEl = document.createElement("div");
    announceToastEl.className = "announce-toast";
    announceToastEl.setAttribute("role", "status");
    announceToastEl.setAttribute("aria-live", "polite");
    announceToastEl.addEventListener("click", () => announceToastEl.classList.remove("show"));
    document.body.appendChild(announceToastEl);
  }
  announceToastEl.textContent = message;
  announceToastEl.className = `announce-toast ${kind}`;
  // Reflow, damit die Einblend-Animation bei direkt folgenden Meldungen erneut läuft
  void announceToastEl.offsetWidth;
  announceToastEl.classList.add("show");
  clearTimeout(announceToastTimer);
  announceToastTimer = setTimeout(() => announceToastEl.classList.remove("show"), 3500);
}
