import { createHash, randomBytes } from "node:crypto";
import type { Config } from "./config.ts";

/** The content server could not be reached, refused the login or gave an answer the app cannot use. */
export class ContentServerError extends Error {}

export interface ContentServer {
  json<T>(path: string, query?: Record<string, string>): Promise<T>;
  /** The raw response, headers in and body still streaming. Passes any status through except a refused login. */
  get(path: string, options?: { query?: Record<string, string>; headers?: Record<string, string> }): Promise<Response>;
}

const TIMEOUT_MS = 15_000;

/**
 * Calibre's content server over HTTP, logged in with whichever scheme it asks for: `--auth-mode auto` means
 * digest over plain HTTP, `basic` means basic. Paths end in the library id, which is added here.
 */
export function contentServer({ url, username, password = "" }: Config["calibre"]): ContentServer {
  const { origin, pathname, hash } = new URL(url);
  const prefix = origin + pathname.replace(/\/+$/, "");
  const library = hash.length > 1 ? `/${encodeURIComponent(decodeURIComponent(hash.slice(1)))}` : "";
  let login: Login | undefined;

  async function request(target: URL, headers: Record<string, string>): Promise<Response> {
    // Only waiting for the headers is timed: a large download may take as long as it needs.
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    try {
      return await fetch(target, {
        // Unencoded, so content-length stays true when the body is passed on.
        headers: { ...headers, "accept-encoding": "identity", ...(login && { authorization: login(target) }) },
        signal: abort.signal,
        redirect: "error",
      });
    } catch (error) {
      console.error(`Calibre content server: ${error instanceof Error ? (error.cause ?? error) : error}`);
      throw new ContentServerError("Calibre can't be reached.");
    } finally {
      clearTimeout(timer);
    }
  }

  const server: ContentServer = {
    async get(path, { query = {}, headers = {} } = {}) {
      const target = new URL(`${prefix}${path}${library}`);
      target.search = new URLSearchParams(query).toString();
      let response = await request(target, headers);
      // Logged out, or a digest nonce that expired: answer the new challenge once.
      if (response.status === 401 && username) {
        await response.body?.cancel();
        login = answerChallenge(response.headers.get("www-authenticate") ?? "", username, password);
        response = await request(target, headers);
      }
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel();
        throw new ContentServerError("Calibre refused the login or the library id. Check CALIBRE_URL, CALIBRE_USERNAME and CALIBRE_PASSWORD.");
      }
      return response;
    },

    async json<T>(path: string, query?: Record<string, string>) {
      const response = await server.get(path, { query });
      if (!response.ok) {
        await response.body?.cancel();
        throw new ContentServerError(`Calibre answered with status ${response.status}.`);
      }
      return (await response.json().catch(() => {
        throw new ContentServerError("Calibre gave an answer that could not be read.");
      })) as T;
    },
  };
  return server;
}

/** Makes the Authorization header for one GET request. */
type Login = (target: URL) => string;

function answerChallenge(challenge: string, username: string, password: string): Login {
  if (/^basic\b/i.test(challenge)) {
    const value = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
    return () => value;
  }
  const field = (name: string) => new RegExp(`\\b${name}="?([^",]+)"?`, "i").exec(challenge)?.[1];
  const realm = field("realm");
  const nonce = field("nonce");
  if (!/^digest\b/i.test(challenge) || !realm || !nonce || (field("algorithm") ?? "MD5").toUpperCase() !== "MD5") {
    throw new ContentServerError("Calibre asked for a kind of login this app does not know.");
  }

  const secret = md5(`${username}:${realm}:${password}`);
  let uses = 0;
  return (target) => {
    const uri = target.pathname + target.search;
    const count = (++uses).toString(16).padStart(8, "0");
    const cnonce = randomBytes(8).toString("hex");
    const response = md5(`${secret}:${nonce}:${count}:${cnonce}:auth:${md5(`GET:${uri}`)}`);
    return `Digest username="${username.replace(/["\\]/g, "\\$&")}", realm="${realm}", nonce="${nonce}", uri="${uri}", algorithm=MD5, qop=auth, nc=${count}, cnonce="${cnonce}", response="${response}"`;
  };
}

function md5(text: string): string {
  return createHash("md5").update(text).digest("hex");
}
