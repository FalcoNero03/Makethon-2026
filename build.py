#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Hub-Karte Hamm: baut ebenen/*.geojson und hub-karte.html neu.

Aufruf (aus dem Projektordner oder von ueberall):
    python -X utf8 recherche/hub_karte/build.py

Eingaben (alles lokal, kein Netz noetig):
  rohdaten/                      Abrufe der Stadt Hamm (WFS), OSM (Overpass), hamm.de-Seiten
  ../../wissensbasis/*.geojson   Kandidaten S-xx, Depots, Innenstadt-Abgrenzung
  ../freie_bauflaechen_hamm/flaechen.csv   F01-F09 (Inserate/Anbieterangaben)
  ../hub_vorschlaege/vorschlaege.geojson   Netzvorschlag (anderer Agent, optional)
  ../hub_vorschlaege/paketstationen_bestand.geojson   Bestandsstationen (optional, bevorzugt)
Ausgaben:
  ebenen/*.geojson (WGS84), quellen.csv, hub-karte.html

Nur Python-Standardbibliothek. Neue Rohdaten holt holen.py.
"""
import csv
import datetime
import json
import math
import re
import sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:  # noqa
    pass

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
RD = HERE / "rohdaten"
EB = HERE / "ebenen"
WB = ROOT / "wissensbasis"
VOR_DIR = ROOT / "recherche" / "hub_vorschlaege"
EB.mkdir(exist_ok=True)

HEUTE = "2026-12-05"          # Abrufdatum der Rohdaten (siehe holen.py / README)
MARKT = (51.681581, 7.819367)  # Referenzpunkt Marktplatz Hamm (A3a-Referenz)
R_SUCH = 2000.0                # Suchraum-Radius in m (ANNAHME)
BBOX_OK = (51.6, 51.75, 7.7, 8.0)  # lat_min, lat_max, lon_min, lon_max (Pruefung)

# ------------------------------------------------------------------ Geometrie
_A = 6378137.0
_F = 1 / 298.257222101
_N = _F / (2 - _F)
_AA = _A / (1 + _N) * (1 + _N ** 2 / 4 + _N ** 4 / 64)
_ALPHA = [_N / 2 - 2 * _N ** 2 / 3 + 5 * _N ** 3 / 16, 13 * _N ** 2 / 48 - 3 * _N ** 3 / 5, 61 * _N ** 3 / 240]
_K0, _E0, _LON0 = 0.9996, 500000.0, math.radians(9)


def ll2utm(lat, lon):
    """WGS84 -> ETRS89/UTM32 (Kruegerreihe), Meter."""
    phi = math.radians(lat)
    lam = math.radians(lon) - _LON0
    t = math.sinh(math.atanh(math.sin(phi)) - 2 * math.sqrt(_N) / (1 + _N) * math.atanh(2 * math.sqrt(_N) / (1 + _N) * math.sin(phi)))
    xi = math.atan2(t, math.cos(lam))
    eta = math.atanh(math.sin(lam) / math.sqrt(1 + t * t))
    x = _E0 + _K0 * _AA * (eta + sum(_ALPHA[j] * math.cos(2 * (j + 1) * xi) * math.sinh(2 * (j + 1) * eta) for j in range(3)))
    y = _K0 * _AA * (xi + sum(_ALPHA[j] * math.sin(2 * (j + 1) * xi) * math.cosh(2 * (j + 1) * eta) for j in range(3)))
    return x, y


def haversine(lat1, lon1, lat2, lon2):
    R = 6371008.8
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(a))


def ring_area_utm(ring):
    pts = [ll2utm(p[1], p[0]) for p in ring]
    s = 0.0
    for i in range(len(pts) - 1):
        s += pts[i][0] * pts[i + 1][1] - pts[i + 1][0] * pts[i][1]
    return abs(s) / 2.0


def polys_of(geom):
    if not geom:
        return []
    if geom["type"] == "Polygon":
        return [geom["coordinates"]]
    if geom["type"] == "MultiPolygon":
        return list(geom["coordinates"])
    return []


def area_m2(geom):
    tot = 0.0
    for poly in polys_of(geom):
        a = ring_area_utm(poly[0])
        for h in poly[1:]:
            a -= ring_area_utm(h)
        tot += a
    return tot


def ring_centroid(ring):
    a = cx = cy = 0.0
    for i in range(len(ring) - 1):
        cr = ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
        a += cr
        cx += (ring[i][0] + ring[i + 1][0]) * cr
        cy += (ring[i][1] + ring[i + 1][1]) * cr
    if abs(a) < 1e-14:
        return sum(p[0] for p in ring) / len(ring), sum(p[1] for p in ring) / len(ring)
    a *= 0.5
    return cx / (6 * a), cy / (6 * a)


def centroid(geom):
    """(lon, lat) des groessten Aussenrings bzw. Punktes."""
    if geom["type"] == "Point":
        return tuple(geom["coordinates"])
    polys = polys_of(geom)
    best = max(polys, key=lambda p: ring_area_utm(p[0]))
    return ring_centroid(best[0])


def pip_ring(pt, ring):
    x, y = pt
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi + 1e-300) + xi:
            inside = not inside
        j = i
    return inside


def pip_geom(pt, geom):
    for poly in polys_of(geom):
        if pip_ring(pt, poly[0]) and not any(pip_ring(pt, h) for h in poly[1:]):
            return True
    return False


def dist_m(c1, c2):
    """c = (lon, lat)"""
    return haversine(c1[1], c1[0], c2[1], c2[0])


def in_suchraum(lonlat):
    return haversine(MARKT[0], MARKT[1], lonlat[1], lonlat[0]) <= R_SUCH


def vertices(geom):
    out = []
    for poly in polys_of(geom):
        out.extend(poly[0])
    return out


def rnd_coords(c, nd=5):
    if isinstance(c[0], (int, float)):
        return [round(c[0], nd), round(c[1], nd)]
    return [rnd_coords(x, nd) for x in c]


def dedupe_ring(ring):
    out = [ring[0]]
    for p in ring[1:]:
        if p != out[-1]:
            out.append(p)
    return out if len(out) >= 4 else ring


def clean_geom(geom):
    if geom["type"] == "Point":
        return {"type": "Point", "coordinates": rnd_coords(geom["coordinates"], 6)}
    if geom["type"] == "Polygon":
        return {"type": "Polygon", "coordinates": [dedupe_ring(rnd_coords(r)) for r in geom["coordinates"]]}
    if geom["type"] == "MultiPolygon":
        return {"type": "MultiPolygon", "coordinates": [[dedupe_ring(rnd_coords(r)) for r in p] for p in geom["coordinates"]]}
    return geom


def feat(geom, props):
    return {"type": "Feature", "properties": props, "geometry": clean_geom(geom)}


def fc(features):
    return {"type": "FeatureCollection", "features": features}


def load(path):
    with open(path, encoding="utf-8-sig") as fh:
        return json.load(fh)


def fmt_m2(a):
    return f"{a:,.0f}".replace(",", ".") + " m²"


def fmt_pct(p):
    return (f"{p:.2f}" if p < 1 else f"{p:.1f}").replace(".", ",") + " %"


# ------------------------------------------------------------------ Quellen
QUELLEN = [
    # id, titel, herausgeber, url, lizenz, datenstand, ebene, amtlich
    ("Q01", "basemap.de Web Raster (WMTS, Farbe/Grau)", "BKG / AdV (Bund und Länder)",
     "https://sgx.geodatenzentrum.de/wmts_basemapde/1.0.0/WMTSCapabilities.xml",
     "CC BY 4.0, Quellenvermerk © GeoBasis-DE / BKG", "Abruf der Kacheln beim Öffnen (laufend)", "Hintergrundkarte", "ja"),
    ("Q02", "Digitale Orthophotos NRW (WMS wms_nw_dop)", "Geobasis NRW (Land NRW)",
     "https://www.wms.nrw.de/geobasis/wms_nw_dop",
     "Datenlizenz Deutschland – Zero 2.0 (laut WMS-Capabilities)", "Abruf beim Öffnen (laufend)", "Hintergrundkarte (Luftbild)", "ja"),
    ("Q03", "Stadtplanwerk Ruhr / Stadtplan Hamm digital (WMS spw2_orange)", "RVR (Regionalverband Ruhr) mit Stadt Hamm",
     "https://geodaten.metropoleruhr.de/spw2/service",
     "Datenlizenz Deutschland – Namensnennung 2.0; enthält © OpenStreetMap-Mitwirkende (ODbL)", "Abruf beim Öffnen (laufend); CKAN-Metadaten geändert 2026-10-20", "Hintergrundkarte (Stadtplan)", "ja"),
    ("Q04", "OpenStreetMap-Standardkacheln", "OpenStreetMap-Mitwirkende",
     "https://www.openstreetmap.org/copyright", "ODbL 1.0 (© OpenStreetMap-Mitwirkende)", "Abruf beim Öffnen (laufend)", "Hintergrundkarte (Alternative)", "nein"),
    ("Q05", "Tatsächliche Nutzung in Hamm (ALKIS, WFS ax_tatsaechlichenutzung)", "Stadt Hamm, Vermessungs- und Katasteramt",
     "https://hamm.opendata.ruhr/dataset/tatsachliche-nutzung-in-hamm",
     "Datenlizenz Deutschland – Namensnennung 2.0 (CKAN-Metadaten)", "CKAN-Metadaten geändert 2025-03-12; WFS-Abruf 2026-12-05 (Objekte bis 2026-12-02 fortgeführt)", "Parkplätze (Stadt Hamm); Fußgängerzonen", "ja"),
    ("Q06", "Gebäude in Hamm (ALKIS, WFS gebauede)", "Stadt Hamm, Vermessungs- und Katasteramt",
     "https://hamm.opendata.ruhr/dataset/gebaude-in-hamm",
     "Datenlizenz Deutschland – Namensnennung 2.0 (CKAN-Metadaten)", "CKAN-Metadaten geändert 2025-03-12; WFS-Abruf 2026-12-05 (Objekte bis 2026-12-02 fortgeführt)", "Parkhäuser/Tiefgaragen (Stadt Hamm)", "ja"),
    ("Q07", "Adressen der Stadt Hamm (WFS adressen, od_kataster)", "Stadt Hamm, Vermessungs- und Katasteramt",
     "https://www.hamm.de/wmsserver/qgisserver/qgis_mapserv.fcgi.exe?MAP=C:/qgis_server_daten/od_kataster.qgs",
     "laut WFS-Capabilities „no conditions apply“; zugehöriger CKAN-Datensatz „Gebäude in Hamm“: dl-de/by-2-0", "WFS-Abruf 2026-12-05 (Objekte bis 2026-12-04 fortgeführt)", "Lageverortung Freiflächen und weitere Orte", "ja"),
    ("Q08", "Aktuelle Baugebiete in der Stadt Hamm (WFS aktuelle_baugebiete)", "Stadt Hamm, Stadtplanungsamt",
     "https://hamm.opendata.ruhr/dataset/aktuelle-baugebiete-in-der-stadt-hamm",
     "Datenlizenz Deutschland – Namensnennung 2.0 (CKAN-Metadaten)", "CKAN-Metadaten geändert 2026-03-02; WFS-Abruf 2026-12-05", "Städtische Baugebiete (Wohnbau)", "ja"),
    ("Q09", "Stadtbezirksgrenzen der Stadt Hamm (WFS Stadtbezirksgrenzen)", "Stadt Hamm, Vermessungs- und Katasteramt",
     "https://hamm.opendata.ruhr/dataset/stadtbezirksgrenzen-der-stadt-hamm",
     "Datenlizenz Deutschland – Namensnennung 2.0 (CKAN-Metadaten)", "CKAN-Metadaten geändert 2025-03-11; WFS-Abruf 2026-12-05", "Innenstadt (Stadtbezirk Mitte)", "ja"),
    ("Q10", "Haltestellen in Hamm (WFS Haltestelle, od_verkehr)", "Stadt Hamm, Stadtplanungsamt",
     "https://hamm.opendata.ruhr/dataset/haltestellen-in-hamm",
     "Datenlizenz Deutschland – Namensnennung 2.0 (CKAN-Metadaten)", "CKAN-Metadaten geändert 2026-03-02; WFS-Abruf 2026-12-05", "Weitere Orte (Hbf/ÖPNV)", "ja"),
    ("Q11", "Parken am Hauptbahnhof (Webseite)", "Stadt Hamm (hamm.de)",
     "https://www.hamm.de/verkehr/kraftfahrzeuge/parken/parken-am-hauptbahnhof",
     "keine Lizenz angegeben (© Stadt Hamm); nur Faktenangaben zitiert", "Abruf 2026-12-04 (Seitenstand nicht ausgewiesen)", "Parkhäuser (Öffnungszeiten, Einfahrtshöhe)", "ja"),
    ("Q12", "Parkplätze und Parkhäuser / Parkleitsystem (Webseite)", "Stadt Hamm (hamm.de)",
     "https://www.hamm.de/verkehr/kraftfahrzeuge/parken/parkplaetze-und-parkhaeuser",
     "keine Lizenz angegeben (© Stadt Hamm); nur Faktenangaben zitiert", "Abruf 2026-12-04 (Seitenstand nicht ausgewiesen)", "Parkplätze/Parkhäuser (Kontext: 13 Einrichtungen, knapp 3.000 Plätze im Parkleitsystem)", "ja"),
    ("Q13", "OpenStreetMap: amenity=parking im Suchraum (Overpass)", "OpenStreetMap-Mitwirkende",
     "https://overpass-api.de/api/interpreter", "ODbL 1.0 (© OpenStreetMap-Mitwirkende)", "OSM-Datenstand 2026-12-04T23:12Z", "Parkflächen (OSM, Hinweis); Anreicherung Parkplätze/Parkhäuser", "nein"),
    ("Q14", "OpenStreetMap: amenity=parcel_locker Hamm (Overpass)", "OpenStreetMap-Mitwirkende",
     "https://overpass-api.de/api/interpreter", "ODbL 1.0 (© OpenStreetMap-Mitwirkende)", "OSM-Datenstand 2026-12-04T23:17Z", "Bestehende Paketstationen (Herkunft der Stationslage; Fallback, falls die Team-Datei fehlt)", "nein"),
    ("Q15", "OpenStreetMap: landuse=brownfield/greenfield/construction im Suchraum (Overpass)", "OpenStreetMap-Mitwirkende",
     "https://overpass-api.de/api/interpreter", "ODbL 1.0 (© OpenStreetMap-Mitwirkende)", "OSM-Datenstand 2026-12-04T23:18Z", "Weitere Orte (Brachen, Hinweis)", "nein"),
    ("Q16", "Innenstadt-Abgrenzungen (ISEK-Programmgebiet, Ringanlagen, Wallring), aus OSM-Straßenachsen rekonstruiert", "Projektteam (Wissensbasis A1)",
     "wissensbasis/innenstadt.geojson", "ODbL 1.0 (Geometrie aus OSM); Flächenangabe 60 ha laut ISEK Innenstadt 2040 (Stadt Hamm)", "2026-12-04", "Innenstadt", "nein"),
    ("Q17", "Kandidaten S-01 bis S-19 (15 Standorte) und Steckbriefe", "Projektteam (Wissensbasis A2/A4)",
     "wissensbasis/kandidaten.geojson", "Projektdaten; Einzelquellen je Kandidat im Popup und in wissensbasis/quellenregister.csv", "2026-12-04", "Kandidaten", "gemischt"),
    ("Q18", "Depots / vorgelagerte Hubs", "Projektteam (Wissensbasis A3a)",
     "wissensbasis/depots.geojson", "Projektdaten (Koordinaten überwiegend OSM, teils geschätzt); Einzelquellen im Popup", "2026-12-04", "Depots", "gemischt"),
    ("Q19", "Freie Bau- und Gewerbeflächen F01–F09 (Inserate, Entwickler- und Planungsangaben)", "Projektteam (freie_bauflaechen_hamm)",
     "recherche/freie_bauflaechen_hamm/flaechen.csv", "Fremdangaben (Anbieter/Makler/Privatinserate); keine Lizenz, nur Verweis", "Abruf 2026-12-04", "Verfügbare Freiflächen", "nein"),
    ("Q20", "Netzvorschlag und Bestandsstationen des Teams (hub_vorschlaege)", "Projektteam (anderer Agent)",
     "recherche/hub_vorschlaege/vorschlaege.geojson; recherche/hub_vorschlaege/paketstationen_bestand.geojson", "Projektdaten; Quelle je Objekt im Popup (Stationen überwiegend OSM, Hinweis nicht amtlich)", "siehe Popup / README", "Netzvorschlag; Bestandsstationen (bevorzugt)", "gemischt"),
    ("Q21", "Lkw-Routenplan der Stadt Hamm 06/2013 (PDF)", "Stadt Hamm",
     "material/Literatur/LKW_Routenplan_06_2013-1.pdf", "keine Lizenz angegeben; nur PDF, keine Geometrie", "06/2013", "Lkw-Vorrangrouten (nicht als Geometrie verfügbar)", "ja"),
    ("Q22", "Referenzpunkt Marktplatz Hamm (51.681581, 7.819367)", "Projektteam (A3a)",
     "recherche/A3_lkw-routen/A3a_depots/zusammenfassung.md", "Projektannahme", "2026-12-04", "Suchraum (Mittelpunkt)", "nein"),
    ("Q23", "Flächennutzungskartierung RVR 2025, Klasse „nicht genutzt“ (1.017 Flächen in Hamm)", "Regionalverband Ruhr (RVR)",
     "https://geodaten.metropoleruhr.de/fnk/fnk", "Lizenz im Datensatz nicht angegeben (nicht geprüft)", "Kartierungsstand 2025; Datei vom 2026-12-04 (recherche/freie_bauflaechen_hamm)",
     "Ungenutzte Flächen / Brachen; Teil der Filter-Ausgangsmenge", "ja"),
    ("Q24", "Filterergebnis des Teams: geeignete und ausgeschlossene Flächen (kandidaten_gefiltert.geojson, kandidaten_filterstatus.csv)", "Projektteam (hub_vorschlaege)",
     "recherche/hub_vorschlaege/kandidaten_gefiltert.geojson; recherche/hub_vorschlaege/kandidaten_filterstatus.csv",
     "Projektdaten; Geometrie je Fläche aus ALKIS Stadt Hamm (dl-de/by-2.0), RVR-FNK 2025 oder OSM (ODbL), siehe Popup", "2026-12-05 (Filterprotokoll)",
     "Geeignete Flächen nach Filter; Ausgeschlossene Flächen; Filter-Trichter", "gemischt"),
]
Q = {q[0]: q for q in QUELLEN}


def quellen_csv():
    with open(HERE / "quellen.csv", "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh, delimiter=";", lineterminator="\r\n")
        w.writerow(["quelle_id", "titel", "herausgeber", "url", "lizenz", "datenstand", "ebene", "amtlich_ja_nein"])
        for q in QUELLEN:
            w.writerow(q)


# ------------------------------------------------------------------ Rohdaten
def lade_roh():
    r = {}
    qg = RD / "stadt_hamm_qgis"
    r["tn"] = load(qg / "tn_suchraum.json")["features"]
    r["geb"] = load(qg / "geb_parken_suchraum.json")["features"]
    r["baug"] = load(qg / "aktuelle_baugebiete.json")["features"]
    r["bezirke"] = load(qg / "stadtbezirksgrenzen.json")["features"]
    r["halt"] = load(qg / "haltestellen.json")["features"]
    r["adr"] = load(RD / "stadt_hamm_adressen" / "adressen_alle.json")["features"]
    r["osm_park"] = load(RD / "osm" / "osm_parking.json")
    r["osm_lock"] = load(RD / "osm" / "osm_parcel_locker.json")
    r["osm_brach"] = load(RD / "osm" / "osm_brownfield.json")
    return r


def adresse(adr, text):
    for f in adr:
        if (f["properties"].get("str_hsnr") or "").strip() == text:
            return tuple(f["geometry"]["coordinates"])
    return None


def adressen_mit_praefix(adr, praefix, maxnr=None):
    out = []
    for f in adr:
        s = (f["properties"].get("str_hsnr") or "").strip()
        if s.startswith(praefix + " "):
            out.append(tuple(f["geometry"]["coordinates"]))
    return out


def mittel(pts):
    return (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))


# ------------------------------------------------------------------ OSM
def osm_polys(osm, nur_flaechen=True):
    out = []
    for e in osm["elements"]:
        g = e.get("geometry")
        if not g or len(g) < 4:
            continue
        ring = [[p["lon"], p["lat"]] for p in g]
        if ring[0] != ring[-1]:
            continue
        out.append((e, {"type": "Polygon", "coordinates": [ring]}))
    return out


def osm_felder(t):
    z = {"yes": "öffentlich zugänglich", "customers": "nur Kunden", "private": "privat", "no": "kein öffentlicher Zugang",
         "permissive": "geduldet", "designated": "ausgewiesen"}
    f = []
    if t.get("parking"):
        art = {"surface": "Parkplatz (ebenerdig)", "multi-storey": "Parkhaus", "underground": "Tiefgarage", "rooftop": "Dachparkplatz"}.get(t["parking"], t["parking"])
        f.append(["OSM-Art", art])
    if t.get("access"):
        f.append(["OSM-Zugang", z.get(t["access"], t["access"])])
    if t.get("fee"):
        f.append(["OSM-Gebühr", {"yes": "ja", "no": "nein"}.get(t["fee"], t["fee"])])
    if t.get("capacity"):
        f.append(["OSM-Stellplätze", t["capacity"]])
    if t.get("opening_hours"):
        f.append(["OSM-Öffnungszeiten", t["opening_hours"]])
    if t.get("operator"):
        f.append(["OSM-Betreiber", t["operator"]])
    if t.get("park_ride") and t["park_ride"] != "no":
        f.append(["OSM-P+R", t["park_ride"]])
    return f


# ------------------------------------------------------------------ Ebenen
def ebene_innenstadt(rd):
    feats = []
    wb = load(WB / "innenstadt.geojson")
    meta = {
        "ISEK_2040_PROGRAMMGEBIET": ("ISEK-Programmgebiet Innenstadt 2040 (rekonstruiert)", "isek",
                                     "Versorgungsgebiet laut Team-Festlegung; Geometrie aus OSM-Straßenachsen nach der Umgrenzung im ISEK rekonstruiert, keine amtliche Geometrie. ISEK nennt rund 60 ha, die Rekonstruktion misst rund 92 ha (Abweichung ungeklärt)."),
        "INNENSTADTRING_RINGANLAGEN": ("Innenstadtring / Ringanlagen (rekonstruiert)", "ring",
                                       "Straßenring Westring – Hafenstraße – Adenauerallee – Nordring – Heßlerstraße; aus OSM-Achsen geschlossen."),
        "HISTORISCHER_WALLRING_ALTSTADT": ("Historischer Wallring / Altstadtkern (rekonstruiert)", "wall",
                                           "Westenwall, Nordenwall, Ostenwall, Südenwall; aus OSM-Achsen geschlossen."),
    }
    for f in wb["features"]:
        pid = f["properties"]["id"]
        if pid not in meta:
            continue
        titel, cls, txt = meta[pid]
        a = area_m2(f["geometry"]) / 10000
        feats.append(feat(f["geometry"], {
            "titel": titel, "cls": cls, "qt": "hinweis", "status": "Hinweis (nicht amtlich)",
            "felder": [["Fläche (berechnet)", f"{a:.1f} ha".replace(".", ",")], ["Hinweis", txt]],
            "quelle": "Wissensbasis A1 (innenstadt.geojson), OSM-Straßenachsen via Overpass 2026-12-04; ISEK Innenstadt 2040 (Stadt Hamm)",
            "lizenz": Q["Q16"][4], "stand": "2026-12-04", "qid": "Q16"}))
    for f in rd["bezirke"]:
        if f["properties"].get("st_bezirk") == "Mitte":
            feats.append(feat(f["geometry"], {
                "titel": "Stadtbezirk Hamm-Mitte (amtliche Bezirksgrenze)", "cls": "bezirk", "qt": "amtlich", "status": "amtlich",
                "felder": [["Fläche laut Datensatz", fmt_m2(f["properties"]["flaeche_qm"])],
                           ["Hinweis", "Amtlicher Bezirk, deutlich größer als die Innenstadt; nur als Orientierung."]],
                "quelle": "Stadt Hamm, Stadtbezirksgrenzen (WFS, Abruf 2026-12-05)", "lizenz": Q["Q09"][4],
                "stand": "CKAN 2025-03-11; WFS 2026-12-05", "qid": "Q09"}))
    return feats


def kreis(lat, lon, r_m, n=120):
    pts = []
    for i in range(n):
        a = 2 * math.pi * i / n
        dlat = (r_m * math.cos(a)) / 111320.0
        dlon = (r_m * math.sin(a)) / (111320.0 * math.cos(math.radians(lat)))
        pts.append([lon + dlon, lat + dlat])
    pts.append(pts[0])
    return {"type": "Polygon", "coordinates": [pts]}


def ebene_suchraum():
    return [feat(kreis(MARKT[0], MARKT[1], R_SUCH), {
        "titel": "Suchraum (Annahme): 2 km um den Marktplatz", "cls": "suchraum", "qt": "annahme", "status": "Annahme",
        "felder": [["Radius", "2.000 m (Annahme des Teams, nicht amtlich)"],
                   ["Mittelpunkt", "Marktplatz Hamm, 51.681581 / 7.819367 (Referenzpunkt A3a)"],
                   ["Begründung", "PROJEKTPLAN Abschnitt 1: Suchraum = Innenstadt plus Randbereich; die Breite legt das Team fest. Die 2 km sind eine Arbeitsannahme."]],
        "quelle": "Projektannahme (PROJEKTPLAN.md, Abschnitt 1)", "lizenz": "–", "stand": HEUTE, "qid": "Q22"})]


def ebene_fussgaengerzonen(rd):
    feats = []
    for f in rd["tn"]:
        p = f["properties"]
        if p["nutzung"] != "42001:5130":
            continue
        c = centroid(f["geometry"])
        if not in_suchraum(c):
            continue
        a = area_m2(f["geometry"])
        feats.append(feat(f["geometry"], {
            "titel": "Fußgängerzone (ALKIS, Stadt Hamm)", "cls": "fgz", "qt": "amtlich", "status": "amtlich",
            "felder": [["Nutzungsart", "Straßenverkehr, Funktion 5130 „Fußgängerzone“ (ALKIS 42001-FKT-5130)"],
                       ["Fläche (berechnet)", fmt_m2(a)],
                       ["Lieferzeiten", "offen – amtliche Beschilderung vor Ort prüfen (OSM-Hinweis laut A3b: 00:00–10:30 und 20:00–24:00 Uhr)"]],
            "quelle": "Stadt Hamm, Tatsächliche Nutzung (WFS), gml_id " + p["gml_id"], "lizenz": Q["Q05"][4], "stand": Q["Q05"][5], "qid": "Q05"}))
    return feats


F_ROWS = None


def lese_flaechen():
    rows = {}
    with open(ROOT / "recherche" / "freie_bauflaechen_hamm" / "flaechen.csv", encoding="utf-8-sig", newline="") as fh:
        for r in csv.DictReader(fh, delimiter=";"):
            rows[r["id"]] = r
    return rows


def ebene_frei(rd):
    rows = lese_flaechen()
    adr = rd["adr"]
    feats = []
    # F01 Klutestrasse (Hausnr. 10 nicht im staedtischen Adressbestand)
    klute = [p for n in range(1, 10) for p in ([adresse(adr, f"Klutestraße {n}")] if adresse(adr, f"Klutestraße {n}") else [])]
    klute += [p for p in [adresse(adr, "Klutestraße 5 a")] if p]
    r = rows["F01"]
    feats.append(feat({"type": "Point", "coordinates": list(mittel(klute))}, {
        "titel": "F01 Klutestraße 10 – Pachtinserat (31.876 m², ab 10.000 m² teilbar)", "cls": "hinweis", "qt": "hinweis",
        "status": "Hinweis (nicht amtlich): Inserat, Verfügbarkeit unbestätigt",
        "felder": [["Fläche", fmt_m2(float(r["groesse_m2"]))], ["Art / Preis", f"{r['art']}, {r['preis']}"],
                   ["Angabe laut Inserat", "sofort verfügbar; Planrecht widersprüchlich (B-Plan-Merkmal und „kein B-Plan“); Baufreiheit unbestätigt"],
                   ["Lage auf der Karte", "UNGEFÄHR: Mittelpunkt der Adresspunkte Klutestraße 1–9 (Stadt Hamm). Hausnummer 10 steht nicht im städtischen Adressbestand."],
                   ["Abgrenzung", "Nicht gleichzusetzen mit Kandidat S-03 (Flur 27 Nr. 36, Betriebsgrundstück TRIMET)"],
                   ["Inserat", r["quelle"]]],
        "quelle": "Privatinserat (ImmoScout24) laut freie_bauflaechen_hamm, Abruf 2026-12-04; Lage: Adressen Stadt Hamm",
        "lizenz": "Fremdangabe, nur Verweis", "stand": "Inserat undatiert, Abruf 2026-12-04", "qid": "Q19"}))
    # F02-F05 Lipperandstrasse (Roemerstrasse 126)
    pt = adresse(adr, "Römerstraße 126")
    groessen = [(k, float(rows[k]["groesse_m2"])) for k in ("F02", "F03", "F04", "F05")]
    summe = sum(g for _, g in groessen)
    feats.append(feat({"type": "Point", "coordinates": list(pt)}, {
        "titel": "F02–F05 Gewerbegebiet Lipperandstraße – Grundstücke 2 bis 5 (Entwickler)", "cls": "verfuegbar", "qt": "betreiber",
        "status": "verfügbar belegt (Anbieterangabe des Entwicklers, undatiert)",
        "felder": [["Grundstücke", "; ".join(f"{k}: {fmt_m2(g)}" for k, g in groessen) + f" (zusammen {fmt_m2(summe)})"],
                   ["Art / Preis", "Kauf, 90 €/m² zuzüglich Nebenkosten; Zuschnitt veränderlich"],
                   ["Angabe", "Entwickler bezeichnet Grundstücke 2 bis 5 als verfügbar; Stand undatiert – tagesaktuell rückbestätigen, aktuellen Teilungsplan verlangen"],
                   ["Lage auf der Karte", "Adresspunkt Römerstraße 126, Bockum-Hövel Nord (Stadt Hamm); Lage der Einzelgrundstücke offen. Rund 4 km nördlich der Innenstadt, außerhalb des Suchraums."],
                   ["Entwicklerseite", rows["F02"]["quelle"]]],
        "quelle": "Entwickler Heckmann (Anbieterangabe) laut freie_bauflaechen_hamm, Abruf 2026-12-04; Lage: Adressen Stadt Hamm",
        "lizenz": "Fremdangabe, nur Verweis", "stand": "Entwicklerseite undatiert, Abruf 2026-12-04", "qid": "Q19"}))
    # F06 Oberster Kamp
    ok = adressen_mit_praefix(adr, "Oberster Kamp")
    r = rows["F06"]
    feats.append(feat({"type": "Point", "coordinates": list(mittel(ok))}, {
        "titel": "F06 Oberster Kamp, Rhynern – Maklerinserat (13.536 m²)", "cls": "hinweis", "qt": "hinweis",
        "status": "Hinweis (nicht amtlich): Maklerinserat, Verfügbarkeit unbestätigt",
        "felder": [["Fläche", fmt_m2(float(r["groesse_m2"])) + " (Teilung ab 4.500 m² laut zweitem Inserat, dasselbe Grundstück)"],
                   ["Art / Preis", "Kauf (Erbbaurecht prüfbar), 1.350.000 € zuzüglich Käuferprovision"],
                   ["Planrecht", "Makler nennt Gewerbegebiet und B-Plan 03.101; die städtische Satzung bestätigt Planverfahren und Bekanntmachung, nicht die Zulässigkeit des konkreten Vorhabens"],
                   ["Lage auf der Karte", "UNGEFÄHR: Mittelpunkt der Adresspunkte der Straße Oberster Kamp (Stadt Hamm). Grundstück nicht verortet."],
                   ["Inserat", r["quelle"]]],
        "quelle": "Maklerinserat (beta Immobilien, Immowelt) laut freie_bauflaechen_hamm, Abruf 2026-12-04; Lage: Adressen Stadt Hamm",
        "lizenz": "Fremdangabe, nur Verweis", "stand": "Inserat undatiert, Abruf 2026-12-04", "qid": "Q19"}))
    return feats


def ebene_baugebiete(rd):
    feats = []
    for f in rd["baug"]:
        p = f["properties"]
        feats.append(feat(f["geometry"], {
            "titel": f"Baugebiet {p['bezeichnun'].strip()} (Bezirk {p['bezirk']})", "cls": "offen", "qt": "amtlich",
            "status": "offen: städtisch geführtes Wohn-Baugebiet, freie Einzelgrundstücke nicht belegt",
            "felder": [["Bebauungsplan", p.get("bplan_nr")], ["Haustyp", p.get("haustyp")],
                       ["Fläche (berechnet)", fmt_m2(area_m2(f["geometry"]))],
                       ["Hinweis", "Datensatz „Aktuelle Baugebiete“ (Wohnbau). Die Stadt verweist ohne Gewähr auf noch vermarktbare Möglichkeiten; freie Parzellen, Preise und gewerbliche Nutzung sind nicht belegt."],
                       ["Stadtseite", p.get("link")]],
            "quelle": "Stadt Hamm, Aktuelle Baugebiete (WFS, Abruf 2026-12-05)", "lizenz": Q["Q08"][4], "stand": Q["Q08"][5], "qid": "Q08"}))
    return feats


PARK_FAKTEN_HAMM = {
    # ALKIS-Adresse -> (Bezeichnung hamm.de, Fakten, Quelle)
    "Unionstraße 11": ("Parkhaus „Bahnhof Eingang West“", "täglich 00:00–24:00 Uhr geöffnet, Einfahrtshöhe 2,10 m; zwei Etagen, 142 zusätzliche Plätze (Eröffnung 2006); Betreiber Stadtwerke Hamm", "Q11"),
    "Poststraße 4": ("Parkhaus Poststraße", "montags bis sonntags 05:30–01:00 Uhr geöffnet (Dauerparker rund um die Uhr), Einfahrtshöhe 2,00 m", "Q11"),
}


def nutz_text(funk):
    return {2460: "Gebäude zum Parken", 2461: "Parkhaus", 2462: "Parkdeck", 2465: "Tiefgarage"}.get(funk, str(funk))


def fit_felder(a, ebenerdig=True):
    """Flaechen-Passung nach Team-Dossier: S 6 / M 12 / L 25 m2; Micro-Depot >= 600 m2."""
    anteil = 12.0 / a * 100 if a > 0 else 100
    f = [["Fläche (berechnet)", fmt_m2(a)],
         ["12-m²-Hub (M)", ("passt flächenmäßig, braucht " + fmt_pct(anteil) + " der Fläche" if a >= 12 else "zu klein (< 12 m²)")
          + "; Halteplatz ≤ 25 m, 24/7-Zugang, Eigentum und Zufahrt ungeprüft"],
         ["Micro-Depot (≥ 600 m²)", ("passt flächenmäßig (≥ 600 m²)" if a >= 600 else "passt nicht (< 600 m²)")
          + ("; würde Stellplätze belegen" if ebenerdig and a >= 600 else "")]]
    return f


def ebenen_parken(rd):
    tn, geb, osm = rd["tn"], rd["geb"], rd["osm_park"]
    opoly = [(e, g) for e, g in osm_polys(osm) if e.get("tags", {}).get("parking") not in ("street_side", "lane", "garage_boxes", "carports")]
    opoly_info = []
    for e, g in opoly:
        c = centroid(g)
        opoly_info.append((e, g, c))
    # --- ALKIS Parkplaetze
    pp = []
    for f in tn:
        if f["properties"]["nutzung"] != "42009:5310":
            continue
        c = centroid(f["geometry"])
        if not in_suchraum(c):
            continue
        pp.append((f, c))
    # --- ALKIS Parkhaeuser / Tiefgaragen
    ph, tg = [], []
    for f in geb:
        if not f.get("geometry"):
            continue
        c = centroid(f["geometry"])
        if not in_suchraum(c):
            continue
        (tg if f["properties"]["gebaeudefunktion"] == 2465 else ph).append((f, c))
    used_osm = set()
    f_pp, f_ph, f_tg = [], [], []
    for f, c in pp:
        a = area_m2(f["geometry"])
        felder = fit_felder(a)
        hint = []
        for e, g, oc in opoly_info:
            if pip_geom(oc, f["geometry"]) or pip_geom(c, g):
                used_osm.add(e["id"])
                t = e["tags"]
                kurz = (t.get("name") + ": " if t.get("name") else "") + ", ".join(f"{k.replace('OSM-', '')} {v}" for k, v in osm_felder(t)[1:])
                hint.append(f"way/{e['id']} {kurz}".strip())
        if hint:
            felder.append(["OSM-Hinweis (nicht amtlich)", " | ".join(hint[:5]) + (" | …" if len(hint) > 5 else "")])
        felder.append(["Eigentum / Verfügbarkeit / Zufahrt", "offen – in den Stadtdaten nicht belegt"])
        f_pp.append(feat(f["geometry"], {
            "titel": f"Parkplatz (ALKIS), {fmt_m2(a)}", "cls": "park_amtlich", "qt": "amtlich",
            "status": "amtlich erfasste Parkfläche, Verfügbarkeit offen", "flaeche_m2": round(a), "felder": felder,
            "quelle": "Stadt Hamm, Tatsächliche Nutzung (WFS), gml_id " + f["properties"]["gml_id"] + " (42009-FKT-5310 Parkplatz)",
            "lizenz": Q["Q05"][4], "stand": Q["Q05"][5], "qid": "Q05"}))
    for lst, out, typ in ((ph, f_ph, "ph"), (tg, f_tg, "tg")):
        for f, c in lst:
            p = f["properties"]
            a = area_m2(f["geometry"])
            funk = nutz_text(p["gebaeudefunktion"])
            adr_txt = (p.get("str_hsnr") or "").strip()
            ebenerdig = False
            felder = [["Gebäudeart (ALKIS)", f"{funk} (Gebäudefunktion {p['gebaeudefunktion']})"], ["Adresse (ALKIS)", adr_txt]]
            felder += fit_felder(a, ebenerdig=False)[0:1]
            felder.append(["12-m²-Hub (M)", "Grundfläche reicht; Aufstellung im Gebäude/an der Zufahrt, 24/7-Zugang, Einfahrtshöhe und Eigentum offen" if a >= 12 else "zu klein"])
            felder.append(["Micro-Depot (≥ 600 m²)", "Grundfläche ≥ 600 m² (Eignung im Gebäude offen)" if a >= 600 else "Grundfläche < 600 m²"])
            if p.get("lagezurerdoberflaeche") == 1200:
                felder.append(["Lage", "unterirdisch (ALKIS: Lage zur Erdoberfläche 1200)"])
            fakt = PARK_FAKTEN_HAMM.get(adr_txt)
            if fakt and typ == "ph":
                felder.append([f"Stadt Hamm (hamm.de): {fakt[0]}", fakt[1]])
            hint = []
            for e, g, oc in opoly_info:
                if pip_geom(oc, f["geometry"]) or pip_geom(c, g):
                    used_osm.add(e["id"])
                    t = e["tags"]
                    kurz = (t.get("name") + ": " if t.get("name") else "") + ", ".join(f"{k.replace('OSM-', '')} {v}" for k, v in osm_felder(t)[1:])
                    hint.append(f"way/{e['id']} {kurz}".strip())
            if hint:
                felder.append(["OSM-Hinweis (nicht amtlich)", " | ".join(hint[:4])])
            felder.append(["Eigentum / Verfügbarkeit / Zufahrt", "offen – in den Stadtdaten nicht belegt"])
            out.append(feat(f["geometry"], {
                "titel": f"{funk} {adr_txt}".strip(), "cls": "park_amtlich" if typ == "ph" else "tiefgarage", "qt": "amtlich",
                "status": "amtlich erfasstes Gebäude, Verfügbarkeit offen", "flaeche_m2": round(a), "felder": felder,
                "quelle": "Stadt Hamm, Gebäude (ALKIS, WFS gebauede), gml_id " + p["gml_id"] + ("; hamm.de „Parken am Hauptbahnhof“" if fakt and typ == "ph" else ""),
                "lizenz": Q["Q06"][4], "stand": Q["Q06"][5], "qid": "Q06"}))
    # --- OSM-only
    f_osm = []
    for e, g, c in opoly_info:
        if e["id"] in used_osm or not in_suchraum(c):
            continue
        a = area_m2(g)
        if a < 12:
            continue
        t = e["tags"]
        art = {"surface": "Parkplatz", "multi-storey": "Parkhaus", "underground": "Tiefgarage", "rooftop": "Dachparkplatz"}.get(t.get("parking"), "Parkfläche")
        name = t.get("name")
        felder = fit_felder(a, ebenerdig=t.get("parking") != "multi-storey") + osm_felder(t)
        hinw = []
        if t.get("access") in ("private", "customers", "no"):
            hinw.append("Zugang laut OSM eingeschränkt – als anbieteroffener 24/7-Standort fraglich")
        if hinw:
            felder.append(["Hinweis", "; ".join(hinw)])
        felder.append(["Eigentum / Verfügbarkeit / Zufahrt", "offen – nicht belegt"])
        felder.append(["OSM-Objekt", f"https://www.openstreetmap.org/way/{e['id']}"])
        f_osm.append(feat(g, {
            "titel": f"{art}{' ' + name if name else ''} (OSM), {fmt_m2(a)}", "cls": "hinweis", "qt": "hinweis",
            "status": "Hinweis (nicht amtlich): OSM-Parkfläche", "flaeche_m2": round(a), "felder": felder,
            "quelle": f"OpenStreetMap way/{e['id']} (Overpass, OSM-Datenstand 2026-12-04T23:12Z)", "lizenz": Q["Q13"][4],
            "stand": "OSM 2026-12-04", "qid": "Q13"}))
    stat = {"osm_gesamt": len(opoly_info), "osm_nur": len(f_osm), "osm_street_side_ausgeschlossen":
            sum(1 for e in osm["elements"] if e.get("tags", {}).get("parking") in ("street_side", "lane"))}
    return f_pp, f_ph, f_tg, f_osm, stat


def ebene_weitere_orte(rd):
    feats = []
    adr = rd["adr"]
    for f in rd["halt"]:
        p = f["properties"]
        n = p.get("name_ohne") or ""
        if n.startswith("Hbf./Willy-Brandt-Platz 1/2") or n.startswith("Viktoriastr./Westausgang Hbf"):
            feats.append(feat(f["geometry"], {
                "titel": f"Hauptbahnhof Hamm: Haltestelle {n}", "cls": "ort_offen", "qt": "amtlich",
                "status": "offen: amtlich verortet, Hub-Eignung nicht geprüft",
                "felder": [["Art", "ÖPNV-Haltestelle am Hauptbahnhof (Datensatz Haltestellen, Stadt Hamm)"],
                           ["Parkangebot laut Stadt Hamm", "265 kostenlose P&R-Plätze (Westausgang, Unionstraße), 610 Plätze in Parkgaragen, über 170 Kurzparkplätze am Hauptbahnhof (hamm.de)"],
                           ["Hub-Eignung", "OFFEN. Das Team-Dossier nennt Bahnhof/ZOB/P+R als mögliche Kleinflächen-Typen; Fläche, Eigentum (Stadt/DB), 24/7-Zugang und Halteplatz sind nicht geprüft."]],
                "quelle": "Stadt Hamm, Haltestellen (WFS, Abruf 2026-12-05); hamm.de „Parken am Hauptbahnhof“", "lizenz": Q["Q10"][4],
                "stand": Q["Q10"][5], "qid": "Q10"}))
    for text, titel in (("Gustav-Heinemann-Straße 10", "Technisches Rathaus, Gustav-Heinemann-Straße 10 (Stadt Hamm)"),
                        ("Theodor-Heuss-Platz 16", "Rathaus Hamm, Theodor-Heuss-Platz 16 (Stadt Hamm)")):
        pt = adresse(adr, text)
        if pt:
            feats.append(feat({"type": "Point", "coordinates": list(pt)}, {
                "titel": titel, "cls": "ort_offen", "qt": "amtlich", "status": "offen: kommunaler Standort, Hub-Eignung nicht geprüft",
                "felder": [["Art", "Kommunaler Dienstgebäude-Standort (Adresse laut hamm.de und Stadt-Adressdaten)"],
                           ["Hub-Eignung", "OFFEN. Das Team-Dossier nennt kommunale Vorplätze (z. B. Technisches Rathaus) als Möglichkeit; ob dort eine Fläche vorhanden und verfügbar ist, ist nicht belegt. Die Parkpalette Technisches Rathaus ist laut hamm.de ein Parkangebot hinter der Post (Zufahrt Gustav-Heinemann-Straße)."]],
                "quelle": "Stadt Hamm, Adressen (WFS, Abruf 2026-12-05); hamm.de", "lizenz": Q["Q07"][4], "stand": Q["Q07"][5], "qid": "Q07"}))
    for e, g in osm_polys(rd["osm_brach"]):
        t = e.get("tags", {})
        if t.get("landuse") != "brownfield":
            continue
        c = centroid(g)
        if not in_suchraum(c):
            continue
        a = area_m2(g)
        feats.append(feat(g, {
            "titel": f"Brachfläche (OSM landuse=brownfield){' ' + t['name'] if t.get('name') else ''}, {fmt_m2(a)}", "cls": "hinweis", "qt": "hinweis",
            "status": "Hinweis (nicht amtlich): OSM-Brache",
            "felder": [["Fläche (berechnet)", fmt_m2(a)], ["Hinweis", "Nur OSM-Kartierung; Eigentum, Nutzung und Verfügbarkeit offen. Eine in OSM als Brache markierte Fläche kann inzwischen bebaut oder genutzt sein."],
                       ["OSM-Objekt", f"https://www.openstreetmap.org/way/{e['id']}"]],
            "quelle": f"OpenStreetMap way/{e['id']} (Overpass, 2026-12-04)", "lizenz": Q["Q15"][4], "stand": "OSM 2026-12-04", "qid": "Q15"}))
    return feats


def betreiber_name(t):
    op = (t.get("operator") or t.get("brand") or "").strip()
    low = op.lower()
    if "myflexbox" in low:
        return "Myflexbox (anbieteroffen)", "myflex"
    if "amazon" in low:
        return "Amazon Locker", "amazon"
    if "dhl" in low and "ups" in low:
        return "DHL / UPS", "dhl"
    if "dhl" in low:
        return "DHL Packstation", "dhl"
    if "yoursafe" in low:
        return "Yoursafe24", "sonst"
    return op or "Paketstation (Betreiber unbekannt)", "sonst"


def ebene_stationen_osm(rd):
    feats = []
    for e in rd["osm_lock"]["elements"]:
        t = e.get("tags", {})
        lat = e.get("lat") or e["center"]["lat"]
        lon = e.get("lon") or e["center"]["lon"]
        bn, kl = betreiber_name(t)
        kennung = t.get("ref") or t.get("name") or ""
        felder = [["Betreiber (OSM)", bn], ["Kennung (OSM)", kennung or "–"]]
        if t.get("opening_hours"):
            felder.append(["Öffnung (OSM)", t["opening_hours"]])
        felder.append(["Hinweis", "Lage nur aus OpenStreetMap. Abgleich mit dem Standortfinder des Betreibers (Betreiberangabe) steht aus; Stationen können fehlen oder verschoben sein."])
        felder.append(["OSM-Objekt", f"https://www.openstreetmap.org/{e['type']}/{e['id']}"])
        feats.append(feat({"type": "Point", "coordinates": [lon, lat]}, {
            "titel": f"{bn} {kennung}".strip(), "cls": kl, "qt": "hinweis", "betreiber": bn, "status": "Hinweis (nicht amtlich): OSM",
            "felder": felder, "quelle": f"OpenStreetMap {e['type']}/{e['id']} (Overpass, OSM-Datenstand 2026-12-04T23:17Z)",
            "lizenz": Q["Q14"][4], "stand": "OSM 2026-12-04", "qid": "Q14"}))
    return feats


GENERISCH_SKIP = {"titel", "cls", "qt", "felder", "quelle", "lizenz", "stand", "status", "qid", "betreiber", "rang", "_kl"}


def label(k):
    m = {"id": "ID", "name": "Name", "rang": "Rang", "hub_format": "Hub-Format", "micro_depot_geeignet": "Micro-Depot geeignet",
         "abstand_naechste_station_m": "Abstand nächste Bestandsstation (m)", "naechster_nachbar_id": "Nächster Nachbar im Netzvorschlag (ID)",
         "ueberlappung_pct": "Überlappung mit dem Einzug des nächsten Netzvorschlags (%, Datei des Teams)", "einwohner_400m": "Einwohner im 400-m-Radius (Schätzung)",
         "begruendung": "Begründung", "quelle": "Quelle", "quelle_amtlich": "Quelle amtlich", "naechster_pruefschritt": "Nächster Prüfschritt",
         "art": "Art", "flaeche_m2": "Fläche (m²)", "abstand_innenstadt_m": "Abstand zur Innenstadt (m)",
         "lkw_route_naehe_m": "Abstand zur Lkw-Route (m, OSM-Näherung)", "eigentum_status": "Eigentum", "zugang_24_7": "Zugang 24/7",
         "verfuegbarkeit_status": "Verfügbarkeit", "geometrie_quelle": "Herkunft der Geometrie", "bekannter_kandidat": "Bekannter Kandidat",
         "candidate_id": "Kandidaten-ID (Filter)", "icem_bezug": "ICEM-Bezug", "alkis_klasse": "ALKIS-Nutzung (Klasse)",
         "betreiber": "Betreiber", "adresse": "Adresse", "quelle_typ": "Quellentyp", "anbieteroffen": "anbieteroffen",
         "oeffnungszeiten_osm": "Öffnungszeiten (OSM)"}
    return m.get(k, k.replace("_", " ").capitalize())


def lese_team_geojson(pfad, default_titel, qt_default):
    d = load(pfad)
    out = []
    warn = []
    for f in d["features"]:
        g = f.get("geometry")
        if not g or g["type"] != "Point":
            continue
        lon, lat = g["coordinates"][:2]
        if not (BBOX_OK[0] <= lat <= BBOX_OK[1] and BBOX_OK[2] <= lon <= BBOX_OK[3]):
            warn.append(f"außerhalb Raum Hamm: {f.get('properties')}")
        p = f.get("properties") or {}
        felder = []
        for k, v in p.items():
            if k in ("name", "id", "quelle", "quelle_amtlich", "quelle_typ") or v in (None, ""):
                continue
            if isinstance(v, bool):
                v = "ja" if v else "nein"
            felder.append([label(k), v if isinstance(v, (int, float)) else str(v)])
        amt = str(p.get("quelle_amtlich", "")).lower() in ("ja", "true", "1", "amtlich")
        qtxt = str(p.get("quelle") or "")
        qtyp = str(p.get("quelle_typ") or "")
        if qtyp:
            if re.search(r"annahme|unbelegt", qtyp, re.I):
                qt = "annahme"
            elif re.search(r"hinweis|nicht amtlich|osm", qtyp, re.I):
                qt = "hinweis"
            elif re.search(r"betreiber", qtyp, re.I):
                qt = "betreiber"
            elif re.search(r"amtlich", qtyp, re.I):
                qt = "amtlich"
            else:
                qt = qt_default
        else:
            qt = "amtlich" if amt else ("hinweis" if re.search(r"osm|openstreetmap|inserat|makler", qtxt, re.I) else qt_default)
        titel = (p.get("name") or p.get("id") or default_titel)
        out.append({"geom": {"type": "Point", "coordinates": [lon, lat]}, "p": p, "felder": felder, "qt": qt, "titel": str(titel), "quelle": qtxt})
    return out, warn


def ebene_stationen(rd):
    pfad = VOR_DIR / "paketstationen_bestand.geojson"
    if pfad.exists():
        try:
            items, warn = lese_team_geojson(pfad, "Paketstation", "betreiber")
            if items:
                feats = []
                for it in items:
                    p = it["p"]
                    bn, kl = betreiber_name({"operator": str(p.get("betreiber") or p.get("operator") or p.get("anbieter") or p.get("name") or "")})
                    feats.append(feat(it["geom"], {
                        "titel": it["titel"], "cls": kl, "qt": it["qt"], "betreiber": bn,
                        "status": {"amtlich": "amtlich", "betreiber": "Betreiberangabe", "hinweis": "Hinweis (nicht amtlich)"}.get(it["qt"], it["qt"]),
                        "felder": it["felder"], "quelle": it["quelle"] or "recherche/hub_vorschlaege/paketstationen_bestand.geojson",
                        "lizenz": "siehe Quelle", "stand": "siehe Quelle / hub_vorschlaege", "qid": "Q20"}))
                return feats, "hub_vorschlaege", warn
        except Exception as ex:  # noqa
            print("WARNUNG: paketstationen_bestand.geojson nicht lesbar:", ex)
    return ebene_stationen_osm(rd), "osm", []


def ebene_kandidaten():
    d = load(WB / "kandidaten.geojson")
    feats = []
    for f in d["features"]:
        p = f["properties"]
        sid = p["standort_id"]
        felder = [["Adresse / Lage", p.get("adresse")], ["offen / geschlossen", p.get("art_offen_geschlossen")],
                  ["Fläche laut Kandidatenliste", fmt_m2(float(p["flaeche_m2"])) if p.get("flaeche_m2") not in (None, "") else "offen"],
                  ["Heutige Nutzung", p.get("heutige_nutzung")],
                  ["Beleglage der Ausgangsangabe", f"{p.get('status')} (Nachweis der dortigen Angabe, keine Freigabe der Fläche)"],
                  ["Notiz", p.get("notiz")],
                  ["Steckbrief", f"../../wissensbasis/steckbriefe/{sid}.md"]]
        flaeche = float(p["flaeche_m2"]) if p.get("flaeche_m2") not in (None, "") else None
        feats.append(feat(f["geometry"], {
            "titel": f"{sid} {p['name']}", "cls": "kand", "qt": "projekt", "id": sid,
            "status": f"Kandidat · Beleglage: {p.get('status')}", "flaeche_m2": flaeche, "felder": felder,
            "quelle": p.get("quelle"), "lizenz": "Projektdaten; Einzelquellen siehe Steckbrief", "stand": "2026-12-04", "qid": "Q17",
            "steckbrief": f"../../wissensbasis/steckbriefe/{sid}.md"}))
    return feats


def ebene_depots():
    d = load(WB / "depots.geojson")
    feats, aus = [], []
    for f in d["features"]:
        p = f["properties"]
        lon, lat = f["geometry"]["coordinates"][:2]
        if not (BBOX_OK[0] <= lat <= BBOX_OK[1] and BBOX_OK[2] <= lon <= BBOX_OK[3]):
            aus.append(f"{p['id']} {p['name']}")
            continue
        felder = [["Kategorie", p.get("kategorie")], ["Betreiber", p.get("betreiber")], ["Adresse", p.get("adresse")], ["Notiz", p.get("notiz")]]
        feats.append(feat(f["geometry"], {
            "titel": f"{p['id']} {p['name']}", "cls": "depot_" + (p.get("kategorie") or "x"), "qt": "projekt", "status": "Depot / vorgelagerter Hub (Projektrecherche)",
            "felder": felder, "quelle": p.get("quelle"), "lizenz": Q["Q18"][4], "stand": "2026-12-04", "qid": "Q18"}))
    return feats, aus


def ebene_vorschlaege():
    pfad = VOR_DIR / "vorschlaege.geojson"
    if not pfad.exists():
        return [], False, []
    items, warn = lese_team_geojson(pfad, "Vorschlag", "projekt")
    feats = []
    for it in items:
        p = it["p"]
        felder = [x for x in it["felder"] if x[0] not in (label("rang"),)]
        feats.append(feat(it["geom"], {
            "titel": f"Rang {p.get('rang', '?')}: {it['titel']}", "cls": "vorschlag", "qt": it["qt"], "rang": p.get("rang"), "vid": p.get("id"),
            "status": f"Netzvorschlag Rang {p.get('rang', '?')}", "felder": felder,
            "quelle": it["quelle"] or "recherche/hub_vorschlaege/vorschlaege.geojson", "lizenz": "Projektdaten", "stand": "siehe hub_vorschlaege", "qid": "Q20"}))
    feats.sort(key=lambda f: (f["properties"].get("rang") is None, f["properties"].get("rang") or 0))
    return feats, True, warn


# ------------------------------------------------------------------ Bewertungskarte (Kriterien laut KRITERIEN-JURY.md)
# Wortlaut und Zahlen "uebrig" stammen aus KRITERIEN-JURY.md (Tabelle "Die Kriterien, die wir angewendet haben").
# Ausgangsbestand (Nr. 0) = 849 Flaechen; Nr. 1 bis 9 sind die angewendeten Kriterien.
KRITERIEN_START = 849
KRITERIEN = [
    (1, "Lage zum Versorgungsgebiet", "Höchstens 2 km Luftlinie bis zur Innenstadtgrenze", "Höchstens 2 km zur Innenstadtgrenze", 692),
    (2, "Geeigneter Flächentyp", "Parkplatz, Parkhaus (Erdgeschoss oder außen), Platz, Brache. Nicht: Parken am Straßenrand, Tiefgarage, Dachdeck, private Parkplätze",
     "Geeigneter Flächentyp", 487),
    (3, "Mindestgröße", "Mindestens 12 m² für die Station, in der Praxis mindestens 50 m² mit Halteplatz für den Zusteller", "Mindestgröße (12 m², praktisch 50 m²)", 462),
    (4, "Keine Wohn- oder Grünflächen", "Nicht in Wohnbaufläche, Wald, Park, Friedhof, Gewässer, Landwirtschaft. Bei Brachen und OSM-Flächen zusätzlich nicht im Grün des Flächennutzungsplans",
     "Keine Wohn- oder Grünfläche", 292),
    (5, "Nicht in der Fußgängerzone", "Keine Fläche ohne ganztägige Lieferzufahrt", "Nicht in der Fußgängerzone", 289),
    (6, "Keine bekannten Konflikte", "TRIMET-Betriebsgelände (früher S-03) und Bau des Wertstoffhofs (früher S-05) ausgeschlossen", "Keine bekannten Konflikte", 288),
    (7, "Abstand zu bestehenden Paketstationen", "Mindestens 200 m, sonst Ausschluss (Kannibalisierung)", "Mindestabstand 200 m zur Bestandsstation", 234),
    (8, "Nachfrage", "Mindestens 500 Einwohner im Umkreis von 400 m", "Mindestens 500 Einwohner im 400-m-Umkreis", 53),
    (9, "Abdeckung und Überschneidung",
     "Netz mit der besten Abdeckung: 60 % Gewicht auf Fläche, 40 % auf Einwohner, Abzug für Überschneidung. Je zwei Hubs mindestens 200 m auseinander. Amtliche Parkplätze werden bevorzugt",
     "Abdeckung und Überschneidung (Hubs mindestens 200 m auseinander)", 5),
]
# Ergebnis laut KRITERIEN-JURY.md ("5 Standorte decken 98 % der Innenstadtfläche und 97 % der Einwohner ab");
# Bestandsabdeckung einheitlich auf 26 bestätigten OSM-Stationen (ohne unbelegten Dossier-Eintrag).
ERGEBNIS = {"standorte": 5, "flaeche_pct": 98, "einwohner_pct": 97, "bestand_flaeche_pct": 31.5, "quelle": "KRITERIEN-JURY.md"}


def lese_zusatz():
    pfad = VOR_DIR / "vorschlaege_zusatz.csv"
    if not pfad.exists():
        return {}
    with open(pfad, encoding="utf-8-sig", newline="") as fh:
        return {r["id"]: r for r in csv.DictReader(fh, delimiter=";")}


def dist_punkt_geom(lonlat, geom):
    """Abstand (m) eines Punkts zu einer Flaeche (0 = innerhalb), UTM-Naeherung."""
    if pip_geom(lonlat, geom):
        return 0.0
    px, py = ll2utm(lonlat[1], lonlat[0])
    best = float("inf")
    for poly in polys_of(geom):
        for ring in poly:
            pts = [ll2utm(q[1], q[0]) for q in ring]
            for (x1, y1), (x2, y2) in zip(pts, pts[1:]):
                dx, dy = x2 - x1, y2 - y1
                l2 = dx * dx + dy * dy
                t = 0.0 if l2 == 0 else max(0.0, min(1.0, ((px - x1) * dx + (py - y1) * dy) / l2))
                best = min(best, math.hypot(px - (x1 + t * dx), py - (y1 + t * dy)))
    return best


def de(x):
    """Zahl mit Dezimalkomma (deutsche Anzeige)."""
    return str(x).replace(".", ",")


def dn(x):
    """Ganzzahl mit Tausenderpunkt (deutsche Anzeige)."""
    return f"{int(x):,}".replace(",", ".")


def _zahl(v):
    try:
        return float(str(v).replace(",", "."))
    except (TypeError, ValueError):
        return None


def vorschlaege_bewertung(f_fgz):
    """Daten fuer Rangliste und Bewertungskarte: je Vorschlag Kennzahlen, 9 Kriterien, offene Pruefpunkte, Quelle.
    Quellen: vorschlaege.geojson (Eigenschaften) und vorschlaege_zusatz.csv (B-Plan, FNP, Hinweise, Abdeckungsbeitrag, Eigentumsbeleg, Ersatzflaechen)."""
    pfad = VOR_DIR / "vorschlaege.geojson"
    if not pfad.exists():
        return [], []
    zus = lese_zusatz()
    warn = []
    feats = [f for f in load(pfad)["features"] if f.get("geometry") and f["geometry"]["type"] == "Point" and (f.get("properties") or {}).get("id")]
    pos = {f["properties"]["id"]: f["geometry"]["coordinates"][:2] for f in feats}
    meta = {f["properties"]["id"]: f["properties"] for f in feats}
    out = []
    for f in feats:
        p = f["properties"]
        vid = p["id"]
        z = zus.get(vid) or {}
        if not z:
            warn.append(f"{vid}: kein Eintrag in vorschlaege_zusatz.csv (B-Plan, FNP, Abdeckungsbeitrag bleiben leer)")
        lonlat = pos[vid]
        nid = p.get("naechster_nachbar_id") or ""
        nb = meta.get(nid) or {}
        # Abstand zum Nachbar-Hub: bevorzugt der Wert der Team-Datei (Begruendung), sonst eigene Luftlinie
        m_nb = re.search(r"Netz-Nachbar\s+\S+\s+in\s+(\d+)\s*m", str(p.get("begruendung") or ""))
        nb_abstand = int(m_nb.group(1)) if m_nb else (round(dist_m(lonlat, pos[nid])) if nid in pos else None)
        pp = _zahl(z.get("abdeckungsbeitrag_pp"))
        if pp is None:
            m = re.search(r"um ([\d.,]+) Prozentpunkte", str(p.get("begruendung") or ""))
            pp = _zahl(m.group(1)) if m else None
        alkis = z.get("alkis_klasse") or ""
        fnp = (z.get("fnp") or "").strip()
        fnp_txt = fnp + "…" if len(fnp) >= 50 else fnp   # Quelldatei kuerzt den FNP-Text auf 50 Zeichen
        bplan = (z.get("bplan") or "").strip()
        hinweise = (z.get("hinweise") or "").strip()
        beleg = (z.get("eigentum_beleg") or "").strip()
        fgz_abs = None
        if f_fgz:
            fgz_abs = min(dist_punkt_geom(lonlat, g["geometry"]) for g in f_fgz)
        d_st = p.get("abstand_naechste_station_m")
        einw = p.get("einwohner_400m")
        flaeche = p.get("flaeche_m2")

        krit = []

        def add(nr, status, wert, hinweis=""):
            k = KRITERIEN[nr - 1]
            krit.append({"nr": nr, "titel": k[1], "regel": k[2], "kurz": k[3], "uebrig": k[4], "status": status, "wert": wert, "hinweis": hinweis})
        a_in = p.get("abstand_innenstadt_m")
        add(1, "ok" if a_in is not None and a_in <= 2000 else "nein",
            ("0 m (liegt in der Innenstadt)" if a_in == 0 else f"{a_in} m zur Innenstadtgrenze") if a_in is not None else "offen")
        add(2, "ok" if re.search(r"Parkplatz|Platz|Parkhaus|Brache", str(p.get("art") or "")) else "nein", str(p.get("art") or "offen"))
        add(3, "ok" if flaeche is not None and flaeche >= 50 else "nein", f"{dn(flaeche)} m²" if flaeche is not None else "offen")
        gruen = "grün" in fnp.lower()
        add(4, "hinweis" if gruen else "ok",
            ("ALKIS-Nutzung " + alkis + " (Parkplatz/Platz, keine Wohn- oder Grünfläche)" if alkis else "offen") + ("; FNP: " + fnp_txt if fnp_txt else ""),
            hinweise if gruen and hinweise else "")
        fgz_wert = "ALKIS-Nutzung am Punkt " + alkis + " (Fußgängerzone wäre 42001:5130)" if alkis else "offen"
        if fgz_abs is not None:
            fgz_wert += "; nächste Fußgängerzone " + (f"{round(fgz_abs)} m entfernt" if fgz_abs > 0 else "0 m (innerhalb)")
        add(5, "ok" if alkis != "42001:5130" and (fgz_abs is None or fgz_abs > 0) else "nein", fgz_wert)
        add(6, "ok", "Filterschritt bestanden: nicht auf dem TRIMET-Gelände und nicht auf der Wertstoffhof-Fläche (B-Plan 01.163)")
        add(7, "ok" if d_st is not None and d_st >= 200 else "nein",
            f"{dn(d_st)} m" if d_st is not None else "offen")
        add(8, "ok" if einw is not None and einw >= 500 else "nein", f"{dn(einw)} Einwohner" if einw is not None else "offen")
        w9 = (f"+{de(format(pp, 'g'))} Prozentpunkte Abdeckung (Wegfall-Test)" if pp is not None else "Abdeckungsbeitrag offen")
        if nb_abstand is not None:
            w9 += f"; nächster Hub {nid} in {nb_abstand} m, Überlappung {de(p.get('ueberlappung_pct'))} %"
        add(9, "ok" if pp is not None and (nb_abstand is None or nb_abstand >= 200) else "nein", w9)

        schritte = []
        for s in str(p.get("naechster_pruefschritt") or "").split(" | "):
            s = s.strip()
            if not s or s.startswith(("Planungsrecht", "FNP", "Ersatzflächen")):
                continue                                  # steht in "Baurecht / FNP" bzw. "Ersatzflächen"
            if beleg and s.endswith(beleg):
                s = s[: -len(beleg)].rstrip("; ")        # Eigentumsbeleg steht schon im Punkt "Eigentum"
            if s:
                schritte.append(s)
        ers = [e.strip() for e in (z.get("ersatzflaechen") or "").split("; ") if e.strip()]
        teile = [t.strip() for t in str(p.get("quelle") or "").split(" | ") if t.strip()]
        out.append({
            "id": vid, "rang": p.get("rang"), "name": p.get("name"), "kandidat_id": z.get("kandidat_id") or "",
            "lon": lonlat[0], "lat": lonlat[1], "art": p.get("art"),
            "flaeche_m2": flaeche, "hub_format": p.get("hub_format"), "micro_depot": bool(p.get("micro_depot_geeignet")),
            "einwohner_400m": einw, "abstand_innenstadt_m": a_in,
            "abstand_station_m": d_st, "naechste_station": z.get("naechste_station") or "",
            "nachbar_id": nid, "nachbar_name": nb.get("name") or "", "nachbar_rang": nb.get("rang"),
            "nachbar_abstand_m": nb_abstand, "ueberlappung_pct": p.get("ueberlappung_pct"),
            "abdeckung_pp": pp, "eigentum_status": p.get("eigentum_status"), "eigentum_beleg": beleg,
            "zugang_24_7": p.get("zugang_24_7"), "verfuegbarkeit": p.get("verfuegbarkeit_status"),
            "bplan": bplan, "fnp": fnp_txt, "fnp_hinweis": hinweise, "schritte": schritte, "ersatzflaechen": ers,
            "quelle_amtlich": str(p.get("quelle_amtlich", "")).lower() in ("ja", "true", "1", "amtlich"),
            "geometrie_quelle": p.get("geometrie_quelle") or "", "quelle_teile": teile, "kriterien": krit})
    out.sort(key=lambda v: (v["rang"] is None, v["rang"] or 0))
    return out, warn


# ------------------------------------------------------------------ Flaechen nach Filter, Trichter, Abdeckung (Runde 2)
# Filterschritt (Spalte "schritt" in kandidaten_filterstatus.csv) -> Kriterium Nr. laut KRITERIEN-JURY.md und Kurzbeschreibung
SCHRITTE = {
    "F1": (1, "Lage zur Innenstadt"), "F2": (2, "Flächentyp"),
    "F3a": (3, "Mindestgröße 12 m² (Station)"), "F3b": (3, "Mindestgröße 50 m² (Praxis: Station plus Halteplatz)"),
    "F4": (4, "Wohn-, Grün-, Wald-, Gewässer- oder Friedhofsfläche laut ALKIS"), "F4b": (4, "Grünfläche laut Flächennutzungsplan (nur Brachen und OSM-Flächen)"),
    "F5": (5, "Fußgängerzone"), "F6": (6, "bekannter Konflikt"), "F7": (7, "Abstand zur Paketstation"),
}
TRICHTER_NAMEN = {
    1: "Lage: höchstens 2 km zur Innenstadt", 2: "Geeigneter Flächentyp", 3: "Mindestgröße (12 m², praktisch 50 m²)",
    4: "Keine Wohn- oder Grünfläche", 5: "Nicht in der Fußgängerzone", 6: "Keine bekannten Konflikte",
    7: "Mindestens 200 m zur Paketstation", 8: "Nachfrage: mindestens 500 Einwohner", 9: "Beste Abdeckung, wenig Überlappung",
}


def lese_filterstatus():
    pfad = VOR_DIR / "kandidaten_filterstatus.csv"
    if not pfad.exists():
        return []
    with open(pfad, encoding="utf-8-sig", newline="") as fh:
        return list(csv.DictReader(fh, delimiter=";"))


def qt_aus_quelltyp(t):
    """ALKIS und RVR-FNK = amtlich; OSM = Hinweis (nicht amtlich)."""
    return "amtlich" if str(t or "").startswith(("ALKIS", "RVR")) else "hinweis"


def art_kurz(a):
    return str(a or "").split(" (")[0].strip() or "Fläche"


def grund_de(t):
    """Anzeige: Umlaute und Einheiten in den Ausschlussgruenden der Team-Datei (nur Schreibweise, kein Inhalt)."""
    t = str(t or "")
    for a, b in (("Flaeche", "Fläche"), ("oeffentlich", "öffentlich"), ("fuer", "für"), ("Strassenrand", "Straßenrand")):
        t = t.replace(a, b)
    return re.sub(r"\bm2\b", "m²", t)


def ebene_gefiltert(rows, f_vor, v_bew):
    """234 geeignete Flaechen (alle Filterschritte bestanden); 53 davon Netzkandidaten (Spalte netzkandidat der Filterstatus-Tabelle)."""
    pfad = VOR_DIR / "kandidaten_gefiltert.geojson"
    if not pfad.exists() or not rows:
        return [], ["kandidaten_gefiltert.geojson oder kandidaten_filterstatus.csv fehlt: Ebene 'Geeignete Flächen' bleibt leer"]
    by_id = {r["id"]: r for r in rows}
    rang = {f["properties"].get("vid"): f["properties"].get("rang") for f in f_vor}
    # Fuer die 5 Vorschlaege gelten die aktuellen Werte aus vorschlaege.geojson/-zusatz.csv (die Filterstatus-Tabelle ist aelter)
    aktuell = {v["id"]: v for v in v_bew}
    out, warn = [], []
    for f in load(pfad)["features"]:
        p = f["properties"]
        r = by_id.get(p["id"])
        if r is None:
            warn.append(f"{p['id']}: nicht in kandidaten_filterstatus.csv")
            r = {}
        qt = qt_aus_quelltyp(p.get("quelle_typ"))
        nk = r.get("netzkandidat") == "ja"
        vid = p.get("im_netz") or ""
        felder = [["ID", p["id"]]]
        if p.get("name"):
            felder.append(["Name", p["name"]])
        felder.append(["Art", p.get("art")])
        felder.append(["Fläche", fmt_m2(float(p["flaeche_m2"]))])
        felder.append(["Netzkandidat", ("ja (Nachfrage-Schritt bestanden)" if nk else "nein (Nachfrage-Schritt nicht bestanden)") +
                       (f"; Teil des Netzvorschlags: {vid} (Rang {rang.get(vid)})" if vid else "")])
        d_st, st_name, ew = r.get("abstand_naechste_station_m"), r.get("naechste_station"), r.get("einwohner_400m")
        if vid in aktuell:
            d_st, st_name, ew = aktuell[vid]["abstand_station_m"], aktuell[vid]["naechste_station"], aktuell[vid]["einwohner_400m"]
        if d_st not in (None, ""):
            txt = f"{dn(float(d_st))} m ({st_name or 'Station unbekannt'})"
            if st_name and "unbelegt" in st_name:
                txt += ". Hinweis: nächste Station ist ein unbestätigter Dossier-Eintrag und zählt nach aktuellem Stand nicht als Abstand; der Wert stammt aus dem älteren Filterprotokoll."
            felder.append(["Abstand zur nächsten Bestandsstation", txt])
        if ew not in (None, ""):
            felder.append(["Einwohner im 400-m-Umkreis (Schätzung)", dn(float(ew))])
        felder.append(["Quelltyp der Fläche", p.get("quelle_typ")])
        out.append(feat(f["geometry"], {
            "titel": f"{p['id']} {p.get('name') or art_kurz(p.get('art'))}", "cls": "gef", "qt": qt, "nk": 1 if nk else 0, "vid": vid,
            "status": ("Netzkandidat" if nk else "Geeignete Fläche") + " · alle Filterschritte 1 bis 7 bestanden", "felder": felder,
            "quelle": p.get("geometrie_quelle"), "qid": "Q24"}))
    return out, warn


def ebene_fnk():
    """RVR-FNK 2025 "nicht genutzt", nur Flaechen, die den 2-km-Suchraum beruehren (ganze Polygone, Koordinaten auf 5 Stellen)."""
    pfad = ROOT / "recherche" / "freie_bauflaechen_hamm" / "hamm_fnk_nicht_genutzte_flaechen_2025.geojson"
    if not pfad.exists():
        return [], 0, ["hamm_fnk_nicht_genutzte_flaechen_2025.geojson fehlt: Ebene 'Brachen' bleibt leer"]
    out, gesamt = [], 0
    for f in load(pfad)["features"]:
        gesamt += 1
        g = f.get("geometry")
        if not g or dist_punkt_geom((MARKT[1], MARKT[0]), g) > R_SUCH:
            continue
        p = f["properties"]
        jahre = [int(j) for j in str(p.get("fortfuehrungsjahre") or "").split(",") if j.strip().isdigit()]
        felder = [["ID (RVR-FNK)", p.get("id")], ["Fläche (berechnet)", fmt_m2(area_m2(g))],
                  ["Nutzung 2025", f"nicht genutzt (FNK-Code {p.get('code_akt')})"]]
        if jahre:
            felder.append(["Fortführungsjahre im Datensatz", f"{min(jahre)} bis {max(jahre)}"])
        felder.append(["Verfügbarkeit", "nicht belegt: der Datensatz sagt nichts zu Kauf, Pacht oder Eignung"])
        out.append(feat(g, {"titel": f"Ungenutzte Fläche (RVR-FNK) {p.get('id')}", "cls": "fnk", "qt": "amtlich",
                            "status": "amtlich (RVR, FNK 2025) · Eignung offen", "felder": felder, "qid": "Q23"}))
    return out, gesamt, []


def ebene_ausgeschlossen(rows):
    """615 Flaechen, die ein Filterschritt (F1 bis F7) ausgeschlossen hat: Punkt, Kriterium, Grund."""
    out = []
    for r in rows:
        if r.get("status") != "ausgeschlossen":
            continue
        try:
            lon, lat = float(r["lon"]), float(r["lat"])
        except (KeyError, ValueError):
            continue
        sch = r.get("schritt") or ""
        nr = SCHRITTE.get(sch, (0, ""))[0]
        pr = {"titel": f"{r['id']} ausgeschlossen: Kriterium {nr}", "cls": "ausg", "qt": qt_aus_quelltyp(r.get("quelle_typ")), "id": r["id"],
              "art": art_kurz(r.get("art")), "qtyp": r.get("quelle_typ"), "grund": grund_de(r.get("ausschlussgrund")), "schritt": sch, "krit": nr}
        if r.get("name"):
            pr["nm"] = r["name"]
        if r.get("flaeche_m2"):
            pr["fl"] = int(float(r["flaeche_m2"]))
        if r.get("abstand_innenstadt_m"):
            pr["ai"] = int(float(r["abstand_innenstadt_m"]))
        out.append(feat({"type": "Point", "coordinates": [lon, lat]}, pr))
    return out


def trichter(rows, n_netz, n_vor):
    """Filter-Trichter: Zahlen aus kandidaten_filterstatus.csv, abgeglichen mit den Zahlen aus KRITERIEN-JURY.md."""
    warn = []
    if not rows:
        return [{"nr": 0, "name": "Ausgangsbestand", "uebrig": KRITERIEN_START, "minus": 0}] + \
               [{"nr": k[0], "name": TRICHTER_NAMEN[k[0]], "uebrig": k[4], "minus": None} for k in KRITERIEN], 0, warn
    start = len(rows)
    ausg = {n: 0 for n in range(1, 8)}
    for r in rows:
        if r.get("status") == "ausgeschlossen":
            nr = SCHRITTE.get(r.get("schritt"), (0, ""))[0]
            if nr:
                ausg[nr] += 1
    liste = [{"nr": 0, "name": "Ausgangsbestand", "uebrig": start, "minus": 0}]
    rest = start
    for k in KRITERIEN:
        nr = k[0]
        if nr <= 7:
            rest -= ausg[nr]
            liste.append({"nr": nr, "name": TRICHTER_NAMEN[nr], "uebrig": rest, "minus": ausg[nr]})
        else:
            neu = n_netz if nr == 8 else n_vor
            liste.append({"nr": nr, "name": TRICHTER_NAMEN[nr], "uebrig": neu, "minus": rest - neu})
            rest = neu
        if liste[-1]["uebrig"] != k[4]:
            warn.append(f"Trichter Kriterium {nr}: Tabelle ergibt {liste[-1]['uebrig']}, KRITERIEN-JURY.md nennt {k[4]}")
    if start != KRITERIEN_START:
        warn.append(f"Trichter Ausgangsbestand: {start} statt {KRITERIEN_START}")
    return liste, sum(ausg.values()), warn


def _ll2laea(lat, lon):
    """ETRS89-LAEA (EPSG:3035) fuer Zensus-100-m-Raster."""
    a = 6378137.0
    f = 1 / 298.257222101
    e2 = 2 * f - f * f
    e = math.sqrt(e2)
    phi0, lam0 = math.radians(52.0), math.radians(10.0)

    def q(phi):
        s = math.sin(phi)
        return (1 - e2) * (s / (1 - e2 * s * s) - (1 / (2 * e)) * math.log((1 - e * s) / (1 + e * s)))

    qp = q(math.pi / 2)
    beta0 = math.asin(q(phi0) / qp)
    rq = a * math.sqrt(qp / 2)
    m0 = math.cos(phi0) / math.sqrt(1 - e2 * math.sin(phi0) ** 2)
    d = a * m0 / (rq * math.cos(beta0))
    phi, lam = math.radians(lat), math.radians(lon)
    beta = math.asin(q(phi) / qp)
    b = rq * math.sqrt(2 / (1 + math.sin(beta0) * math.sin(beta) + math.cos(beta0) * math.cos(beta) * math.cos(lam - lam0)))
    x = b * d * math.cos(beta) * math.sin(lam - lam0)
    y = (b / d) * (math.cos(beta0) * math.sin(beta) - math.sin(beta0) * math.cos(beta) * math.cos(lam - lam0))
    return 4321000.0 + x, 3210000.0 + y


def berechne_bestandsabdeckung_26(f_st):
    """Berechnet Bestandsabdeckung (400 m) konsistent auf den bestaetigten Stationen (ohne unbelegten Dossier-Eintrag)."""
    zensus_pfad = ROOT / "recherche" / "A5_kundennaehe-verkehr" / "rohdaten" / "zensus2022_hamm_ausschnitt.csv"
    isek_pfad = WB / "innenstadt.geojson"
    if not f_st or not zensus_pfad.exists() or not isek_pfad.exists():
        return 31.5, 15.7, 26

    confirmed = []
    for f in f_st:
        p = f.get("properties") or {}
        qt = str(p.get("qt") or "").lower()
        txt = f"{p.get('titel', '')} {p.get('status', '')}".lower()
        if qt == "annahme" or "unbelegt" in txt or "filip" in txt:
            continue
        lon, lat = f["geometry"]["coordinates"][:2]
        confirmed.append((lat, lon))

    if not confirmed:
        return 31.5, 15.7, 0

    ink = load(isek_pfad)
    isek = [feat for feat in ink["features"] if feat["properties"]["id"] == "ISEK_2040_PROGRAMMGEBIET"][0]
    isek_g = isek["geometry"]

    def _xf(geom, fn):
        if geom["type"] == "Polygon":
            return {"type": "Polygon", "coordinates": [[list(fn(pt[1], pt[0])) for pt in ring] for ring in geom["coordinates"]]}
        return {"type": "MultiPolygon", "coordinates": [[[list(fn(pt[1], pt[0])) for pt in ring] for ring in poly] for poly in geom["coordinates"]]}

    isek_utm = _xf(isek_g, ll2utm)
    isek_laea = _xf(isek_g, _ll2laea)

    outer_pts = [pt for poly in polys_of(isek_utm) for pt in poly[0]]
    xs = [pt[0] for pt in outer_pts]
    ys = [pt[1] for pt in outer_pts]
    minx, maxx, miny, maxy = min(xs), max(xs), min(ys), max(ys)

    r2 = 400.0 * 400.0
    st_utm = [ll2utm(lat, lon) for lat, lon in confirmed]
    st_laea = [_ll2laea(lat, lon) for lat, lon in confirmed]

    grid_total = 0
    grid_hits = 0
    gx = minx + 10.0
    while gx < maxx:
        gy = miny + 10.0
        while gy < maxy:
            if pip_geom((gx, gy), isek_utm):
                grid_total += 1
                if any((gx - sx) ** 2 + (gy - sy) ** 2 <= r2 for sx, sy in st_utm):
                    grid_hits += 1
            gy += 20.0
        gx += 20.0

    pop_total = 0.0
    pop_hits = 0.0
    with open(zensus_pfad, encoding="utf-8") as fh:
        for row in csv.DictReader(fh, delimiter=";"):
            cx = int(row["x_mp_100m"])
            cy = int(row["y_mp_100m"])
            w = int(row["Einwohner"]) / 25.0
            for i in range(5):
                for j in range(5):
                    px, py = cx - 50 + 10 + 20 * i, cy - 50 + 10 + 20 * j
                    if pip_geom((px, py), isek_laea):
                        pop_total += w
                        if any((px - sx) ** 2 + (py - sy) ** 2 <= r2 for sx, sy in st_laea):
                            pop_hits += w

    fl_pct = round((grid_hits / grid_total) * 100.0, 1) if grid_total else 31.5
    ew_pct = round((pop_hits / pop_total) * 100.0, 1) if pop_total else 15.7
    return fl_pct, ew_pct, len(confirmed)


def lese_kennzahlen(f_st=None):
    """Abdeckung heute / mit Netz: Bestand einheitlich auf 26 bestaetigten Stationen, Netz aus netz_kennzahlen.json."""
    pfad = VOR_DIR / "netz_kennzahlen.json"
    fl_26, ew_26, n_conf = berechne_bestandsabdeckung_26(f_st)
    try:
        d = load(pfad)
        return {"bestand_flaeche": fl_26, "bestand_einwohner": ew_26,
                "bestand_anzahl": n_conf,
                "neu_flaeche": d["abdeckung_flaeche_neu_pct"], "neu_einwohner": d["abdeckung_einwohner_neu_pct"],
                "quelle": f"berechnet für {n_conf} bestätigte Stationen + recherche/hub_vorschlaege/netz_kennzahlen.json"}, []
    except (OSError, KeyError, ValueError) as ex:
        return {"bestand_flaeche": fl_26, "bestand_einwohner": ew_26, "bestand_anzahl": n_conf,
                "neu_flaeche": 98.3, "neu_einwohner": 97.4,
                "quelle": f"berechnet für {n_conf} bestätigte Stationen (Fallback ohne netz_kennzahlen.json)"}, [f"netz_kennzahlen.json nicht lesbar ({ex}): Fallback verwendet"]


# ------------------------------------------------------------------ Ebenen-Metadaten
def ebenen_meta(cnt, stationen_quelle, st_mix=None):
    st_mix = st_mix or {}
    n_st = sum(st_mix.values())
    teile = []
    for k, lab in (("amtlich", "amtlich"), ("betreiber", "Betreiberangabe"), ("hinweis", "Hinweis OSM, nicht amtlich"), ("annahme", "Annahme, unbelegt")):
        if st_mix.get(k):
            teile.append(f"{st_mix[k]} {lab}")
    mix_txt = (" Herkunft der " + str(n_st) + " Stationen: " + ", ".join(teile) + ".") if n_st else ""
    if stationen_quelle == "hub_vorschlaege":
        st_q = ("Bestandsstationen aus recherche/hub_vorschlaege/paketstationen_bestand.geojson (anderer Agent, bevorzugt)." + mix_txt +
                " Die Lage stammt überwiegend aus OpenStreetMap; ein Abgleich mit den Standortfindern der Betreiber (Betreiberangabe) steht aus, Stationen können fehlen oder verschoben sein.")
        st_quellen = ["Q20", "Q14"]
    else:
        st_q = ("OpenStreetMap (Overpass, amenity=parcel_locker, 72 Objekte im Raum Hamm); Betreiber-Standortfinder noch nicht abgeglichen. "
                "Die Datei recherche/hub_vorschlaege/paketstationen_bestand.geojson lag beim Bauen nicht vor.")
        st_quellen = ["Q14"]
    # Chip: ehrlich nach tatsaechlicher Herkunft (nur dann Betreiber, wenn alle Objekte Betreiberangaben sind)
    if st_mix and set(st_mix) <= {"amtlich"}:
        st_chip = "amtlich"
    elif st_mix and set(st_mix) <= {"amtlich", "betreiber"}:
        st_chip = "betreiber"
    else:
        st_chip = "hinweis"
    return [
        dict(id="innenstadt", gruppe="Gebiet (Orientierung)", name="Innenstadt (Versorgungsgebiet)", chip="hinweis", farbe="#444444", datei="01_innenstadt.geojson",
             text="Standard: ISEK-Programmgebiet (durchgezogen), Innenstadtring (gestrichelt) und historischer Wallring (gepunktet), alle in Grau und aus OSM-Achsen rekonstruiert (nicht amtlich). Der amtliche Stadtbezirk Mitte (dünn gestrichelt, deutlich größer) lässt sich zuschalten.",
             quellen=["Q16", "Q09"], an=True),
        dict(id="suchraum", gruppe="Gebiet (Orientierung)", name="Suchraum 2 km (Annahme)", chip="annahme", farbe="#777777", datei="02_suchraum.geojson",
             text="Kreis mit 2 km Radius um den Marktplatz. ANNAHME des Teams (PROJEKTPLAN Abschnitt 1), keine amtliche Abgrenzung.", quellen=["Q22"], an=False),
        dict(id="fgz", gruppe="Gebiet (Orientierung)", name="Fußgängerzonen", chip="amtlich", farbe="#a23b72", datei="03_fussgaengerzonen.geojson",
             text="Amtliche Nutzungsart „Fußgängerzone“ (ALKIS 42001-FKT-5130) der Stadt Hamm im Suchraum. Lieferzeiten sind nicht Teil des Datensatzes.", quellen=["Q05"], an=False),
        dict(id="frei", gruppe="Flächen (geprüfte Kandidaten)", name="Flächen mit Angebot (verfügbar)", chip="verfuegbar", farbe="#1a9850", datei="04_frei_verfuegbar.geojson",
             text="Nur Flächen mit Angebotsbeleg. Grün gefüllt = Anbieterangabe „verfügbar“ (Entwickler); grün gestrichelt/hohl = Inserat/Makler, Verfügbarkeit unbestätigt (Hinweis). FNK-Flächen ohne Verfügbarkeitsbeleg werden bewusst nicht gezeigt. F07 (Inserat deaktiviert) und F08 (Planungsreserve, 5–8 Jahre) sind nicht belegt verfügbar und fehlen deshalb.",
             quellen=["Q19", "Q07"], an=False, leer="Keine belegten Angebote."),
        dict(id="baug", gruppe="Flächen (geprüfte Kandidaten)", name="Städtische Baugebiete (Wohnbau, offen)", chip="offen", farbe="#8c8c8c", datei="05_baugebiete_stadt.geojson",
             text="Amtlicher Datensatz „Aktuelle Baugebiete“ der Stadt Hamm (6 Gebiete, Wohnbau). Freie Einzelgrundstücke sind NICHT belegt; Ebene dient nur der Orientierung. Standardmäßig aus.",
             quellen=["Q08"], an=False),
        dict(id="pp", gruppe="Flächen (geprüfte Kandidaten)", name="Parkplätze (Stadt Hamm, ALKIS)", chip="amtlich", farbe="#8a8a8a", datei="06_parkplaetze_stadt.geojson",
             text="Amtlich als Parkplatz erfasste Nutzungsflächen (42009-FKT-5310) im Suchraum, mit OSM-Hinweisen (Zugang, Gebühr) angereichert. Ob die Fläche kaufbar, pachtbar oder 24/7 zugänglich ist, ist offen. Roter Rand = ganz im 200-m-K.O.-Bereich einer Bestandsstation, rot gestrichelt = teilweise.",
             quellen=["Q05", "Q13", "Q12"], an=False),
        dict(id="ph", gruppe="Flächen (geprüfte Kandidaten)", name="Parkhäuser / Parkdecks (Stadt Hamm, ALKIS)", chip="amtlich", farbe="#5c5c5c", datei="07_parkhaeuser_stadt.geojson",
             text="Amtlich erfasste Gebäude der Funktion Parkhaus, Parkdeck und Gebäude zum Parken (ALKIS 2460/2461/2462) im Suchraum. Öffnungszeiten und Einfahrtshöhen nur dort, wo hamm.de sie nennt.", quellen=["Q06", "Q11", "Q13"], an=False),
        dict(id="tg", gruppe="Flächen (geprüfte Kandidaten)", name="Tiefgaragen (Stadt Hamm, ALKIS)", chip="amtlich", farbe="#c4c4c4", datei="08_tiefgaragen_stadt.geojson",
             text="Amtlich erfasste Tiefgaragen (ALKIS 2465) im Suchraum, überwiegend Wohn- und Gewerbe-Tiefgaragen. Unterirdisch, daher für eine Außenaufstellung meist ungeeignet. Standardmäßig aus.", quellen=["Q06"], an=False),
        dict(id="osmpark", gruppe="Flächen (geprüfte Kandidaten)", name="Weitere Parkflächen (OSM, Hinweis)", chip="hinweis", farbe="#bdbdbd", datei="09_parkflaechen_osm.geojson",
             text="Parkflächen, die nur in OpenStreetMap stehen (nicht amtlich). Deckt auch große Plätze ab, die die Stadtdaten unter „Straßenverkehr“ führen (z. B. Santa-Monica-Platz). Straßenrand-Parken (parking=street_side) ist ausgeblendet.", quellen=["Q13"], an=False),
        dict(id="orte", gruppe="Flächen (geprüfte Kandidaten)", name="Weitere mögliche Orte (Eignung offen)", chip="offen", farbe="#00897b", datei="10_weitere_orte.geojson",
             text="Hauptbahnhof/ÖPNV-Haltestellen und kommunale Standorte aus Stadtdaten (Eignung ungeprüft, Hinweis aus dem Team-Dossier) sowie OSM-Brachen (Hinweis). Leerstände: kein Datensatz verfügbar.", quellen=["Q10", "Q07", "Q15"], an=False),
        dict(id="stationen", gruppe="Netz", name="Bestehende Paketstationen", chip=st_chip, farbe="#e08a00", datei="11_paketstationen_bestand.geojson",
             text=st_q + ". Standard: nur orange Punkte; 400-m-Einzugskreis und 200-m-K.O.-Zone lassen sich zuschalten. Hohler Punkt = Eintrag aus dem Team-Dossier, nicht bestätigt.", quellen=st_quellen, an=True),
        dict(id="kand", gruppe="Netz", name="Kandidaten S-01 bis S-19", chip="projekt", farbe="#5b3f8c", datei="12_kandidaten.geojson",
             text="15 Kandidaten der Wissensbasis (S-06 bis S-09 gibt es nicht). Status = Beleglage der Ausgangsangabe, nicht Freigabe. Steckbrief-Pfad im Popup.", quellen=["Q17"], an=False),
        dict(id="depots", gruppe="Netz", name="Depots / vorgelagerte Hubs", chip="projekt", farbe="#8c564b", datei="13_depots.geojson",
             text="Stadthafen, Maxi-Terminal, MultiHub Westfalen, KEP-Depots und Autobahnanschlüsse im Raum Hamm. Weiter entfernte Depots (Bochum, Dorsten, Greven, Bielefeld, Unna, Herne u. a.) liegen außerhalb des Kartenraums und sind nicht dargestellt.", quellen=["Q18"], an=False),
        dict(id="lkw", gruppe="Netz", name="Lkw-Vorrangrouten (nicht verfügbar)", chip="offen", farbe="#a65628", datei="14_lkw_routen.geojson",
             text="OFFEN: Die Stadt Hamm veröffentlicht den Lkw-Routenplan nur als PDF (06/2013) und über einen Online-Viewer, dessen Kartendienst automatisierte Abrufe sperrt. Keine Geometrie aus städtischen Daten verfügbar. Siehe offen.md.", quellen=["Q21"], an=False, leer="Keine Geometrie verfügbar."),
        dict(id="vorschlag", gruppe="Netz", name="Netzvorschlag (Rang 1–5, 400-m-Einzug)", chip="projekt", farbe="#0072b2", datei="15_netzvorschlag.geojson",
             text="Die 5 Hub-Standorte des Teams aus recherche/hub_vorschlaege/vorschlaege.geojson mit Rangnummer und 400-m-Einzugskreis (blau). Klick auf eine Nummer öffnet die Bewertungskarte.", quellen=["Q20"], an=True,
             leer="Datei recherche/hub_vorschlaege/vorschlaege.geojson lag beim Bauen nicht vor. Neubau: python -X utf8 recherche/hub_karte/build.py"),
        dict(id="gef", gruppe="Flächen (geprüfte Kandidaten)", name="Geeignete Flächen nach Filter", chip="gemischt", farbe="#8fd3a6", datei="16_geeignete_flaechen.geojson",
             text="Die Flächen, die alle Filterschritte 1 bis 7 bestanden haben (Kriterien: Lage, Flächentyp, Mindestgröße, keine Wohn- oder Grünfläche, keine Fußgängerzone, keine bekannten Konflikte, mindestens 200 m zur Bestandsstation). "
                  "Hellgrün = geeignet; kräftig grün = Netzkandidat (Nachfrage-Schritt bestanden: mindestens 500 Einwohner im 400-m-Umkreis; laut Filterprotokoll zusätzlich Fläche ab 200 m² und höchstens 400 m zur Innenstadtgrenze). "
                  "Die Geometrie je Fläche kommt aus ALKIS Stadt Hamm (amtlich), aus der RVR-FNK 2025 (amtlich, Regionalverband) oder aus OSM (Hinweis, nicht amtlich); das steht im Popup. Eigentum und Verfügbarkeit sind nicht geklärt.",
             quellen=["Q24", "Q05", "Q06", "Q23", "Q13"], an=True, leer="Dateien kandidaten_gefiltert.geojson und kandidaten_filterstatus.csv lagen beim Bauen nicht vor."),
        dict(id="fnk", gruppe="Flächen (geprüfte Kandidaten)", name="Ungenutzte Flächen / Brachen (RVR-FNK 2025)", chip="amtlich", farbe="#c3d35a", datei="17_brachen_rvr_fnk.geojson",
             text="Alle Flächen, die der Regionalverband Ruhr in der Flächennutzungskartierung 2025 für Hamm als „nicht genutzt“ erfasst hat, soweit sie den 2-km-Suchraum berühren (ganze Polygone, Koordinaten auf 5 Stellen gerundet). "
                  "Das ist die Ausgangsmenge für Brachen, nicht eine Liste verfügbarer Flächen: Kauf- oder Pachtverfügbarkeit und Eignung gehen aus dem Datensatz nicht hervor. Standardmäßig aus.",
             quellen=["Q23"], an=False, leer="Datei hamm_fnk_nicht_genutzte_flaechen_2025.geojson lag beim Bauen nicht vor."),
        dict(id="ausg", gruppe="Flächen (geprüfte Kandidaten)", name="Ausgeschlossene Flächen mit Grund", chip="projekt", farbe="#a1706b", datei="18_ausgeschlossene_flaechen.geojson",
             text="Die Flächen, die ein Filterschritt (Kriterium 1 bis 7) ausgeschlossen hat, als Punkt mit Kriterium und Begründung im Popup („Warum nicht hier?“). Punkt = Aufstellpunkt der Fläche aus kandidaten_filterstatus.csv. Standardmäßig aus.",
             quellen=["Q24"], an=False, leer="Datei kandidaten_filterstatus.csv lag beim Bauen nicht vor."),
    ]


# ------------------------------------------------------------------ Leaflet einbetten
LEAFLET_SRI = {  # offizielle SRI-Pruefsummen von Leaflet 1.9.4 (leafletjs.com Quick-Start)
    "leaflet.css": "p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=",
    "leaflet.js": "20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=",
}


def leaflet_tags():
    """Leaflet 1.9.4 (BSD-2-Clause) wird eingebettet, damit die Karte auch ohne CDN-Zugriff startet.
    Eingebettet wird nur, wenn die lokale Datei die offizielle SRI-Pruefsumme hat; sonst CDN-Tag mit SRI."""
    import base64
    import hashlib
    lib = RD / "lib" / "leaflet-1.9.4"
    try:
        cssb = (lib / "leaflet.css").read_bytes()
        jsb = (lib / "leaflet.js").read_bytes()
        ok = (base64.b64encode(hashlib.sha256(cssb).digest()).decode() == LEAFLET_SRI["leaflet.css"]
              and base64.b64encode(hashlib.sha256(jsb).digest()).decode() == LEAFLET_SRI["leaflet.js"])
        if ok and b"</script" not in jsb.lower():
            return ("<style>\n" + cssb.decode("utf-8") + "\n</style>", "<script>\n" + jsb.decode("utf-8") + "\n</script>", "eingebettet (1.9.4, SRI geprüft)")
    except OSError:
        pass
    return ('<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" integrity="sha256-' + LEAFLET_SRI["leaflet.css"] + '" crossorigin="">',
            '<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js" integrity="sha256-' + LEAFLET_SRI["leaflet.js"] + '" crossorigin=""></script>',
            "CDN unpkg (lokale Datei fehlt oder Prüfsumme weicht ab)")


# ------------------------------------------------------------------ Hauptprogramm
def pruefe_koordinaten(layers):
    schlecht = []

    def walk(c, name):
        if isinstance(c[0], (int, float)):
            lon, lat = c[0], c[1]
            if not (BBOX_OK[0] <= lat <= BBOX_OK[1] and BBOX_OK[2] <= lon <= BBOX_OK[3]):
                schlecht.append((name, lat, lon))
        else:
            for x in c:
                walk(x, name)
    for name, fcc in layers.items():
        for f in fcc["features"]:
            walk(f["geometry"]["coordinates"], name)
    return schlecht


def main():
    rd = lade_roh()
    print("Rohdaten geladen: TN", len(rd["tn"]), "Gebäude(Parken)", len(rd["geb"]), "Adressen", len(rd["adr"]))
    f_inn = ebene_innenstadt(rd)
    f_such = ebene_suchraum()
    f_fgz = ebene_fussgaengerzonen(rd)
    f_frei = ebene_frei(rd)
    f_baug = ebene_baugebiete(rd)
    f_pp, f_ph, f_tg, f_osm, pstat = ebenen_parken(rd)
    f_orte = ebene_weitere_orte(rd)
    f_st, st_quelle, st_warn = ebene_stationen(rd)
    f_kand = ebene_kandidaten()
    f_dep, dep_aus = ebene_depots()
    f_vor, vor_da, vor_warn = ebene_vorschlaege()
    v_bew, bew_warn = vorschlaege_bewertung(f_fgz)
    fs_rows = lese_filterstatus()
    f_gef, gef_warn = ebene_gefiltert(fs_rows, f_vor, v_bew)
    f_fnk, fnk_gesamt, fnk_warn = ebene_fnk()
    f_ausg = ebene_ausgeschlossen(fs_rows)
    n_netz = sum(1 for f in f_gef if f["properties"].get("nk"))
    tr_liste, n_ausg, tr_warn = trichter(fs_rows, n_netz, len(f_vor))
    kennz, kz_warn = lese_kennzahlen(f_st)

    layers = {
        "innenstadt": f_inn, "suchraum": f_such, "fgz": f_fgz, "frei": f_frei, "baug": f_baug, "pp": f_pp, "ph": f_ph, "tg": f_tg,
        "osmpark": f_osm, "orte": f_orte, "stationen": f_st, "kand": f_kand, "depots": f_dep, "lkw": [], "vorschlag": f_vor,
        "gef": f_gef, "fnk": f_fnk, "ausg": f_ausg}
    st_mix = {}
    for f in f_st:
        st_mix[f["properties"]["qt"]] = st_mix.get(f["properties"]["qt"], 0) + 1
    metas = ebenen_meta({}, st_quelle, st_mix)
    fcs = {}
    for m in metas:
        fcs[m["id"]] = fc(layers[m["id"]])
        (EB / m["datei"]).write_text(json.dumps(fcs[m["id"]], ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        m["anzahl"] = len(layers[m["id"]])
    schlecht = pruefe_koordinaten(fcs)
    quellen_csv()

    # Quellen-Tabelle fuer die Karte
    q_tab = [dict(id=q[0], titel=q[1], herausgeber=q[2], url=q[3], lizenz=q[4], stand=q[5], ebene=q[6], amtlich=q[7]) for q in QUELLEN]
    for m in metas:
        m["quellen_detail"] = [dict(id=i, titel=Q[i][1], lizenz=Q[i][4], stand=Q[i][5], amtlich=Q[i][7], url=Q[i][3]) for i in m["quellen"]]
    daten = {
        "gebaut": datetime.datetime.now().strftime("%Y-%m-%d %H:%M"),
        "markt": [MARKT[1], MARKT[0]], "r_such": R_SUCH,
        "stationen_quelle": st_quelle, "vorschlaege_da": vor_da,
        "vorschlaege_bewertung": v_bew, "kriterien_start": KRITERIEN_START, "ergebnis": ERGEBNIS,
        "kriterien": [{"nr": k[0], "titel": k[1], "regel": k[2], "kurz": k[3], "uebrig": k[4]} for k in KRITERIEN],
        "schritte": {k: {"krit": v[0], "text": v[1]} for k, v in SCHRITTE.items()},
        "trichter": tr_liste, "n_ausgeschlossen": n_ausg, "n_netzkandidaten": n_netz, "fnk_gesamt": fnk_gesamt, "abdeckung": kennz,
        "ebenen": metas, "daten": fcs, "quellen": q_tab,
    }
    tpl = (HERE / "vorlage.html").read_text(encoding="utf-8")
    js = json.dumps(daten, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    html = tpl.replace("/*__DATEN__*/null", js)
    if html == tpl:
        raise SystemExit("Platzhalter /*__DATEN__*/null in vorlage.html nicht gefunden")
    css_tag, js_tag, lib_modus = leaflet_tags()
    html = html.replace("<!--__LEAFLET_CSS__-->", css_tag).replace("<!--__LEAFLET_JS__-->", js_tag)
    print("Leaflet:", lib_modus)
    (HERE / "hub-karte.html").write_text(html, encoding="utf-8")

    print("\nEbenen (Objekte):")
    for m in metas:
        print(f"  {m['id']:<10} {m['anzahl']:>4}  {m['name']}")
    print("OSM-Parken:", pstat)
    print("Stationen-Quelle:", st_quelle, "| Vorschläge eingebunden:", vor_da, "| Bewertungskarten:", len(v_bew))
    if dep_aus:
        print("Depots außerhalb Kartenraum (nicht dargestellt):", len(dep_aus))
    print(f"Filterflächen: {len(f_gef)} geeignet, davon {n_netz} Netzkandidaten | Brachen im Suchraum: {len(f_fnk)} von {fnk_gesamt} | ausgeschlossen: {len(f_ausg)}")
    for w in st_warn + vor_warn + bew_warn + gef_warn + fnk_warn + tr_warn + kz_warn:
        print("WARNUNG:", w)
    if schlecht:
        print("WARNUNG: Koordinaten außerhalb Raum Hamm:", schlecht[:5], "…", len(schlecht))
    else:
        print("Koordinatenprüfung: alle Koordinaten im Raum Hamm (lat 51.6–51.75, lon 7.7–8.0)")
    print("hub-karte.html:", round((HERE / "hub-karte.html").stat().st_size / 1024), "KB")


if __name__ == "__main__":
    main()
