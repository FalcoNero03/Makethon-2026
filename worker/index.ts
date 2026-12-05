import {
  bewertePin,
  bewerteStandort,
  bewerteStandorteBatch,
  erlaeutereLiveSuche,
  erlaeutereRanking,
  fetchDokumentbelegeForStandort,
  getApiKey,
  interpretLiveSearchAuftrag,
  interpretRankingAuftrag,
  type BatchStandortItem,
} from "./gemini";
import {
  getPoolStats,
  pruefePin,
  rankBaseline5,
  searchHubs,
  validateWeights,
  ValidationError,
  type SearchHubsOptions,
} from "./liveSearch";
import type { WorkerEnv } from "./types";

const TEXT_ENCODER = new TextEncoder();

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const raw = await request.text();
  if (!raw.trim()) {
    throw new Error("Leerer Anfrage-Body.");
  }
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("JSON-Body muss ein Objekt sein.");
  }
  return parsed as Record<string, unknown>;
}

function formatSseEvent(eventName: string, data: unknown): Uint8Array {
  return TEXT_ENCODER.encode(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
}

function createSseResponse(
  ctx: ExecutionContext,
  producer: (send: (eventName: string, data: unknown) => Promise<void>) => Promise<void>,
): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();

  const send = async (eventName: string, data: unknown): Promise<void> => {
    await writer.write(formatSseEvent(eventName, data));
  };

  ctx.waitUntil(
    (async () => {
      try {
        await producer(send);
      } catch (err) {
        try {
          await send("fehler", {
            fehler: `Unerwarteter Serverfehler: ${err instanceof Error ? err.message : String(err)}`,
          });
        } catch {
          // Stream bereits geschlossen
        }
      } finally {
        try {
          await writer.close();
        } catch {
          // Bereits geschlossen
        }
      }
    })(),
  );

  return new Response(readable, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}

function extractSearchOptions(body: Record<string, unknown>): SearchHubsOptions {
  const rawK = body.k;
  let kVal: number | null = null;
  if (rawK !== null && rawK !== undefined && rawK !== "") {
    if (typeof rawK === "boolean") {
      throw new ValidationError("Anzahl k muss eine ganze Zahl zwischen 1 und 10 sein.");
    }
    const kNum = Number(rawK);
    if (!Number.isInteger(kNum)) {
      throw new ValidationError("Anzahl k muss eine ganze Zahl sein.");
    }
    kVal = kNum;
  }

  const optFloat = (key: string, defaultVal: number | null = null): number | null => {
    const val = body[key];
    if (val === null || val === undefined || val === "") return defaultVal;
    if (typeof val === "boolean") {
      throw new ValidationError(`Feld '${key}' muss eine Zahl sein.`);
    }
    const num = Number(val);
    if (!Number.isFinite(num)) {
      throw new ValidationError(`Feld '${key}' muss eine gültige Zahl sein.`);
    }
    return num;
  };

  const minEwRaw = body.min_einwohner;
  let minEw = 500;
  if (minEwRaw !== null && minEwRaw !== undefined && minEwRaw !== "") {
    if (typeof minEwRaw === "boolean") {
      throw new ValidationError("Feld 'min_einwohner' muss eine ganze Zahl sein.");
    }
    minEw = Math.trunc(Number(minEwRaw));
    if (!Number.isFinite(minEw)) {
      throw new ValidationError("Feld 'min_einwohner' muss eine ganze Zahl sein.");
    }
  }

  const pinnedIds = Array.isArray(body.pinned_kandidat_ids)
    ? body.pinned_kandidat_ids.map((v) => String(v))
    : null;

  let pinnedPoint: { lat: number; lon: number; name?: string | null } | null = null;
  if (body.pinned_point && typeof body.pinned_point === "object" && !Array.isArray(body.pinned_point)) {
    const pp = body.pinned_point as Record<string, unknown>;
    pinnedPoint = {
      lat: Number(pp.lat),
      lon: Number(pp.lon),
      name: pp.name != null ? String(pp.name) : null,
    };
  }

  return {
    k: kVal,
    fokus: String(body.fokus ?? "ausgewogen"),
    area_weight: optFloat("area_weight", null),
    population_weight: optFloat("population_weight", null),
    radius_m: optFloat("radius_m", 400.0) ?? 400.0,
    min_abstand_m: optFloat("min_abstand_m", 200.0) ?? 200.0,
    min_flaeche_m2: optFloat("min_flaeche_m2", null),
    min_einwohner: minEw,
    micro_depot_only: Boolean(body.micro_depot_only ?? false),
    pinned_kandidat_ids: pinnedIds,
    pinned_point: pinnedPoint,
  };
}

function handleStatus(env: WorkerEnv): Response {
  const stats = getPoolStats();
  return jsonResponse(200, {
    ok: true,
    api_key_gesetzt: Boolean(getApiKey(env)),
    decision_model: env.DECISION_MODEL || "gemini-decision-1",
    generative_model: env.GENERATIVE_MODEL || "gemini-3.5-flash-lite",
    file_search_aktiv: Boolean((env.FILE_SEARCH_STORE_ID || "").trim()),
    file_search_api_mode: "interactions",
    standorte_anzahl: stats.baseline5Count,
    pool_234_anzahl: stats.pool234Count,
    rubrik_version: env.RUBRIK_VERSION || "1",
    runtime: "cloudflare-workers",
  });
}

async function handleStandortbewertung(request: Request, env: WorkerEnv): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(request);
  } catch (err) {
    return jsonResponse(400, { fehler: `Ungültiges JSON: ${err instanceof Error ? err.message : String(err)}` });
  }

  const kandidatId = String(body.kandidat_id ?? "").trim();
  if (!kandidatId) {
    return jsonResponse(400, { fehler: "Feld 'kandidat_id' fehlt." });
  }

  const profil = String(body.profil ?? "paketstation_m").trim() || "paketstation_m";
  const mitRag = Boolean(body.mit_rag ?? false);
  const extraBelege =
    mitRag && (env.FILE_SEARCH_STORE_ID || "").trim()
      ? await fetchDokumentbelegeForStandort(env, kandidatId)
      : null;

  try {
    const result = await bewerteStandort(
      env,
      kandidatId,
      profil,
      extraBelege && extraBelege.length > 0 ? extraBelege : null,
    );
    return jsonResponse(200, result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("Unbekannte Kandidaten-ID")) {
      return jsonResponse(404, { fehler: msg });
    }
    return jsonResponse(500, { fehler: msg });
  }
}

