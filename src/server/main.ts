import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { loadConfig } from "./config.ts";
import { createApp } from "./http.ts";
import { createIntake } from "./intake.ts";
import { sqliteJobStore } from "./jobs.ts";
import { calibredbLibrary } from "./library.ts";

const config = loadConfig();
mkdirSync(join(config.dataDir, "jobs"), { recursive: true });

const jobs = sqliteJobStore(join(config.dataDir, "app.db"));
const intake = createIntake({
  jobs,
  library: calibredbLibrary(config.calibre),
  dataDir: config.dataDir,
  fetchMetadata: config.fetchMetadata,
});
intake.resume();

serve({ fetch: createApp(intake, jobs, config.webDir).fetch, port: config.port }, ({ port }) => {
  console.log(`all-in-calibre listening on :${port}, library ${config.calibre.url}`);
});
