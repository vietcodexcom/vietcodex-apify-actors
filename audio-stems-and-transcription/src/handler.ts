import type { IncomingMessage, ServerResponse } from "node:http";

export const DEFAULT_VIETCODEX_API_URL = "https://api.vietcodex.com";
export const EVENT_AUDIO_TRANSCRIBED = "audio-minute-transcribed";
export const EVENT_AUDIO_SEPARATED = "audio-minute-separated";

const MAX_BILLABLE_MINUTES = 60;
const DEFAULT_POLL_INTERVAL_MS = 2_000;
const DEFAULT_MAX_POLL_ATTEMPTS = 240;
const MAX_REQUEST_BODY_BYTES = 64 * 1024;

export type AudioMode = "transcribe" | "separate_stems";

export interface AudioActorInput {
  audioUrl?: string;
  mode?: AudioMode;
  language?: string;
  outputFormat?: "srt" | "vtt" | "text" | "json";
  stems?: "2stems" | "4stems";
}

export interface AudioActorOutput {
  audioUrl: string;
  mode: AudioMode;
  durationSec: number;
  billedMinutes: number;
  language?: string;
  text?: string;
  srt?: string;
  vtt?: string;
  segments?: unknown[];
  srtUrl?: string | null;
  vttUrl?: string | null;
  stemsUrls?: Record<string, string>;
  jobId: string;
}

export interface ChargeParams {
  eventName: string;
  count: number;
  requestId?: string;
}

export interface HandlerDeps {
  apiUrl?: string;
  bridgeKey?: string;
  fetchImpl?: typeof fetch;
  charge: (params: ChargeParams) => Promise<unknown>;
  pushData: (item: AudioActorOutput) => Promise<unknown>;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  sleepImpl?: (ms: number) => Promise<void>;
  requestId?: string;
}

interface GatewayJobResponse {
  job_id?: string;
  status?: string;
  result?: Record<string, unknown>;
  error_code?: string;
  error_message?: string;
  detail?: string;
}

export class InputValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InputValidationError";
  }
}

export class GatewayRequestError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = "GatewayRequestError";
    this.statusCode = statusCode;
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function validateAudioInput(input: AudioActorInput | null | undefined): {
  audioUrl: string;
  mode: AudioMode;
  language: string;
  outputFormat: "srt" | "vtt" | "text" | "json";
  stems: "2stems" | "4stems";
} {
  if (!input || typeof input !== "object") {
    throw new InputValidationError("Actor input must be a JSON object with a valid HTTPS audioUrl.");
  }

  const rawUrl = typeof input.audioUrl === "string" ? input.audioUrl.trim() : "";
  if (!rawUrl) {
    throw new InputValidationError("audioUrl is required and must be a valid HTTPS URL.");
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new InputValidationError("audioUrl must be a valid HTTPS URL.");
  }

  if (parsed.protocol !== "https:" || !parsed.hostname) {
    throw new InputValidationError("audioUrl must use the HTTPS protocol (https://...).");
  }

  const mode = input.mode ?? "transcribe";
  if (mode !== "transcribe" && mode !== "separate_stems") {
    throw new InputValidationError("mode must be either 'transcribe' or 'separate_stems'.");
  }

  const outputFormat = input.outputFormat ?? "srt";
  if (!["srt", "vtt", "text", "json"].includes(outputFormat)) {
    throw new InputValidationError("outputFormat must be one of: srt, vtt, text, json.");
  }

  const stems = input.stems ?? "2stems";
  if (stems !== "2stems" && stems !== "4stems") {
    throw new InputValidationError("stems must be either '2stems' or '4stems'.");
  }

  const language = typeof input.language === "string" && input.language.trim() ? input.language.trim() : "auto";

  return {
    audioUrl: parsed.toString(),
    mode,
    language,
    outputFormat,
    stems,
  };
}

async function parseErrorDetail(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text) return `HTTP ${response.status}`;
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const detail = parsed.error_message ?? parsed.detail ?? parsed.message ?? parsed.error;
      if (typeof detail === "string" && detail.trim()) {
        return `HTTP ${response.status}: ${detail.trim()}`;
      }
    } catch {
      // plain text fallback
    }
    return `HTTP ${response.status}: ${text.slice(0, 300)}`;
  } catch {
    return `HTTP ${response.status}`;
  }
}

