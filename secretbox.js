// Verschlüsselung für Zugangsdaten in der Datenbank (AES-256-GCM).
// Der Schlüssel wird aus SESSION_SECRET abgeleitet und liegt damit nie in der Datenbank.
// Wird SESSION_SECRET geändert, lassen sich gespeicherte Daten nicht mehr entschlüsseln
// und müssen neu eingegeben werden.

const crypto = require("crypto");

const SECRET = process.env.SESSION_SECRET || "bestellsystem-secret";
if (!process.env.SESSION_SECRET) {
  console.warn("Warnung: SESSION_SECRET ist nicht gesetzt – gespeicherte Zugangsdaten sind nur schwach geschützt.");
}

const KEY = Buffer.from(crypto.hkdfSync("sha256", SECRET, "bestellsystem", "credentials-v1", 32));

function encrypt(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", KEY, iv);
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64"), tag.toString("base64"), ciphertext.toString("base64")].join(".");
}

function decrypt(blob) {
  const [version, iv, tag, ciphertext] = String(blob).split(".");
  if (version !== "v1" || !iv || !tag || !ciphertext) throw new Error("Unbekanntes Format");
  const decipher = crypto.createDecipheriv("aes-256-gcm", KEY, Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64")), decipher.final()]).toString("utf8");
}

module.exports = { encrypt, decrypt };
