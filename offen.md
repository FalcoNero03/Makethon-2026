# Offen: was die Hub-Karte nicht belegt

Stand: 2026-12-05. Die Karte zeigt nur, was sich belegen lässt. Alles Folgende ist **offen** und steht deshalb nicht als Tatsache in der Karte.

## 1. Daten, die fehlen

| Nr. | Offen | Warum | Was in der Karte steht |
| :-- | :-- | :-- | :-- |
| 1 | **Lkw-Vorrangrouten als Geometrie** | Die Stadt Hamm veröffentlicht den Lkw-Routenplan nur als PDF (Stand 06/2013, `material/Literatur/LKW_Routenplan_06_2013-1.pdf`) und über einen Online-Viewer. Dessen Kartendienst (ArcGIS-Server) sperrt automatisierte Abrufe (Unterlagen in `recherche/A3_lkw-routen/offen.md`). Im Open-Data-Portal (hamm.opendata.ruhr) gibt es keinen Datensatz dazu. | Ebene 14 ist leer und als „nicht verfügbar“ markiert. In den Popups der Vorschläge steht der Abstand zur Lkw-Route nur aus der Datei des Teams (OSM-Näherung). |
| 2 | **Städtisches Angebot an Flächen** (Liegenschaftsmanagement, Wirtschaftsförderung impuls) | Es gibt keinen offenen Datensatz mit zum Verkauf oder zur Verpachtung stehenden städtischen Grundstücken. Eine Anfrage an die Stadt wurde **nicht gestellt** (diese Aufgabe sendet nichts). | Nur drei Angebote mit Beleg (F01, F02–F05, F06), alle von Dritten (Inserat, Entwickler, Makler). |
| 3 | **Leerstandsregister** für die Innenstadt | Kein Datensatz gefunden (Stadt, IHK, Wirtschaftsförderung). | Keine Leerstände in der Karte. |
| 4 | **Abgleich der Paketstationen mit den Standortfindern der Betreiber** (DHL, Amazon, Hermes, DPD, MyFlexbox u. a.) | Die Standortfinder wurden **nicht abgefragt** (keine offene Schnittstelle bekannt, keine Anfrage gesendet). Die Lage stammt aus OpenStreetMap, aufbereitet vom Team (`recherche/hub_vorschlaege/paketstationen_bestand.geojson`). | 26 Stationen als „Hinweis (nicht amtlich)“, 1 als „Annahme“. Keine einzige Station trägt eine Betreiberangabe. |
| 5 | **Vollständigkeit der Paketstationen** | OSM nennt im Rechteck um Hamm 72 Paketstationen, die Team-Datei führt 27 (Suchraum plus Umfeld). Der Unterschied ist nicht geklärt. Stationen können in OSM fehlen oder verschoben sein. | Die K.O.-Prüfung (200 m) und der Einzugskreis (400 m) gelten nur für die gezeigten Stationen. Ein „nicht ausgelöst“ ist deshalb **kein Beweis**, dass dort keine Station steht. |
| 6 | **Eigentum, Pacht- und Kaufbereitschaft** der Parkplätze, Parkhäuser und Plätze | Die ALKIS-Daten der Stadt nennen die Nutzung, nicht den Eigentümer. Das Grundbuch ist nicht öffentlich. | Popups schreiben „Eigentum / Verfügbarkeit: offen“. Kein Parkplatz gilt als verfügbar. |
| 7 | **24/7-Zugang, Zufahrt und Stromanschluss** je Standort | Für die meisten Flächen gibt es keine Angabe. Nur zwei Parkhäuser (Bahnhof Eingang West, Poststraße) haben Öffnungszeiten und Einfahrtshöhe laut hamm.de (Q11). | „Zugang 24/7 und Zufahrt ungeprüft“. |
| 8 | **Zugelassene Anlieferzeiten der Fußgängerzonen** | Nicht Teil des ALKIS-Datensatzes. | Fußgängerzonen nur als Fläche. |

## 2. Absichtlich nicht in der Karte

- **FNK-Flächen ohne Verfügbarkeitsbeleg** (Flächennutzungsplan, Baulücken, Planreserven): kein Nachweis, dass sie kaufbar, pachtbar oder bebaubar sind. Die Ebene „Städtische Baugebiete“ zeigt nur die 6 amtlichen Wohnbaugebiete zur Orientierung (Standard: aus).
- **F07** (Inserat deaktiviert) und **F08** (Planungsreserve, Verfügbarkeit erst in 5 bis 8 Jahren): nicht belegt verfügbar.
- **F09** (SCI:Q Living / Paracelsuskarree): Wohnquartier, keine belegte gewerbliche Freifläche.
- Die FNK-Datei `recherche/freie_bauflaechen_hamm/hamm_fnk_nicht_genutzte_flaechen_2025.geojson` bleibt ungenutzt, weil sie keinen Verfügbarkeitsbeleg liefert.
- **Straßenrand-Parken** aus OSM (`parking=street_side`, `lane`, 150 Objekte): keine Fläche für einen Hub.
- **21 Depots** aus `wissensbasis/depots.geojson`, die außerhalb des Kartenraums liegen (u. a. Bochum, Dorsten, Greven, Bielefeld, Unna, Herne): nicht dargestellt. Dargestellt sind 9 Depots im Raum Hamm.
- **S-06 bis S-09**: Diese Standort-IDs gibt es in der Wissensbasis nicht. Es sind 15 Kandidaten (S-01 bis S-05, S-10 bis S-19).

