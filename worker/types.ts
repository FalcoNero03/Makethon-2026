export interface WorkerEnv extends Omit<Env, "GEMINI_API_KEY"> {
  GEMINI_API_KEY?: string;
}

export interface BundleStation {
  name: string;
  betreiber: string;
  lat: number;
  lon: number;
  x: number;
  y: number;
}

export interface BundleVProps {
  id: string;
  kandidat_id: string;
  name: string;
  abstand_naechste_station_m: number | null;
}

export interface BundleWbSummary {
  text: string;
  status: "amtlich" | "hinweis" | "offen";
  quelle: string;
}

export interface BundleCandidate {
  id: string;
  vid: string | null;
  name: string;
  raw_name: string;
  status: string;
  schritt: string | null;
  grund: string | null;
  art: string;
  qt: string;
  geom_q: string;
  alkis_k: string;
  fl: number | null;
  ew: number | null;
  abstand_in: number | null;
  abstand_st: number;
  naechste_st: string;
  raw_st_d: string;
  raw_st_n: string;
  lkw: number | null;
  micro: boolean | null;
  bplan: string;
  fnp: string;
  hinw: string;
  zugang: string;
  eig_beleg: string;
  bk: string | null;
  wb_summary: BundleWbSummary | null;
  lat: number;
  lon: number;
  utm_x: number;
  utm_y: number;
  laea_x: number;
  laea_y: number;
  tier: number;
  amtlich: boolean;
  osm_access: string;
}

export interface DataBundle {
  version: string;
  regeln_text: string;
  baseline_5_ids: string[];
  netz_kennzahlen: Record<string, unknown>;
  confirmed_stations: BundleStation[];
  isek_utm: number[][][];
  isek_laea: number[][][];
  grid: number[];
  pop_pts: number[];
  pop_total_in: number;
  zensus_all: number[];
  v_props: Record<string, BundleVProps>;
  bestand_400: {
    flaeche_pct: number;
    einwohner_pct: number;
  };
  masks_400: Record<string, [number[], number[]]>;
  candidates: BundleCandidate[];
}

export type SourceStatus = "amtlich" | "hinweis" | "offen";

export interface BelegItem {
  feld: string;
  wert: string;
  status: SourceStatus;
  status_text: string;
  quelle_id: string;
}

export interface WirtschaftlichkeitKriterium {
  id: "nachfrage" | "infrastruktur" | "flaeche" | "netz";
  titel: string;
  punkte: number;
  max_punkte: number;
  detail: string;
  status: SourceStatus;
}

export interface WirtschaftlichkeitInfo {
  score: number;
  max_score: number;
  stufe: "sehr gut" | "gut" | "mittel" | "niedrig";
  empfohlene_groesse: {
    code: "S" | "M" | "L";
    label: string;
    flaeche_bedarf_m2: number;
    praxis_flaeche_m2: number;
    anteil_flaeche_pct: number | null;
    micro_depot_moeglich: boolean;
    begruendung: string;
  };
  bauaufwand: {
    stufe: "gering" | "mittel" | "hoch";
    label: string;
  };
  paketpotenzial_tag: number;
  verfuegbarkeit_status: string;
  kriterien: WirtschaftlichkeitKriterium[];
  offene_kostenpunkte: string[];
  a8_referenz: Array<{
    fall: string;
    kosten_jahr: string;
    mindestpreis: string;
    investition: string;
  }>;
}

export interface WirtschaftlichkeitNetzInfo {
  einwohner_pro_hub: number;
  paketpotenzial_tag_gesamt: number;
  durchschnitt_score: number;
}

export interface SteckbriefData {
  kandidat_id: string;
  vorschlag_id: string | null;
  name: string;
  profil: string;
  profil_label: string;
  harter_ausschluss: boolean;
  ausschlussgrund: string | null;
  ausschluss_schritt: string | null;
  offene_punkte: string[];
  belege: BelegItem[];
  wirtschaftlichkeit?: WirtschaftlichkeitInfo;
  regeln_text: string;
}

export interface DokumentBeleg {
  file_name?: string;
  source?: string;
  custom_metadata?: Record<string, unknown>;
  quelle_id: string;
  status: string;
  auszug?: string;
  zitate?: DokumentBeleg[];
}

export interface BewertungResult {
  kandidat_id: string;
  name: string;
  profil: string;
  urteil: "passt" | "passt_nicht" | null;
  score: number | null;
  konfidenz: {
    urteil: number;
    score: number;
  };
  widerspruch: boolean;
  zur_pruefung: boolean;
  harter_ausschluss: boolean;
  ausschlussgrund: string | null;
  offene_punkte: string[];
  belege: BelegItem[];
  dokumentbelege: DokumentBeleg[];
  score_verteilung: Record<string, number>;
  score_rubrik: string[];
  wirtschaftlichkeit: WirtschaftlichkeitInfo | null;
  modell: string;
  rubrik_version: string;
  fehler: string | null;
  pin_koordinaten?: {
    lat: number;
    lon: number;
    radius_m: number;
    direkter_treffer: PinDirectHit | null;
  };
}

