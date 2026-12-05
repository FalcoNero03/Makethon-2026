import BUNDLE from "./data/bundle.json";
import { distPointPoly, ll2laea, ll2utm, overlapPct, pipRings } from "./geo";
import type {
  BundleCandidate,
  PinCheckResult,
  PinDirectHit,
  PinNearbyCandidate,
  PinStationInfo,
  RankingBaselineItem,
  RankingBaselineResult,
  SearchHubsResult,
  SearchParamsResolved,
  SearchStandortItem,
} from "./types";
import { berechnePinWirtschaftlichkeit, berechneWirtschaftlichkeit } from "./wirtschaftlichkeit";

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export const FOKUS_PRESETS: Record<
  string,
  {
    area_weight: number;
    population_weight: number;
    min_flaeche_m2: number;
    micro_depot_only: boolean;
    label: string;
  }
> = {
  ausgewogen: {
    area_weight: 60.0,
    population_weight: 40.0,
    min_flaeche_m2: 200.0,
    micro_depot_only: false,
    label: "Ausgewogen (Fläche & Menschen)",
  },
  menschen: {
    area_weight: 20.0,
    population_weight: 80.0,
    min_flaeche_m2: 200.0,
    micro_depot_only: false,
    label: "Viele Menschen erreichen",
  },
  flaeche: {
    area_weight: 85.0,
    population_weight: 15.0,
    min_flaeche_m2: 200.0,
    micro_depot_only: false,
    label: "Maximale Flächenabdeckung",
  },
  micro_depot: {
    area_weight: 50.0,
    population_weight: 50.0,
    min_flaeche_m2: 600.0,
    micro_depot_only: true,
    label: "Große Micro-Depots (≥ 600 m²)",
  },
  wirtschaftlich: {
    area_weight: 30.0,
    population_weight: 70.0,
    min_flaeche_m2: 200.0,
    micro_depot_only: false,
    label: "Wirtschaftlich (Auslastung & geringer Bauaufwand)",
  },
};

const POP16 = new Uint8Array(65536);
for (let i = 1; i < 65536; i++) {
  POP16[i] = POP16[i >> 1]! + (i & 1);
}

const N_GRID = Math.floor(BUNDLE.grid.length / 2);
const N_POP = Math.floor(BUNDLE.pop_pts.length / 3);
const AREA_WORDS = Math.ceil(N_GRID / 32);
const POP_WORDS = Math.ceil(N_POP / 32);
const POP_BYTES = POP_WORDS * 4;

const GRID_X = new Float64Array(N_GRID);
const GRID_Y = new Float64Array(N_GRID);
for (let i = 0; i < N_GRID; i++) {
  GRID_X[i] = BUNDLE.grid[i * 2]!;
  GRID_Y[i] = BUNDLE.grid[i * 2 + 1]!;
}

const POP_X = new Float64Array(N_POP);
const POP_Y = new Float64Array(N_POP);
const POP_WEIGHTS = new Float64Array(POP_WORDS * 32);
for (let i = 0; i < N_POP; i++) {
  POP_X[i] = BUNDLE.pop_pts[i * 3]!;
  POP_Y[i] = BUNDLE.pop_pts[i * 3 + 1]!;
  POP_WEIGHTS[i] = BUNDLE.pop_pts[i * 3 + 2]!;
}

// 8-Bit-Chunk-Lookup-Tabelle für schnelle Populationssummen (~0.2 ms Init)
const POP8 = new Float64Array(POP_BYTES * 256);
for (let b = 0; b < POP_BYTES; b++) {
  const wBase = b * 8;
  const tblOff = b * 256;
  for (let bit = 0; bit < 8; bit++) {
    const wt = POP_WEIGHTS[wBase + bit]!;
    if (wt === 0) continue;
    const step = 1 << bit;
    for (let m = step; m < 256; m += step << 1) {
      for (let k = m; k < m + step; k++) {
        POP8[tblOff + k]! += wt;
      }
    }
  }
}

const BY_ID = new Map<string, BundleCandidate>();
const POOL_234: BundleCandidate[] = [];
for (const cand of BUNDLE.candidates) {
  BY_ID.set(cand.id, cand);
  if (cand.vid) BY_ID.set(cand.vid, cand);
  if (cand.status === "verbleibt") POOL_234.push(cand);
}

interface SparseMaskSet {
  area: Uint32Array;
  pop: Uint32Array;
  aIdx: Uint16Array;
  aVal: Uint32Array;
  pIdx: Uint16Array;
  pVal: Uint32Array;
}

interface RadiusMasksCache {
  rKey: number;
  candMasks: Map<string, SparseMaskSet>;
  bestandFlaechePct: number;
  bestandEinwohnerPct: number;
}

const RADIUS_CACHE = new Map<number, RadiusMasksCache>();

export function getPoolStats(): { pool234Count: number; allCount: number; baseline5Count: number } {
  return {
    pool234Count: POOL_234.length,
    allCount: BUNDLE.candidates.length,
    baseline5Count: BUNDLE.baseline_5_ids.length,
  };
}

export function getBundleRegelnText(): string {
  return BUNDLE.regeln_text;
}

export function getBundleVProps(vid: string) {
  return BUNDLE.v_props[vid];
}

export function resolveKandidat(kandidatId: string): BundleCandidate {
  const key = kandidatId.trim().toUpperCase();
  const hit = BY_ID.get(key);
  if (!hit) {
    throw new Error(`Unbekannte Kandidaten-ID: ${JSON.stringify(kandidatId)}`);
  }
  return hit;
}

function countAreaBits(mask: Uint32Array): number {
  let sum = 0;
  for (let i = 0; i < AREA_WORDS; i++) {
    const w = mask[i]!;
    if (w !== 0) {
      sum += POP16[w & 0xffff]! + POP16[w >>> 16]!;
    }
  }
  return sum;
}

function sumPopMask(mask: Uint32Array): number {
  let sum = 0;
  for (let wIdx = 0; wIdx < POP_WORDS; wIdx++) {
    const w = mask[wIdx]!;
    if (w !== 0) {
      const bOff = wIdx << 2;
      sum +=
        POP8[(bOff << 8) | (w & 0xff)]! +
        POP8[((bOff + 1) << 8) | ((w >>> 8) & 0xff)]! +
        POP8[((bOff + 2) << 8) | ((w >>> 16) & 0xff)]! +
        POP8[((bOff + 3) << 8) | (w >>> 24)]!;
    }
  }
  return sum;
}

function toSparseArrays(mask: Uint32Array): { idx: Uint16Array; val: Uint32Array } {
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] !== 0) count++;
  }
  const idx = new Uint16Array(count);
  const val = new Uint32Array(count);
  let pos = 0;
  for (let i = 0; i < mask.length; i++) {
    const w = mask[i]!;
    if (w !== 0) {
      idx[pos] = i;
      val[pos] = w;
      pos++;
    }
  }
  return { idx, val };
}

