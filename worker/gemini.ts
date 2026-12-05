import { pruefePin } from "./liveSearch";
import {
  buildPinSteckbrief,
  buildSteckbrief,
  formatDecisionInput,
  stripForbiddenLines,
} from "./steckbrief";
import type {
  BewertungResult,
  DokumentBeleg,
  ErlaeuterungResult,
  RankingBaselineResult,
  SearchHubsResult,
  SteckbriefData,
  WorkerEnv,
} from "./types";
import { berechnePinWirtschaftlichkeit } from "./wirtschaftlichkeit";

const DECISIONS_URL = "https://generativelanguage.googleapis.com/v1beta/decisions";
const INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const INTERACTIONS_API_REVISION = "2026-05-20";

export const QUESTIONS_RUBRIK_1 = {
  eignung: {
    type: "choice",
    instructions:
      "Bewerte die Eignung zur weiteren Prüfung als Paketstation M anhand der vorliegenden Fakten. Behandle offene Punkte als offen.",
    criteria: {
      passt: "Die belegten Merkmale rechtfertigen die weitere Prüfung.",
      passt_nicht:
        "Ein belegter Ausschluss oder belegte Standortmängel sprechen gegen die weitere Prüfung.",
    },
  },
  eignung_score: {
    type: "score",
    instructions:
      "Bewerte die Eignung für die weitere Prüfung als Paketstation M. Berücksichtige Belegqualität, Wirtschaftlichkeits-Indikatoren (Auslastung, Bauaufwand, Flächenpassung) und offene Standortfragen.",
    criteria: [
      "Dokumentierter Ausschluss für dieses Profil.",
      "Mehrere belegte Standortmerkmale sprechen gegen das Profil.",
      "Gemischte Beleglage mit wesentlichen offenen Standortfragen.",
      "Überwiegend passende Standortmerkmale, einzelne wesentliche Fragen sind offen.",
      "Starke Belege für die Eignung im gewählten Profil.",
    ],
  },
} as const;

export const RANK_NETWORK_TOOL = {
  type: "function",
  name: "rank_network",
  description:
    "Berechnet die Rangfolge der 5 festen Paketstationsstandorte in Hamm neu. Beide Gewichte (0 bis 100) müssen zusammen 100 ergeben.",
  parameters: {
    type: "object",
    properties: {
      profile: {
        type: "string",
        description: "Hub-Profil, für Version 1 immer 'paketstation_m'.",
      },
      area_weight: {
        type: "number",
        description: "Gewicht für die Flächenabdeckung in Prozent (0 bis 100).",
      },
      population_weight: {
        type: "number",
        description: "Gewicht für die Einwohnerabdeckung in Prozent (0 bis 100).",
      },
    },
    required: ["profile", "area_weight", "population_weight"],
  },
} as const;

export const SEARCH_HUBS_TOOL = {
  type: "function",
  name: "search_hubs",
  description:
    "Sucht dynamisch ein optimales Paketstations- oder Micro-Depot-Netz in Hamm aus allen 234 geeigneten Flächen.",
  parameters: {
    type: "object",
    properties: {
      fokus: {
        type: "string",
        enum: ["ausgewogen", "menschen", "flaeche", "micro_depot", "wirtschaftlich"],
        description:
          "'ausgewogen' für Standard-Balance, 'menschen' wenn möglichst viele Einwohner/Wohngebiete erreicht werden sollen, 'flaeche' für maximale Flächenabdeckung, 'micro_depot' für große Micro-Depots (>= 600 m²), 'wirtschaftlich' für beste Auslastung & geringen Bauaufwand (Wirtschaftlichkeits-Score).",
      },
      k: {
        type: ["integer", "null"],
        description: "Gewünschte Anzahl Standorte (1 bis 10), oder null für automatische Wahl (3 bis 8).",
      },
      area_weight: {
        type: ["number", "null"],
        description: "Optional explizites Flächengewicht (0..100), sonst null.",
      },
      population_weight: {
        type: ["number", "null"],
        description: "Optional explizites Einwohnergewicht (0..100), sonst null.",
      },
      radius_m: {
        type: "number",
        description: "Einzugsradius in Metern (Standard 400, z. B. 250..800).",
      },
      min_abstand_m: {
        type: "number",
        description: "Mindestabstand zwischen Hubs und zu Bestandsstationen in Metern (Standard 200).",
      },
      min_flaeche_m2: {
        type: ["number", "null"],
        description: "Optionale Mindestfläche in m² (bei Micro-Depot mind. 600), sonst null.",
      },
      micro_depot_only: {
        type: "boolean",
        description:
          "True, wenn nur Micro-Depot-geeignete Flächen (>= 600 m², Hauptstraßennähe) gesucht werden.",
      },
    },
    required: ["fokus"],
  },
} as const;

