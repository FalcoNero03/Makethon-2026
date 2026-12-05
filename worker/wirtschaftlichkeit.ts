import type { PinCheckResult, WirtschaftlichkeitInfo, WirtschaftlichkeitKriterium } from "./types";

export const A8_REFERENZ_SZENARIEN: ReadonlyArray<{
  fall: string;
  kosten_jahr: string;
  mindestpreis: string;
  investition: string;
}> = [
  {
    fall: "Gering (1 Lastenrad, ~45 Pakete/Tag)",
    kosten_jahr: "56.169 €/Jahr",
    mindestpreis: "5,01 €/Paket",
    investition: "17.240 €",
  },
  {
    fall: "Mittel (2 Lastenräder, ~93 Pakete/Tag)",
    kosten_jahr: "98.424 €/Jahr",
    mindestpreis: "4,23 €/Paket",
    investition: "22.480 €",
  },
  {
    fall: "Hoch (3 Lastenräder, ~180 Pakete/Tag)",
    kosten_jahr: "141.644 €/Jahr",
    mindestpreis: "3,15 €/Paket",
    investition: "27.720 €",
  },
];

export const OFFENE_KOSTENPUNKTE: readonly string[] = [
  "Individuelle Miete / Pacht (Eigentümer offen)",
  "Konkreter Stromanschluss vor Ort",
  "Baugenehmigung & Detail-Baurecht",
  "Vertragliche KEP-Vergütung je Paket",
];