function hydrateSparsePairs(pairs: number[], wordLen: number): {
  dense: Uint32Array;
  idx: Uint16Array;
  val: Uint32Array;
} {
  const dense = new Uint32Array(wordLen);
  const count = Math.floor(pairs.length / 2);
  const idx = new Uint16Array(count);
  const val = new Uint32Array(count);
  for (let p = 0; p < count; p++) {
    const wIdx = pairs[p * 2]!;
    const wVal = pairs[p * 2 + 1]! >>> 0;
    dense[wIdx] = wVal;
    idx[p] = wIdx;
    val[p] = wVal;
  }
  return { dense, idx, val };
}

function computeMasks(utmX: number, utmY: number, laeaX: number, laeaY: number, radiusM: number): SparseMaskSet {
  const r2 = radiusM * radiusM;
  const minGx = utmX - radiusM;
  const maxGx = utmX + radiusM;
  const minGy = utmY - radiusM;
  const maxGy = utmY + radiusM;

  const area = new Uint32Array(AREA_WORDS);
  for (let i = 0; i < N_GRID; i++) {
    const gx = GRID_X[i]!;
    if (gx >= minGx && gx <= maxGx) {
      const gy = GRID_Y[i]!;
      if (gy >= minGy && gy <= maxGy) {
        const dx = gx - utmX;
        const dy = gy - utmY;
        if (dx * dx + dy * dy <= r2) {
          area[i >>> 5]! |= 1 << (i & 31);
        }
      }
    }
  }

  const minPx = laeaX - radiusM;
  const maxPx = laeaX + radiusM;
  const minPy = laeaY - radiusM;
  const maxPy = laeaY + radiusM;

  const pop = new Uint32Array(POP_WORDS);
  for (let i = 0; i < N_POP; i++) {
    const px = POP_X[i]!;
    if (px >= minPx && px <= maxPx) {
      const py = POP_Y[i]!;
      if (py >= minPy && py <= maxPy) {
        const dx = px - laeaX;
        const dy = py - laeaY;
        if (dx * dx + dy * dy <= r2) {
          pop[i >>> 5]! |= 1 << (i & 31);
        }
      }
    }
  }

  const sa = toSparseArrays(area);
  const sp = toSparseArrays(pop);
  return { area, pop, aIdx: sa.idx, aVal: sa.val, pIdx: sp.idx, pVal: sp.val };
}

function getCandMask(rCache: RadiusMasksCache, cand: BundleCandidate): SparseMaskSet {
  const cached = rCache.candMasks.get(cand.id);
  if (cached) return cached;

  let maskSet: SparseMaskSet;
  if (rCache.rKey === 400.0 && BUNDLE.masks_400) {
    const pair = BUNDLE.masks_400[cand.id];
    if (pair) {
      const ha = hydrateSparsePairs(pair[0], AREA_WORDS);
      const hp = hydrateSparsePairs(pair[1], POP_WORDS);
      maskSet = {
        area: ha.dense,
        pop: hp.dense,
        aIdx: ha.idx,
        aVal: ha.val,
        pIdx: hp.idx,
        pVal: hp.val,
      };
      rCache.candMasks.set(cand.id, maskSet);
      return maskSet;
    }
  }
  maskSet = computeMasks(cand.utm_x, cand.utm_y, cand.laea_x, cand.laea_y, rCache.rKey);
  rCache.candMasks.set(cand.id, maskSet);
  return maskSet;
}

function getRadiusCache(radiusM: number): RadiusMasksCache {
  const rKey = Math.round(radiusM * 10) / 10;
  const existing = RADIUS_CACHE.get(rKey);
  if (existing) return existing;

  const candMasks = new Map<string, SparseMaskSet>();

  if (rKey === 400.0 && BUNDLE.masks_400) {
    const created: RadiusMasksCache = {
      rKey,
      candMasks,
      bestandFlaechePct: BUNDLE.bestand_400.flaeche_pct,
      bestandEinwohnerPct: BUNDLE.bestand_400.einwohner_pct,
    };
    RADIUS_CACHE.set(rKey, created);
    return created;
  }

  const stArea = new Uint32Array(AREA_WORDS);
  const stPop = new Uint32Array(POP_WORDS);
  for (const st of BUNDLE.confirmed_stations) {
    const [lx, ly] = ll2laea(st.lat, st.lon);
    const m = computeMasks(st.x, st.y, lx, ly, rKey);
    for (let i = 0; i < AREA_WORDS; i++) stArea[i]! |= m.area[i]!;
    for (let i = 0; i < POP_WORDS; i++) stPop[i]! |= m.pop[i]!;
  }

  const bestandFlaechePct = N_GRID > 0 ? Math.round((countAreaBits(stArea) / N_GRID) * 1000) / 10 : 0.0;
  const bestandEinwohnerPct =
    BUNDLE.pop_total_in > 0 ? Math.round((sumPopMask(stPop) / BUNDLE.pop_total_in) * 1000) / 10 : 0.0;

  const created: RadiusMasksCache = { rKey, candMasks, bestandFlaechePct, bestandEinwohnerPct };
  RADIUS_CACHE.set(rKey, created);
  return created;
}

export function validateWeights(areaWeight: unknown, populationWeight: unknown): [number, number] {
  if (typeof areaWeight === "boolean" || typeof populationWeight === "boolean") {
    throw new ValidationError(
      "Bitte gib gültige Zahlenwerte für Flächengewicht und Einwohnergewicht (0 bis 100, Summe 100) an.",
    );
  }
  const aw = Number(areaWeight);
  const pw = Number(populationWeight);
  if (
    areaWeight === null ||
    areaWeight === undefined ||
    areaWeight === "" ||
    populationWeight === null ||
    populationWeight === undefined ||
    populationWeight === "" ||
    !Number.isFinite(aw) ||
    !Number.isFinite(pw)
  ) {
    throw new ValidationError(
      "Gewichte konnten nicht als Zahlen interpretiert werden. Bitte Werte zwischen 0 und 100 angeben.",
    );
  }
  if (aw < 0 || aw > 100 || pw < 0 || pw > 100) {
    throw new ValidationError(
      `Beide Gewichte müssen zwischen 0 und 100 liegen (erhalten: Fläche ${aw} %, Einwohner ${pw} %).`,
    );
  }
  if (Math.abs(aw + pw - 100.0) > 1e-6) {
    throw new ValidationError(
      `Die Summe aus Flächengewicht (${aw} %) und Einwohnergewicht (${pw} %) muss genau 100 % ergeben.`,
    );
  }
  return [aw, pw];
}

