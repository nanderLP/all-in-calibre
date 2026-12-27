import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { atprotoLogin } from "./atproto.ts";
import { accountAuth } from "./auth.ts";
import { contentServerCatalogue } from "./catalogue.ts";
import { loadConfig } from "./config.ts";
import { contentServer } from "./contentServer.ts";
import { createApp } from "./http.ts";
import { createIntake } from "./intake.ts";
import { sqliteJobStore } from "./jobs.ts";
import { calibredbLibrary } from "./library.ts";
import { sqliteReaderStore } from "./readers.ts";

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
const readers = sqliteReaderStore(join(config.dataDir, "readers.db"));
const app = createApp({ ...config, intake, jobs, catalogue, readers, auth: accountAuth(readers, atprotoLogin(config.publicUrl)) });

serve({ fetch: app.fetch, port: config.port }, ({ port }) => {
  console.log(`all-in-calibre listening on :${port} for ${config.publicUrl}, library ${config.calibre.url}`);
  if (!readers.list().some(({ account }) => account)) console.log("Nobody can sign in yet. Add someone: node src/server/cli.ts add <name> <handle>");
});