## 3. Annahmen, die als solche markiert sind

- **Suchraum 2 km** um den Marktplatz (51.681581, 7.819367): Annahme des Teams aus dem Projektplan, keine amtliche Abgrenzung. Lila gestrichelt, Chip „Annahme“.
- **Innenstadt-Abgrenzung** (ISEK-Programmgebiet, Innenstadtring, Wallring): aus OSM-Straßenachsen rekonstruiert (Hinweis, nicht amtlich). Amtlich ist nur der Stadtbezirk Mitte.
- **Amazon Locker „filip“** (Allee-Center): Annahme aus dem Team-Dossier, in OSM nicht belegt. Chip „Annahme“. Diese Station ist zugleich die nächste zum Marktplatz (403 m) und löst deshalb bei vielen Innenstadtflächen die Abstandsprüfung aus. Sie sollte vor einer Aussage gegenüber der Jury geprüft werden.
- **Lage F01 (Klutestraße 10) und F06 (Oberster Kamp)**: nur ungefähr verortet. Hausnummer 10 steht nicht im städtischen Adressbestand, die Karte setzt den Punkt auf den Mittelpunkt der Adresspunkte der Klutestraße 1 bis 9. F06 sitzt auf dem Mittelpunkt der Adresspunkte der Straße Oberster Kamp (Grundstück nicht verortet). F02 bis F05 liegen am Adresspunkt Römerstraße 126 (Bockum-Hövel), rund 4 km nördlich der Innenstadt und damit **außerhalb des Suchraums**; die Lage der Einzelgrundstücke ist offen. Die Popups tragen den Vermerk „ungefähr“ beziehungsweise „offen“. Ein Punkt ist keine Grundstücksgrenze.
- **Regeln für Abstand, Überlappung und Bewertung** (400 m Einzug, 200 m K.O., 600 bis 693 m optimal): aus dem korrigierten Team-Dossier `recherche/team_dossiers/Abstand-und-Ueberschneidung.md`, Abschnitt 3.2. Die Werte sind Planungsannahmen des Teams, keine belegten Studienwerte. Die Karte rechnet die Formel nach, prüft die Quellen aber nicht neu.
- **Flächenpassung**: 12-m²-Hub (M) und Micro-Depot (ab 600 m²) werden nur nach der Größe der Fläche beurteilt. Zufahrt, Boden, Eigentum und Genehmigung sind nicht geprüft. „Passt flächenmäßig“ ist keine Eignungsaussage.
- **Einwohner im 400-m-Radius** (Popup der Vorschläge): Schätzung des anderen Agenten, nicht von der Karte berechnet.

## 4. Grenzen der städtischen Daten

- **Tatsächliche Nutzung (ALKIS)** erfasst als Parkplatz nur die Kennung 42009-FKT-5310. Große Plätze, die die Stadt unter „Straßenverkehr“ führt (z. B. Santa-Monica-Platz), stehen daher nur in der OSM-Ebene („Weitere Parkflächen“, Hinweis).
- **Parkhäuser und Parkdecks** stammen aus der Gebäudefunktion (2460, 2461, 2462). Stellplatzzahlen enthält der Datensatz nicht. Zahlen stehen nur dort, wo hamm.de sie nennt.
- Die Gebäudegeometrie der Tiefgaragen (2465) zeigt die Gebäudehülle, nicht die Zufahrt.
- Die Fußgängerzonen (ALKIS 42001-FKT-5130) sind die amtliche Nutzungsart. Welche Straßen im Alltag befahrbar sind, gibt das nicht her.

## 5. Widersprüche zu Dossiers

- Das Dossier `Abstand-und-Ueberschneidung.md` nennt **nur 2 bestehende Stationen** in der Innenstadt (DHL 216 und Amazon „filip“) und spricht von einem „komplett unversorgten“ Osten, Süden und Westen. Die Datei des Teams zeigt dagegen 3 Stationen innerhalb von 1 km um den Marktplatz und 21 im Suchraum von 2 km. Beide Angaben beruhen auf OSM und sind nicht amtlich belegt. Die Karte folgt der aktuellen Datei.
- Aussagen des Dossiers „Flächenverfügbarkeit“ zu verfügbaren Flächen sind in der Karte nur dann grün, wenn eine Anbieterangabe vorliegt (F02 bis F05, Entwickler, undatiert). Inserate und Maklerangaben sind orange (Hinweis).

## 6. Nächste Schritte (wenn Zeit bleibt)

1. DHL-, Amazon- und MyFlexbox-Standortfinder von Hand mit den Stationen im Suchraum abgleichen und je Station die Betreiberangabe ergänzen (dann ändert sich der Chip von „Hinweis“ auf „Betreiberangabe“).
2. Bei der Stadt (Liegenschaftsmanagement, Wirtschaftsförderung impuls) nach städtischen Flächen und Lkw-Vorrangrouten als Geodaten fragen. **Nicht erfolgt.**
3. Für die fünf Vorschläge Eigentümer, Zugang 24/7 und Strom klären, bevor sie als „verfügbar“ bezeichnet werden.
4. Den Amazon-Locker „filip“ vor Ort oder beim Betreiber prüfen.
