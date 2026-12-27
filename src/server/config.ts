export interface Config {
  port: number;
  /** Where the browser finds the app. Accounts only send people back to this address. */
  publicUrl: string;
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
  /** The server e-readers sync to, or null without one. `publicUrl` is its address for the e-readers. */
  crosspoint: { url: string; publicUrl: string } | null;
}

export function loadConfig(env = process.env): Config {
  const url = env.CALIBRE_URL;
  if (!url) throw new Error("CALIBRE_URL is required, e.g. http://calibre:8080/#Calibre_Library");
  const publicUrl = env.PUBLIC_URL;
  if (!publicUrl) throw new Error("PUBLIC_URL is required, the address you open the app at, e.g. https://books.example.com");
  // Accounts' servers accept a plain address only as an IP, not as `localhost`.
  if (!/^(https:\/\/|http:\/\/(127\.0\.0\.1|\[::1\])[:/]?)/.test(publicUrl)) throw new Error("PUBLIC_URL has to start with https://, or with http://127.0.0.1 on your own machine");
  return {
    port: Number(env.PORT ?? 3000),
    publicUrl,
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
      ? { url: env.CROSSPOINT_URL, publicUrl: (env.CROSSPOINT_PUBLIC_URL || env.CROSSPOINT_URL).replace(/\/+$/, "") }
      : null,
  };
}
