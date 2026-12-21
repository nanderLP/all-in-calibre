export interface Config {
  port: number;
  dataDir: string;
  webDir: string;
  fetchMetadata: boolean;
  /** Whether a dropped EPUB also gets a Candidate and a Review, or is kept as it is. */
  normaliseEpubs: boolean;
  calibre: {
    url: string;
    username?: string;
    password?: string;
  };
  /** Where the e-reader syncs to, or null when the reader doesn't use CrossPoint Sync. */
  crosspoint: { url: string; username: string; password: string } | null;
}

export function loadConfig(env = process.env): Config {
  const url = env.CALIBRE_URL;
  if (!url) throw new Error("CALIBRE_URL is required, e.g. http://calibre:8080/#Calibre_Library");
  return {
    port: Number(env.PORT ?? 3000),
    dataDir: env.DATA_DIR ?? "/data",
    webDir: env.WEB_DIR ?? "dist/web",
    fetchMetadata: env.FETCH_METADATA !== "false",
    normaliseEpubs: env.NORMALISE_EPUBS === "true",
    calibre: {
      url,
      username: env.CALIBRE_USERNAME || undefined,
      password: env.CALIBRE_PASSWORD || undefined,
    },
    crosspoint: env.CROSSPOINT_URL
      ? { url: env.CROSSPOINT_URL, username: env.CROSSPOINT_USERNAME ?? "", password: env.CROSSPOINT_PASSWORD ?? "" }
      : null,
  };
}
