export interface Config {
  port: number;
  dataDir: string;
  webDir: string;
  fetchMetadata: boolean;
  calibre: {
    url: string;
    username?: string;
    password?: string;
  };
}

export function loadConfig(env = process.env): Config {
  const url = env.CALIBRE_URL;
  if (!url) throw new Error("CALIBRE_URL is required, e.g. http://calibre:8080/#Calibre_Library");
  return {
    port: Number(env.PORT ?? 3000),
    dataDir: env.DATA_DIR ?? "/data",
    webDir: env.WEB_DIR ?? "dist/web",
    fetchMetadata: env.FETCH_METADATA !== "false",
    calibre: {
      url,
      username: env.CALIBRE_USERNAME || undefined,
      password: env.CALIBRE_PASSWORD || undefined,
    },
  };
}