async function pollUntilTerminal(
  apiUrl: string,
  jobId: string,
  bridgeKey: string,
  fetchImpl: typeof fetch,
  pollIntervalMs: number,
  maxPollAttempts: number,
  sleepImpl: (ms: number) => Promise<void>,
): Promise<GatewayJobResponse> {
  for (let attempt = 0; attempt < maxPollAttempts; attempt += 1) {
    await sleepImpl(pollIntervalMs);
    let pollResponse: Response;
    try {
      pollResponse = await fetchImpl(`${apiUrl}/v1/jobs/${encodeURIComponent(jobId)}`, {
        method: "GET",
        headers: { "X-Apify-Bridge-Key": bridgeKey },
      });
    } catch (err) {
      throw new GatewayRequestError(
        `Network error polling Vietcodex job ${jobId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!pollResponse.ok) {
      throw new GatewayRequestError(
        `Vietcodex job poll failed (${await parseErrorDetail(pollResponse)})`,
        pollResponse.status,
      );
    }

    const payload = (await pollResponse.json()) as GatewayJobResponse;
    const status = String(payload.status ?? "").toUpperCase();
    if (status === "DONE") return payload;
    if (status === "FAILED" || status === "TIMEOUT") {
      throw new GatewayRequestError(
        `Vietcodex job ${jobId} ${status}: ${payload.error_message ?? payload.error_code ?? status}`,
      );
    }
    if (status !== "QUEUED" && status !== "PROCESSING" && status !== "") {
      throw new GatewayRequestError(`Unexpected Vietcodex job ${jobId} status: ${status}`);
    }
  }
  throw new GatewayRequestError(`Timed out polling Vietcodex job ${jobId} after ${maxPollAttempts} attempts.`);
}

export async function processAudioJob(
  input: AudioActorInput | null | undefined,
  deps: HandlerDeps,
): Promise<AudioActorOutput> {
  const validated = validateAudioInput(input);
  const bridgeKey = (deps.bridgeKey ?? process.env.VIETCODEX_APIFY_BRIDGE_KEY ?? "").trim();
  if (!bridgeKey) {
    throw new GatewayRequestError("Missing VIETCODEX_APIFY_BRIDGE_KEY environment variable.");
  }

  const apiUrl = (deps.apiUrl ?? process.env.VIETCODEX_API_URL ?? DEFAULT_VIETCODEX_API_URL).replace(/\/+$/, "");
  const fetchImpl = deps.fetchImpl ?? fetch;
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const maxPollAttempts = deps.maxPollAttempts ?? DEFAULT_MAX_POLL_ATTEMPTS;
  const sleepImpl = deps.sleepImpl ?? defaultSleep;

  const endpoint =
    validated.mode === "separate_stems" ? "/v1/audio/separate-stems" : "/v1/audio/transcribe";
  const body =
    validated.mode === "separate_stems"
      ? { audio_url: validated.audioUrl, stems: validated.stems }
      : {
          audio_url: validated.audioUrl,
          language: validated.language,
          output_format: validated.outputFormat,
        };

  let submitResponse: Response;
  try {
    submitResponse = await fetchImpl(`${apiUrl}${endpoint}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Apify-Bridge-Key": bridgeKey,
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new GatewayRequestError(
      `Network error submitting job to Vietcodex gateway: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!submitResponse.ok) {
    throw new GatewayRequestError(
      `Vietcodex gateway rejected audio request (${await parseErrorDetail(submitResponse)})`,
      submitResponse.status,
    );
  }

  const initialPayload = (await submitResponse.json()) as GatewayJobResponse;
  const jobId = String(initialPayload.job_id ?? "").trim();
  if (!jobId) {
    throw new GatewayRequestError("Vietcodex gateway response missing job_id.");
  }

  let finalPayload = initialPayload;
  const initialStatus = String(initialPayload.status ?? "").toUpperCase();
  if (initialStatus === "FAILED" || initialStatus === "TIMEOUT") {
    throw new GatewayRequestError(
      `Vietcodex job ${jobId} ${initialStatus}: ${initialPayload.error_message ?? initialPayload.error_code ?? initialStatus}`,
    );
  }
  if (initialStatus !== "DONE") {
    finalPayload = await pollUntilTerminal(
      apiUrl,
      jobId,
      bridgeKey,
      fetchImpl,
      pollIntervalMs,
      maxPollAttempts,
      sleepImpl,
    );
  }

  const result = finalPayload.result;
  if (!result || typeof result !== "object") {
    throw new GatewayRequestError(`Vietcodex job ${jobId} completed without audio result.`);
  }

  const rawDuration = Number(result.duration_sec ?? 60);
  const durationSec = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 60;
  const billedMinutes = Math.min(MAX_BILLABLE_MINUTES, Math.max(1, Math.ceil(durationSec / 60)));

  const eventName =
    validated.mode === "separate_stems" ? EVENT_AUDIO_SEPARATED : EVENT_AUDIO_TRANSCRIBED;
  await deps.charge({
    eventName,
    count: billedMinutes,
    ...(deps.requestId ? { requestId: deps.requestId } : {}),
  });

  const stemsUrls =
    result.stems_urls && typeof result.stems_urls === "object"
      ? (result.stems_urls as Record<string, string>)
      : undefined;

  const output: AudioActorOutput = {
    audioUrl: validated.audioUrl,
    mode: validated.mode,
    durationSec,
    billedMinutes,
    ...(typeof result.language === "string" ? { language: result.language } : {}),
    ...(typeof result.text === "string" ? { text: result.text } : {}),
    ...(typeof result.srt === "string" ? { srt: result.srt } : {}),
    ...(typeof result.vtt === "string" ? { vtt: result.vtt } : {}),
    ...(Array.isArray(result.segments) ? { segments: result.segments } : {}),
    ...(typeof result.srt_url === "string" ? { srtUrl: result.srt_url } : {}),
    ...(typeof result.vtt_url === "string" ? { vttUrl: result.vtt_url } : {}),
    ...(stemsUrls ? { stemsUrls } : {}),
    jobId,
  };

  await deps.pushData(output);
  return output;
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_REQUEST_BODY_BYTES) {
      throw new InputValidationError("Request body exceeds 64 KB limit.");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  if (!raw) throw new InputValidationError("Request body must not be empty.");
  try {
    return JSON.parse(raw);
  } catch {
    throw new InputValidationError("Request body must be valid JSON.");
  }
}

export interface StandbyHandlerDeps extends Omit<HandlerDeps, "requestId" | "pushData"> {
  pushData?: HandlerDeps["pushData"];
  requireRequestId?: boolean;
}

export function createStandbyRequestListener(
  deps: StandbyHandlerDeps,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const method = (req.method ?? "GET").toUpperCase();
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;

    if (method === "GET" && (pathname === "/health" || pathname === "/")) {
      sendJson(res, 200, { status: "ok", actor: "audio-stems-and-transcription", standby: true });
      return;
    }

    if (method === "POST" && (pathname === "/run" || pathname === "/")) {
      const rawHeader = req.headers?.["x-actor-request-id"];
      const requestId = (Array.isArray(rawHeader) ? rawHeader[0] : rawHeader)?.trim() || undefined;
      if (deps.requireRequestId && !requestId) {
        sendJson(res, 400, {
          error: "Missing X-Actor-Request-ID header for multi-tenant Standby request.",
          code: "MISSING_REQUEST_ID",
        });
        return;
      }

      try {
        const body = (await readJsonBody(req)) as AudioActorInput;
        const output = await processAudioJob(body, {
          ...deps,
          requestId,
          pushData: async () => {},
        });
        sendJson(res, 200, output);
      } catch (err) {
        if (err instanceof InputValidationError) {
          sendJson(res, 400, { error: err.message, code: "INVALID_INPUT" });
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        sendJson(res, 502, { error: message, code: "GATEWAY_ERROR" });
      }
      return;
    }

    sendJson(res, 404, { error: `Route not found: ${method} ${pathname}`, code: "NOT_FOUND" });
  };
}
