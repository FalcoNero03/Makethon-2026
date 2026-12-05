# hub spotter – Hub-Karte Hamm (Challenge 1 „Find the Hub“)

Eine Datei, ein Doppelklick: **`hub-karte.html`** öffnet die Karte ohne Server. Daten (GeoJSON) und Leaflet 1.9.4 sind eingebettet, das **`hub spotter`**-Logo (Petrol `#084C57`, Limettengrün `#B6F92B`, Rastervorlage unter `material/hub-spotter-logo.png`) ist als Inline-SVG integriert. Nur die Hintergrundkarten brauchen Internet (amtliche Kacheln, OSM umschaltbar).

Die Karte startet auf der Innenstadt mit dem **Flächen-Trichter** (`849 → 234 → 53 → 5` Standorte), dem **Heute/Netz-Vergleich** (heute 41,9 % Fläche vs. mit Netz 98,3 % Fläche und 97,4 % Einwohner im 400-m-Einzug) und der Bewertungskarte pro Standort. **Klick auf die Karte** zeigt den Abstand zur nächsten bestehenden Paketstation, ob die 200-m-K.O.-Regel greift, die Überlappung der 400-m-Einzugskreise mit Bewertung und die nächste Fläche oder den nächsten Vorschlag.

## Optionales lokales Backend (Live-Hub-Suche, Pin-Prüfung & Decision 1)

Per Doppelklick (`file://`) bleibt die Karte vollständig offline-fähig mit dem statischen 5er-Referenznetz; alle KI-Bereiche bleiben ausgeblendet und es finden keine API-Abrufe statt. Für die **dynamische Live-Netzsuche aus allen 234 geeigneten Flächen** (4 Ziel-Chips *Ausgewogen / Viele Menschen / Ganze Fläche / Micro-Depots* + Alltagssprache-Eingabe), **Pin-Setzen per Kartenklick** inkl. *„Optimales Netz um diesen Pin suchen“* und **Gemini Decision 1 Standortbewertung** kann lokal der Server gestartet werden:

```powershell
python -X utf8 backend/server.py
```

Anschließend öffnen unter: `http://localhost:8000/hub-karte.html` (im Live-Modus wird das vorab berechnete 5er-Referenznetz automatisch ausgeblendet und durch das Live-Netz ersetzt; Details siehe `KARTEN-AUSBAU.md`).

## Neu bauen

```
python -X utf8 recherche/hub_karte/build.py
```

Aufruf aus dem Projektordner `makethon 2026` (der Pfad zu `build.py` ist unabhängig vom Arbeitsordner). Es genügt Python 3, keine Pakete. `build.py` liest `rohdaten/`, `wissensbasis/*.geojson`, `recherche/freie_bauflaechen_hamm/flaechen.csv` und `recherche/hub_vorschlaege/*.geojson`, schreibt `ebenen/*.geojson`, `quellen.csv` und `hub-karte.html` (Vorlage: `vorlage.html`) und prüft am Ende alle Koordinaten (Raum Hamm: Breite 51,6 bis 51,75, Länge 7,7 bis 8,0).

Rohdaten neu holen (nur lesende Abrufe bei Stadt Hamm, Overpass und unpkg, danach `build.py`):

```
python -X utf8 recherche/hub_karte/holen.py
```

Die vorhandenen Rohdaten sind der Stand vom 2026-12-05 (Stadtdaten) beziehungsweise 2026-12-04 (OSM). Ein Neuabruf kann am Rand des Abfragerechtecks einzelne weitere Objekte liefern. Der Suchraum selbst bleibt gleich. Overpass ist häufig ausgelastet (502); `holen.py` probiert drei Spiegel in mehreren Runden. Spiegel können einen älteren OSM-Stand haben (beim Test: 70 statt 72 Paketstationen, Stand 2026-06-01), der Datenstand steht in der Ausgabe von `holen.py`.

## Ebenen

