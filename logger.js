// Einheitliche Logzeilen für `docker logs`: "HH:MM:SS [Bereich] Text"
// (Zeitzone kommt aus TZ, im Container Europe/Berlin)
function log(area, message) {
  const time = new Date().toLocaleTimeString("de-DE", { hour12: false });
  console.log(`${time} [${area}] ${message}`);
}

// Artikelliste kurz: ["Brezel","Brezel","Pizza"] -> "2× Brezel, Pizza"
function summarizeItems(names) {
  const counts = new Map();
  (names || []).forEach((n) => counts.set(n, (counts.get(n) || 0) + 1));
  return Array.from(counts, ([n, c]) => (c > 1 ? `${c}× ${n}` : n)).join(", ");
}

module.exports = { log, summarizeItems };
