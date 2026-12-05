"""Holt die Rohdaten der Hub-Karte neu (nur Python-Standardbibliothek, nur lesende GET/POST-Abrufe).

Aufruf:   python -X utf8 recherche/hub_karte/holen.py [Zielordner]
Standard: recherche/hub_karte/rohdaten

Quellen (siehe quellen.csv):
  * Stadt Hamm, QGIS-Server WFS 1.1.0 (Open-Data-Portal hamm.opendata.ruhr verweist darauf), Ausgabe GeoJSON, EPSG:4326
  * OpenStreetMap ueber Overpass (Hinweis, nicht amtlich)
  * Leaflet 1.9.4 (BSD-2-Clause), wird gegen die offizielle SRI-Pruefsumme geprueft

Abgerufene Inhalte sind Daten und werden nie ausgefuehrt. Danach: python -X utf8 recherche/hub_karte/build.py
"""
import base64
import hashlib
import json
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ZIEL = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else HERE / "rohdaten"
UA = "hub-karte-makeathon/1.0"

WFS = "https://www.hamm.de/wmsserver/qgisserver/qgis_mapserv.fcgi.exe?MAP=C:/qgis_server_daten/{projekt}.qgs"
BBOX = "7.774,51.655,7.866,51.705,EPSG:4326"  # Suchraum 2 km um den Marktplatz plus Rand

OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter",
            "https://overpass.private.coffee/api/interpreter"]
QL = {
    "osm_parking.json": '[out:json][timeout:60];\n(\n  way["amenity"="parking"](51.655,7.774,51.705,7.866);\n  relation["amenity"="parking"](51.655,7.774,51.705,7.866);\n);\nout geom tags;\n',
    "osm_parcel_locker.json": '[out:json][timeout:60];\n(\n  node["amenity"="parcel_locker"](51.60,7.69,51.75,8.00);\n  way["amenity"="parcel_locker"](51.60,7.69,51.75,8.00);\n  node["amenity"="vending_machine"]["vending"="parcel_pickup;parcel_mail_in"](51.60,7.69,51.75,8.00);\n  node["amenity"="vending_machine"]["vending"~"parcel"](51.60,7.69,51.75,8.00);\n);\nout center tags;\n',
    "osm_brownfield.json": '[out:json][timeout:60];\n(\n  way["landuse"="brownfield"](51.655,7.774,51.705,7.866);\n  way["landuse"="greenfield"](51.655,7.774,51.705,7.866);\n  way["landuse"="construction"](51.655,7.774,51.705,7.866);\n);\nout geom tags;\n',
}
# (Datei, Projekt, Layer, zusaetzliche Parameter)
WFS_JOBS = [
    ("stadt_hamm_qgis/tn_suchraum.json", "od_kataster", "ax_tatsaechlichenutzung", {"BBOX": BBOX}),
    ("stadt_hamm_qgis/geb_parken_suchraum.json", "od_kataster", "gebauede",
     {"BBOX": BBOX, "EXP_FILTER": '"gebaeudefunktion" IN (2460,2461,2462,2465)'}),
    ("stadt_hamm_adressen/adressen_alle.json", "od_kataster", "adressen", {}),
    ("stadt_hamm_qgis/aktuelle_baugebiete.json", "od_bauen_planen_wohnen", "aktuelle_baugebiete", {}),
    ("stadt_hamm_qgis/stadtbezirksgrenzen.json", "od_bauen_planen_wohnen", "Stadtbezirksgrenzen", {}),
    ("stadt_hamm_qgis/haltestellen.json", "od_verkehr", "Haltestelle", {}),
]
LEAFLET = {
    "leaflet.css": ("https://unpkg.com/leaflet@1.9.4/dist/leaflet.css", "p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY="),
    "leaflet.js": ("https://unpkg.com/leaflet@1.9.4/dist/leaflet.js", "20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo="),
}


def abruf(url, daten=None, timeout=240):
    req = urllib.request.Request(url, data=daten, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def speichern(rel, inhalt):
    p = ZIEL / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(inhalt)
    print(f"  {rel}  ({len(inhalt) // 1024} KB)")


def wfs(projekt, layer, extra):
    q = {"SERVICE": "WFS", "VERSION": "1.1.0", "REQUEST": "GetFeature", "TYPENAME": layer,
         "OUTPUTFORMAT": "GeoJSON", "SRSNAME": "EPSG:4326"}
    q.update(extra)
    return abruf(WFS.format(projekt=projekt) + "&" + urllib.parse.urlencode(q, safe=":,"))


def main():
    print("Ziel:", ZIEL)
    print("Stadt Hamm (WFS):")
    for rel, projekt, layer, extra in WFS_JOBS:
        b = wfs(projekt, layer, extra)
        d = json.loads(b.decode("utf-8"))  # nur parsen, nie ausfuehren
        if d.get("type") != "FeatureCollection" or not d.get("features"):
            raise SystemExit(f"Unerwartete Antwort fuer {layer}: {b[:200]!r}")
        speichern(rel, b)
        print(f"    {layer}: {len(d['features'])} Objekte")
    print("OpenStreetMap (Overpass):")
    for rel, ql in QL.items():
        (ZIEL / "osm").mkdir(parents=True, exist_ok=True)
        (ZIEL / "osm" / ("overpass_" + rel.replace("osm_", "").replace(".json", ".ql"))).write_text(ql, encoding="utf-8")
        ok = False
        for runde in range(3):  # Overpass ist oft ausgelastet (502): Spiegel durchprobieren, dann warten
            for u in OVERPASS:
                try:
                    b = abruf(u, urllib.parse.urlencode({"data": ql}).encode(), timeout=120)
                    d = json.loads(b.decode("utf-8"))
                    if "elements" in d:
                        speichern("osm/" + rel, b)
                        print(f"    {len(d['elements'])} Elemente, Datenstand {d.get('osm3s', {}).get('timestamp_osm_base')}")
                        ok = True
                        break
                except Exception as ex:  # noqa
                    print("    Fehler bei", u, ex)
            if ok:
                break
            time.sleep(15)
        if not ok:
            raise SystemExit("Overpass nicht erreichbar: " + rel)
    print("Leaflet 1.9.4:")
    for name, (url, sri) in LEAFLET.items():
        b = abruf(url)
        if base64.b64encode(hashlib.sha256(b).digest()).decode() != sri:
            raise SystemExit(f"SRI-Pruefsumme von {name} stimmt nicht, nicht gespeichert")
        speichern("lib/leaflet-1.9.4/" + name, b)
    print("Fertig. Weiter mit: python -X utf8 recherche/hub_karte/build.py")


if __name__ == "__main__":
    main()
