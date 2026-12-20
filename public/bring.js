// Bring-Seite: Einrichtung (nur ohne verbundenes Konto), Status, Einkaufsliste und Vorrat
const socket = io();
watchConnection(socket);

const els = {
  setupCard: document.getElementById("bring-setup"),
  setupNotice: document.getElementById("bring-setup-notice"),
  setupForm: document.getElementById("bring-setup-form"),
  setupEmail: document.getElementById("bring-email"),
  setupPassword: document.getElementById("bring-password"),
  setupBtn: document.getElementById("bring-setup-btn"),
  setupError: document.getElementById("bring-setup-error"),
  connectedCard: document.getElementById("bring-connected"),
  account: document.getElementById("bring-account"),
  disconnectBtn: document.getElementById("bring-disconnect-btn"),
  listCard: document.getElementById("bring-list-card"),
  status: document.getElementById("bring-status"),
  syncBtn: document.getElementById("bring-sync-btn"),
  listLabel: document.getElementById("bring-list-label"),
  listSelect: document.getElementById("bring-list-select"),
  purchase: document.getElementById("bring-purchase"),
  stock: document.getElementById("bring-stock")
};

// Solange jemand einen Ist-Wert eintippt, nicht neu zeichnen
let editing = false;
let pendingRender = null;

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function formatTime(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function renderStatus(data) {
  // Einrichtung nur zeigen, solange kein Konto verbunden ist
  els.setupCard.classList.toggle("hidden", data.configured);
  els.connectedCard.classList.toggle("hidden", !data.configured);
  els.listCard.classList.toggle("hidden", !data.configured);
  els.setupNotice.classList.toggle("hidden", !data.setupError);
  els.setupNotice.textContent = data.setupError || "";
  if (!data.configured) return;

  els.account.textContent = data.email || "";
  els.status.className = "bring-status";
  if (data.lastError) {
    els.status.classList.add("error");
    els.status.textContent = `Fehler beim Abgleich: ${data.lastError}`;
  } else if (data.lastSync) {
    els.status.classList.add("ok");
    els.status.textContent = `Abgeglichen um ${formatTime(data.lastSync)} Uhr`;
  } else {
    els.status.textContent = "Noch nicht abgeglichen…";
  }

  if (data.lists && data.lists.length > 1) {
    els.listLabel.classList.remove("hidden");
    els.listSelect.classList.remove("hidden");
    els.listSelect.innerHTML = data.lists
      .map((l) => `<option value="${esc(l.listUuid)}" ${l.listUuid === data.listUuid ? "selected" : ""}>${esc(l.name)}</option>`)
      .join("");
  } else {
    els.listLabel.classList.add("hidden");
    els.listSelect.classList.add("hidden");
  }
}

function renderPurchase(data) {
  if (!data.configured) return;
  if (!data.purchase.length) {
    els.purchase.innerHTML = `<p class="hint">${data.lastSync ? "Die Liste ist leer." : "Lade…"}</p>`;
    return;
  }
  lastPurchase = data.purchase;
  // Vorrat-Einträge kann man nur abhaken: Entfernen würde sie beim nächsten Abgleich
  // wieder eintragen, solange der Vorrat fehlt.
  els.purchase.innerHTML = `<ul class="bring-items">${data.purchase
    .map((i, idx) => `
      <li class="${i.managed ? "managed" : ""}">
        <div class="bring-item-text">
          <span class="bring-item-name">${esc(i.name)}</span>
          ${i.spec ? `<span class="bring-item-spec">${esc(i.spec)}</span>` : ""}
          ${i.managed ? `<span class="bring-item-tag">Vorrat</span>` : ""}
        </div>
        <div class="bring-item-actions">
          <button type="button" class="bring-item-btn done" data-action="complete" data-index="${idx}" title="Gekauft (abhaken)" aria-label="${esc(i.name)} als gekauft abhaken">✓</button>
          ${i.managed ? "" : `<button type="button" class="bring-item-btn remove" data-action="remove" data-index="${idx}" title="Von der Liste entfernen" aria-label="${esc(i.name)} entfernen">✕</button>`}
        </div>
      </li>`)
    .join("")}</ul>`;
}

let lastPurchase = [];

function showItemError(message) {
  const el = document.getElementById("bring-item-error");
  el.textContent = message || "";
  el.classList.toggle("hidden", !message);
}

async function changeItem(action, name, spec = "") {
  showItemError("");
  const res = await fetch(`/api/bring/items/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, spec })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    showItemError(data.error || "Änderung fehlgeschlagen.");
    load();
    return false;
  }
  render(data);
  return true;
}

function renderStock(data) {
  if (!data.stock.length) {
    els.stock.innerHTML = `<p class="hint">Noch kein Produkt hat einen Sollbestand.</p>`;
    return;
  }
  els.stock.innerHTML = `
    <table class="stats-table bring-stock-table">
      <thead>
        <tr><th>Produkt</th><th>Soll</th><th>Ist</th><th>Nachkauf</th><th></th></tr>
      </thead>
      <tbody>
        ${data.stock.map((p) => `
          <tr class="${p.active ? "" : "inactive"} ${p.need > 0 ? "needs-restock" : ""}">
            <td>
              ${esc(p.name)}
              ${p.bringName !== p.name ? `<small class="hint bring-alias">Bring: ${esc(p.bringName)}</small>` : ""}
              ${p.active ? "" : `<small class="hint bring-alias">deaktiviert, nicht auf der Liste</small>`}
            </td>
            <td>${p.target}</td>
            <td><input type="number" min="0" max="${p.target}" step="1" value="${p.current}" data-id="${p.id}" class="bring-current" aria-label="Ist-Bestand ${esc(p.name)}" /></td>
            <td class="bring-need">${p.need > 0 ? p.need : "–"}</td>
            <td>${p.need > 0 ? `<button type="button" class="button success small" data-fill="${p.id}" data-target="${p.target}">Aufgefüllt</button>` : ""}</td>
          </tr>
        `).join("")}
      </tbody>
    </table>
  `;
}

function render(data) {
  if (editing) {
    pendingRender = data;
    return;
  }
  pendingRender = null;
  renderStatus(data);
  renderPurchase(data);
  renderStock(data);
}

async function load(refresh = false) {
  const res = await fetch(`/api/bring${refresh ? "?refresh=1" : ""}`);
  if (res.status === 401) {
    window.location.href = "/";
    return;
  }
  render(await res.json());
}

async function setCurrent(id, current) {
  const res = await fetch(`/api/bring/stock/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ current })
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    alert(err.error || "Speichern fehlgeschlagen");
  }
  load();
}

