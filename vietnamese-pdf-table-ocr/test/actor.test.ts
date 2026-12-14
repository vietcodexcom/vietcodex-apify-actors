import assert from "node:assert/strict";
import test from "node:test";
import { processPdfTables, createStandbyRequestListener } from "../src/handler.js";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("rejects invalid or non-https pdfUrl before charging", async () => {
  for (const badUrl of [
    "",
    "   ",
    "http://example.com/invoice.pdf",
    "ftp://example.com/invoice.pdf",
    "not-a-url",
    "file:///tmp/invoice.pdf",
  ]) {
    let fetchCalls = 0;
    let chargeCalls = 0;
    let pushCalls = 0;

    await assert.rejects(
      () =>
        processPdfTables(
          { pdfUrl: badUrl, borderless: false },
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

test("charges exact page count (capped 1..10) on DONE and returns tables_json + tables_markdown + xlsx_url", async () => {
  const fetchLog: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];
  const chargeLog: Array<{ eventName: string; count: number }> = [];
  const pushedItems: unknown[] = [];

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

    if (method === "POST" && url === "https://api.vietcodex.com/v1/pdf/extract-tables") {
      return jsonResponse(200, {
        job_id: "job_pdf_15",
        status: "DONE",
        result: {
          pages: 15,
          tables_json: [{ page: 1, rows: [["Ma", "Ten"], ["01", "Hoa don"]] }],
          tables_markdown: "| Ma | Ten |\n| --- | --- |\n| 01 | Hoa don |",
          xlsx_url: "https://api.vietcodex.com/v1/artifacts/job_pdf_15/tables.xlsx?sig=abc",
        },
      });
    }

    throw new Error(`Unexpected fetch: ${method} ${url}`);
  };

  const result = await processPdfTables(
    {
      pdfUrl: "https://cdn.example.com/docs/bctc.pdf",
      borderless: true,
      includeExcelUrl: true,
    },
    {
      apiUrl: "https://api.vietcodex.com",
      bridgeKey: "bridge-secret-pdf",
      fetchImpl: mockFetch,
      charge: async (opts) => {
        chargeLog.push(opts);
      },
      pushData: async (item) => {
        pushedItems.push(item);
      },
    },
  );

  assert.equal(fetchLog.length, 1);
  assert.equal(fetchLog[0].headers["x-apify-bridge-key"], "bridge-secret-pdf");
  assert.deepEqual(JSON.parse(fetchLog[0].body ?? "{}"), {
    pdf_url: "https://cdn.example.com/docs/bctc.pdf",
    borderless: true,
  });

  // 15 pages capped to 10
  assert.deepEqual(chargeLog, [
    {
      eventName: "pdf-page-processed",
      count: 10,
    },
  ]);

  assert.equal(pushedItems.length, 1);
  assert.deepEqual(result, {
    pdfUrl: "https://cdn.example.com/docs/bctc.pdf",
    borderless: true,
    pages: 10,
    tables_json: [{ page: 1, rows: [["Ma", "Ten"], ["01", "Hoa don"]] }],
    tables_markdown: "| Ma | Ten |\n| --- | --- |\n| 01 | Hoa don |",
    xlsx_url: "https://api.vietcodex.com/v1/artifacts/job_pdf_15/tables.xlsx?sig=abc",
    jobId: "job_pdf_15",
  });
});

test("never charges on gateway error", async () => {
  let chargeCalls = 0;
  let pushCalls = 0;

  await assert.rejects(
    () =>
      processPdfTables(
        { pdfUrl: "https://cdn.example.com/docs/bad.pdf", borderless: false },
        {
          apiUrl: "https://api.vietcodex.com",
          bridgeKey: "bridge-key",
          fetchImpl: async () => jsonResponse(503, { error_message: "OCR worker unavailable" }),
          charge: async () => {
            chargeCalls += 1;
          },
          pushData: async () => {
            pushCalls += 1;
          },
        },
      ),
    /503|OCR worker unavailable/i,
  );
  assert.equal(chargeCalls, 0);
  assert.equal(pushCalls, 0);

  // Also test async FAILED job polling
  let chargeCallsAsync = 0;
  await assert.rejects(
    () =>
      processPdfTables(
        { pdfUrl: "https://cdn.example.com/docs/corrupt.pdf" },
        {
          apiUrl: "https://api.vietcodex.com",
          bridgeKey: "bridge-key",
          fetchImpl: async (input) => {
            if (String(input).endsWith("/v1/pdf/extract-tables")) {
              return jsonResponse(202, { job_id: "job_pdf_fail", status: "QUEUED" });
            }
            return jsonResponse(200, {
              job_id: "job_pdf_fail",
              status: "FAILED",
              error_message: "Corrupt PDF stream",
            });
          },
          charge: async () => {
            chargeCallsAsync += 1;
          },
          pushData: async () => {},
          pollIntervalMs: 1,
          sleepImpl: async () => {},
        },
      ),
    /Corrupt PDF stream|FAILED/i,
  );
  assert.equal(chargeCallsAsync, 0);
});

test("standby HTTP handler serves /health and /run with includeExcelUrl toggle without leaking to pushData", async () => {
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
          job_id: "job_pdf_4",
          status: "DONE",
          result: {
            pages: 4,
            tables_json: [{ page: 1, rows: [] }],
            tables_markdown: "| A |\n| --- |\n| 1 |",
            xlsx_url: "https://api.vietcodex.com/v1/artifacts/job_pdf_4/tables.xlsx?sig=xyz",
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

  const okRun = await invokeNonMultiTenant(
    "POST",
    "/run",
    JSON.stringify({
      pdfUrl: "https://cdn.example.com/4pages.pdf",
      borderless: false,
      includeExcelUrl: false,
    }),
    { "x-actor-request-id": "req_pdf_tenant_1" },
  );
  assert.equal(okRun.statusCode, 200);
  assert.equal(okRun.json.pages, 4);
  assert.equal(okRun.json.xlsx_url, null);
  assert.deepEqual(chargeLog, [
    { eventName: "pdf-page-processed", count: 4, requestId: "req_pdf_tenant_1" },
  ]);
  assert.equal(pushCalls, 0, "Standby mode must never write caller data to shared dataset");

  // Multi-tenant mode with requireRequestId: true rejects missing X-Actor-Request-ID BEFORE calling gateway
  const invokeMultiTenant = createInvoker(true);
  const fetchCallsBefore = fetchCalls;
  const chargeCountBefore = chargeLog.length;

  const missingReqIdRes = await invokeMultiTenant(
    "POST",
    "/run",
    JSON.stringify({
      pdfUrl: "https://cdn.example.com/4pages.pdf",
      borderless: false,
    }),
  );
  assert.equal(missingReqIdRes.statusCode, 400);
  assert.equal(missingReqIdRes.json.code, "MISSING_REQUEST_ID");
  assert.equal(fetchCalls, fetchCallsBefore, "must not call gateway when X-Actor-Request-ID is missing");
  assert.equal(chargeLog.length, chargeCountBefore, "must not charge when X-Actor-Request-ID is missing");

  const validMultiTenantRes = await invokeMultiTenant(
    "POST",
    "/run",
    JSON.stringify({
      pdfUrl: "https://cdn.example.com/4pages.pdf",
      borderless: true,
    }),
    { "x-actor-request-id": "req_pdf_tenant_2" },
  );
  assert.equal(validMultiTenantRes.statusCode, 200);
  assert.equal(chargeLog[1]?.requestId, "req_pdf_tenant_2");
  assert.equal(pushCalls, 0, "Standby multi-tenant mode must never call pushData");
});