const FUNCTION_CALL_SYSTEM_INSTRUCTION =
  "Du übersetzt Nutzeraufträge für das Live-Ranking von 5 festen Paketstationsstandorten in Hamm.\n" +
  "Regeln:\n" +
  "1. Wenn der Auftrag eine klare Gewichtung zwischen Flächenabdeckung und Einwohnerabdeckung vorgibt " +
  "(auch wenn nur ein Prozentwert genannt wird, z. B. '80 % Einwohner' -> area_weight=20, population_weight=80), " +
  "rufe die Funktion rank_network mit profile='paketstation_m' auf.\n" +
  "2. Wenn der Auftrag explizit ungültige Gewichte nennt (z. B. 70 % Fläche und 40 % Einwohner), " +
  "darfst du sie entweder an rank_network übergeben (Python/Backend prüft und meldet den Fehler) oder direkt auf Deutsch nachfragen.\n" +
  "3. Wenn der Auftrag mehrdeutig ist, keine Gewichtung erkennen lässt oder neue/andere Standorte, " +
  "eine andere Standortanzahl oder andere Mindestabstände verlangt, rufe rank_network NICHT auf, " +
  "sondern antworte mit einer kurzen, freundlichen deutschen Rückfrage (Hinweis: In Version 1 bleiben die 5 Standorte fest).";

const LIVE_SEARCH_SYSTEM_INSTRUCTION =
  "Du übersetzt Alltagssprache-Anfragen für die dynamische Standortsuche 'hub spotter' in Hamm.\n" +
  "Rufe die Funktion search_hubs mit passenden Parametern auf:\n" +
  "- 'möglichst viele Menschen / Einwohner / dicht besiedelt' -> fokus='menschen'\n" +
  "- 'ganze Innenstadt / maximale Fläche / überall kurze Wege' -> fokus='flaeche'\n" +
  "- 'Micro-Depot / großes Depot / Lastenrad-Umschlag / >= 600 m²' -> fokus='micro_depot', micro_depot_only=true\n" +
  "- 'ausgewogen / Standard / beste Mischung' -> fokus='ausgewogen'\n" +
  "- 'wirtschaftlich / günstig / geringer Bauaufwand / hohe Auslastung / beste Rendite / S-M-L' -> fokus='wirtschaftlich'\n" +
  "- Wenn eine Zahl von Standorten genannt wird (z. B. '4 Standorte', '3 Depots'), setze k auf diese Zahl; sonst null.\n" +
  "- Wenn ein Radius (z. B. '300 m Laufweg') oder Mindestabstand (z. B. '300 m Abstand') genannt wird, " +
  "setze radius_m bzw. min_abstand_m entsprechend (Standard: radius_m=400, min_abstand_m=200).\n" +
  "- Explizite Prozentgewichte nur setzen, wenn der Nutzer sie nennt; sonst null.\n" +
  "- Wenn die Anfrage völlig unverständlich oder fachfremd ist, antworte mit einer kurzen freundlichen deutschen Rückfrage " +
  "ohne search_hubs aufzurufen.";

const RAG_SYSTEM_INSTRUCTION =
  "Du bist ein sachlicher Fachassistent für die Innenstadtlogistik in Hamm. " +
  "Belege Aussagen aus den indexierten Dokumenten. " +
  "Erhalte den Quellenstatus strikt: ALKIS/RVR/Zensus sind amtlich, " +
  "OpenStreetMap und Team-Dossiers sind 'Hinweis (nicht amtlich)', " +
  "Eigentum, Verfügbarkeit, Baurecht und Stromanschluss bleiben 'offen'. " +
  "Nenne ausschließlich konkret im Dokument belegte Werte und Quellen; " +
  "mache keine pauschalen unbelegten Angaben zu Abstandsintervallen, " +
  "CO₂-Einzelwerten, Tagesmengen oder unbestätigten Locker-Einträgen.";

const KNOWN_TECH_KEYS = new Set(["auftrag", "fokus", "gewichte"]);

