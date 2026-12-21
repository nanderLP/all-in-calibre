import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { contentServerCatalogue } from "./catalogue.ts";
import { loadConfig } from "./config.ts";
import { contentServer } from "./contentServer.ts";
import { createApp } from "./http.ts";
import { createIntake } from "./intake.ts";
import { sqliteJobStore } from "./jobs.ts";
import { calibredbLibrary } from "./library.ts";
import { crossPointReading } from "./reading.ts";

const config = loadConfig();
mkdirSync(join(config.dataDir, "jobs"), { recursive: true });

const jobs = sqliteJobStore(join(config.dataDir, "app.db"));
const intake = createIntake({
  jobs,
  library: calibredbLibrary(config.calibre),
  dataDir: config.dataDir,
  fetchMetadata: config.fetchMetadata,
  normaliseEpubs: config.normaliseEpubs,
});
intake.resume();
const catalogue = contentServerCatalogue(contentServer(config.calibre));
const reading = config.crosspoint && crossPointReading(config.crosspoint, catalogue);

serve({ fetch: createApp({ intake, jobs, catalogue, reading, webDir: config.webDir }).fetch, port: config.port }, ({ port }) => {
  console.log(`all-in-calibre listening on :${port}, library ${config.calibre.url}`);
});
