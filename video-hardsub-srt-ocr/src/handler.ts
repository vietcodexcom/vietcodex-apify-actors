import type { IncomingMessage, ServerResponse } from "node:http";

export const DEFAULT_VIETCODEX_API_URL = "https://api.vietcodex.com";
export const EVENT_VIDEO_MINUTE_PROCESSED = "video-minute-processed";

const ALLOWED_LANGUAGES = new Set(["auto", "zh", "vi", "en"]);
const DEFAULT_POLL_INTERVAL_MS = 2_000;
const DEFAULT_MAX_POLL_ATTEMPTS = 180;
const MAX_REQUEST_BODY_BYTES = 64 * 1024;

export type VideoLanguage = "auto" | "zh" | "vi" | "en";

export interface VideoHardsubInput {
  videoUrl?: string;
  language?: string;
  maxChargeUsd?: number;
}

export interface VideoHardsubOutput {
  videoUrl: string;
  language: string;
  durationSec: number;
  numSegments: number;
  srt: string;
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
  pushData: (item: VideoHardsubOutput) => Promise<unknown>;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  sleepImpl?: (ms: number) => Promise<void>;
  requestId?: string;
}

interface GatewayVideoResult {
  srt: string;
  num_segments?: number;
  duration_sec?: number;
  language?: string;
}

interface GatewayJobResponse {
  job_id?: string;
  status?: string;
  result?: GatewayVideoResult;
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

export function validateVideoInput(input: VideoHardsubInput | null | undefined): {
  videoUrl: string;
  language: VideoLanguage;
  maxChargeUsd?: number;
} {
  if (!input || typeof input !== "object") {
    throw new InputValidationError("Actor input must be a JSON object with a valid HTTPS videoUrl.");
  }

  const rawUrl = typeof input.videoUrl === "string" ? input.videoUrl.trim() : "";
  if (!rawUrl) {
    throw new InputValidationError("videoUrl is required and must be a valid HTTPS URL.");
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new InputValidationError("videoUrl must be a valid HTTPS URL.");
  }

  if (parsed.protocol !== "https:" || !parsed.hostname) {
    throw new InputValidationError("videoUrl must use the HTTPS protocol (https://...).");
  }

  const rawLang = typeof input.language === "string" ? input.language.trim() : "auto";
  const language = rawLang || "auto";
  if (!ALLOWED_LANGUAGES.has(language)) {
    throw new InputValidationError(
      `Unsupported language "${language}". Expected one of: auto, zh, vi, en.`,
    );
  }

  if (input.maxChargeUsd !== undefined) {
    if (typeof input.maxChargeUsd !== "number" || !Number.isFinite(input.maxChargeUsd) || input.maxChargeUsd <= 0) {
      throw new InputValidationError("maxChargeUsd must be a positive number when provided.");
    }
  }

  return {
    videoUrl: parsed.toString(),
    language: language as VideoLanguage,
    maxChargeUsd: input.maxChargeUsd,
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
        headers: {
          "X-Apify-Bridge-Key": bridgeKey,
        },
      });
    } catch (err) {
      throw new GatewayRequestError(
        `Network error polling VietCodex job ${jobId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!pollResponse.ok) {
      throw new GatewayRequestError(
        `VietCodex job poll failed (${await parseErrorDetail(pollResponse)})`,
        pollResponse.status,
      );
    }

    const payload = (await pollResponse.json()) as GatewayJobResponse;
    const status = String(payload.status ?? "").toUpperCase();

    if (status === "DONE") {
      return payload;
    }
    if (status === "FAILED" || status === "TIMEOUT") {
      const reason = payload.error_message ?? payload.error_code ?? status;
      throw new GatewayRequestError(`VietCodex job ${jobId} ${status}: ${reason}`);
    }
    if (status !== "QUEUED" && status !== "PROCESSING" && status !== "") {
      throw new GatewayRequestError(`Unexpected VietCodex job ${jobId} status: ${status}`);
    }
  }

  throw new GatewayRequestError(`Timed out polling VietCodex job ${jobId} after ${maxPollAttempts} attempts.`);
}

export async function processVideoHardsub(
  input: VideoHardsubInput | null | undefined,
  deps: HandlerDeps,
): Promise<VideoHardsubOutput> {
  const validated = validateVideoInput(input);

  const bridgeKey = (deps.bridgeKey ?? process.env.VIETCODEX_APIFY_BRIDGE_KEY ?? "").trim();
  if (!bridgeKey) {
    throw new GatewayRequestError("Missing VIETCODEX_APIFY_BRIDGE_KEY environment variable.");
  }

  const apiUrl = (deps.apiUrl ?? process.env.VIETCODEX_API_URL ?? DEFAULT_VIETCODEX_API_URL).replace(/\/+$/, "");
  const fetchImpl = deps.fetchImpl ?? fetch;
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const maxPollAttempts = deps.maxPollAttempts ?? DEFAULT_MAX_POLL_ATTEMPTS;
  const sleepImpl = deps.sleepImpl ?? defaultSleep;

  let submitResponse: Response;
  try {
    submitResponse = await fetchImpl(`${apiUrl}/v1/video/hardsub-srt`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Apify-Bridge-Key": bridgeKey,
      },
      body: JSON.stringify({
        video_url: validated.videoUrl,
        language: validated.language,
      }),
    });
  } catch (err) {
    throw new GatewayRequestError(
      `Network error submitting job to VietCodex gateway: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!submitResponse.ok) {
    throw new GatewayRequestError(
      `VietCodex gateway rejected video hardsub request (${await parseErrorDetail(submitResponse)})`,
      submitResponse.status,
    );
  }

  const initialPayload = (await submitResponse.json()) as GatewayJobResponse;
  const jobId = String(initialPayload.job_id ?? "").trim();
  if (!jobId) {
    throw new GatewayRequestError("VietCodex gateway response missing job_id.");
  }

  let finalPayload = initialPayload;
  const initialStatus = String(initialPayload.status ?? "").toUpperCase();

  if (initialStatus === "FAILED" || initialStatus === "TIMEOUT") {
    const reason = initialPayload.error_message ?? initialPayload.error_code ?? initialStatus;
    throw new GatewayRequestError(`VietCodex job ${jobId} ${initialStatus}: ${reason}`);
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
  if (!result || typeof result.srt !== "string") {
    throw new GatewayRequestError(`VietCodex job ${jobId} completed without SRT result payload.`);
  }

  const durationSec =
    typeof result.duration_sec === "number" && Number.isFinite(result.duration_sec) && result.duration_sec > 0
      ? result.duration_sec
      : 0;
  const minutesToCharge = Math.max(1, Math.ceil(durationSec / 60));

  await deps.charge({
    eventName: EVENT_VIDEO_MINUTE_PROCESSED,
    count: minutesToCharge,
    ...(deps.requestId ? { requestId: deps.requestId } : {}),
  });

  const output: VideoHardsubOutput = {
    videoUrl: validated.videoUrl,
    language: typeof result.language === "string" && result.language.trim() ? result.language : validated.language,
    durationSec,
    numSegments:
      typeof result.num_segments === "number" && Number.isFinite(result.num_segments) ? result.num_segments : 0,
    srt: result.srt,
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
  if (!raw) {
    throw new InputValidationError("Request body must not be empty.");
  }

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
      sendJson(res, 200, {
        status: "ok",
        actor: "video-hardsub-srt-ocr",
        standby: true,
      });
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
        const body = (await readJsonBody(req)) as VideoHardsubInput;
        // Standby HTTP responses return results directly; never push caller data to a shared dataset.
        const output = await processVideoHardsub(body, {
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