async function handleStandortbewertungBatch(request: Request, env: WorkerEnv): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(request);
  } catch (err) {
    return jsonResponse(400, { fehler: `Ungültiges JSON: ${err instanceof Error ? err.message : String(err)}` });
  }

  const standorte = body.standorte;
  if (!Array.isArray(standorte) || standorte.length === 0) {
    return jsonResponse(400, { fehler: "Feld 'standorte' muss eine nicht-leere Liste sein." });
  }
  if (standorte.length > 15) {
    return jsonResponse(400, { fehler: "Maximal 15 Standorte pro Batch-Anfrage erlaubt." });
  }

  const profil = String(body.profil ?? "paketstation_m").trim() || "paketstation_m";
  const radiusM = Number(body.radius_m ?? 400.0);
  if (typeof body.radius_m === "boolean" || !Number.isFinite(radiusM)) {
    return jsonResponse(400, { fehler: "Feld 'radius_m' muss eine Zahl sein." });
  }

  const items = standorte.filter(
    (item): item is BatchStandortItem => typeof item === "object" && item !== null && !Array.isArray(item),
  );
  const ergebnisse = await bewerteStandorteBatch(env, items, profil, radiusM);
  return jsonResponse(200, { ergebnisse });
}

async function handleHubsSuchenLokal(request: Request): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(request);
  } catch (err) {
    return jsonResponse(400, { fehler: `Ungültiges JSON: ${err instanceof Error ? err.message : String(err)}` });
  }

  try {
    const opts = extractSearchOptions(body);
    const result = searchHubs(opts);
    result.modus = "live_lokal";
    return jsonResponse(200, result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return jsonResponse(400, { rueckfrage: msg, fehler: msg });
  }
}