Jede Ebene zeigt in der Karte Quelle, Lizenz und Datenstand (Schalter „i“). Die Farbkennung der Chips: **amtlich** (Stadt, Land, Bund), **Betreiber** (Anbieterangabe), **Hinweis** (nicht amtlich, OSM, Inserate), **Annahme** (Team), **Projekt** (Daten des Teams), **offen** (nicht belegt).

| Nr. | Ebene | Objekte | Art der Quelle | Datei in `ebenen/` |
| :-- | :-- | --: | :-- | :-- |
| 1a | Innenstadt (ISEK-Programmgebiet, Innenstadtring, Wallring, Stadtbezirk Mitte) | 4 | Hinweis (aus OSM-Achsen rekonstruiert); Stadtbezirk amtlich | `01_innenstadt` |
| 1b | Suchraum 2 km um den Marktplatz | 1 | **Annahme** des Teams | `02_suchraum` |
| 1c | Fußgängerzonen (ALKIS 42001-FKT-5130) | 20 | amtlich (Stadt Hamm) | `03_fussgaengerzonen` |
| 2 | Verfügbare Freiflächen mit Beleg (F01, F02 bis F05, F06) | 3 | Anbieterangabe (grün) und Hinweis (orange) | `04_frei_verfuegbar` |
| 2b | Städtische Baugebiete, Wohnbau (nur zur Orientierung, Standard aus) | 6 | amtlich, Eignung offen | `05_baugebiete_stadt` |
| 3a | Parkplätze (ALKIS 42009-FKT-5310), mit OSM-Hinweisen | 92 | amtlich | `06_parkplaetze_stadt` |
| 3b | Parkhäuser und Parkdecks (Gebäudefunktion 2460, 2461, 2462) | 27 | amtlich | `07_parkhaeuser_stadt` |
| 3c | Tiefgaragen (2465, Standard aus) | 40 | amtlich | `08_tiefgaragen_stadt` |
| 3d | Weitere Parkflächen, nur in OSM | 119 | Hinweis (nicht amtlich) | `09_parkflaechen_osm` |
| 4 | Weitere mögliche Orte: Hauptbahnhof-Haltestellen, Rathaus, Technisches Rathaus, OSM-Brachen | 10 | amtlich (Lage) und Hinweis, Eignung **offen** | `10_weitere_orte` |
| 5 | Bestehende Paketstationen mit 400-m-Einzug und 200-m-K.O.-Zone | 27 | Hinweis (OSM, 26) und Annahme (1) | `11_paketstationen_bestand` |
| 6 | Kandidaten S-01 bis S-19 (15 Standorte) | 15 | Projektdaten, Status je Kandidat | `12_kandidaten` |
| 7 | Depots und vorgelagerte Hubs im Raum Hamm | 9 | Projektdaten | `13_depots` |
| 8 | Lkw-Vorrangrouten | 0 | **offen**: keine Geometrie verfügbar | `14_lkw_routen` |
| 9 | Netzvorschlag mit Rang und 400-m-Einzug | 5 | Projektdaten (anderer Agent), Lage der Parkplätze amtlich | `15_netzvorschlag` |

Die Parkplatz-, Parkhaus- und Tiefgaragen-Popups nennen die Fläche (aus den amtlichen Geometrien in UTM 32 berechnet), ob ein **12-m²-Hub (M)** und ein **Micro-Depot (≥ 600 m²)** flächenmäßig passt, und den Abstand zur nächsten Station. Eigentum, Pacht, 24/7-Zugang, Zufahrt und Strom stehen auf „offen“, wo es keinen Beleg gibt.

Die Flächen der Parkplatz-, Parkhaus- und Tiefgaragen-Ebenen sind rot umrandet, wenn sie **ganz** im 200-m-K.O.-Bereich einer bestehenden Station liegen, und rot gestrichelt, wenn sie **teilweise** darin liegen. Das ist ein Hinweis aus den OSM-Stationen, kein Urteil.

### Netzvorschlag und Bestandsstationen (Dateien des anderen Agenten)

