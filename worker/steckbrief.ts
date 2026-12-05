import { getBundleRegelnText, getBundleVProps, resolveKandidat } from "./liveSearch";
import type { BelegItem, DokumentBeleg, PinCheckResult, SourceStatus, SteckbriefData } from "./types";
import { berechneWirtschaftlichkeit } from "./wirtschaftlichkeit";

export const STATUS_LABELS: Record<SourceStatus, string> = {
  amtlich: "amtlich",
  hinweis: "Hinweis (nicht amtlich)",
  offen: "offen",
};

export const HUB_PROFILE_LABELS: Record<string, string> = {
  paketstation_m: "Anbieteroffene Paketstation M (12 m² Station, 50 m² Praxisfilter inkl. Haltefläche)",
  paketstation_s: "Anbieteroffene Paketstation S (6 m² Station, 50 m² Praxisfilter inkl. Haltefläche)",
  paketstation_l: "Anbieteroffene Paketstation L (25 m² Station, 50 m² Praxisfilter inkl. Haltefläche)",
  micro_depot: "Micro-Depot (mind. 600 m² Fläche, Hauptstraße <= 200 m, kein Parkhaus)",
};

export const FORBIDDEN_PATTERNS: RegExp[] = [
  /300\s*(?:bis|[-–])\s*500\s*m/i,
  /30\s*%\s*co\s*[2₂].*fraunhofer/i,
  /49\s+sendungen/i,
  /650\s*(?:bis|[-–])\s*850\s*m.*lückenlos/i,
  /nur\s+2\s+paketstationen/i,
];

function makeBeleg(feld: string, wert: string, status: SourceStatus, quelleId: string): BelegItem {
  return {
    feld,
    wert,
    status,
    status_text: STATUS_LABELS[status],
    quelle_id: quelleId,
  };
}

function geomSource(quelleTyp: string): [SourceStatus, string] {
  const qt = quelleTyp.toUpperCase();
  if (qt.startsWith("ALKIS")) {
    return ["amtlich", "Stadt Hamm WFS od_kataster (ALKIS, dl-de/by-2.0)"];
  }
  if (qt.startsWith("RVR")) {
    return ["amtlich", "RVR Flächennutzungskartierung 2025"];
  }
  return ["hinweis", "OpenStreetMap (ODbL, nicht amtlich)"];
}

function exclusionSource(schritt: string, grund: string, quelleTyp: string): [SourceStatus, string] {
  const text = `${schritt} ${grund}`.toLowerCase();
  if (
    text.includes("hinweis (nicht amtlich)") ||
    text.includes("packstation") ||
    text.includes("osm") ||
    schritt === "F7"
  ) {
    return ["hinweis", "OpenStreetMap Bestandsstationen (Stand 04.12.2026)"];
  }
  if (text.includes("a4-q07") || text.includes("trimet")) {
    return ["amtlich", "A4-Q07 (Genehmigungsbescheid TRIMET)"];
  }
  if (text.includes("01.163") || text.includes("wertstoffhof") || text.includes("b-plan")) {
    return ["amtlich", "A2a-Q07 (Stadt Hamm B-Plan 01.163)"];
  }
  if (text.includes("fnp")) {
    return ["amtlich", "Stadt Hamm WFS FNP (nicht parzellenscharf)"];
  }
  if (text.includes("isek") || schritt === "F1") {
    return ["hinweis", "ISEK-Gebietsnäherung (wissensbasis/innenstadt.geojson)"];
  }
  return geomSource(quelleTyp);
}

export function stripForbiddenLines(text: string): string {
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  for (const line of lines) {
    if (FORBIDDEN_PATTERNS.some((pat) => pat.test(line))) {
      continue;
    }
    kept.push(line);
  }
  return kept.join("\n").trim();
}