function buildOffenePunkte(cand: BundleCandidate): string[] {
  const pts = ["Eigentum", "Verfügbarkeit", "Baurecht (Detailprüfung)", "Stromanschluss"];
  if (cand.zugang === "ja") {
    pts.push("24/7-Zugang (amtlich unbestätigt)");
  } else {
    pts.push("24/7-Zugang");
  }
  const fnpH = `${cand.fnp} ${cand.hinw}`.toLowerCase();
  if (fnpH.includes("grün")) {
    pts.push("FNP-Grünflächenhinweis klären");
  }
  if (!cand.amtlich) {
    pts.push("Fläche amtlich bestätigen");
  }
  return pts;
}

function safeStationDistance(utmX: number, utmY: number): { dist: number; name: string } {
  let bestD = 1e12;
  let bestName = "OSM-Bestandsstation (Hinweis)";
  for (const st of BUNDLE.confirmed_stations) {
    const d = Math.hypot(utmX - st.x, utmY - st.y);
    if (d < bestD) {
      bestD = d;
      bestName = st.name;
    }
  }
  return { dist: Math.round(bestD * 10) / 10, name: bestName };
}

interface SearchNode {
  kandidat_id: string;
  vorschlag_id: string | null;
  name: string;
  lat: number;
  lon: number;
  utm_x: number;
  utm_y: number;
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
  osm_access: string;
  tier: number;
  pinned: boolean;
  offene_punkte: string[];
  mArea: Uint32Array;
  mPop: Uint32Array;
  aIdx: Uint16Array;
  aVal: Uint32Array;
  pIdx: Uint16Array;
  pVal: Uint32Array;
}

function candidateToNode(cand: BundleCandidate, masks: SparseMaskSet, pinned: boolean): SearchNode {
  return {
    kandidat_id: cand.id,
    vorschlag_id: cand.vid,
    name: cand.name,
    lat: cand.lat,
    lon: cand.lon,
    utm_x: cand.utm_x,
    utm_y: cand.utm_y,
    art: cand.art,
    quelle_typ: cand.qt,
    quelle_amtlich: cand.amtlich,
    flaeche_m2: cand.fl,
    einwohner_400m: cand.ew ?? 0,
    abstand_naechste_station_m: cand.abstand_st,
    naechste_station: cand.naechste_st,
    lkw_route_naehe_m: cand.lkw,
    micro_depot_geeignet: Boolean(cand.micro),
    fnp: cand.fnp,
    bplan: cand.bplan,
    hinweise: cand.hinw,
    eigentum_status: cand.status === "verbleibt" ? "offen" : cand.status,
    zugang_24_7: cand.zugang || "offen",
    osm_access: cand.osm_access || "",
    tier: cand.tier,
    pinned,
    offene_punkte: buildOffenePunkte(cand),
    mArea: masks.area,
    mPop: masks.pop,
    aIdx: masks.aIdx,
    aVal: masks.aVal,
    pIdx: masks.pIdx,
    pVal: masks.pVal,
  };
}

