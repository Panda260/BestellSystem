# BestellSystem

Ein kleines Web-Bestellsystem mit Live-Updates für Kasse, Küche und Kunden.

## Funktionen

- Startseite `/` mit Eingabefeld für die 3-stellige Bestell-ID.
- Geschützte Bestellaufnahme unter `/bestellen` (Passwort über `BESTELL_PASSWORD`).
- Küchenansicht unter `/bestellungen` mit Live-Status.
- Kundenstatus unter `/<bestellid>` (QR-Code wird nach dem Anlegen erzeugt).
- Live-Updates via WebSocket (Socket.IO).

## Bring!-Einkaufsliste und Vorrat

- Unter **Produkte** bekommt jedes Produkt optional einen **Sollbestand** (wie viel immer
  da sein soll) und einen **Bring-Namen** (leer = Produktname; mehrere Produkte mit
  demselben Bring-Namen werden auf der Liste zusammengezählt).
- Jede Bestellung zieht vom Ist-Bestand ab. Die Differenz zum Sollbestand steht als
  „x Stück“ auf der Bring-Liste.
- Wird der Artikel in der Bring-App abgehakt, schreibt das System die Menge wieder gut.
  Ist-Bestand und „Aufgefüllt“ lassen sich auf der Seite **Bring** (Menü oben rechts) auch
  von Hand setzen.
- Der Abgleich mit Bring läuft immer im Hintergrund (kurz nach einer Bestellung und alle
  5 Minuten). Ist Bring langsam oder nicht erreichbar, verzögert das keine Bestellung;
  der Fehler steht dann auf der Bring-Seite.
- Einrichtung auf der Bring-Seite: E-Mail und Passwort des Bring-Kontos eingeben. Das
  Formular erscheint nur, solange kein Konto verbunden ist; zum Wechseln „Konto trennen“.
  Die Zugangsdaten werden erst nach erfolgreichem Login gespeichert, AES-256-GCM-verschlüsselt
  in der Tabelle `app_config`. Der Schlüssel wird aus `SESSION_SECRET` abgeleitet und liegt
  nicht in der Datenbank. Wird `SESSION_SECRET` geändert, muss Bring neu eingerichtet werden.
- Ohne verbundenes Konto wird der Vorrat trotzdem gezählt, nur nicht an Bring übertragen.
  Hat das Konto mehrere Listen, wählst du die Liste auf der Bring-Seite.
- Eigener kleiner Client in `bring.js` für die inoffizielle Bring-API (ohne Zusatzpaket).
  Ändert Bring die API, kann der Abgleich ausfallen; die Bestellungen laufen weiter.

## Durchsagen mit Piper

Wird eine Bestellung fertig, erscheint in der Admin-Ansicht ein Countdown und danach eine Durchsage über das iPad (Einstellungen → „Sound & Durchsagen“).

Die Sprache erzeugt **Piper** als eigener Container (`piper/`, deutsche Stimmen im Image). Der Server schickt den Text dorthin, bekommt eine WAV-Datei und die Geräte spielen sie nur noch ab. Dadurch klingt es überall gleich, es braucht keine Stimmen im Browser, und die Lautstärke geht auch über 0 dB (Web Audio mit Begrenzer).

- Der Server findet Piper über `PIPER_URL` (im mitgelieferten Compose `http://piper:5000`).
- Piper nicht erreichbar oder `PIPER_URL` leer: Die Geräte sprechen den Text selbst mit der Browser-Stimme (Rückfall). Bestellungen bleiben davon unberührt.
- Stimme (`thorsten-high` ist Standard, `thorsten-medium` ist schneller), Tempo, Lautstärke und Ansagetext stellst du in den Einstellungen ein.
- Das Image `ghcr.io/panda260/bestellsystem-piper` baut GitHub Actions nur, wenn sich `piper/` ändert (ca. 300 MB, die Stimmen sind enthalten).
- Das iPad braucht nach jedem Laden der Seite einmal eine Berührung (iOS), Auto-Sperre aus und Safari im Vordergrund.

Dienst neben das BestellSystem in die Compose-Datei, z. B.:

```yaml
services:
  bestellsystem:
    # ... wie bisher ...
    environment:
      PIPER_URL: http://piper:5000
  piper:
    image: ghcr.io/panda260/bestellsystem-piper:latest
    restart: always
```

## TV-Ansicht: Entwürfe

Zehn Vorschläge für eine neue `/tv`-Ansicht (Namen sind Platzhalter). Details in [docs/tv-designs](docs/tv-designs/).

**1 · Drei Spalten**
![Drei Spalten](docs/tv-designs/1-drei-spalten.png)

**2 · Abfahrtstafel**
![Abfahrtstafel](docs/tv-designs/2-abfahrtstafel.png)

**3 · Ruhig & hell**
![Ruhig & hell](docs/tv-designs/3-ruhig-hell.png)

**4 · Pizzeria**
![Pizzeria](docs/tv-designs/4-pizzeria.png)

**5 · Fortschrittsbalken**
![Fortschrittsbalken](docs/tv-designs/5-fortschrittsbalken.png)

**6 · Terminal**
![Terminal](docs/tv-designs/6-terminal.png)

**7 · Neon**
![Neon](docs/tv-designs/7-neon.png)

**8 · Kreidetafel**
![Kreidetafel](docs/tv-designs/8-kreidetafel.png)

**9 · Aufruf**
![Aufruf](docs/tv-designs/9-aufruf.png)

**10 · Bento**
![Bento](docs/tv-designs/10-bento.png)

## Lokaler Start

Benötigt eine unterstützte Node.js-LTS-Version (24.x, mindestens 24.22.1).

```bash
npm install
npm start
```

Die Anwendung läuft dann unter `http://localhost:3000`.

## Docker Compose

```bash
docker compose up --build -d
```

Die Anwendung läuft dann unter `http://localhost:3001`.

Standardwerte:
- `BESTELL_PASSWORD`: Passwort für `/bestellen`
- `SESSION_SECRET`: Secret für die Session-Cookies
- `PORT`: Port (Standard 3000, wird auf 3001 gemappt)

Die Werte stehen in einer Datei `.env` neben der `docker-compose.yml`. Sie ist per
`.gitignore` und `.dockerignore` ausgeschlossen und gehört nicht ins Repo:

```bash
cp .env.example .env
# BESTELL_PASSWORD und SESSION_SECRET eintragen, z. B. SESSION_SECRET=$(openssl rand -hex 32)
```

Fehlt ein Wert, bricht `docker compose up` mit einer Meldung ab.

### Aktualisieren (z. B. nach Node.js-Sicherheitsupdates)

Ein bestehendes Image behält seine Node-Laufzeit, bis es auf einem frisch
gezogenen Base-Image neu gebaut wird. Das anonyme Volume `/app/node_modules`
muss dabei erneuert werden, sonst bleiben native Module (sqlite3) der alten
Node-Version erhalten:

```bash
docker compose build --pull
docker compose up -d --renew-anon-volumes
docker compose exec bestellsystem node -v
```

### Production-Compose (vorgefertigtes Image)

Für den Einsatz mit einem vorgefertigten Image aus der Registry kann
stattdessen diese Konfiguration verwendet werden:

```yaml
services:
  bestellsystem:
    image: ghcr.io/panda260/bestellsystem:main
    ports:
      - "3000:3000"
    environment:
      BESTELL_PASSWORD: "changeme"
      SESSION_SECRET: "replace-me"
    volumes:
      - ./data:/app/data
```

Aktualisieren mit `docker compose pull && docker compose up -d`.