export function buildSteckbrief(kandidatId: string, profil = "paketstation_m"): SteckbriefData {
  const cand = resolveKandidat(kandidatId);
  const vid = cand.vid ?? "";
  const vProps = vid ? getBundleVProps(vid) : undefined;
  const profilKey = profil.trim().toLowerCase();
  const profilLabel = HUB_PROFILE_LABELS[profilKey] ?? profil;

  const [geomStatus, geomDefault] = geomSource(cand.qt);
  const geomQuelle = cand.geom_q || geomDefault;

  const filterStatus = cand.status.toLowerCase();
  const harterAusschluss = filterStatus === "ausgeschlossen";
  const ausschlussGrund = cand.grund;
  const ausschlussSchritt = cand.schritt;

  const belege: BelegItem[] = [];

  // 1. Identifikation
  belege.push(makeBeleg("kandidat_id", cand.id, geomStatus, geomQuelle));
  belege.push(
    makeBeleg(
      "vorschlag_id",
      vid || "nicht im 5er-Netzvorschlag",
      vid ? "amtlich" : "offen",
      "recherche/hub_vorschlaege/vorschlaege_zusatz.csv",
    ),
  );
  const nameStatus: SourceStatus = cand.raw_name
    ? geomStatus === "amtlich"
      ? "amtlich"
      : "hinweis"
    : geomStatus;
  belege.push(makeBeleg("standort_name", cand.name, nameStatus, geomQuelle));
  belege.push(makeBeleg("hub_profil", profilLabel, "amtlich", "KRITERIEN-JURY.md (Teamvorgabe)"));

  // 2. Flächentyp, Fläche, Geometrie-/Datenquelle
  belege.push(makeBeleg("flaechentyp_art", `${cand.art} (${cand.qt})`, geomStatus, geomQuelle));
  belege.push(
    makeBeleg(
      "flaeche_m2",
      cand.fl !== null ? `${Math.round(cand.fl)} m²` : "offen",
      cand.fl !== null ? geomStatus : "offen",
      geomQuelle,
    ),
  );
  const geomText = cand.alkis_k
    ? `${geomQuelle} (ALKIS-Klasse am Punkt: ${cand.alkis_k})`
    : geomQuelle;
  belege.push(makeBeleg("geometrie_quelle", geomText, geomStatus, geomQuelle));

  // 3. Lage, Filterstatus, Ausschluss
  belege.push(
    makeBeleg(
      "abstand_innenstadt_m",
      cand.abstand_in !== null
        ? `${Math.round(cand.abstand_in)} m zum rekonstruierten ISEK-Gebiet`
        : "offen",
      cand.abstand_in !== null ? "hinweis" : "offen",
      "wissensbasis/innenstadt.geojson (ISEK-Näherung)",
    ),
  );
  const statusWert = `${filterStatus}${ausschlussSchritt ? ` in Schritt ${ausschlussSchritt}` : ""}`;
  const [exStatus, exSrc] = harterAusschluss
    ? exclusionSource(ausschlussSchritt ?? "", ausschlussGrund ?? "", cand.qt)
    : (["amtlich", "recherche/hub_vorschlaege/kandidaten_filterstatus.csv"] as [SourceStatus, string]);
  belege.push(
    makeBeleg(
      "filterstatus",
      statusWert,
      harterAusschluss ? exStatus : "amtlich",
      "recherche/hub_vorschlaege/kandidaten_filterstatus.csv",
    ),
  );
  if (harterAusschluss && ausschlussGrund) {
    belege.push(makeBeleg("ausschlussgrund", ausschlussGrund, exStatus, exSrc));
  } else {
    belege.push(
      makeBeleg(
        "ausschlussgrund",
        "kein Ausschluss im Suchlauf F1–F7",
        "amtlich",
        "recherche/hub_vorschlaege/kandidaten_filterstatus.csv",
      ),
    );
  }

  // 4. Einwohner 400 m
  belege.push(
    makeBeleg(
      "einwohner_400m",
      cand.ew !== null
        ? `${cand.ew} Einwohner im 400-m-Radius`
        : "nicht berechnet (vor F8 ausgeschlossen)",
      cand.ew !== null ? "amtlich" : "offen",
      "Zensus 2022 (100-m-Raster, Cell-Key-verändert)",
    ),
  );

  // 5. Abstand nächste Bestandsstation
  let stationText: string;
  let stationStatus: SourceStatus;
  let stationSrc: string;
  if (vProps && vProps.abstand_naechste_station_m !== null) {
    const stName = cand.naechste_st || "OSM-Bestandsstation";
    if (stName.toLowerCase().includes("filip") || stName.toLowerCase().includes("unbelegt")) {
      stationText = `${vProps.abstand_naechste_station_m} m (${stName} — Eintrag aus Team-Dossier, nicht bestätigt)`;
    } else {
      stationText = `${vProps.abstand_naechste_station_m} m (${stName})`;
    }
    stationStatus = "hinweis";
    stationSrc = "OpenStreetMap Bestandsstationen (Stand 04.12.2026)";
  } else {
    const rawD = cand.raw_st_d;
    const rawN = cand.raw_st_n;
    if (rawN.toLowerCase().includes("filip") || rawN.toLowerCase().includes("unbelegt")) {
      stationText =
        "kein bestätigter Abstand ausgewiesen; Filterprotokoll vermerkt einen unbelegten Dossier-Eintrag vorsichtshalber als Filterkandidat (nicht bestätigt)";
      stationStatus = "hinweis";
      stationSrc = "kandidaten_filterstatus.csv / Dossier (unbelegt)";
    } else if (rawD || rawN) {
      stationText = rawD && rawN ? `${rawD} m (${rawN})` : rawN || `${rawD} m`;
      stationStatus = "hinweis";
      stationSrc = "OpenStreetMap Bestandsstationen (Stand 04.12.2026)";
    } else {
      stationText = "offen (vor Stationsabstandsprüfung ausgeschlossen oder nicht ermittelt)";
      stationStatus = "offen";
      stationSrc = "kandidaten_filterstatus.csv";
    }
  }
  belege.push(makeBeleg("naechste_bestandsstation", stationText, stationStatus, stationSrc));

  // 6. Lkw-Routen-Nähe & Micro-Depot-Hinweis
  belege.push(
    makeBeleg(
      "lkw_route_naehe_m",
      cand.lkw !== null
        ? `${Math.round(cand.lkw)} m zur nächsten OSM-Hauptstraße (kein amtlicher Lkw-Routennachweis)`
        : "offen",
      cand.lkw !== null ? "hinweis" : "offen",
      "OpenStreetMap Hauptstraßen (Näherung)",
    ),
  );
  let microText: string;
  let microStatus: SourceStatus;
  if (cand.micro === true) {
    microText = "ja als Vorhinweis (>= 600 m², Hauptstraße <= 200 m, kein Parkhaus; Genehmigung offen)";
    microStatus = "hinweis";
  } else if (cand.micro === false) {
    microText = "nein (Kriterien >= 600 m² oder Hauptstraße <= 200 m nicht erfüllt)";
    microStatus = "hinweis";
  } else {
    microText = "offen (nicht für Micro-Depot bewertet)";
    microStatus = "offen";
  }
  belege.push(makeBeleg("micro_depot_hinweis", microText, microStatus, "02_filter_und_netz.py / OSM-Näherung"));

  // 7. Planungsrecht
  belege.push(
    makeBeleg(
      "bplan_uebersicht",
      cand.bplan || "kein B-Plan-Eintrag in der Übersicht ausgewiesen",
      cand.bplan ? "amtlich" : "offen",
      "Stadt Hamm WFS od_bebauungsplan (Übersicht)",
    ),
  );
  const fnpParts = [cand.fnp, cand.hinw].filter(Boolean);
  const fnpText =
    fnpParts.length > 0
      ? `${fnpParts.join(" | ")} (FNP nicht parzellenscharf)`
      : "keine FNP-Angabe am Punkt ausgewiesen";
  belege.push(
    makeBeleg(
      "fnp_hinweis",
      fnpText,
      fnpParts.length > 0 ? "amtlich" : "offen",
      "Stadt Hamm WFS FNP (nicht parzellenscharf)",
    ),
  );
  belege.push(
    makeBeleg(
      "baurecht_detail",
      "offen (planungsrechtliche Zulässigkeit und Baugenehmigung durch Bauaufsicht zu prüfen)",
      "offen",
      "KRITERIEN-JURY.md (Bewusst nicht berücksichtigt)",
    ),
  );

  // 8. Eigentum, Verfügbarkeit, 24/7, Strom
  const eigWert = cand.eig_beleg
    ? `offen (${cand.eig_beleg})`
    : "offen (kein offener Datensatz zu Eigentümern)";
  belege.push(makeBeleg("eigentum", eigWert, "offen", "Liegenschaftsmanagement / Katasteramt (offen)"));
  belege.push(
    makeBeleg(
      "verfuegbarkeit",
      "offen (ungeprüft, keine Eigentümer- oder Betreiberanfrage gestellt)",
      "offen",
      "KRITERIEN-JURY.md / vorschlaege.geojson",
    ),
  );
  if (cand.zugang === "ja") {
    belege.push(
      makeBeleg(
        "zugang_24_7",
        "ja laut OSM-Hinweis (opening_hours=24/7), amtlich unbestätigt",
        "hinweis",
        "OpenStreetMap (Hinweis, nicht amtlich)",
      ),
    );
  } else {
    belege.push(makeBeleg("zugang_24_7", "offen (keine belastbare 24/7-Angabe)", "offen", "offen"));
  }
  belege.push(
    makeBeleg(
      "stromanschluss",
      "offen (keine öffentlichen Netzanschlussdaten)",
      "offen",
      "KRITERIEN-JURY.md (Bewusst nicht berücksichtigt)",
    ),
  );

  // 9. Bekannter S-Kandidat
  if (cand.bk && cand.wb_summary) {
    belege.push(
      makeBeleg(
        "bekannter_kandidat_wissensbasis",
        `${cand.bk}: ${cand.wb_summary.text}`,
        cand.wb_summary.status,
        cand.wb_summary.quelle,
      ),
    );
  } else {
    belege.push(
      makeBeleg(
        "bekannter_kandidat_wissensbasis",
        "kein zugeordneter S-Kandidat",
        "offen",
        "wissensbasis/wissensbasis.csv",
      ),
    );
  }

  const offenePunkte = [
    "Eigentum",
    "Verfügbarkeit",
    "Baurecht (Detailprüfung)",
    "Stromanschluss",
    cand.zugang === "ja" ? "24/7-Zugang (amtlich unbestätigt)" : "24/7-Zugang",
  ];
  if (fnpText.toLowerCase().includes("grün")) {
    offenePunkte.push("FNP-Grünflächenhinweis planungsrechtlich klären");
  }

  // 10. Wirtschaftlichkeits-Indikatoren (0-100, transparente Kriterien)
  let wStDist: number | null = null;
  if (vProps && vProps.abstand_naechste_station_m !== null) {
    wStDist = vProps.abstand_naechste_station_m;
  } else if (cand.raw_st_d && !cand.raw_st_n.toLowerCase().includes("filip")) {
    const parsed = Number(cand.raw_st_d);
    if (Number.isFinite(parsed)) wStDist = parsed;
  }
  const w = berechneWirtschaftlichkeit({
    einwohner_400m: cand.ew ?? 0,
    flaeche_m2: cand.fl,
    art: cand.art,
    quelle_typ: cand.qt,
    quelle_amtlich: geomStatus === "amtlich",
    abstand_naechste_station_m: wStDist,
    lkw_route_naehe_m: cand.lkw,
    micro_depot_geeignet: cand.micro === true,
    fnp: cand.fnp,
    hinweise: cand.hinw,
    zugang_24_7: cand.zugang || "offen",
    osm_access: cand.osm_access,
    ueberlappung_pct: null,
  });

  belege.push(
    makeBeleg(
      "empfohlene_hub_groesse",
      `${w.empfohlene_groesse.label} — ${w.empfohlene_groesse.begruendung}`,
      "hinweis",
      "wirtschaftlichkeit.py (Teamvorgabe S/M/L)",
    ),
  );
  belege.push(
    makeBeleg(
      "bauaufwand_infrastruktur",
      w.kriterien[1]!.detail,
      w.kriterien[1]!.status,
      "ALKIS / OSM Hauptstraßen",
    ),
  );
  belege.push(
    makeBeleg(
      "nachfrage_paketpotenzial_400m",
      w.kriterien[0]!.detail,
      "hinweis",
      "Zensus 2022 + BPEX/A8-Modellorientierung",
    ),
  );
  belege.push(
    makeBeleg(
      "wirtschaftlichkeit_indikator_100",
      `${w.score} / 100 Punkte (${w.stufe}) · offene Kostenpunkte: Eigentum/Pacht, Strom, Baurecht`,
      cand.fl === null ? "offen" : "hinweis",
      "wirtschaftlichkeit.py (A8-Indikator, Miete/Strom offen)",
    ),
  );

  return {
    kandidat_id: cand.id,
    vorschlag_id: cand.vid,
    name: cand.name,
    profil: profilKey,
    profil_label: profilLabel,
    harter_ausschluss: harterAusschluss,
    ausschlussgrund: ausschlussGrund,
    ausschluss_schritt: ausschlussSchritt,
    offene_punkte: offenePunkte,
    belege,
    wirtschaftlichkeit: w,
    regeln_text: getBundleRegelnText(),
  };
}