export function cleanBracketKeys(text: string): string {
  const cleaned = text.replace(
    /\s*\[([a-z][a-z0-9_]*(?:\s*,\s*[a-z][a-z0-9_]*)*)\]/g,
    (full, inner: string) => {
      const tokens = inner.split(",").map((t) => t.trim());
      if (tokens.some((t) => t.includes("_") || KNOWN_TECH_KEYS.has(t))) {
        return "";
      }
      return full;
    },
  );
  return cleaned
    .replace(/ {2,}/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
}

export function getApiKey(env: WorkerEnv): string {
  return (env.GEMINI_API_KEY ?? "").trim();
}

function getModelCandidates(env: WorkerEnv): string[] {
  const primary = (env.GENERATIVE_MODEL || "gemini-3.5-flash-lite").trim();
  const fallbacks = (env.GENERATIVE_FALLBACK_MODELS || "gemini-4-hydrogen,gemini-3.5-flash")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  const seen: string[] = [];
  for (const m of [primary, ...fallbacks]) {
    if (m && !seen.includes(m)) seen.push(m);
  }
  return seen;
}

function isFallbackHttpStatus(status: number): boolean {
  return status === 404 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function extractScoreVerteilung(rawProbs: unknown): Record<string, number> {
  if (Array.isArray(rawProbs)) {
    const out: Record<string, number> = {};
    for (let i = 0; i < rawProbs.length; i++) {
      const n = Number(rawProbs[i]);
      if (Number.isFinite(n)) out[String(i)] = round4(n);
    }
    return out;
  }
  if (rawProbs && typeof rawProbs === "object") {
    const out: Record<string, number> = {};
    for (const k of Object.keys(rawProbs as Record<string, unknown>).sort()) {
      const n = Number((rawProbs as Record<string, unknown>)[k]);
      if (Number.isFinite(n)) out[k] = round4(n);
    }
    return out;
  }
  return {};
}

function buildBaseBewertung(sb: SteckbriefData, modelName: string, rubrikVersion: string): BewertungResult {
  return {
    kandidat_id: sb.kandidat_id,
    name: sb.name,
    profil: sb.profil,
    urteil: null,
    score: null,
    konfidenz: { urteil: 0.0, score: 0.0 },
    widerspruch: false,
    zur_pruefung: false,
    harter_ausschluss: sb.harter_ausschluss,
    ausschlussgrund: sb.ausschlussgrund,
    offene_punkte: sb.offene_punkte,
    belege: sb.belege,
    dokumentbelege: [],
    score_verteilung: {},
    score_rubrik: [...QUESTIONS_RUBRIK_1.eignung_score.criteria],
    wirtschaftlichkeit: sb.wirtschaftlichkeit ?? null,
    modell: modelName,
    rubrik_version: rubrikVersion,
    fehler: null,
  };
}

interface DecisionApiAnswerChoice {
  choice?: unknown;
  confidence?: unknown;
}

interface DecisionApiAnswerScore {
  score?: unknown;
  confidence?: unknown;
  probabilities?: unknown;
}

interface DecisionApiResponse {
  answers?: {
    eignung?: DecisionApiAnswerChoice;
    eignung_score?: DecisionApiAnswerScore;
  };
  error?: {
    code?: number;
    message?: string;
  };
}

async function runDecisionForSteckbrief(
  env: WorkerEnv,
  sb: SteckbriefData,
  extraBelege?: DokumentBeleg[] | null,
): Promise<BewertungResult> {
  const modelName = (env.DECISION_MODEL || "gemini-decision-1").trim();
  const rubrikVersion = (env.RUBRIK_VERSION || "1").trim();
  const parsedThresh = Number(env.CONFIDENCE_THRESHOLD || "0.6");
  const threshold = Number.isFinite(parsedThresh) ? parsedThresh : 0.6;

  const response = buildBaseBewertung(sb, modelName, rubrikVersion);
  if (extraBelege && extraBelege.length > 0) {
    response.dokumentbelege = [...extraBelege];
  }

  const apiKey = getApiKey(env);
  if (!apiKey) {
    response.fehler =
      "Kein Gemini-API-Schlüssel gefunden. Bitte GEMINI_API_KEY als Worker-Secret konfigurieren.";
    return response;
  }

  const decisionInput = formatDecisionInput(sb, extraBelege);

  try {
    const res = await fetch(DECISIONS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        model: modelName,
        input: decisionInput,
        questions: QUESTIONS_RUBRIK_1,
      }),
      signal: AbortSignal.timeout(20_000),
    });

    const data = (await res.json()) as DecisionApiResponse;
    if (!res.ok) {
      const msg = data.error?.message || `HTTP ${res.status}`;
      response.fehler = `API-Fehler bei ${modelName} (Status ${res.status}): ${msg}`;
      return response;
    }

    const ansEignung = data.answers?.eignung;
    const ansScore = data.answers?.eignung_score;
    if (!ansEignung || !ansScore) {
      throw new Error("Antwort enthält nicht beide erwarteten Fragen ('eignung', 'eignung_score').");
    }

    const rawChoice = ansEignung.choice;
    if (rawChoice !== "passt" && rawChoice !== "passt_nicht") {
      throw new Error(`Ungültiges Modellurteil: ${String(rawChoice)}`);
    }

    if (ansScore.score == null || typeof ansScore.score === "boolean") {
      throw new Error(`Ungültiger Score: ${String(ansScore.score)}`);
    }
    const scoreVal = Number(ansScore.score);
    if (!Number.isFinite(scoreVal) || scoreVal < 0 || scoreVal > 4) {
      throw new Error(`Score außerhalb [0, 4]: ${scoreVal}`);
    }

    const uConf = Number(ansEignung.confidence ?? 0);
    const sConf = Number(ansScore.confidence ?? 0);
    if (!Number.isFinite(uConf) || !Number.isFinite(sConf) || uConf < 0 || uConf > 1 || sConf < 0 || sConf > 1) {
      throw new Error(`Konfidenz außerhalb [0, 1]: (${uConf}, ${sConf})`);
    }

    let urteil: "passt" | "passt_nicht" = rawChoice;
    let widerspruch = false;
    if (sb.harter_ausschluss && rawChoice === "passt") {
      urteil = "passt_nicht";
      widerspruch = true;
    }

    let zurPruefung = uConf < threshold || sConf < threshold;
    if ((urteil === "passt" && scoreVal < 1.0) || (urteil === "passt_nicht" && scoreVal >= 3.0)) {
      zurPruefung = true;
    }

    response.urteil = urteil;
    response.score = round4(scoreVal);
    response.konfidenz = { urteil: round4(uConf), score: round4(sConf) };
    response.widerspruch = widerspruch;
    response.zur_pruefung = zurPruefung;
    response.score_verteilung = extractScoreVerteilung(ansScore.probabilities);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    response.fehler = `Fehler bei Standortbewertung: ${msg}`;
  }

  return response;
}

