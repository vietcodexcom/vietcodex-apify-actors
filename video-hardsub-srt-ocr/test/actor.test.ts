import assert from "node:assert/strict";
import test from "node:test";
import { processVideoHardsub, createStandbyRequestListener } from "../src/handler.js";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("rejects invalid or non-https videoUrl before charging", async () => {
  for (const badUrl of [
    "",
    "   ",
    "http://example.com/video.mp4",
    "ftp://example.com/video.mp4",
    "not-a-url",
    "file:///tmp/video.mp4",
  ]) {
    let fetchCalls = 0;
    let chargeCalls = 0;
    let pushCalls = 0;

    await assert.rejects(
      () =>
        processVideoHardsub(
          { videoUrl: badUrl, language: "auto" },
          {
            apiUrl: "https://api.vietcodex.com",
            bridgeKey: "test-bridge-key",
            fetchImpl: async () => {
              fetchCalls += 1;
              return jsonResponse(200, {});
            },
            charge: async () => {
              chargeCalls += 1;
            },
            pushData: async () => {
              pushCalls += 1;
            },
          },
        ),
      /HTTPS/i,
    );

    assert.equal(fetchCalls, 0, `expected 0 fetch calls for "${badUrl}"`);
    assert.equal(chargeCalls, 0, `expected 0 charge calls for "${badUrl}"`);
    assert.equal(pushCalls, 0, `expected 0 pushData calls for "${badUrl}"`);
  }
});

test("charges rounded-up minutes exactly once on DONE", async () => {
  const fetchLog: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];
  const chargeLog: Array<{ eventName: string; count: number }> = [];
  const pushedItems: unknown[] = [];

  let pollStep = 0;
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    fetchLog.push({
      url,
      method,
      headers,
      body: typeof init?.body === "string" ? init.body : undefined,
    });

    if (method === "POST" && url === "https://api.vietcodex.com/v1/video/hardsub-srt") {
      return jsonResponse(202, {
        job_id: "job_vid_135",
        status: "QUEUED",
      });
    }

    if (method === "GET" && url === "https://api.vietcodex.com/v1/jobs/job_vid_135") {
      pollStep += 1;
      if (pollStep === 1) {
        return jsonResponse(200, {
          job_id: "job_vid_135",
          status: "PROCESSING",
        });
      }
      return jsonResponse(200, {
        job_id: "job_vid_135",
        status: "DONE",
        result: {
          srt: "1\n00:00:01,000 --> 00:00:03,000\nXin chao\n",
          num_segments: 1,
          duration_sec: 135,
          language: "vi",
        },
      });
    }

    throw new Error(`Unexpected fetch: ${method} ${url}`);
  };

  const result = await processVideoHardsub(
    {
      videoUrl: "https://cdn.example.com/clips/sample.mp4",
      language: "auto",
    },
    {
      apiUrl: "https://api.vietcodex.com",
      bridgeKey: "bridge-secret-123",
      fetchImpl: mockFetch,
      charge: async (opts) => {
        chargeLog.push(opts);
      },
      pushData: async (item) => {
        pushedItems.push(item);
      },
      pollIntervalMs: 1,
      sleepImpl: async () => {},
    },
  );

  assert.equal(fetchLog.length, 3);
  assert.equal(fetchLog[0].headers["x-apify-bridge-key"], "bridge-secret-123");
  assert.deepEqual(JSON.parse(fetchLog[0].body ?? "{}"), {
    video_url: "https://cdn.example.com/clips/sample.mp4",
    language: "auto",
  });

  assert.deepEqual(chargeLog, [
    {
      eventName: "video-minute-processed",
      count: 3,
    },
  ]);

  assert.equal(pushedItems.length, 1);
  assert.deepEqual(result, {
    videoUrl: "https://cdn.example.com/clips/sample.mp4",
    language: "vi",
    durationSec: 135,
    numSegments: 1,
    srt: "1\n00:00:01,000 --> 00:00:03,000\nXin chao\n",
    jobId: "job_vid_135",
  });
});

test("never charges when gateway fails or times out", async () => {
  // Case 1: HTTP 502 from POST
  let chargeCalls502 = 0;
  let pushCalls502 = 0;
  await assert.rejects(
    () =>
      processVideoHardsub(
        { videoUrl: "https://cdn.example.com/fail.mp4", language: "zh" },
        {
          apiUrl: "https://api.vietcodex.com",
          bridgeKey: "key",
          fetchImpl: async () => jsonResponse(502, { detail: "Bad Gateway" }),
          charge: async () => {
            chargeCalls502 += 1;
          },
          pushData: async () => {
            pushCalls502 += 1;
          },
        },
      ),
    /502|Gateway/i,
  );
  assert.equal(chargeCalls502, 0);
  assert.equal(pushCalls502, 0);

  // Case 2: Job status FAILED during polling
  let chargeCallsFailed = 0;
  let pushCallsFailed = 0;
  await assert.rejects(
    () =>
      processVideoHardsub(
        { videoUrl: "https://cdn.example.com/broken.mp4", language: "auto" },
        {
          apiUrl: "https://api.vietcodex.com",
          bridgeKey: "key",
          fetchImpl: async (input) => {
            if (String(input).endsWith("/v1/video/hardsub-srt")) {
              return jsonResponse(202, { job_id: "job_fail_1", status: "QUEUED" });
            }
            return jsonResponse(200, {
              job_id: "job_fail_1",
              status: "FAILED",
              error_code: "WORKER_ERROR",
              error_message: "Unsupported codec",
            });
          },
          charge: async () => {
            chargeCallsFailed += 1;
          },
          pushData: async () => {
            pushCallsFailed += 1;
          },
          pollIntervalMs: 1,
          sleepImpl: async () => {},
        },
      ),
    /Unsupported codec|FAILED/i,
  );
  assert.equal(chargeCallsFailed, 0);
  assert.equal(pushCallsFailed, 0);

  // Case 3: Job status TIMEOUT
  let chargeCallsTimeout = 0;
  await assert.rejects(
    () =>
      processVideoHardsub(
        { videoUrl: "https://cdn.example.com/slow.mp4", language: "auto" },
        {
          apiUrl: "https://api.vietcodex.com",
          bridgeKey: "key",
          fetchImpl: async (input) => {
            if (String(input).endsWith("/v1/video/hardsub-srt")) {
              return jsonResponse(202, { job_id: "job_to_1", status: "QUEUED" });
            }
            return jsonResponse(200, {
              job_id: "job_to_1",
              status: "TIMEOUT",
              error_message: "Worker timed out",
            });
          },
          charge: async () => {
            chargeCallsTimeout += 1;
          },
          pushData: async () => {},
          pollIntervalMs: 1,
          sleepImpl: async () => {},
        },
      ),
    /TIMEOUT|timed out/i,
  );
  assert.equal(chargeCallsTimeout, 0);
});