function makePinnedPointNode(pin: { lat: number; lon: number; name?: string | null }, radiusM: number): SearchNode {
  if (
    typeof pin.lat !== "number" ||
    typeof pin.lon !== "number" ||
    !Number.isFinite(pin.lat) ||
    !Number.isFinite(pin.lon) ||
    pin.lat < -90 ||
    pin.lat > 90 ||
    pin.lon < -180 ||
    pin.lon > 180
  ) {
    throw new ValidationError("pinned_point benötigt gültige Zahlenwerte 'lat' und 'lon'.");
  }
  const [utmX, utmY] = ll2utm(pin.lat, pin.lon);
  const [laeaX, laeaY] = ll2laea(pin.lat, pin.lon);
  const r2 = radiusM * radiusM;

  let ewRad = 0;
  const zAll = BUNDLE.zensus_all;
  for (let i = 0; i < zAll.length; i += 3) {
    const dx = zAll[i]! - laeaX;
    if (dx >= -radiusM && dx <= radiusM) {
      const dy = zAll[i + 1]! - laeaY;
      if (dy >= -radiusM && dy <= radiusM && dx * dx + dy * dy <= r2) {
        ewRad += zAll[i + 2]!;
      }
    }
  }
  const st = safeStationDistance(utmX, utmY);
  const masks = computeMasks(utmX, utmY, laeaX, laeaY, radiusM);
  const pinName = (pin.name ?? "").trim() || "Gesetzter Karten-Pin";

  return {
    kandidat_id: "PIN-1",
    vorschlag_id: null,
    name: pinName,
    lat: pin.lat,
    lon: pin.lon,
    utm_x: utmX,
    utm_y: utmY,
    art: "Freier Karten-Pin (nicht katastergeprüft)",
    quelle_typ: "Karten-Pin",
    quelle_amtlich: false,
    flaeche_m2: null,
    einwohner_400m: Math.round(ewRad),
    abstand_naechste_station_m: st.dist,
    naechste_station: st.name,
    lkw_route_naehe_m: null,
    micro_depot_geeignet: false,
    fnp: "",
    bplan: "",
    hinweise: "Frei auf der Karte gesetzter Pin; konkrete Fläche und Nutzung vor Ort prüfen.",
    eigentum_status: "offen",
    zugang_24_7: "offen",
    osm_access: "",
    tier: 1,
    pinned: true,
    offene_punkte: [
      "Fläche amtlich bestätigen",
      "Eigentum",
      "Verfügbarkeit",
      "Baurecht (Detailprüfung)",
      "Stromanschluss",
    ],
    mArea: masks.area,
    mPop: masks.pop,
    aIdx: masks.aIdx,
    aVal: masks.aVal,
    pIdx: masks.pIdx,
    pVal: masks.pVal,
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sparseDeltaGain(
  node: SearchNode,
  baseA: Uint32Array,
  baseP: Uint32Array,
  awF: number,
  pwF: number,
): number {
  let deltaA = 0;
  const aIdx = node.aIdx;
  const aVal = node.aVal;
  for (let t = 0; t < aIdx.length; t++) {
    const newBits = aVal[t]! & ~baseA[aIdx[t]!]!;
    if (newBits !== 0) {
      deltaA += POP16[newBits & 0xffff]! + POP16[newBits >>> 16]!;
    }
  }

  let deltaP = 0;
  const pIdx = node.pIdx;
  const pVal = node.pVal;
  for (let t = 0; t < pIdx.length; t++) {
    const wIdx = pIdx[t]!;
    const newBits = pVal[t]! & ~baseP[wIdx]!;
    if (newBits !== 0) {
      const bOff = wIdx << 2;
      deltaP +=
        POP8[(bOff << 8) | (newBits & 0xff)]! +
        POP8[((bOff + 1) << 8) | ((newBits >>> 8) & 0xff)]! +
        POP8[((bOff + 2) << 8) | ((newBits >>> 16) & 0xff)]! +
        POP8[((bOff + 3) << 8) | (newBits >>> 24)]!;
    }
  }

  return awF * deltaA + pwF * deltaP;
}

interface PairwiseCache {
  allNodes: SearchNode[];
  distMat: Float64Array;
  ovMat: Float64Array;
  nAll: number;
}

function buildPairwiseCache(
  pinnedNodes: SearchNode[],
  candidates: SearchNode[],
  radiusM: number,
  overlapWeight = 0.08,
): PairwiseCache {
  const allNodes = [...pinnedNodes, ...candidates];
  const nAll = allNodes.length;
  const distMat = new Float64Array(nAll * nAll);
  const ovMat = new Float64Array(nAll * nAll);
  for (let i = 0; i < nAll; i++) {
    const ni = allNodes[i]!;
    for (let j = i + 1; j < nAll; j++) {
      const nj = allNodes[j]!;
      const d = Math.hypot(ni.utm_x - nj.utm_x, ni.utm_y - nj.utm_y);
      distMat[i * nAll + j] = d;
      distMat[j * nAll + i] = d;
      const ov = (overlapWeight * overlapPct(d, radiusM)) / 100.0;
      ovMat[i * nAll + j] = ov;
      ovMat[j * nAll + i] = ov;
    }
  }
  return { allNodes, distMat, ovMat, nAll };
}

function optimizeSelection(
  targetK: number,
  pinnedNodes: SearchNode[],
  candidates: SearchNode[],
  aw: number,
  pw: number,
  minAbstandM: number,
  pairwise: PairwiseCache,
  tierWeight = 0.02,
): { selected: SearchNode[]; ca: number; cp: number; obj: number } {
  const nonPinnedSlots = Math.max(0, targetK - pinnedNodes.length);
  if (nonPinnedSlots === 0 || candidates.length === 0) {
    const ma = new Uint32Array(AREA_WORDS);
    const mp = new Uint32Array(POP_WORDS);
    for (const s of pinnedNodes) {
      for (let w = 0; w < AREA_WORDS; w++) ma[w]! |= s.mArea[w]!;
      for (let w = 0; w < POP_WORDS; w++) mp[w]! |= s.mPop[w]!;
    }
    const ca = N_GRID > 0 ? countAreaBits(ma) / N_GRID : 0.0;
    const cp = BUNDLE.pop_total_in > 0 ? sumPopMask(mp) / BUNDLE.pop_total_in : 0.0;
    return { selected: [...pinnedNodes], ca, cp, obj: (aw / 100) * ca + (pw / 100) * cp };
  }

  const { allNodes, distMat, ovMat, nAll } = pairwise;
  const awF = N_GRID > 0 ? aw / 100.0 / N_GRID : 0.0;
  const pwF = BUNDLE.pop_total_in > 0 ? pw / 100.0 / BUNDLE.pop_total_in : 0.0;
  const pinCount = pinnedNodes.length;

  const evalSet = (selIdx: number[]): { obj: number; ca: number; cp: number } => {
    const ma = new Uint32Array(AREA_WORDS);
    const mp = new Uint32Array(POP_WORDS);
    let pen = 0.0;
    for (let m = 0; m < selIdx.length; m++) {
      const i = selIdx[m]!;
      const node = allNodes[i]!;
      for (let w = 0; w < AREA_WORDS; w++) ma[w]! |= node.mArea[w]!;
      for (let w = 0; w < POP_WORDS; w++) mp[w]! |= node.mPop[w]!;
      pen += tierWeight * node.tier;
      const rowOff = i * nAll;
      for (let n = m + 1; n < selIdx.length; n++) {
        pen += ovMat[rowOff + selIdx[n]!]!;
      }
    }
    const caHits = countAreaBits(ma);
    const cpHits = sumPopMask(mp);
    return {
      obj: awF * caHits + pwF * cpHits - pen,
      ca: N_GRID > 0 ? caHits / N_GRID : 0.0,
      cp: BUNDLE.pop_total_in > 0 ? cpHits / BUNDLE.pop_total_in : 0.0,
    };
  };

  const rng = mulberry32(42);
  let bestSelIdx: number[] | null = null;
  let bestScore = -1e9;
  let bestCa = 0.0;
  let bestCp = 0.0;

  const curA = new Uint32Array(AREA_WORDS);
  const curP = new Uint32Array(POP_WORDS);
  const baseA = new Uint32Array(AREA_WORDS);
  const baseP = new Uint32Array(POP_WORDS);

  for (let r = 0; r < 2; r++) {
    const selIdx: number[] = [];
    const inSel = new Uint8Array(nAll);
    for (let p = 0; p < pinCount; p++) {
      selIdx.push(p);
      inSel[p] = 1;
    }

    const order: number[] = [];
    for (let c = pinCount; c < nAll; c++) order.push(c);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = order[i]!;
      order[i] = order[j]!;
      order[j] = tmp;
    }

    curA.fill(0);
    curP.fill(0);
    let curBaseScore = 0.0;
    for (let m = 0; m < selIdx.length; m++) {
      const si = selIdx[m]!;
      const node = allNodes[si]!;
      for (let w = 0; w < AREA_WORDS; w++) curA[w]! |= node.mArea[w]!;
      for (let w = 0; w < POP_WORDS; w++) curP[w]! |= node.mPop[w]!;
      curBaseScore -= tierWeight * node.tier;
      const rowOff = si * nAll;
      for (let n = m + 1; n < selIdx.length; n++) curBaseScore -= ovMat[rowOff + selIdx[n]!]!;
    }
    curBaseScore += awF * countAreaBits(curA) + pwF * sumPopMask(curP);

    while (selIdx.length < targetK) {
      let bestNext = -1;
      let bestGain = -1e9;
      for (const ci of order) {
        if (inSel[ci]) continue;
        const rowOff = ci * nAll;
        let ok = true;
        for (const si of selIdx) {
          if (distMat[rowOff + si]! < minAbstandM) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;

        const cNode = allNodes[ci]!;
        let pen = tierWeight * cNode.tier;
        for (const si of selIdx) pen += ovMat[rowOff + si]!;
        const val = curBaseScore + sparseDeltaGain(cNode, curA, curP, awF, pwF) - pen;
        if (val > bestGain) {
          bestGain = val;
          bestNext = ci;
        }
      }
      if (bestNext < 0) break;
      selIdx.push(bestNext);
      inSel[bestNext] = 1;
      const bNode = allNodes[bestNext]!;
      for (let w = 0; w < AREA_WORDS; w++) curA[w]! |= bNode.mArea[w]!;
      for (let w = 0; w < POP_WORDS; w++) curP[w]! |= bNode.mPop[w]!;
      curBaseScore = bestGain;
    }

    if (selIdx.length > pinCount) {
      let curObj = curBaseScore;
      let improved = true;
      let passes = 0;
      while (improved && passes < 2) {
        improved = false;
        passes++;
        for (let pos = pinCount; pos < selIdx.length; pos++) {
          const others: number[] = [];
          for (let j = 0; j < selIdx.length; j++) {
            if (j !== pos) others.push(selIdx[j]!);
          }
          baseA.fill(0);
          baseP.fill(0);
          let basePen = 0.0;
          for (let m = 0; m < others.length; m++) {
            const oi = others[m]!;
            const oNode = allNodes[oi]!;
            for (let w = 0; w < AREA_WORDS; w++) baseA[w]! |= oNode.mArea[w]!;
            for (let w = 0; w < POP_WORDS; w++) baseP[w]! |= oNode.mPop[w]!;
            basePen += tierWeight * oNode.tier;
            const oOff = oi * nAll;
            for (let n = m + 1; n < others.length; n++) basePen += ovMat[oOff + others[n]!]!;
          }
          const baseCov = awF * countAreaBits(baseA) + pwF * sumPopMask(baseP) - basePen;

          let bestSwap = -1;
          let bestSwapObj = curObj + 1e-7;
          for (let ci = pinCount; ci < nAll; ci++) {
            if (inSel[ci]) continue;
            const rowOff = ci * nAll;
            let ok = true;
            for (const oi of others) {
              if (distMat[rowOff + oi]! < minAbstandM) {
                ok = false;
                break;
              }
            }
            if (!ok) continue;
            const cNode = allNodes[ci]!;
            let tPen = tierWeight * cNode.tier;
            for (const oi of others) tPen += ovMat[rowOff + oi]!;
            const tObj = baseCov + sparseDeltaGain(cNode, baseA, baseP, awF, pwF) - tPen;
            if (tObj > bestSwapObj) {
              bestSwapObj = tObj;
              bestSwap = ci;
            }
          }

          if (bestSwap >= 0) {
            inSel[selIdx[pos]!] = 0;
            selIdx[pos] = bestSwap;
            inSel[bestSwap] = 1;
            curObj = bestSwapObj;
            improved = true;
          }
        }
      }
    }

    const fin = evalSet(selIdx);
    if (fin.obj > bestScore) {
      bestScore = fin.obj;
      bestSelIdx = selIdx;
      bestCa = fin.ca;
      bestCp = fin.cp;
    }
  }

  const chosen = bestSelIdx ?? Array.from({ length: pinCount }, (_, i) => i);
  return {
    selected: chosen.map((idx) => allNodes[idx]!),
    ca: bestCa,
    cp: bestCp,
    obj: bestScore,
  };
}

export interface SearchHubsOptions {
  k?: number | null;
  fokus?: string;
  area_weight?: number | null;
  population_weight?: number | null;
  radius_m?: number;
  min_abstand_m?: number;
  min_flaeche_m2?: number | null;
  min_einwohner?: number;
  micro_depot_only?: boolean;
  pinned_kandidat_ids?: string[] | null;
  pinned_point?: { lat: number; lon: number; name?: string | null } | null;
}

export function searchHubs(opts: SearchHubsOptions = {}): SearchHubsResult {
  const fokusKey = (opts.fokus ?? "ausgewogen").trim().toLowerCase() || "ausgewogen";
  const preset = FOKUS_PRESETS[fokusKey];
  if (!preset) {
    throw new ValidationError(
      `Unbekannter Fokus '${opts.fokus}'. Erlaubt sind: ${Object.keys(FOKUS_PRESETS).join(", ")}.`,
    );
  }

  let aw: number;
  let pw: number;
  if (opts.area_weight == null && opts.population_weight == null) {
    aw = preset.area_weight;
    pw = preset.population_weight;
  } else if (opts.area_weight != null && opts.population_weight == null) {
    if (typeof opts.area_weight === "boolean") {
      throw new ValidationError("Flächengewicht muss eine Zahl zwischen 0 und 100 sein.");
    }
    aw = Number(opts.area_weight);
    pw = 100.0 - aw;
  } else if (opts.area_weight == null && opts.population_weight != null) {
    if (typeof opts.population_weight === "boolean") {
      throw new ValidationError("Einwohnergewicht muss eine Zahl zwischen 0 und 100 sein.");
    }
    pw = Number(opts.population_weight);
    aw = 100.0 - pw;
  } else {
    [aw, pw] = validateWeights(opts.area_weight, opts.population_weight);
  }
  [aw, pw] = validateWeights(aw, pw);

  const radiusM = Number(opts.radius_m ?? 400.0);
  if (typeof opts.radius_m === "boolean" || !Number.isFinite(radiusM) || radiusM < 100 || radiusM > 2000) {
    throw new ValidationError("Der Einzugsradius muss zwischen 100 m und 2.000 m liegen.");
  }

  const minAbstandM = Number(opts.min_abstand_m ?? 200.0);
  if (
    typeof opts.min_abstand_m === "boolean" ||
    !Number.isFinite(minAbstandM) ||
    minAbstandM < 0 ||
    minAbstandM > 2000
  ) {
    throw new ValidationError("Der Mindestabstand muss zwischen 0 m und 2.000 m liegen.");
  }

  let kVorgabe: number | null = opts.k ?? null;
  if (kVorgabe !== null) {
    if (typeof kVorgabe === "boolean" || !Number.isInteger(kVorgabe) || kVorgabe < 1 || kVorgabe > 10) {
      throw new ValidationError("Die Standortanzahl k muss eine ganze Zahl zwischen 1 und 10 sein.");
    }
  }

  const effMicro = Boolean(opts.micro_depot_only || preset.micro_depot_only);
  let effMinFl = opts.min_flaeche_m2 == null ? preset.min_flaeche_m2 : Number(opts.min_flaeche_m2);
  if (!Number.isFinite(effMinFl) || effMinFl < 0) {
    throw new ValidationError("Die Mindestfläche muss >= 0 m² sein.");
  }
  if (effMicro) effMinFl = Math.max(effMinFl, 600.0);

  const effMinEw = Math.trunc(Number(opts.min_einwohner ?? 500));
  if (!Number.isFinite(effMinEw) || effMinEw < 0) {
    throw new ValidationError("Die Mindesteinwohnerzahl darf nicht negativ sein.");
  }

  const params: SearchParamsResolved = {
    fokus: fokusKey,
    fokus_label: preset.label,
    k_vorgabe: kVorgabe,
    area_weight: aw,
    population_weight: pw,
    radius_m: radiusM,
    min_abstand_m: minAbstandM,
    min_flaeche_m2: effMinFl,
    min_einwohner: effMinEw,
    micro_depot_only: effMicro,
    profil: effMicro ? "micro_depot" : "paketstation_m",
  };

  const rCache = getRadiusCache(radiusM);
  const pinnedNodes: SearchNode[] = [];
  const pinnedKids = new Set<string>();

  for (const rawKid of opts.pinned_kandidat_ids ?? []) {
    const key = String(rawKid).trim().toUpperCase();
    if (!key) continue;
    const base = BY_ID.get(key);
    if (!base) {
      throw new ValidationError(`Unbekannte gepinnte Kandidaten-ID: ${JSON.stringify(rawKid)}`);
    }
    if (pinnedKids.has(base.id)) continue;
    pinnedKids.add(base.id);
    const masks = getCandMask(rCache, base);
    pinnedNodes.push(candidateToNode(base, masks, true));
  }

  if (opts.pinned_point != null) {
    pinnedNodes.push(makePinnedPointNode(opts.pinned_point, radiusM));
  }

  const poolFiltered: SearchNode[] = [];
  for (const base of POOL_234) {
    if (pinnedKids.has(base.id)) continue;
    if ((base.abstand_in ?? 99999) > radiusM) continue;
    if ((base.fl ?? 0) < effMinFl) continue;
    if ((base.ew ?? 0) < effMinEw) continue;
    if (minAbstandM > 200.0 && base.abstand_st < minAbstandM) continue;
    if (effMicro && !base.micro) continue;
    const masks = getCandMask(rCache, base);
    poolFiltered.push(candidateToNode(base, masks, false));
  }

  const hinweise: string[] = [];
  if (poolFiltered.length + pinnedNodes.length === 0) {
    for (const base of POOL_234) {
      if (pinnedKids.has(base.id)) continue;
      if ((base.fl ?? 0) >= effMinFl && (!effMicro || Boolean(base.micro))) {
        const masks = getCandMask(rCache, base);
        poolFiltered.push(candidateToNode(base, masks, false));
      }
    }
    if (poolFiltered.length > 0) {
      hinweise.push("Filter auf Einwohner/Innenstadtabstand gelockert, da sonst 0 Flächen übrig blieben.");
    }
  }

  const tierWeight = fokusKey === "wirtschaftlich" ? 0.06 : 0.02;
  const overlapWeight = fokusKey === "wirtschaftlich" ? 0.12 : 0.08;
  const pairwise = buildPairwiseCache(pinnedNodes, poolFiltered, radiusM, overlapWeight);
  const maxPossible = pinnedNodes.length + poolFiltered.length;
  let selected: SearchNode[];
  let caFull: number;
  let cpFull: number;

  if (kVorgabe !== null) {
    const targetK = Math.min(kVorgabe, maxPossible);
    if (targetK < kVorgabe) {
      hinweise.push(
        `Nur ${maxPossible} geeignete Flächen erfüllen die Kriterien; Anzahl wurde von ${kVorgabe} auf ${targetK} begrenzt.`,
      );
    }
    const run = optimizeSelection(targetK, pinnedNodes, poolFiltered, aw, pw, minAbstandM, pairwise, tierWeight);
    selected = run.selected;
    caFull = run.ca;
    cpFull = run.cp;
  } else {
    const kMin = Math.max(3, pinnedNodes.length);
    const kMax = Math.min(8, maxPossible);
    if (kMax < kMin) {
      const run = optimizeSelection(maxPossible, pinnedNodes, poolFiltered, aw, pw, minAbstandM, pairwise, tierWeight);
      selected = run.selected;
      caFull = run.ca;
      cpFull = run.cp;
      if (maxPossible < 3) {
        hinweise.push(`Nur ${maxPossible} geeignete Flächen im Pool verfügbar.`);
      }
    } else {
      let prevRun = optimizeSelection(kMin, pinnedNodes, poolFiltered, aw, pw, minAbstandM, pairwise, tierWeight);
      selected = prevRun.selected;
      caFull = prevRun.ca;
      cpFull = prevRun.cp;
      let wCovPrev = ((aw / 100) * caFull + (pw / 100) * cpFull) * 100;
      for (let kt = kMin + 1; kt <= kMax; kt++) {
        const nextRun = optimizeSelection(kt, pinnedNodes, poolFiltered, aw, pw, minAbstandM, pairwise, tierWeight);
        const wCovNext = ((aw / 100) * nextRun.ca + (pw / 100) * nextRun.cp) * 100;
        if (wCovNext - wCovPrev < 2.0) {
          break;
        }
        prevRun = nextRun;
        selected = nextRun.selected;
        caFull = nextRun.ca;
        cpFull = nextRun.cp;
        wCovPrev = wCovNext;
      }
    }
  }

  if (kVorgabe !== null && selected.length < Math.min(kVorgabe, maxPossible)) {
    hinweise.push(
      `Mit Mindestabstand ${minAbstandM} m konnten nur ${selected.length} paarweise verträgliche Standorte platziert werden.`,
    );
  }

  const restA = new Uint32Array(AREA_WORDS);
  const restP = new Uint32Array(POP_WORDS);
  const standorteOut: SearchStandortItem[] = [];

  for (let idx = 0; idx < selected.length; idx++) {
    const s = selected[idx]!;
    restA.fill(0);
    restP.fill(0);
    for (let j = 0; j < selected.length; j++) {
      if (j === idx) continue;
      const o = selected[j]!;
      for (let w = 0; w < AREA_WORDS; w++) restA[w]! |= o.mArea[w]!;
      for (let w = 0; w < POP_WORDS; w++) restP[w]! |= o.mPop[w]!;
    }
    const caRest = N_GRID > 0 ? countAreaBits(restA) / N_GRID : 0.0;
    const cpRest = BUNDLE.pop_total_in > 0 ? sumPopMask(restP) / BUNDLE.pop_total_in : 0.0;
    const flLoss = (caFull - caRest) * 100.0;
    const ewLoss = (cpFull - cpRest) * 100.0;
    const beitrag = (aw / 100) * flLoss + (pw / 100) * ewLoss;

    let nnItem: SearchNode | null = null;
    let nnDist = 1e12;
    for (let j = 0; j < selected.length; j++) {
      if (j === idx) continue;
      const o = selected[j]!;
      const d = Math.hypot(s.utm_x - o.utm_x, s.utm_y - o.utm_y);
      if (d < nnDist) {
        nnDist = d;
        nnItem = o;
      }
    }

    const ovPct = nnItem ? Math.round(overlapPct(nnDist, radiusM) * 10) / 10 : 0.0;
    const lkwVal = s.lkw_route_naehe_m !== null && s.lkw_route_naehe_m >= 0 ? s.lkw_route_naehe_m : null;
    const wInfo = berechneWirtschaftlichkeit({
      einwohner_400m: s.einwohner_400m,
      flaeche_m2: s.flaeche_m2,
      art: s.art,
      quelle_typ: s.quelle_typ,
      quelle_amtlich: s.quelle_amtlich,
      abstand_naechste_station_m: s.abstand_naechste_station_m,
      lkw_route_naehe_m: lkwVal,
      micro_depot_geeignet: s.micro_depot_geeignet,
      fnp: s.fnp,
      hinweise: s.hinweise,
      zugang_24_7: s.zugang_24_7,
      osm_access: s.osm_access,
      ueberlappung_pct: nnItem ? ovPct : null,
    });

    standorteOut.push({
      kandidat_id: s.kandidat_id,
      vorschlag_id: s.vorschlag_id,
      name: s.name,
      lat: s.lat,
      lon: s.lon,
      art: s.art,
      quelle_typ: s.quelle_typ,
      quelle_amtlich: s.quelle_amtlich,
      flaeche_m2: s.flaeche_m2,
      einwohner_400m: s.einwohner_400m,
      abstand_naechste_station_m: s.abstand_naechste_station_m,
      naechste_station: s.naechste_station,
      lkw_route_naehe_m: s.lkw_route_naehe_m,
      micro_depot_geeignet: s.micro_depot_geeignet,
      fnp: s.fnp,
      bplan: s.bplan,
      hinweise: s.hinweise,
      eigentum_status: s.eigentum_status,
      zugang_24_7: s.zugang_24_7,
      flaechenverlust_pp: flLoss,
      einwohnerverlust_pp: ewLoss,
      beitrag_pp: beitrag,
      beitrag_pp_anzeige: Math.round(beitrag * 10) / 10,
      nachbar_id: nnItem ? nnItem.kandidat_id : null,
      nachbar_name: nnItem ? nnItem.name : null,
      nachbar_abstand_m: nnItem ? Math.round(nnDist * 10) / 10 : null,
      ueberlappung_pct: ovPct,
      offene_punkte: s.offene_punkte,
      pinned: s.pinned,
      rang: 0,
      gleichstand: false,
      wirtschaftlichkeit: wInfo,
    });
  }

  standorteOut.sort((a, b) => {
    if (b.beitrag_pp !== a.beitrag_pp) return b.beitrag_pp - a.beitrag_pp;
    return a.kandidat_id.localeCompare(b.kandidat_id);
  });

  for (let idx = 0; idx < standorteOut.length; idx++) {
    const item = standorteOut[idx]!;
    if (idx > 0 && Math.abs(standorteOut[idx - 1]!.beitrag_pp - item.beitrag_pp) <= 1e-9) {
      item.rang = standorteOut[idx - 1]!.rang;
      item.gleichstand = true;
      standorteOut[idx - 1]!.gleichstand = true;
    } else {
      item.rang = idx + 1;
      item.gleichstand = false;
    }
  }

  const nOut = standorteOut.length;
  const wirtschaftlichkeitNetz = {
    einwohner_pro_hub:
      nOut > 0 ? Math.round(standorteOut.reduce((acc, s) => acc + s.einwohner_400m, 0) / nOut) : 0,
    paketpotenzial_tag_gesamt: standorteOut.reduce((acc, s) => acc + s.wirtschaftlichkeit.paketpotenzial_tag, 0),
    durchschnitt_score:
      nOut > 0
        ? Math.round((standorteOut.reduce((acc, s) => acc + s.wirtschaftlichkeit.score, 0) / nOut) * 10) / 10
        : 0.0,
  };

  return {
    standorte: standorteOut,
    netz: {
      abdeckung_flaeche_pct: Math.round(caFull * 1000) / 10,
      abdeckung_einwohner_pct: Math.round(cpFull * 1000) / 10,
      bestand_flaeche_pct: rCache.bestandFlaechePct,
      bestand_einwohner_pct: rCache.bestandEinwohnerPct,
      kandidaten_im_pool: poolFiltered.length,
      kandidaten_gesamt_geeignet: POOL_234.length,
      k_gewaehlt: standorteOut.length,
      radius_m: radiusM,
      min_abstand_m: minAbstandM,
      fokus: fokusKey,
      fokus_label: preset.label,
      gewichte: {
        area_weight: Math.round(aw * 10000) / 10000,
        population_weight: Math.round(pw * 10000) / 10000,
      },
      profil: params.profil,
      grid_punkte: N_GRID,
      pop_innenstadt_zensus: Math.round(BUNDLE.pop_total_in),
      wirtschaftlichkeit_netz: wirtschaftlichkeitNetz,
    },
    parameter: params,
    hinweis: hinweise.length > 0 ? hinweise.join(" ") : null,
  };
}

export function pruefePin(latInput: unknown, lonInput: unknown, radiusInput: unknown = 400.0): PinCheckResult {
  if (typeof latInput === "boolean" || typeof lonInput === "boolean" || typeof radiusInput === "boolean") {
    throw new ValidationError("Koordinaten und Radius müssen gültige Zahlen sein.");
  }
  const lat = Number(latInput);
  const lon = Number(lonInput);
  const radiusM = Number(radiusInput);
  if (
    latInput === null ||
    latInput === undefined ||
    latInput === "" ||
    lonInput === null ||
    lonInput === undefined ||
    lonInput === "" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    !Number.isFinite(radiusM)
  ) {
    throw new ValidationError("Koordinaten und Radius konnten nicht als Zahlen gelesen werden.");
  }
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    throw new ValidationError("Ungültige WGS84-Koordinaten.");
  }
  if (radiusM < 100 || radiusM > 2000) {
    throw new ValidationError("Radius muss zwischen 100 m und 2.000 m liegen.");
  }

  const [utmX, utmY] = ll2utm(lat, lon);
  const [laeaX, laeaY] = ll2laea(lat, lon);

  const inIsek = pipRings(utmX, utmY, BUNDLE.isek_utm);
  const dInnen = inIsek ? 0.0 : Math.round(distPointPoly(utmX, utmY, BUNDLE.isek_utm) * 10) / 10;

  const r2 = radiusM * radiusM;
  let ewRad = 0;
  const zAll = BUNDLE.zensus_all;
  for (let i = 0; i < zAll.length; i += 3) {
    const dx = zAll[i]! - laeaX;
    if (dx >= -radiusM && dx <= radiusM) {
      const dy = zAll[i + 1]! - laeaY;
      if (dy >= -radiusM && dy <= radiusM && dx * dx + dy * dy <= r2) {
        ewRad += zAll[i + 2]!;
      }
    }
  }

  let gridHits = 0;
  for (let i = 0; i < N_GRID; i++) {
    const dx = GRID_X[i]! - utmX;
    if (dx >= -radiusM && dx <= radiusM) {
      const dy = GRID_Y[i]! - utmY;
      if (dy >= -radiusM && dy <= radiusM && dx * dx + dy * dy <= r2) {
        gridHits++;
      }
    }
  }
  const flaechenAbdeckungPct = N_GRID > 0 ? Math.round((gridHits / N_GRID) * 1000) / 10 : 0.0;

  let nearestSt = BUNDLE.confirmed_stations[0] ?? null;
  let nearestStD = 1e12;
  for (const st of BUNDLE.confirmed_stations) {
    const d = Math.hypot(utmX - st.x, utmY - st.y);
    if (d < nearestStD) {
      nearestStD = d;
      nearestSt = st;
    }
  }
  const stInfo: PinStationInfo | null = nearestSt
    ? {
        name: nearestSt.name,
        betreiber: nearestSt.betreiber,
        abstand_m: Math.round(nearestStD * 10) / 10,
        ko_200m: nearestStD < 200.0,
        ueberlappung_pct: Math.round(overlapPct(nearestStD, radiusM) * 10) / 10,
        status: "hinweis",
        status_text: "Hinweis (nicht amtlich)",
      }
    : null;

  const poolDists = POOL_234.map((item) => ({
    d: Math.hypot(utmX - item.utm_x, utmY - item.utm_y),
    item,
  }));
  poolDists.sort((a, b) => a.d - b.d);
  const naechsteKandidaten: PinNearbyCandidate[] = poolDists.slice(0, 3).map(({ d, item }) => ({
    kandidat_id: item.id,
    name: item.name,
    abstand_m: Math.round(d * 10) / 10,
    flaeche_m2: item.fl,
    art: item.art,
    quelle_amtlich: item.amtlich,
  }));

  let best849: BundleCandidate | null = null;
  let best849D = 1e12;
  for (const item of BUNDLE.candidates) {
    const d = Math.hypot(utmX - item.utm_x, utmY - item.utm_y);
    if (d < best849D) {
      best849D = d;
      best849 = item;
    }
  }

  const direkterTreffer: PinDirectHit | null =
    best849 && best849D <= 60.0
      ? {
          kandidat_id: best849.id,
          name: best849.name,
          status: best849.status,
          ausschlussgrund: best849.grund,
          abstand_m: Math.round(best849D * 10) / 10,
        }
      : null;

  const pinResult: PinCheckResult = {
    lat,
    lon,
    radius_m: radiusM,
    in_isek: inIsek,
    abstand_innenstadt_m: dInnen,
    einwohner_im_radius: Math.round(ewRad),
    flaechenabdeckung_allein_pct: flaechenAbdeckungPct,
    naechste_bestandsstation: stInfo,
    naechste_kandidaten: naechsteKandidaten,
    direkter_treffer: direkterTreffer,
    wirtschaftlichkeit: undefined as unknown as PinCheckResult["wirtschaftlichkeit"],
  };
  pinResult.wirtschaftlichkeit = berechnePinWirtschaftlichkeit(pinResult);
  return pinResult;
}

interface Baseline5Precomputed {
  cand: BundleCandidate;
  alterRang: number;
  flLoss: number;
  ewLoss: number;
  offeneKurz: string;
}

let BASELINE_5_CACHE: Baseline5Precomputed[] | null = null;

function getBaseline5Precomputed(): Baseline5Precomputed[] {
  if (BASELINE_5_CACHE) return BASELINE_5_CACHE;

  const rCache = getRadiusCache(400.0);
  const sites = BUNDLE.baseline_5_ids.map((id, idx) => {
    const cand = BY_ID.get(id)!;
    const masks = getCandMask(rCache, cand);
    return { cand, alterRang: idx + 1, masks };
  });

  const fullA = new Uint32Array(AREA_WORDS);
  const fullP = new Uint32Array(POP_WORDS);
  for (const s of sites) {
    for (let w = 0; w < AREA_WORDS; w++) fullA[w]! |= s.masks.area[w]!;
    for (let w = 0; w < POP_WORDS; w++) fullP[w]! |= s.masks.pop[w]!;
  }
  const caFull = N_GRID > 0 ? countAreaBits(fullA) / N_GRID : 0.0;
  const cpFull = BUNDLE.pop_total_in > 0 ? sumPopMask(fullP) / BUNDLE.pop_total_in : 0.0;

  const restA = new Uint32Array(AREA_WORDS);
  const restP = new Uint32Array(POP_WORDS);
  BASELINE_5_CACHE = sites.map((s, idx) => {
    restA.fill(0);
    restP.fill(0);
    for (let j = 0; j < sites.length; j++) {
      if (j === idx) continue;
      const o = sites[j]!;
      for (let w = 0; w < AREA_WORDS; w++) restA[w]! |= o.masks.area[w]!;
      for (let w = 0; w < POP_WORDS; w++) restP[w]! |= o.masks.pop[w]!;
    }
    const caRest = N_GRID > 0 ? countAreaBits(restA) / N_GRID : 0.0;
    const cpRest = BUNDLE.pop_total_in > 0 ? sumPopMask(restP) / BUNDLE.pop_total_in : 0.0;

    const parts = ["Eigentum offen", "Verfügbarkeit offen", "Strom/Baurecht offen"];
    if (s.cand.hinw) parts.push(s.cand.hinw);
    else if (s.cand.zugang === "ja") parts.push("24/7 nur OSM-Hinweis");

    return {
      cand: s.cand,
      alterRang: s.alterRang,
      flLoss: (caFull - caRest) * 100.0,
      ewLoss: (cpFull - cpRest) * 100.0,
      offeneKurz: parts.join(" · "),
    };
  });
  return BASELINE_5_CACHE;
}

export function rankBaseline5(areaWeight: unknown, populationWeight: unknown): RankingBaselineResult {
  const [aw, pw] = validateWeights(areaWeight, populationWeight);
  const items = getBaseline5Precomputed();

  const scored: RankingBaselineItem[] = items.map((s) => {
    const beitrag = (aw / 100) * s.flLoss + (pw / 100) * s.ewLoss;
    return {
      kandidat_id: s.cand.id,
      vorschlag_id: s.cand.vid,
      name: s.cand.name,
      alter_rang: s.alterRang,
      flaechenverlust_pp: s.flLoss,
      einwohnerverlust_pp: s.ewLoss,
      beitrag_pp: beitrag,
      beitrag_pp_anzeige: Math.round(beitrag * 10) / 10,
      flaeche_m2: s.cand.fl,
      einwohner_400m: s.cand.ew ?? 0,
      offene_punkte_kurz: s.offeneKurz,
      rang: 0,
      gleichstand: false,
    };
  });

  scored.sort((a, b) => {
    if (b.beitrag_pp !== a.beitrag_pp) return b.beitrag_pp - a.beitrag_pp;
    return a.alter_rang - b.alter_rang;
  });

  for (let idx = 0; idx < scored.length; idx++) {
    const item = scored[idx]!;
    if (idx > 0 && Math.abs(scored[idx - 1]!.beitrag_pp - item.beitrag_pp) <= 1e-9) {
      item.rang = scored[idx - 1]!.rang;
      item.gleichstand = true;
      scored[idx - 1]!.gleichstand = true;
    } else {
      item.rang = idx + 1;
      item.gleichstand = false;
    }
  }

  return {
    gewichte: {
      area_weight: Math.round(aw * 10000) / 10000,
      population_weight: Math.round(pw * 10000) / 10000,
    },
    regelstand: {
      radius_m: 400.0,
      standorte_fest: scored.length,
      grid_punkte: N_GRID,
      pop_innenstadt_zensus: Math.round(BUNDLE.pop_total_in),
      basis_gewichte: { area_weight: 60, population_weight: 40 },
    },
    netz_kennzahlen: BUNDLE.netz_kennzahlen,
    rangfolge: scored,
  };
}