export async function bewerteStandort(
  env: WorkerEnv,
  kandidatId: string,
  profil = "paketstation_m",
  extraBelege?: DokumentBeleg[] | null,
): Promise<BewertungResult> {
  const sb = buildSteckbrief(kandidatId, profil);
  return runDecisionForSteckbrief(env, sb, extraBelege);
}

export async function bewertePin(
  env: WorkerEnv,
  lat: number,
  lon: number,
  radiusM = 400.0,
  profil = "paketstation_m",
): Promise<BewertungResult> {
  const pin = pruefePin(lat, lon, radiusM);
  const treffer = pin.direkter_treffer;
  if (treffer && treffer.abstand_m <= 45.0) {
    const res = await bewerteStandort(env, treffer.kandidat_id, profil);
    res.pin_koordinaten = {
      lat: pin.lat,
      lon: pin.lon,
      radius_m: pin.radius_m,
      direkter_treffer: treffer,
    };
    return res;
  }

  const sb = buildPinSteckbrief(pin, profil);
  sb.wirtschaftlichkeit = berechnePinWirtschaftlichkeit(pin);
  const res = await runDecisionForSteckbrief(env, sb);
  res.pin_koordinaten = {
    lat: pin.lat,
    lon: pin.lon,
    radius_m: pin.radius_m,
    direkter_treffer: null,
  };
  return res;
}

export interface BatchStandortItem {
  kandidat_id?: unknown;
  name?: unknown;
  lat?: unknown;
  lon?: unknown;
}

