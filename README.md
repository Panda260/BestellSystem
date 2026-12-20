# BestellSystem

Ein kleines Web-Bestellsystem mit Live-Updates für Kasse, Küche und Kunden.

## Funktionen

- Startseite `/` mit Eingabefeld für die 3-stellige Bestell-ID.
- Geschützte Bestellaufnahme unter `/bestellen` (Passwort über `BESTELL_PASSWORD`).
- Küchenansicht unter `/bestellungen` mit Live-Status.
- Kundenstatus unter `/<bestellid>` (QR-Code wird nach dem Anlegen erzeugt).
- Live-Updates via WebSocket (Socket.IO).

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

Passen Sie die Werte in `docker-compose.yml` oder per Environment-Overrides an.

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
