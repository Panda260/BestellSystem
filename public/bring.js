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
  els.purchase.innerHTML = `<ul class="bring-items">${data.purchase
    .map((i) => `<li><span class="bring-item-name">${esc(i.name)}</span>${i.spec ? `<span class="bring-item-spec">${esc(i.spec)}</span>` : ""}</li>`)
    .join("")}</ul>`;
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

socket.on("bring:update", () => load());
socket.on("connect", () => load(true));
load();