export async function bewerteStandorteBatch(
  env: WorkerEnv,
  standorte: BatchStandortItem[],
  profil = "paketstation_m",
  radiusM = 400.0,
): Promise<Record<string, BewertungResult>> {
  const validItems = standorte.filter((item) => String(item.kandidat_id ?? "").trim().length > 0);
  const results = new Map<string, BewertungResult>();
  let cursor = 0;

  const workerCount = Math.min(5, validItems.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < validItems.length) {
      const idx = cursor++;
      const item = validItems[idx]!;
      const kid = String(item.kandidat_id ?? "").trim().toUpperCase();
      try {
        let res: BewertungResult;
        if (kid.startsWith("PIN") && item.lat != null && item.lon != null) {
          res = await bewertePin(env, Number(item.lat), Number(item.lon), radiusM, profil);
        } else {
          res = await bewerteStandort(env, kid, profil);
        }
        results.set(kid, res);
      } catch (err) {
        results.set(kid, {
          kandidat_id: kid,
          name: String(item.name ?? kid),
          profil,
          urteil: null,
          score: null,
          konfidenz: { urteil: 0.0, score: 0.0 },
          widerspruch: false,
          zur_pruefung: false,
          harter_ausschluss: false,
          ausschlussgrund: null,
          offene_punkte: [],
          belege: [],
          dokumentbelege: [],
          score_verteilung: {},
          score_rubrik: [...QUESTIONS_RUBRIK_1.eignung_score.criteria],
          wirtschaftlichkeit: null,
          modell: (env.DECISION_MODEL || "gemini-decision-1").trim(),
          rubrik_version: (env.RUBRIK_VERSION || "1").trim(),
          fehler: `Fehler bei Batch-Bewertung für ${kid}: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
  });

  await Promise.all(workers);

  const ordered: Record<string, BewertungResult> = {};
  for (const item of validItems) {
    const kid = String(item.kandidat_id ?? "").trim().toUpperCase();
    const hit = results.get(kid);
    if (hit) ordered[kid] = hit;
  }
  return ordered;
}

interface InteractionContentAnnotation {
  type?: string;
  file_name?: string;
  document_uri?: string;
  source?: string;
  custom_metadata?: Record<string, unknown>;
}

interface InteractionContentBlock {
  text?: string;
  annotations?: InteractionContentAnnotation[];
}

interface InteractionStep {
  type?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  content?: InteractionContentBlock | InteractionContentBlock[];
}

interface InteractionApiResponse {
  steps?: InteractionStep[];
  output_text?: string;
  error?: { message?: string };
}

function extractModelTexts(interaction: InteractionApiResponse): string {
  const parts: string[] = [];
  for (const step of interaction.steps ?? []) {
    if (step.type !== "model_output") continue;
    const blocks = Array.isArray(step.content) ? step.content : step.content ? [step.content] : [];
    for (const b of blocks) {
      if (typeof b.text === "string" && b.text.trim()) {
        parts.push(b.text.trim());
      }
    }
  }
  const joined = parts.join("\n").trim();
  if (joined) return joined;
  return typeof interaction.output_text === "string" ? interaction.output_text.trim() : "";
}

function extractFileCitations(interaction: InteractionApiResponse): DokumentBeleg[] {
  const citations: DokumentBeleg[] = [];
  const seen = new Set<string>();
  for (const step of interaction.steps ?? []) {
    if (step.type !== "model_output") continue;
    const blocks = Array.isArray(step.content) ? step.content : step.content ? [step.content] : [];
    for (const b of blocks) {
      for (const ann of b.annotations ?? []) {
        if (ann.type !== "file_citation") continue;
        const fname = String(ann.file_name ?? ann.document_uri ?? "");
        const source = String(ann.source ?? "");
        const meta = ann.custom_metadata ?? {};
        const key = `${fname}::${source.slice(0, 120)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        citations.push({
          file_name: fname,
          source,
          custom_metadata: meta,
          quelle_id: String(meta.quelle_id ?? (fname || "File Search")),
          status: String(meta.status ?? "hinweis"),
        });
      }
    }
  }
  return citations;
}

async function callInteractions(
  apiKey: string,
  body: Record<string, unknown>,
): Promise<{ ok: true; data: InteractionApiResponse } | { ok: false; status: number; message: string }> {
  try {
    const res = await fetch(INTERACTIONS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
        "Api-Revision": INTERACTIONS_API_REVISION,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    let parsed: InteractionApiResponse = {};
    try {
      parsed = JSON.parse(text) as InteractionApiResponse;
    } catch {
      parsed = { error: { message: text.slice(0, 200) } };
    }
    if (!res.ok) {
      return { ok: false, status: res.status, message: parsed.error?.message || `HTTP ${res.status}` };
    }
    return { ok: true, data: parsed };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, status: 504, message: msg };
  }
}

export type ToolInterpretResult =
  | { type: "function_call"; modell: string; arguments: Record<string, unknown> }
  | { type: "rueckfrage"; modell: string; nachricht: string };

async function callInteractionWithTool(
  env: WorkerEnv,
  prompt: string,
  systemInstruction: string,
  tool: { readonly name: string },
  fallbackMsg: string,
): Promise<ToolInterpretResult> {
  const apiKey = getApiKey(env);
  if (!apiKey) {
    throw new Error("Kein Gemini-API-Schlüssel gesetzt. Bitte nutze die lokale Berechnung ohne KI.");
  }

  let lastErr = "Unbekannter Fehler";
  for (const model of getModelCandidates(env)) {
    const call = await callInteractions(apiKey, {
      model,
      input: prompt,
      system_instruction: systemInstruction,
      tools: [tool],
    });
    if (!call.ok) {
      lastErr = `${model}: ${call.message}`;
      if (isFallbackHttpStatus(call.status)) continue;
      throw new Error(lastErr);
    }

    const fcStep = (call.data.steps ?? []).find(
      (s) => s.type === "function_call" && s.name === tool.name,
    );
    if (fcStep) {
      return {
        type: "function_call",
        modell: model,
        arguments: fcStep.arguments ?? {},
      };
    }

    const msg = extractModelTexts(call.data);
    return {
      type: "rueckfrage",
      modell: model,
      nachricht: msg || fallbackMsg,
    };
  }

  throw new Error(`Alle generativen Modelle nicht erreichbar: ${lastErr}`);
}

export async function interpretRankingAuftrag(
  env: WorkerEnv,
  auftrag: string,
): Promise<ToolInterpretResult> {
  return callInteractionWithTool(
    env,
    auftrag,
    FUNCTION_CALL_SYSTEM_INSTRUCTION,
    RANK_NETWORK_TOOL,
    "Der Auftrag ist für das Live-Ranking nicht eindeutig. Bitte nenne ein Flächen- und Einwohnergewicht (z. B. 20 % Fläche und 80 % Einwohner; die 5 Standorte bleiben in Version 1 fest).",
  );
}

export async function interpretLiveSearchAuftrag(
  env: WorkerEnv,
  auftrag: string,
): Promise<ToolInterpretResult> {
  return callInteractionWithTool(
    env,
    auftrag,
    LIVE_SEARCH_SYSTEM_INSTRUCTION,
    SEARCH_HUBS_TOOL,
    "Ich habe den Suchwunsch noch nicht eindeutig verstanden. Beispiel: 'Finde mir 4 Standorte für möglichst viele Einwohner' oder 'Wo passen 3 große Micro-Depots?'.",
  );
}

export async function queryFileSearch(
  env: WorkerEnv,
  prompt: string,
  kandidatId?: string | null,
  includeAllg = true,
): Promise<{
  ok: boolean;
  text: string;
  belege: DokumentBeleg[];
  api_mode: string | null;
  modell: string | null;
  fehler: string | null;
}> {
  const storeId = (env.FILE_SEARCH_STORE_ID || "").trim();
  const apiKey = getApiKey(env);
  if (!storeId) {
    return {
      ok: false,
      text: "",
      belege: [],
      api_mode: null,
      modell: null,
      fehler: "File Search Store ist nicht konfiguriert.",
    };
  }
  if (!apiKey) {
    return {
      ok: false,
      text: "",
      belege: [],
      api_mode: null,
      modell: null,
      fehler: "Kein Gemini-API-Schlüssel gefunden.",
    };
  }

  let metadataFilter: string | undefined;
  if (kandidatId && includeAllg) {
    metadataFilter = `kandidat_id="${kandidatId}" OR kandidat_id="ALLG"`;
  } else if (kandidatId) {
    metadataFilter = `kandidat_id="${kandidatId}"`;
  } else if (includeAllg) {
    metadataFilter = 'kandidat_id="ALLG"';
  }

  let lastErr = "Unbekannter File-Search-Fehler";
  for (const model of getModelCandidates(env)) {
    const tool: Record<string, unknown> = {
      type: "file_search",
      file_search_store_names: [storeId],
    };
    if (metadataFilter) tool.metadata_filter = metadataFilter;

    let call = await callInteractions(apiKey, {
      model,
      input: prompt,
      system_instruction: RAG_SYSTEM_INSTRUCTION,
      tools: [tool],
    });

    if (
      !call.ok &&
      metadataFilter &&
      metadataFilter.includes("OR") &&
      call.message.toLowerCase().includes("filter")
    ) {
      const simpleTool: Record<string, unknown> = {
        type: "file_search",
        file_search_store_names: [storeId],
      };
      if (kandidatId) simpleTool.metadata_filter = `kandidat_id="${kandidatId}"`;
      call = await callInteractions(apiKey, {
        model,
        input: prompt,
        system_instruction: RAG_SYSTEM_INSTRUCTION,
        tools: [simpleTool],
      });
    }

    if (!call.ok) {
      lastErr = `${model}: ${call.message}`;
      if (isFallbackHttpStatus(call.status)) continue;
      break;
    }

    const text = stripForbiddenLines(extractModelTexts(call.data));
    const citations = extractFileCitations(call.data);
    return {
      ok: true,
      text,
      belege: citations,
      api_mode: "interactions",
      modell: model,
      fehler: null,
    };
  }

  return {
    ok: false,
    text: "",
    belege: [],
    api_mode: null,
    modell: null,
    fehler: lastErr,
  };
}

export async function fetchDokumentbelegeForStandort(
  env: WorkerEnv,
  kandidatId: string,
): Promise<DokumentBeleg[]> {
  const kid = kandidatId.trim().toUpperCase();
  const prompt =
    `Nenne die wichtigsten belegten Standortfakten, Konflikte und offenen Prüfpunkte ` +
    `für Kandidat ${kid} in höchstens 4 knappen Stichpunkten mit Quellenstatus.`;
  const res = await queryFileSearch(env, prompt, kid, true);
  if (!res.ok || !res.text) return [];
  return [
    {
      quelle_id: `File Search (${res.modell}/${res.api_mode})`,
      status: "hinweis",
      auszug: res.text,
      zitate: res.belege,
    },
  ];
}

export async function erlaeutereRanking(
  env: WorkerEnv,
  auftrag: string,
  rankingResult: RankingBaselineResult,
): Promise<ErlaeuterungResult> {
  const rangfolge = rankingResult.rangfolge;
  const gewichte = rankingResult.gewichte;
  const top1 = rangfolge[0];
  if (!top1) {
    return {
      text: "Keine Rangfolge berechnet (ohne Dokumentbelege).",
      belege: [],
      mit_dokumentbelegen: false,
      api_mode: null,
      modell: null,
      hinweis: "ohne Dokumentbelege",
    };
  }
  const top2 = rangfolge[1];
  const aw = gewichte.area_weight;
  const pw = gewichte.population_weight;

  const factLines = [
    `- Nutzerauftrag: ${auftrag}`,
    `- Gewichtung: ${aw} % Fläche, ${pw} % Einwohner`,
    `- Rang 1 (neu): ${top1.name} (${top1.kandidat_id}), vorher Rang ${top1.alter_rang}, ` +
      `Beitrag ${Math.round(top1.beitrag_pp * 10) / 10} Pp. ` +
      `(Flächenverlust ${Math.round(top1.flaechenverlust_pp * 100) / 100} Pp., ` +
      `Einwohnerverlust ${Math.round(top1.einwohnerverlust_pp * 100) / 100} Pp.), ` +
      `offene Punkte: ${top1.offene_punkte_kurz}`,
  ];
  if (top2) {
    factLines.push(
      `- Rang 2 (neu): ${top2.name} (${top2.kandidat_id}), vorher Rang ${top2.alter_rang}, ` +
        `Beitrag ${Math.round(top2.beitrag_pp * 10) / 10} Pp. ` +
        `(Flächenverlust ${Math.round(top2.flaechenverlust_pp * 100) / 100} Pp., ` +
        `Einwohnerverlust ${Math.round(top2.einwohnerverlust_pp * 100) / 100} Pp.)`,
    );
  }

  const prompt =
    "Erkläre das berechnete Live-Ranking knapp und sachlich in 3 bis 5 deutschen Sätzen.\n" +
    "Schreibe natürlichen, flüssigen deutschen Text ohne eckige Klammern und ohne technische Feldnamen.\n" +
    "Nutze ausschließlich diese berechneten Fakten und belege Standortfakten sowie offene Prüfpunkte " +
    "für Platz 1 über File Search:\n" +
    factLines.join("\n") +
    "\nWichtig: Stelle Eigentum, Verfügbarkeit, Baurecht und Strom immer als offen dar. " +
    "Weise auf FNP-Hinweise oder den Unterschied zwischen ALKIS (amtlich) und OSM (Hinweis) hin, " +
    "sofern im Dokument belegt.";

  const ragRes = await queryFileSearch(env, prompt, top1.kandidat_id, true);
  if (ragRes.ok && ragRes.text) {
    return {
      text: cleanBracketKeys(ragRes.text),
      belege: ragRes.belege,
      mit_dokumentbelegen: ragRes.belege.length > 0,
      api_mode: ragRes.api_mode,
      modell: ragRes.modell,
      hinweis: ragRes.belege.length > 0 ? null : "ohne Dokumentbelege",
    };
  }

  const parts = [
    `Bei ${aw} % Flächengewicht und ${pw} % Einwohnergewicht liegt ${top1.name} (${top1.kandidat_id}) ` +
      `mit ${top1.beitrag_pp_anzeige.toFixed(1)} Prozentpunkten Abdeckungsbeitrag auf Rang ${top1.rang} ` +
      `(Flächenverlust ${top1.flaechenverlust_pp.toFixed(1)} Pp., Einwohnerverlust ${top1.einwohnerverlust_pp.toFixed(1)} Pp.).`,
  ];
  if (top2) {
    parts.push(`Dahinter folgt ${top2.name} (${top2.kandidat_id}) mit ${top2.beitrag_pp_anzeige.toFixed(1)} Pp.`);
  }
  parts.push(`Offene Prüfpunkte am Spitzenstandort: ${top1.offene_punkte_kurz} (Hinweis: Erläuterung ohne Dokumentbelege).`);

  return {
    text: parts.join(" "),
    belege: [],
    mit_dokumentbelegen: false,
    api_mode: null,
    modell: null,
    hinweis: "ohne Dokumentbelege",
  };
}

export async function erlaeutereLiveSuche(
  env: WorkerEnv,
  auftrag: string,
  searchResult: SearchHubsResult,
): Promise<ErlaeuterungResult> {
  const standorte = searchResult.standorte;
  const netz = searchResult.netz;
  const top1 = standorte[0];
  if (!top1) {
    return {
      text: "Mit den gewählten Kriterien wurden keine geeigneten Flächen gefunden.",
      belege: [],
      mit_dokumentbelegen: false,
      api_mode: null,
      modell: null,
      hinweis: "ohne Dokumentbelege",
    };
  }

  const top2 = standorte[1];
  const quelleText = top1.quelle_amtlich
    ? "amtliches Kataster (ALKIS/RVR)"
    : "OpenStreetMap- bzw. Pin-Hinweis (nicht amtlich)";
  const offeneText =
    top1.offene_punkte.join(", ") || "Eigentum, Verfügbarkeit, Baurecht, Stromanschluss";
  const fnpText = top1.fnp ? ` Flächennutzungsplan: ${top1.fnp}.` : "";

  const factLines = [
    `- Nutzerauftrag: ${auftrag}`,
    `- Suchfokus: ${netz.fokus_label}`,
    `- Ausgewählte Standorte: ${netz.k_gewaehlt} aus ${netz.kandidaten_im_pool} geeigneten Flächen`,
    `- Gesamtabdeckung: ${netz.abdeckung_flaeche_pct} % der Innenstadtfläche und ${netz.abdeckung_einwohner_pct} % der Einwohner (Radius ${netz.radius_m} m, Mindestabstand ${netz.min_abstand_m} m)`,
    `- Spitzenstandort (Rang 1): ${top1.name} (${top1.kandidat_id}), ` +
      `Fläche ${top1.flaeche_m2 ?? "unbekannt"} m², ${top1.einwohner_400m} Einwohner im Umkreis, ` +
      `Abdeckungsbeitrag ${top1.beitrag_pp_anzeige} Prozentpunkte, Datengrundlage: ${quelleText}.${fnpText} ` +
      `Offene Prüfpunkte: ${offeneText}`,
  ];
  if (top2) {
    factLines.push(
      `- Platz 2: ${top2.name} (${top2.kandidat_id}), Abdeckungsbeitrag ${top2.beitrag_pp_anzeige} Prozentpunkte`,
    );
  }

  const prompt =
    "Erkläre das dynamisch berechnete Hub-Netz knapp und sachlich in 3 bis 4 deutschen Sätzen.\n" +
    "Schreibe natürlichen, flüssigen deutschen Text ohne eckige Klammern und ohne technische Feldnamen.\n" +
    "Nutze ausschließlich diese berechneten Fakten und belege offene Prüfpunkte und Quellenregeln über File Search:\n" +
    factLines.join("\n") +
    "\nWichtig: Stelle Eigentum, Verfügbarkeit, Baurecht und Stromanschluss immer als offen dar. " +
    "Benenne den Unterschied zwischen amtlichen Daten (ALKIS/RVR/Zensus) und OSM-Hinweisen.";

  const filterKid = top1.kandidat_id.startsWith("C-") ? top1.kandidat_id : null;
  const ragRes = await queryFileSearch(env, prompt, filterKid, true);
  if (ragRes.ok && ragRes.text) {
    return {
      text: cleanBracketKeys(ragRes.text),
      belege: ragRes.belege,
      mit_dokumentbelegen: ragRes.belege.length > 0,
      api_mode: ragRes.api_mode,
      modell: ragRes.modell,
      hinweis: ragRes.belege.length > 0 ? null : "ohne Dokumentbelege",
    };
  }

  const offeneKurz =
    top1.offene_punkte.slice(0, 4).join(", ") || "Eigentum, Verfügbarkeit, Baurecht, Strom";
  return {
    text:
      `Aus ${netz.kandidaten_im_pool} passenden Flächen wählt die Live-Suche ${netz.k_gewaehlt} Standorte, ` +
      `die ${netz.abdeckung_flaeche_pct} % der Innenstadtfläche und ${netz.abdeckung_einwohner_pct} % der Einwohner ` +
      `im ${netz.radius_m}-m-Radius abdecken. Auf Rang 1 liegt ${top1.name} (${top1.kandidat_id}) ` +
      `mit ${top1.beitrag_pp_anzeige} Pp. Beitrag. Offene Prüfpunkte am Spitzenstandort: ${offeneKurz} ` +
      `(Hinweis: ohne Dokumentbelege).`,
    belege: [],
    mit_dokumentbelegen: false,
    api_mode: null,
    modell: null,
    hinweis: "ohne Dokumentbelege",
  };
}