async function handleHubsSuchenSse(
  request: Request,
  env: WorkerEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(request);
  } catch (err) {
    return jsonResponse(400, { fehler: `Ungültiges JSON: ${err instanceof Error ? err.message : String(err)}` });
  }

  const auftrag = String(body.auftrag ?? "").trim();
  const pinnedIds = Array.isArray(body.pinned_kandidat_ids)
    ? body.pinned_kandidat_ids.map((v) => String(v))
    : null;
  let pinnedPoint: { lat: number; lon: number; name?: string | null } | null = null;
  if (body.pinned_point && typeof body.pinned_point === "object" && !Array.isArray(body.pinned_point)) {
    const pp = body.pinned_point as Record<string, unknown>;
    pinnedPoint = {
      lat: Number(pp.lat),
      lon: Number(pp.lon),
      name: pp.name != null ? String(pp.name) : null,
    };
  }

  return createSseResponse(ctx, async (send) => {
    if (!auftrag) {
      await send("rueckfrage", {
        nachricht:
          "Bitte beschreibe, wonach wir suchen sollen (z. B. 'Finde mir 4 Standorte für möglichst viele Einwohner').",
      });
      await send("fertig", { ok: false, rueckfrage: true });
      return;
    }

    try {
      const fc = await interpretLiveSearchAuftrag(env, auftrag);
      if (fc.type === "rueckfrage") {
        await send("rueckfrage", { nachricht: fc.nachricht, modell: fc.modell });
        await send("fertig", { ok: false, rueckfrage: true });
        return;
      }

      let result;
      try {
        const opts = extractSearchOptions(fc.arguments);
        opts.pinned_kandidat_ids = pinnedIds;
        opts.pinned_point = pinnedPoint;
        result = searchHubs(opts);
      } catch (err) {
        await send("rueckfrage", {
          nachricht: err instanceof Error ? err.message : String(err),
          modell: fc.modell,
        });
        await send("fertig", { ok: false, rueckfrage: true });
        return;
      }

      const p = result.parameter;
      const kurz =
        `${p.fokus_label} · ${result.netz.k_gewaehlt} Standorte · ` +
        `Radius ${p.radius_m} m · Mindestabstand ${p.min_abstand_m} m`;
      await send("parameter", { ...p, kurzbeschreibung: kurz, modell: fc.modell });

      result.modus = "live_ki";
      await send("ergebnis", result);

      const erl = await erlaeutereLiveSuche(env, auftrag, result);
      await send("erlaeuterung", erl);
      await send("fertig", { ok: true });
    } catch (err) {
      await send("fehler", {
        fehler: `Fehler bei der KI-Standortsuche: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  });
}

async function handlePinPruefen(request: Request, env: WorkerEnv): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(request);
  } catch (err) {
    return jsonResponse(400, { fehler: `Ungültiges JSON: ${err instanceof Error ? err.message : String(err)}` });
  }

  if (body.lat === undefined || body.lon === undefined) {
    return jsonResponse(400, { fehler: "Felder 'lat' und 'lon' sind erforderlich." });
  }

  const radiusM = body.radius_m ?? 400.0;
  const mitKi = Boolean(body.mit_ki ?? false);
  const profil = String(body.profil ?? "paketstation_m").trim() || "paketstation_m";

  let pinInfo;
  try {
    pinInfo = pruefePin(body.lat, body.lon, radiusM);
  } catch (err) {
    return jsonResponse(400, { fehler: err instanceof Error ? err.message : String(err) });
  }

  const bewertung = mitKi
    ? await bewertePin(env, pinInfo.lat, pinInfo.lon, pinInfo.radius_m, profil)
    : null;

  return jsonResponse(200, { pin: pinInfo, bewertung });
}

async function handleNetzvergleichLokal(request: Request): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(request);
  } catch (err) {
    return jsonResponse(400, { fehler: `Ungültiges JSON: ${err instanceof Error ? err.message : String(err)}` });
  }

  try {
    const result = rankBaseline5(body.area_weight, body.population_weight);
    result.modus = "lokal";
    return jsonResponse(200, result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return jsonResponse(400, { rueckfrage: msg, fehler: msg });
  }
}

async function handleNetzvergleichSse(
  request: Request,
  env: WorkerEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(request);
  } catch (err) {
    return jsonResponse(400, { fehler: `Ungültiges JSON: ${err instanceof Error ? err.message : String(err)}` });
  }

  const auftrag = String(body.auftrag ?? "").trim();

  return createSseResponse(ctx, async (send) => {
    if (!auftrag) {
      await send("rueckfrage", {
        nachricht: "Bitte gib einen Gewichtungsauftrag ein (z. B. 'Gewichte Einwohner mit 80 %').",
      });
      await send("fertig", { ok: false, rueckfrage: true });
      return;
    }

    try {
      const fc = await interpretRankingAuftrag(env, auftrag);
      if (fc.type === "rueckfrage") {
        await send("rueckfrage", { nachricht: fc.nachricht, modell: fc.modell });
        await send("fertig", { ok: false, rueckfrage: true });
        return;
      }

      let aw: number;
      let pw: number;
      try {
        [aw, pw] = validateWeights(fc.arguments.area_weight, fc.arguments.population_weight);
      } catch (err) {
        await send("rueckfrage", {
          nachricht: err instanceof Error ? err.message : String(err),
          modell: fc.modell,
        });
        await send("fertig", { ok: false, rueckfrage: true });
        return;
      }

      const profile = String(fc.arguments.profile ?? "paketstation_m");
      await send("gewichte", {
        profile,
        area_weight: aw,
        population_weight: pw,
        modell: fc.modell,
      });

      const rankingResult = rankBaseline5(aw, pw);
      rankingResult.modus = "ki";
      await send("rangfolge", rankingResult);

      const erl = await erlaeutereRanking(env, auftrag, rankingResult);
      await send("erlaeuterung", erl);
      await send("fertig", { ok: true });
    } catch (err) {
      await send("fehler", {
        fehler: `Fehler beim KI-Netzvergleich: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  });
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path.startsWith("/api/")) {
      if (request.method === "GET" && path === "/api/status") {
        return handleStatus(env);
      }
      if (request.method === "POST") {
        if (path === "/api/standortbewertung") {
          return handleStandortbewertung(request, env);
        }
        if (path === "/api/standortbewertung/batch") {
          return handleStandortbewertungBatch(request, env);
        }
        if (path === "/api/hubs/suchen/lokal") {
          return handleHubsSuchenLokal(request);
        }
        if (path === "/api/hubs/suchen") {
          return handleHubsSuchenSse(request, env, ctx);
        }
        if (path === "/api/pin/pruefen") {
          return handlePinPruefen(request, env);
        }
        if (path === "/api/netzvergleich/lokal") {
          return handleNetzvergleichLokal(request);
        }
        if (path === "/api/netzvergleich") {
          return handleNetzvergleichSse(request, env, ctx);
        }
      }
      return jsonResponse(404, { fehler: `Unbekannter Endpunkt: ${path}` });
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<WorkerEnv>;