- `recherche/hub_vorschlaege/paketstationen_bestand.geojson` wird für die Stationen **bevorzugt** gelesen (27 Stationen). Fehlt die Datei, fällt `build.py` auf die OSM-Abfrage in `rohdaten/osm/osm_parcel_locker.json` zurück (72 Objekte im Raum Hamm).
- `recherche/hub_vorschlaege/vorschlaege.geojson` wird gelesen (5 Vorschläge, Rang 1 bis 5). Fehlt die Datei, bleibt die Ebene leer, die Karte zeigt einen Hinweis, und der Befehl zum Neubauen steht im Hinweis.
- Beide Dateien werden **nur gelesen**, nie verändert. Nach einer Änderung dort genügt `build.py`.
- Die Chips folgen dem Feld `quelle_typ` der Objekte (Hinweis, Betreiber, amtlich, Annahme). Ohne dieses Feld entscheidet `quelle_amtlich` und der Quellentext (OSM, Inserat, Makler = Hinweis).

## Hintergrundkarten

| Karte | Dienst | Lizenz |
| :-- | :-- | :-- |
| basemap.de Web Raster Grau (Standard) und Farbe | BKG / AdV, WMTS `sgx.geodatenzentrum.de` | CC BY 4.0, © GeoBasis-DE / BKG |
| Luftbild NRW | Geobasis NRW, WMS `wms_nw_dop` | Datenlizenz Deutschland – Zero 2.0 |
| Stadtplan Hamm digital | RVR, WMS `spw2_orange` | dl-de/by-2-0, enthält OSM |
| OpenStreetMap (Hinweis, nicht amtlich) | OSM-Standardkacheln | ODbL |

## Quellen

Vollständige Liste mit Link, Lizenz, Datenstand und „amtlich ja/nein“: **`quellen.csv`** (Spalten `quelle_id;titel;herausgeber;url;lizenz;datenstand;ebene;amtlich_ja_nein`, UTF-8 mit BOM, Trennzeichen Semikolon) und in der Karte unter „Quellen & Lizenzen“.

Städtische Datensätze (Open-Data-Portal `hamm.opendata.ruhr`, abgerufen über den WFS 1.1.0 der Stadt Hamm, `https://www.hamm.de/wmsserver/qgisserver/qgis_mapserv.fcgi.exe?MAP=C:/qgis_server_daten/<projekt>.qgs`, Ausgabe GeoJSON, EPSG:4326):

| Datensatz | Projekt / Layer | Verwendet für |
| :-- | :-- | :-- |
| Tatsächliche Nutzung in Hamm (ALKIS) | `od_kataster` / `ax_tatsaechlichenutzung` | Parkplätze, Fußgängerzonen |
| Gebäude in Hamm (ALKIS) | `od_kataster` / `gebauede` | Parkhäuser, Tiefgaragen |
| Adressen der Stadt Hamm | `od_kataster` / `adressen` | Lage der Freiflächen und Orte, Adresse der Parkhäuser |
| Aktuelle Baugebiete in der Stadt Hamm | `od_bauen_planen_wohnen` / `aktuelle_baugebiete` | Städtische Baugebiete |
| Stadtbezirksgrenzen der Stadt Hamm | `od_bauen_planen_wohnen` / `Stadtbezirksgrenzen` | Innenstadt (Bezirk Mitte) |
| Haltestellen in Hamm | `od_verkehr` / `Haltestelle` | Hauptbahnhof-Haltestellen |

Lizenz der städtischen Datensätze: Datenlizenz Deutschland – Namensnennung 2.0 (laut CKAN-Metadaten). Quellenvermerk: „Stadt Hamm, Datenlizenz Deutschland – Namensnennung 2.0“. Die OSM-Daten stehen unter ODbL (© OpenStreetMap-Mitwirkende).

Die ALKIS-Kennungen (42009-FKT-5310 Parkplatz, 42001-FKT-5130 Fußgängerzone, Gebäudefunktion 2460 bis 2465) wurden per Websuche im ALKIS-Objektartenkatalog nachgeschlagen und an OSM-Parkplätzen gegengeprüft.

## Rangfolge der Quellen (Vorgabe der Jury)