export interface PinDirectHit {
  kandidat_id: string;
  name: string;
  status: string;
  ausschlussgrund: string | null;
  abstand_m: number;
}

export interface PinStationInfo {
  name: string;
  betreiber: string;
  abstand_m: number;
  ko_200m: boolean;
  ueberlappung_pct: number;
  status: "hinweis";
  status_text: "Hinweis (nicht amtlich)";
}

export interface PinNearbyCandidate {
  kandidat_id: string;
  name: string;
  abstand_m: number;
  flaeche_m2: number | null;
  art: string;
  quelle_amtlich: boolean;
}

export interface PinCheckResult {
  lat: number;
  lon: number;
  radius_m: number;
  in_isek: boolean;
  abstand_innenstadt_m: number;
  einwohner_im_radius: number;
  flaechenabdeckung_allein_pct: number;
  naechste_bestandsstation: PinStationInfo | null;
  naechste_kandidaten: PinNearbyCandidate[];
  direkter_treffer: PinDirectHit | null;
  wirtschaftlichkeit: WirtschaftlichkeitInfo;
}

export interface SearchStandortItem {
  kandidat_id: string;
  vorschlag_id: string | null;
  name: string;
  lat: number;
  lon: number;
  art: string;
  quelle_typ: string;
  quelle_amtlich: boolean;
  flaeche_m2: number | null;
  einwohner_400m: number;
  abstand_naechste_station_m: number;
  naechste_station: string;
  lkw_route_naehe_m: number | null;
  micro_depot_geeignet: boolean;
  fnp: string;
  bplan: string;
  hinweise: string;
  eigentum_status: string;
  zugang_24_7: string;
  flaechenverlust_pp: number;
  einwohnerverlust_pp: number;
  beitrag_pp: number;
  beitrag_pp_anzeige: number;
  nachbar_id: string | null;
  nachbar_name: string | null;
  nachbar_abstand_m: number | null;
  ueberlappung_pct: number;
  offene_punkte: string[];
  pinned: boolean;
  rang: number;
  gleichstand: boolean;
  wirtschaftlichkeit: WirtschaftlichkeitInfo;
}

export interface SearchParamsResolved {
  fokus: string;
  fokus_label: string;
  k_vorgabe: number | null;
  area_weight: number;
  population_weight: number;
  radius_m: number;
  min_abstand_m: number;
  min_flaeche_m2: number;
  min_einwohner: number;
  micro_depot_only: boolean;
  profil: string;
}

export interface SearchHubsResult {
  standorte: SearchStandortItem[];
  netz: {
    abdeckung_flaeche_pct: number;
    abdeckung_einwohner_pct: number;
    bestand_flaeche_pct: number;
    bestand_einwohner_pct: number;
    kandidaten_im_pool: number;
    kandidaten_gesamt_geeignet: number;
    k_gewaehlt: number;
    radius_m: number;
    min_abstand_m: number;
    fokus: string;
    fokus_label: string;
    gewichte: { area_weight: number; population_weight: number };
    profil: string;
    grid_punkte: number;
    pop_innenstadt_zensus: number;
    wirtschaftlichkeit_netz: WirtschaftlichkeitNetzInfo;
  };
  parameter: SearchParamsResolved;
  hinweis: string | null;
  modus?: string;
}

export interface RankingBaselineItem {
  kandidat_id: string;
  vorschlag_id: string | null;
  name: string;
  alter_rang: number;
  flaechenverlust_pp: number;
  einwohnerverlust_pp: number;
  beitrag_pp: number;
  beitrag_pp_anzeige: number;
  flaeche_m2: number | null;
  einwohner_400m: number;
  offene_punkte_kurz: string;
  rang: number;
  gleichstand: boolean;
}

export interface RankingBaselineResult {
  gewichte: { area_weight: number; population_weight: number };
  regelstand: {
    radius_m: number;
    standorte_fest: number;
    grid_punkte: number;
    pop_innenstadt_zensus: number;
    basis_gewichte: { area_weight: number; population_weight: number };
  };
  netz_kennzahlen: Record<string, unknown>;
  rangfolge: RankingBaselineItem[];
  modus?: string;
}

export interface ErlaeuterungResult {
  text: string;
  belege: DokumentBeleg[];
  mit_dokumentbelegen: boolean;
  api_mode: string | null;
  modell: string | null;
  hinweis: string | null;
}
