import { buildAtprotoLoopbackClientMetadata, NodeOAuthClient, requestLocalLock, type NodeOAuthClientOptions } from "@atproto/oauth-client-node";
import { createSafeFetch } from "@atproto-labs/fetch-node";

/** An atproto account: its permanent id, and its handle for showing. A handle can change, so nothing is decided by it. */
export interface Account {
  did: string;
  /** Null when the account has no working handle. */
  handle: string | null;
}

/** Proves who someone is with their atproto account, and keeps nothing of it: no tokens, no access to their data. */
export interface AtprotoLogin {
  /** What an account's server reads about this app, at `CLIENT_METADATA_PATH`. */
  clientMetadata: object;
  /** Finds an account by its handle, or by its DID. */
  find(name: string): Promise<Account>;
  /** Where the browser goes to sign in. `state` comes back from `finish`. */
  start(did: string, state: string): Promise<URL>;
  finish(params: URLSearchParams): Promise<{ did: string; state: string }>;
}

export class UnknownAccountError extends Error {}

export const CLIENT_METADATA_PATH = "/oauth/client-metadata.json";
export const CALLBACK_PATH = "/oauth/callback";
const LOGIN_MS = 10 * 60_000;
const PATIENCE_MS = 15_000;
/** Enough to know who it is, and nothing more. */
const SCOPE = "atproto";

/** Another network than the public one, for tests on this machine. */
export type Network = Required<Pick<NodeOAuthClientOptions, "plcDirectoryUrl" | "handleResolver">>;

export function atprotoLogin(publicUrl: string, network?: Network): AtprotoLogin {
  const { origin, protocol } = new URL(publicUrl);
  const client = new NodeOAuthClient({
    clientMetadata:
      protocol === "https:"
        ? {
            client_id: origin + CLIENT_METADATA_PATH,
            client_name: "Books",
            client_uri: origin,
            application_type: "web",
            redirect_uris: [`${origin}${CALLBACK_PATH}` as `https://${string}`],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
            scope: SCOPE,
            dpop_bound_access_tokens: true,
          }
        : // Nobody else can read the metadata of an app on this machine, so its address says it all.
          buildAtprotoLoopbackClientMetadata({ scope: SCOPE, redirect_uris: [`${origin}${CALLBACK_PATH}` as `http://127.0.0.1${string}`] }),
    stateStore: expiring(LOGIN_MS),
    sessionStore: expiring(LOGIN_MS),
    requestLock: requestLocalLock,
    // The library's own has neither a time nor a size limit, and anyone can name an account on a server of theirs.
    safeFetch: createSafeFetch({ allowImplicitRedirect: true, ssrfProtection: !network }),
    ...(network && { ...network, allowHttp: true }),
  });

  return {
    clientMetadata: client.clientMetadata,

    async find(name) {
      // People paste handles with an @, and phones add invisible characters around them.
      const input = name.replace(/[\s\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/^@/, "");
      if (!/^did:(plc|web):[\w.:%-]+$/.test(input) && !/^([a-z0-9-]+\.)+[a-z][a-z0-9-]*$/i.test(input)) {
        throw new UnknownAccountError("Enter your full handle, for example anna.bsky.social.");
      }
      try {
        const { did, handle } = await client.identityResolver.resolve(input, { signal: AbortSignal.timeout(PATIENCE_MS) });
        return { did, handle: handle === "handle.invalid" ? null : handle };
      } catch (error) {
        console.error(`Account not found: ${reason(error)}`);
        throw new UnknownAccountError(`There is no account ${input}, or it can't be reached right now.`);
      }
    },

    start: (did, state) => client.authorize(did, { state, scope: SCOPE, signal: AbortSignal.timeout(PATIENCE_MS) }),

    async finish(params) {
      // The library checks that this server may speak for the account it names.
      const { session, state } = await client.callback(params);
      // Signing in is all this was for.
      await session.signOut().catch((error: unknown) => console.error(`Tokens not revoked: ${reason(error)}`));
      return { did: session.did, state: state ?? "" };
    },
  };
}

export const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Anyone can begin a sign-in, so entries run out, and the oldest ones make room. */
function expiring<V>(ms: number, size = 10_000) {
  const entries = new Map<string, { value: V; expires: number }>();
  return {
    get(key: string) {
      const entry = entries.get(key);
      return entry && entry.expires > Date.now() ? entry.value : undefined;
    },
    set(key: string, value: V) {
      entries.delete(key);
      entries.set(key, { value, expires: Date.now() + ms });
      for (const [old, { expires }] of entries) {
        if (expires > Date.now() && entries.size <= size) break;
        entries.delete(old);
      }
    },
    del: (key: string) => void entries.delete(key),
  };
}
