import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  EVENT_AUDIO_SEPARATED,
  EVENT_AUDIO_TRANSCRIBED,
  InputValidationError,
  createStandbyRequestListener,
  processAudioJob,
  type ChargeParams,
  type AudioActorOutput,
} from "../src/handler.js";

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("transcribe mode submits to /v1/audio/transcribe and charges rounded-up audio minutes", async () => {
  const charges: ChargeParams[] = [];
  const pushed: AudioActorOutput[] = [];
  let pollStep = 0;

  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/v1/audio/transcribe")) {
      return jsonResp({ job_id: "job_asr_1", status: "QUEUED" }, 202);
    }
    pollStep += 1;
    assert.ok(url.endsWith("/v1/jobs/job_asr_1"));
    return jsonResp({
      job_id: "job_asr_1",
      status: "DONE",
      result: {
        duration_sec: 125,
        language: "vi",
        text: "Xin chào Vietcodex",
        srt: "1\n00:00:00,000 --> 00:00:02,000\nXin chào Vietcodex\n",
      },
    });
  };

  const out = await processAudioJob(
    { audioUrl: "https://cdn.example.com/talk.mp3", mode: "transcribe", language: "vi" },
    {
      bridgeKey: "test-key",
      fetchImpl,
      sleepImpl: async () => {},
      charge: async (p) => charges.push(p),
      pushData: async (item) => pushed.push(item),
    },
  );

  assert.equal(pollStep, 1);
  assert.equal(out.billedMinutes, 3);
  assert.deepEqual(charges, [{ eventName: EVENT_AUDIO_TRANSCRIBED, count: 3 }]);
  assert.equal(pushed.length, 1);
  assert.equal(out.text, "Xin chào Vietcodex");
});

test("separate_stems mode submits to /v1/audio/separate-stems and charges audio-minute-separated", async () => {
  const charges: ChargeParams[] = [];

  const fetchImpl: typeof fetch = async (input) => {
    assert.ok(String(input).endsWith("/v1/audio/separate-stems"));
    return jsonResp({
      job_id: "job_stem_1",
      status: "DONE",
      result: {
        duration_sec: 45,
        stems_urls: {
          vocals_url: "https://api.vietcodex.com/v1/artifacts/job_stem_1/vocals.wav?sig=ok",
          instrumental_url: "https://api.vietcodex.com/v1/artifacts/job_stem_1/instrumental.wav?sig=ok",
        },
      },
    });
  };

  const out = await processAudioJob(
    { audioUrl: "https://cdn.example.com/song.mp3", mode: "separate_stems", stems: "2stems" },
    {
      bridgeKey: "test-key",
      fetchImpl,
      charge: async (p) => charges.push(p),
      pushData: async () => {},
    },
  );

  assert.equal(out.billedMinutes, 1);
  assert.deepEqual(charges, [{ eventName: EVENT_AUDIO_SEPARATED, count: 1 }]);
  assert.ok(out.stemsUrls?.vocals_url?.includes("vocals.wav"));
});

test("non-HTTPS audioUrl rejects with InputValidationError and zero charges", async () => {
  let charged = false;
  await assert.rejects(
    () =>
      processAudioJob(
        { audioUrl: "http://insecure.example.com/a.mp3" },
        {
          bridgeKey: "test-key",
          charge: async () => {
            charged = true;
          },
          pushData: async () => {},
        },
      ),
    InputValidationError,
  );
  assert.equal(charged, false);
});

test("multi-tenant Standby listener requires X-Actor-Request-ID and never pushes to shared dataset", async () => {
  let pushed = false;
  const listener = createStandbyRequestListener({
    bridgeKey: "test-key",
    requireRequestId: true,
    fetchImpl: async () =>
      jsonResp({ job_id: "j1", status: "DONE", result: { duration_sec: 30, text: "ok" } }),
    charge: async () => {},
    pushData: async () => {
      pushed = true;
    },
  });

  const req = Readable.from([JSON.stringify({ audioUrl: "https://cdn.example.com/a.mp3" })]) as unknown as IncomingMessage;
  req.method = "POST";
  req.url = "/run";
  req.headers = {};

  let statusCode = 0;
  let body = "";
  const res = {
    writeHead(code: number) {
      statusCode = code;
      return this;
    },
    end(chunk?: string) {
      body = chunk ?? "";
    },
  } as unknown as ServerResponse;

  await listener(req, res);
  assert.equal(statusCode, 400);
  assert.match(body, /MISSING_REQUEST_ID/);
  assert.equal(pushed, false);
});