test("standby HTTP handler serves /health and /run without leaking to pushData", async () => {
  const chargeLog: Array<{ eventName: string; count: number; requestId?: string }> = [];
  let fetchCalls = 0;
  let pushCalls = 0;

  const createInvoker = (requireRequestId: boolean) => {
    const listener = createStandbyRequestListener({
      requireRequestId,
      apiUrl: "https://api.vietcodex.com",
      bridgeKey: "key",
      fetchImpl: async () => {
        fetchCalls += 1;
        return jsonResponse(200, {
          job_id: "job_sync_1",
          status: "DONE",
          result: {
            srt: "1\n00:00:00,000 --> 00:00:02,000\nHello\n",
            num_segments: 1,
            duration_sec: 45,
            language: "en",
          },
        });
      },
      charge: async (opts) => {
        chargeLog.push(opts);
      },
      pushData: async () => {
        pushCalls += 1;
      },
    });

    return async (
      method: string,
      url: string,
      body?: string,
      extraHeaders: Record<string, string> = {},
    ) => {
      const req = Readable.from(body ? [Buffer.from(body)] : []) as unknown as IncomingMessage;
      req.method = method;
      req.url = url;
      req.headers = { "content-type": "application/json", ...extraHeaders };

      let statusCode = 0;
      let payload = "";
      const res = {
        writeHead(code: number) {
          statusCode = code;
          return this;
        },
        end(chunk?: string | Buffer) {
          if (chunk) payload += chunk.toString();
        },
      } as unknown as ServerResponse;

      await listener(req, res);
      return { statusCode, json: payload ? JSON.parse(payload) : null };
    };
  };

  const invokeNonMultiTenant = createInvoker(false);

  const health = await invokeNonMultiTenant("GET", "/health");
  assert.equal(health.statusCode, 200);
  assert.equal(health.json.status, "ok");

  const badRun = await invokeNonMultiTenant(
    "POST",
    "/run",
    JSON.stringify({ videoUrl: "http://insecure.mp4" }),
  );
  assert.equal(badRun.statusCode, 400);
  assert.equal(chargeLog.length, 0);

  const okRun = await invokeNonMultiTenant(
    "POST",
    "/run",
    JSON.stringify({ videoUrl: "https://cdn.example.com/ok.mp4", language: "en" }),
    { "x-actor-request-id": "req_tenant_123" },
  );
  assert.equal(okRun.statusCode, 200);
  assert.equal(okRun.json.jobId, "job_sync_1");
  assert.deepEqual(chargeLog, [
    { eventName: "video-minute-processed", count: 1, requestId: "req_tenant_123" },
  ]);
  assert.equal(pushCalls, 0, "Standby mode must never write caller data to shared dataset");

  // Multi-tenant mode with requireRequestId: true rejects missing X-Actor-Request-ID BEFORE calling gateway
  const invokeMultiTenant = createInvoker(true);
  const fetchCallsBefore = fetchCalls;
  const chargeCountBefore = chargeLog.length;

  const missingReqIdRes = await invokeMultiTenant(
    "POST",
    "/run",
    JSON.stringify({ videoUrl: "https://cdn.example.com/ok.mp4", language: "en" }),
  );
  assert.equal(missingReqIdRes.statusCode, 400);
  assert.equal(missingReqIdRes.json.code, "MISSING_REQUEST_ID");
  assert.equal(fetchCalls, fetchCallsBefore, "must not call gateway when X-Actor-Request-ID is missing");
  assert.equal(chargeLog.length, chargeCountBefore, "must not charge when X-Actor-Request-ID is missing");

  const validMultiTenantRes = await invokeMultiTenant(
    "POST",
    "/run",
    JSON.stringify({ videoUrl: "https://cdn.example.com/ok.mp4", language: "en" }),
    { "x-actor-request-id": "req_tenant_456" },
  );
  assert.equal(validMultiTenantRes.statusCode, 200);
  assert.equal(chargeLog[1]?.requestId, "req_tenant_456");
  assert.equal(pushCalls, 0, "Standby multi-tenant mode must never call pushData");
});