1. Daten der Stadt Hamm (Open-Data-Portal, Geoportal, hamm.de, Lkw-Routenplan) und `material/`.
2. Amtliche Daten von Land, Bund und RVR, mit Quellenangabe.
3. Paketstationen: Standortfinder der Betreiber als „Betreiberangabe“, OSM nur als „Hinweis (nicht amtlich)“.
4. OSM, Immobilien-, Makler- und Entwicklerseiten nur als sichtbar markierter Hinweis und nie als alleinige Grundlage.

Freiflächen erscheinen nur mit Angebotsbeleg. FNK-Flächen ohne Beleg sind nicht dargestellt.

## Dateien

```
hub-karte.html     fertige Karte (Doppelklick oder über Worker/Server)
vorlage.html       Vorlage mit Platzhaltern (Oberfläche und Logik)
build.py           baut ebenen/, quellen.csv und hub-karte.html
holen.py           holt die Rohdaten neu
ebenen/            18 GeoJSON-Dateien (WGS84) je Ebene, auch einzeln in QGIS ladbar
quellen.csv        Quellenliste
offen.md           was nicht belegt ist
rohdaten/          heruntergeladene Rohdaten (Stadt Hamm, OSM, Leaflet, Capabilities der Kartendienste)
wrangler.jsonc     Cloudflare-Workers-Konfiguration (hub-spotter: Static Assets + /api/* Worker)
worker/            TypeScript Cloudflare Worker (Live-Suche aus 234 Flächen, Pin-Prüfung, Decision 1, Interactions & File Search RAG)
scripts/           sync-public.mjs kopiert beim Build nur öffentliche Assets nach public/
```

## Cloudflare Deployment & GitHub CI/CD (Workers Builds)

Das Repository ist direkt als **Cloudflare Worker + Workers Static Assets** vorkonfiguriert (`wrangler.jsonc`, kostenloser Workers Free Plan):

1. **GitHub verbinden:** Im Cloudflare-Dashboard den Worker `hub-spotter` unter **Settings → Build** mit diesem GitHub-Repository (`main`) verbinden (`npx wrangler deploy`). Bei jedem `git push` baut `node scripts/sync-public.mjs` den öffentlichen Ordner `public/` (nur 22 Dateien) und deployt Karte + `/api/*`-Backend automatisch (Live-URL: `https://hub-spotter.makethon-hamm.workers.dev`).
2. **Secret setzen:** Unter **Settings → Variables and Secrets** einmalig das Secret **`GEMINI_API_KEY`** hinterlegen (nicht im Repo committen!).
3. **Lokal testen:** `GEMINI_API_KEY=...` in `.dev.vars` (gitignored) legen und `npm install`, `npm run typecheck`, `npm run dev` ausführen.

## Prüfungen beim Bauen und danach

- `build.py` meldet Koordinaten außerhalb des Raums Hamm (Breite 51,6 bis 51,75, Länge 7,7 bis 8,0). Beim letzten Lauf lagen alle innerhalb.
- Leaflet wird nur eingebettet, wenn die Datei in `rohdaten/lib/` die offizielle SRI-Prüfsumme hat; sonst setzt `build.py` ein CDN-Tag mit derselben Prüfsumme.
- Alle `ebenen/*.geojson` sind gültiges GeoJSON; der Skriptteil der HTML-Datei und die eingebetteten Daten wurden mit `node --check` beziehungsweise `json.loads` geprüft.
- Die Abstandsregeln folgen `recherche/team_dossiers/Abstand-und-Ueberschneidung.md` (Einzugsradius 400 m, unter 200 m K.O., 600 bis 693 m optimal). Die Karte rechnet die Überlappungsformel nach, bewertet aber nicht neu.

## Annahmen und Grenzen

Siehe `offen.md`. Kurz: Suchraum 2 km ist eine Annahme, die Innenstadt-Abgrenzung ist rekonstruiert, die Stationen stammen überwiegend aus OSM und sind nicht mit den Standortfindern der Betreiber abgeglichen, Lkw-Vorrangrouten liegen nicht als Geometrie vor, und für keine Fläche ist Eigentum, 24/7-Zugang, Zufahrt oder Strom belegt.
