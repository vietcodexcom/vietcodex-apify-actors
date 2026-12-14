import { createServer } from "node:http";
import { Actor, log } from "apify";
import {
  createStandbyRequestListener,
  processVideoHardsub,
  type VideoHardsubInput,
} from "./handler.js";

async function runStandbyServer(): Promise<void> {
  const port = Number(
    Actor.config.get("standbyPort") ??
      process.env.ACTOR_STANDBY_PORT ??
      process.env.ACTOR_WEB_SERVER_PORT ??
      4321,
  );

  const isMultiTenant = Actor.getChargingManager().isMultiTenant;
  const listener = createStandbyRequestListener({
    requireRequestId: isMultiTenant,
    charge: async ({ eventName, count, requestId }) =>
      Actor.charge({ eventName, count, ...(requestId ? { requestId } : {}) }),
    // Skip Actor.pushData in Standby mode so multi-tenant caller data never leaks into a shared dataset.
    pushData: async () => {},
  });

  const server = createServer((req, res) => {
    void listener(req, res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", () => {
      log.info(`Standby HTTP server listening on 0.0.0.0:${port}`);
      resolve();
    });
  });

  await new Promise<void>((resolve) => {
    const shutdown = () => {
      server.close(() => resolve());
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}

async function runBatchActor(): Promise<void> {
  const input = await Actor.getInput<VideoHardsubInput>();
  const result = await processVideoHardsub(input, {
    charge: async ({ eventName, count }) => Actor.charge({ eventName, count }),
    pushData: async (item) => Actor.pushData(item),
  });
  log.info("Extracted hardcoded subtitles", {
    jobId: result.jobId,
    durationSec: result.durationSec,
    numSegments: result.numSegments,
    language: result.language,
  });
}

async function main(): Promise<void> {
  await Actor.init();
  try {
    const isStandby =
      Actor.config.get("metaOrigin") === "STANDBY" ||
      process.env.APIFY_META_ORIGIN === "STANDBY";

    if (isStandby) {
      await runStandbyServer();
    } else {
      await runBatchActor();
    }
    await Actor.exit();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error("Actor run failed", { error: message });
    await Actor.fail(message);
  }
}

void main();