function fmtIntDe(val: number): string {
  return Math.round(val)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function fmtDecDe(val: number, digits = 1): string {
  return val.toFixed(digits).replace(".", ",");
}

function empfehleHubGroesse(
  flaecheM2: number | null,
  einwohner400m: number,
  microDepotGeeignet: boolean,
): WirtschaftlichkeitInfo["empfohlene_groesse"] {
  if (flaecheM2 === null) {
    return {
      code: "M",
      label: "Paketstation M (~12 m², Richtwert)",
      flaeche_bedarf_m2: 12,
      praxis_flaeche_m2: 50,
      anteil_flaeche_pct: null,
      micro_depot_moeglich: false,
      begruendung: "Freier Karten-Pin: nutzbare Fläche vor Ort katasterlich prüfen.",
    };
  }

  let code: "S" | "M" | "L";
  let label: string;
  let bedarf: number;
  let grund: string;

  if (flaecheM2 < 120.0) {
    code = "S";
    label = "Paketstation S (~6 m²)";
    bedarf = 6;
    grund = "Knappe Fläche (< 120 m²): kompakte Station S benötigt am wenigsten Stellfläche.";
  } else if (einwohner400m >= 1800 && flaecheM2 >= 200.0) {
    code = "L";
    label = "Paketstation L (~25 m²)";
    bedarf = 25;
    grund = "Sehr hohe Bewohnerdichte (≥ 1.800 Einw. im 400-m-Umkreis) und ausreichend Fläche.";
  } else if (einwohner400m >= 1000) {
    code = "M";
    label = "Paketstation M (~12 m²)";
    bedarf = 12;
    grund = "Solide Nachfrage (1.000–1.799 Einw. im 400-m-Umkreis) – Standardgröße M gut ausgelastet.";
  } else {
    code = "S";
    label = "Paketstation S (~6 m²)";
    bedarf = 6;
    grund = "Geringere Bewohnerdichte (< 1.000 Einw.): kompakte Größe S vermeidet Überdimensionierung.";
  }

  const anteil = flaecheM2 > 0 ? Math.round((bedarf / flaecheM2) * 1000) / 10 : null;
  if (microDepotGeeignet) {
    grund += " Räumlich wäre auch ein Micro-Depot (≥ 600 m², Hauptstraße ≤ 200 m) möglich.";
  }

  return {
    code,
    label,
    flaeche_bedarf_m2: bedarf,
    praxis_flaeche_m2: 50,
    anteil_flaeche_pct: anteil,
    micro_depot_moeglich: Boolean(microDepotGeeignet),
    begruendung: grund,
  };
}

export interface WirtschaftlichkeitInput {
  einwohner_400m: number;
  flaeche_m2: number | null;
  art: string;
  quelle_typ: string;
  quelle_amtlich: boolean;
  abstand_naechste_station_m: number | null;
  lkw_route_naehe_m: number | null;
  micro_depot_geeignet: boolean;
  fnp?: string;
  hinweise?: string;
  zugang_24_7?: string;
  osm_access?: string;
  ueberlappung_pct?: number | null;
}

export function berechneWirtschaftlichkeit(input: WirtschaftlichkeitInput): WirtschaftlichkeitInfo {
  const ew = Math.max(0, Math.round(input.einwohner_400m || 0));
  const groesse = empfehleHubGroesse(input.flaeche_m2, ew, input.micro_depot_geeignet);

  // BPEX 2025 (> 67 Pakete/HH/Jahr), ~2 Pers./HH, 250 Betriebstage (A8-Orientierung)
  const paketpotenzialTag = Math.round(((ew / 2.0) * 67.0) / 250.0);

  // 1. Nachfrage & Auslastung (max. 35 Pkt.)
  const p1 = Math.round(Math.min(1.0, ew / 2500.0) * 35.0);
  const k1Detail =
    `${fmtIntDe(ew)} Einw. im 400-m-Umkreis · ca. ${fmtIntDe(paketpotenzialTag)} ` +
    "B2C-Pakete/Tag Potenzial (Annahme BPEX/A8)";

  // 2. Infrastruktur & Bauaufwand (max. 30 Pkt.)
  const artL = (input.art || "").toLowerCase();
  const qtL = (input.quelle_typ || "").toLowerCase();
  const osmAccess = input.osm_access || "";
  let uPkt: number;
  let bauStufe: "gering" | "mittel" | "hoch";
  let bauLabel: string;

  if (qtL.includes("brache") || artL.includes("brache")) {
    uPkt = 4;
    bauStufe = "hoch";
    bauLabel = "Hoher Bauaufwand (unerschlossene Brache)";
  } else if (
    artL.includes("parkhaus") ||
    artL.includes("tiefgarage") ||
    osmAccess === "customers" ||
    artL.includes("kunden")
  ) {
    uPkt = 10;
    bauStufe = "mittel";
    bauLabel = "Mittlerer Aufwand (Parkhaus / Betreiber-Abstimmung)";
  } else if (qtL === "karten-pin") {
    uPkt = 10;
    bauStufe = "mittel";
    bauLabel = "Offen (freier Pin – Untergrund vor Ort prüfen)";
  } else if (qtL.includes("alkis") && artL.includes("parkplatz")) {
    uPkt = 20;
    bauStufe = "gering";
    bauLabel = "Geringer Bauaufwand (ebenerdiger, befestigter Parkplatz)";
  } else {
    uPkt = 15;
    bauStufe = "gering";
    bauLabel = "Geringer bis mittlerer Aufwand (befestigte Fläche)";
  }

  let lkwPkt: number;
  let lkwTxt: string;
  const dLkw = input.lkw_route_naehe_m;
  if (dLkw === null || dLkw === undefined) {
    lkwPkt = 5;
    lkwTxt = "Hauptstraßen-Abstand offen";
  } else if (dLkw <= 100.0) {
    lkwPkt = 10;
    lkwTxt = `${fmtIntDe(dLkw)} m zur Hauptstraße (sehr gut anfahrbar)`;
  } else if (dLkw <= 200.0) {
    lkwPkt = 7;
    lkwTxt = `${fmtIntDe(dLkw)} m zur Hauptstraße (gut anfahrbar)`;
  } else if (dLkw <= 350.0) {
    lkwPkt = 4;
    lkwTxt = `${fmtIntDe(dLkw)} m zur Hauptstraße (mittlere Zufahrt)`;
  } else {
    lkwPkt = 2;
    lkwTxt = `${fmtIntDe(dLkw)} m zur Hauptstraße (weitere Zufahrt)`;
  }

  const p2 = uPkt + lkwPkt;
  const k2Detail = `${bauLabel} · ${lkwTxt}`;

  // 3. Flächenpassung & Verfügbarkeit (max. 20 Pkt.)
  let p3: number;
  let flTxt: string;
  if (input.flaeche_m2 === null) {
    p3 = 8;
    flTxt = "Fläche am Pin noch nicht katastergeprüft";
  } else {
    if (input.flaeche_m2 >= 600.0) p3 = 16;
    else if (input.flaeche_m2 >= 200.0) p3 = 14;
    else if (input.flaeche_m2 >= 120.0) p3 = 11;
    else if (input.flaeche_m2 >= 50.0) p3 = 8;
    else p3 = 2;

    const anteilTxt =
      groesse.anteil_flaeche_pct !== null
        ? `ca. ${fmtDecDe(groesse.anteil_flaeche_pct)} % für Größe ${groesse.code}`
        : `Größe ${groesse.code}`;
    flTxt = `${fmtIntDe(input.flaeche_m2)} m² (${anteilTxt})`;
  }

  if (input.quelle_amtlich) p3 += 2;
  const zugang247 = (input.zugang_24_7 || "offen").toLowerCase();
  if (zugang247 === "ja") p3 += 2;
  const fnpComb = `${input.fnp || ""} ${input.hinweise || ""}`.toLowerCase();
  const fnpGruen = fnpComb.includes("grün");
  if (fnpGruen) p3 -= 4;
  p3 = Math.max(0, Math.min(20, p3));

  const k3Parts = [flTxt, "Eigentum/Pacht offen"];
  if (zugang247 === "ja") k3Parts.push("24/7-Hinweis (OSM)");
  if (fnpGruen) k3Parts.push("FNP-Grünflächenhinweis klären");
  const k3Detail = k3Parts.join(" · ");

  // 4. Netz-Effizienz (max. 15 Pkt.)
  let stPkt: number;
  let stTxt: string;
  const dSt = input.abstand_naechste_station_m;
  if (dSt === null || dSt === undefined) {
    stPkt = 5;
    stTxt = "Bestandsabstand offen";
  } else if (dSt < 200.0) {
    stPkt = 0;
    stTxt = `${fmtIntDe(dSt)} m zum Bestand (K.O.-Zone < 200 m)`;
  } else if (dSt >= 520.0) {
    stPkt = 9;
    stTxt = `${fmtIntDe(dSt)} m zum Bestand (kein Kannibalismus)`;
  } else if (dSt >= 420.0) {
    stPkt = 7;
    stTxt = `${fmtIntDe(dSt)} m zum Bestand (solider Abstand)`;
  } else if (dSt >= 320.0) {
    stPkt = 5;
    stTxt = `${fmtIntDe(dSt)} m zum Bestand (mäßige Überschneidung)`;
  } else {
    stPkt = 3;
    stTxt = `${fmtIntDe(dSt)} m zum Bestand (starke Überschneidung)`;
  }

  let ovPkt: number;
  let ovTxt: string;
  const ovPct = input.ueberlappung_pct;
  if (ovPct === null || ovPct === undefined) {
    ovPkt = 4;
    ovTxt = "Einzelstandort-Prüfung";
  } else if (ovPct <= 10.0) {
    ovPkt = 6;
    ovTxt = `${fmtDecDe(ovPct)} % Überlappung im Netz`;
  } else if (ovPct <= 25.0) {
    ovPkt = 4;
    ovTxt = `${fmtDecDe(ovPct)} % Überlappung im Netz`;
  } else if (ovPct <= 45.0) {
    ovPkt = 2;
    ovTxt = `${fmtDecDe(ovPct)} % Überlappung im Netz`;
  } else {
    ovPkt = 0;
    ovTxt = `${fmtDecDe(ovPct)} % hohe Überlappung im Netz`;
  }

  const p4 = stPkt + ovPkt;
  const k4Detail = `${stTxt} · ${ovTxt}`;

  const total = p1 + p2 + p3 + p4;
  let stufe: WirtschaftlichkeitInfo["stufe"];
  if (total >= 80) stufe = "sehr gut";
  else if (total >= 65) stufe = "gut";
  else if (total >= 45) stufe = "mittel";
  else stufe = "niedrig";

  const kriterien: WirtschaftlichkeitKriterium[] = [
    {
      id: "nachfrage",
      titel: "Nachfrage & Auslastung (400 m)",
      punkte: p1,
      max_punkte: 35,
      detail: k1Detail,
      status: "amtlich",
    },
    {
      id: "infrastruktur",
      titel: "Infrastruktur & Bauaufwand",
      punkte: p2,
      max_punkte: 30,
      detail: k2Detail,
      status: input.quelle_amtlich ? "amtlich" : "hinweis",
    },
    {
      id: "flaeche",
      titel: "Flächenpassung & Verfügbarkeit",
      punkte: p3,
      max_punkte: 20,
      detail: k3Detail,
      status: input.flaeche_m2 === null ? "offen" : input.quelle_amtlich ? "amtlich" : "hinweis",
    },
    {
      id: "netz",
      titel: "Netz-Effizienz (kein Kannibalismus)",
      punkte: p4,
      max_punkte: 15,
      detail: k4Detail,
      status: "hinweis",
    },
  ];

  return {
    score: total,
    max_score: 100,
    stufe,
    empfohlene_groesse: groesse,
    bauaufwand: {
      stufe: bauStufe,
      label: bauLabel,
    },
    paketpotenzial_tag: paketpotenzialTag,
    verfuegbarkeit_status: "offen (noch keine Eigentümer-Zusage)",
    kriterien,
    offene_kostenpunkte: [...OFFENE_KOSTENPUNKTE],
    a8_referenz: [...A8_REFERENZ_SZENARIEN],
  };
}

export function berechnePinWirtschaftlichkeit(pinInfo: PinCheckResult): WirtschaftlichkeitInfo {
  const st = pinInfo.naechste_bestandsstation;
  const dSt = st ? st.abstand_m : null;
  return berechneWirtschaftlichkeit({
    einwohner_400m: pinInfo.einwohner_im_radius,
    flaeche_m2: null,
    art: "Freier Karten-Pin (nicht katastergeprüft)",
    quelle_typ: "Karten-Pin",
    quelle_amtlich: false,
    abstand_naechste_station_m: dSt,
    lkw_route_naehe_m: null,
    micro_depot_geeignet: false,
    ueberlappung_pct: null,
  });
}