els.stock.addEventListener("focusin", (e) => {
  if (e.target.classList.contains("bring-current")) editing = true;
});
els.stock.addEventListener("focusout", (e) => {
  if (!e.target.classList.contains("bring-current")) return;
  editing = false;
  if (pendingRender) render(pendingRender);
});
els.stock.addEventListener("change", (e) => {
  const input = e.target;
  if (!input.classList.contains("bring-current")) return;
  const value = parseInt(input.value, 10);
  if (!Number.isInteger(value) || value < 0) {
    load();
    return;
  }
  editing = false;
  setCurrent(input.dataset.id, value);
});
els.stock.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-fill]");
  if (!btn) return;
  btn.disabled = true;
  setCurrent(btn.dataset.fill, parseInt(btn.dataset.target, 10));
});

els.syncBtn.addEventListener("click", async () => {
  els.syncBtn.disabled = true;
  els.status.textContent = "Gleiche ab…";
  try {
    const res = await fetch("/api/bring/sync", { method: "POST" });
    render(await res.json());
  } finally {
    els.syncBtn.disabled = false;
  }
});

els.listSelect.addEventListener("change", async () => {
  els.listSelect.disabled = true;
  els.status.textContent = "Wechsle Liste…";
  try {
    const res = await fetch("/api/bring/list", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ listUuid: els.listSelect.value })
    });
    const data = await res.json();
    if (!res.ok) alert(data.error || "Wechsel fehlgeschlagen");
    else render(data);
  } finally {
    els.listSelect.disabled = false;
  }
});

els.setupForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  els.setupBtn.disabled = true;
  els.setupBtn.textContent = "Verbinde…";
  els.setupError.classList.add("hidden");
  try {
    const res = await fetch("/api/bring/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: els.setupEmail.value, password: els.setupPassword.value })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      els.setupError.textContent = data.error || "Verbindung fehlgeschlagen.";
      els.setupError.classList.remove("hidden");
      return;
    }
    els.setupForm.reset();
    render(data);
  } catch (_) {
    els.setupError.textContent = "Server nicht erreichbar.";
    els.setupError.classList.remove("hidden");
  } finally {
    els.setupBtn.disabled = false;
    els.setupBtn.textContent = "Mit Bring verbinden";
  }
});

els.disconnectBtn.addEventListener("click", async () => {
  if (!confirm("Bring-Konto wirklich trennen? Die gespeicherten Zugangsdaten werden gelöscht. Die Einträge auf der Bring-Liste bleiben stehen.")) return;
  els.disconnectBtn.disabled = true;
  try {
    const res = await fetch("/api/bring/disconnect", { method: "POST" });
    if (res.ok) render(await res.json());
  } finally {
    els.disconnectBtn.disabled = false;
  }
});

els.purchase.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  const item = lastPurchase[Number(btn.dataset.index)];
  if (!item) return;
  if (btn.dataset.action === "remove" && !confirm(`„${item.name}“ von der Bring-Liste entfernen?`)) return;
  btn.closest("li").classList.add("busy");
  els.purchase.querySelectorAll("button").forEach((b) => (b.disabled = true));
  await changeItem(btn.dataset.action, item.name);
});

document.getElementById("bring-add-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const nameInput = document.getElementById("bring-add-name");
  const specInput = document.getElementById("bring-add-spec");
  const btn = document.getElementById("bring-add-btn");
  const name = nameInput.value.trim();
  if (!name) return;
  btn.disabled = true;
  try {
    if (await changeItem("add", name, specInput.value.trim())) {
      e.target.reset();
      nameInput.focus();
    }
  } finally {
    btn.disabled = false;
  }
});

socket.on("bring:update", () => load());
socket.on("connect", () => load(true));
load();