export function buildPinSteckbrief(pin: PinCheckResult, profil = "paketstation_m"): SteckbriefData {
  const profilKey = profil.trim().toLowerCase();
  const profilLabel = HUB_PROFILE_LABELS[profilKey] ?? profil;
  const st = pin.naechste_bestandsstation;
  const ko200m = Boolean(st && st.ko_200m);
  const ausschlussGrund =
    ko200m && st
      ? `Abstand unter 200 m zur Bestandsstation ${st.name} (${st.abstand_m} m) [Hinweis (nicht amtlich)]`
      : null;

  const naechste = pin.naechste_kandidaten;
  const topCand = naechste[0];
  const naechsteText = topCand
    ? `${topCand.kandidat_id} ${topCand.name} (${topCand.abstand_m} m, ${topCand.flaeche_m2 ?? "?"} m²)`
    : "keine geeignete Fläche im Umkreis";

  const belege: BelegItem[] = [
    makeBeleg(
      "koordinaten_pin",
      `${pin.lat.toFixed(6)}, ${pin.lon.toFixed(6)} (freier Karten-Pin)`,
      "hinweis",
      "Karten-Pin (Nutzerklick)",
    ),
    makeBeleg(
      "lage_isek_gebiet",
      pin.in_isek
        ? "innerhalb des rekonstruierten ISEK-Programmgebiets"
        : `${pin.abstand_innenstadt_m} m außerhalb des rekonstruierten ISEK-Gebiets`,
      "hinweis",
      "wissensbasis/innenstadt.geojson",
    ),
    makeBeleg(
      "einwohner_im_radius",
      `${pin.einwohner_im_radius} Einwohner im ${pin.radius_m}-m-Radius`,
      "amtlich",
      "Zensus 2022 (100-m-Raster, Cell-Key-verändert)",
    ),
    makeBeleg(
      "flaechenabdeckung_allein_pct",
      `${pin.flaechenabdeckung_allein_pct} % der ISEK-Fläche im ${pin.radius_m}-m-Radius`,
      "hinweis",
      "ISEK-20-m-Gitter (Berechnung)",
    ),
    makeBeleg(
      "naechste_bestandsstation",
      st ? `${st.abstand_m} m (${st.name}, Überlappung ${st.ueberlappung_pct} %)` : "keine Bestandsstation ermittelt",
      "hinweis",
      "OpenStreetMap Bestandsstationen (Stand 04.12.2026)",
    ),
    makeBeleg(
      "naechste_bekannte_flaeche",
      naechsteText,
      topCand?.quelle_amtlich ? "amtlich" : "hinweis",
      "recherche/hub_vorschlaege/kandidaten_filterstatus.csv",
    ),
    makeBeleg(
      "flaeche_katasterpruefung",
      "offen (konkrete Fläche am Pin noch nicht amtlich verifiziert)",
      "offen",
      "offen",
    ),
    makeBeleg("eigentum", "offen (kein offener Datensatz zu Eigentümern)", "offen", "offen"),
    makeBeleg("verfuegbarkeit", "offen (ungeprüft)", "offen", "offen"),
    makeBeleg(
      "baurecht_und_strom",
      "offen (Baurecht und Stromanschluss vor Ort zu klären)",
      "offen",
      "offen",
    ),
  ];

  return {
    kandidat_id: `PIN-${pin.lat.toFixed(4)}_${pin.lon.toFixed(4)}`,
    vorschlag_id: null,
    name: `Karten-Pin (${pin.lat.toFixed(5)}, ${pin.lon.toFixed(5)})`,
    profil: profilKey,
    profil_label: profilLabel,
    harter_ausschluss: ko200m,
    ausschlussgrund: ausschlussGrund,
    ausschluss_schritt: ko200m ? "F7" : null,
    offene_punkte: [
      "Konkrete Fläche amtlich bestätigen",
      "Eigentum",
      "Verfügbarkeit",
      "Baurecht (Detailprüfung)",
      "Stromanschluss",
    ],
    belege,
    regeln_text: getBundleRegelnText(),
  };
}

export function formatDecisionInput(sb: SteckbriefData, extraBelege?: DokumentBeleg[] | null): string {
  const merkmale = sb.belege.map((b) => ({
    feld: b.feld,
    wert: b.wert,
    status: b.status_text,
    quelle_id: b.quelle_id,
  }));

  const payload: Record<string, unknown> = {
    kandidat_id: sb.kandidat_id,
    name: sb.name,
    hub_profil: sb.profil_label,
    zweck: "Eignung zur weiteren Standortprüfung (keine Bau- oder Eigentumsfreigabe)",
    harter_ausschluss_im_filter: sb.harter_ausschluss,
    ausschlussgrund: sb.ausschlussgrund,
    merkmale,
    offene_punkte: sb.offene_punkte,
    angewendete_regeln: sb.regeln_text,
  };
  if (extraBelege && extraBelege.length > 0) {
    payload.zusaetzliche_dokumentbelege = extraBelege;
  }
  return JSON.stringify(payload, null, 2);
}
