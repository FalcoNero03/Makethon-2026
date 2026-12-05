// Exakte Projektionen und Geometrie-Funktionen analog zu recherche/hub_vorschlaege/geo.py und backend/live_search.py

const _A = 6378137.0;
const _F = 1 / 298.257222101;
const _N = _F / (2 - _F);
const _AA = (_A / (1 + _N)) * (1 + _N ** 2 / 4 + _N ** 4 / 64);
const _ALPHA = [
  _N / 2 - (2 * _N ** 2) / 3 + (5 * _N ** 3) / 16,
  (13 * _N ** 2) / 48 - (3 * _N ** 3) / 5,
  (61 * _N ** 3) / 240,
];
const _K0 = 0.9996;
const _E0 = 500000.0;
const _LON0 = (9 * Math.PI) / 180;

export function ll2utm(lat: number, lon: number): [number, number] {
  const phi = (lat * Math.PI) / 180;
  const lam = (lon * Math.PI) / 180 - _LON0;
  const sqrtN = Math.sqrt(_N);
  const k = (2 * sqrtN) / (1 + _N);
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - k * Math.atanh(k * Math.sin(phi)));
  const xi = Math.atan2(t, Math.cos(lam));
  const eta = Math.atanh(Math.sin(lam) / Math.sqrt(1 + t * t));

  let xSum = 0;
  let ySum = 0;
  for (let j = 0; j < 3; j++) {
    const m = 2 * (j + 1);
    xSum += _ALPHA[j]! * Math.cos(m * xi) * Math.sinh(m * eta);
    ySum += _ALPHA[j]! * Math.sin(m * xi) * Math.cosh(m * eta);
  }
  const x = _E0 + _K0 * _AA * (eta + xSum);
  const y = _K0 * _AA * (xi + ySum);
  return [x, y];
}

export function ll2laea(lat: number, lon: number): [number, number] {
  const a = 6378137.0;
  const f = 1 / 298.257222101;
  const e2 = 2 * f - f * f;
  const e = Math.sqrt(e2);
  const phi0 = (52.0 * Math.PI) / 180;
  const lam0 = (10.0 * Math.PI) / 180;

  const q = (phi: number): number => {
    const s = Math.sin(phi);
    return (1 - e2) * (s / (1 - e2 * s * s) - (1 / (2 * e)) * Math.log((1 - e * s) / (1 + e * s)));
  };

  const qp = q(Math.PI / 2);
  const beta0 = Math.asin(q(phi0) / qp);
  const rq = a * Math.sqrt(qp / 2);
  const m0 = Math.cos(phi0) / Math.sqrt(1 - e2 * Math.sin(phi0) ** 2);
  const d = (a * m0) / (rq * Math.cos(beta0));

  const phi = (lat * Math.PI) / 180;
  const lam = (lon * Math.PI) / 180;
  const beta = Math.asin(q(phi) / qp);
  const b =
    rq *
    Math.sqrt(
      2 /
        (1 +
          Math.sin(beta0) * Math.sin(beta) +
          Math.cos(beta0) * Math.cos(beta) * Math.cos(lam - lam0)),
    );
  const x = b * d * Math.cos(beta) * Math.sin(lam - lam0);
  const y =
    (b / d) *
    (Math.cos(beta0) * Math.sin(beta) - Math.sin(beta0) * Math.cos(beta) * Math.cos(lam - lam0));
  return [4321000.0 + x, 3210000.0 + y];
}

export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = 6371000.0;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = ((lat2 - lat1) * Math.PI) / 180;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function pointInRing(ptX: number, ptY: number, ring: number[][]): boolean {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const pi = ring[i]!;
    const pj = ring[j]!;
    const xi = pi[0]!;
    const yi = pi[1]!;
    const xj = pj[0]!;
    const yj = pj[1]!;
    if ((yi > ptY) !== (yj > ptY) && ptX < ((xj - xi) * (ptY - yi)) / (yj - yi + 1e-300) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

export function pipRings(ptX: number, ptY: number, poly: number[][][]): boolean {
  if (poly.length === 0) return false;
  if (!pointInRing(ptX, ptY, poly[0]!)) return false;
  for (let h = 1; h < poly.length; h++) {
    if (pointInRing(ptX, ptY, poly[h]!)) return false;
  }
  return true;
}

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function distPointPoly(px: number, py: number, poly: number[][][]): number {
  if (pipRings(px, py, poly)) return 0.0;
  let best = 1e12;
  for (const ring of poly) {
    for (let i = 0; i < ring.length - 1; i++) {
      const a = ring[i]!;
      const b = ring[i + 1]!;
      const d = segDist(px, py, a[0]!, a[1]!, b[0]!, b[1]!);
      if (d < best) best = d;
    }
  }
  return best;
}

export function overlapPct(d: number, radiusM: number): number {
  if (radiusM <= 0) return 0.0;
  if (d <= 0) return 100.0;
  if (d >= 2 * radiusM) return 0.0;
  const a =
    2 * radiusM * radiusM * Math.acos(d / (2 * radiusM)) -
    (d / 2) * Math.sqrt(Math.max(0, 4 * radiusM * radiusM - d * d));
  return (a / (Math.PI * radiusM * radiusM)) * 100.0;
}
