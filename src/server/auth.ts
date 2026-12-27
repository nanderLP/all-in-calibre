import { randomBytes, timingSafeEqual } from "node:crypto";
import { reason, UnknownAccountError, type AtprotoLogin } from "./atproto.ts";
import type { ReaderStore } from "./readers.ts";

/** A sign-in that was turned down. The message is for the Reader. */
export class AuthError extends Error {
  readonly status: 400 | 403 | 502;
  constructor(message: string, status: 400 | 403 | 502) {
    super(message);
    this.status = status;
  }
}

/** Why someone comes back from their account's server without being signed in. */
export type Refusal = "cancelled" | "not-added" | "failed";

/** Signing in with an atproto account (docs/adr/0016). Nothing else opens a session. */
export interface Auth {
  clientMetadata: object;
  /** Returns where to sign in, and a secret that the browser keeps until it comes back. */
  begin(handle: string): Promise<{ url: string; browser: string }>;
  /** Returns the secret of the new session, or why there is none. */
  finish(params: URLSearchParams, browser: string | undefined): Promise<{ session: string } | { refused: Refusal }>;
}

export function accountAuth(readers: ReaderStore, login: AtprotoLogin): Auth {
  return {
    clientMetadata: login.clientMetadata,

    async begin(handle) {
      const account = await login.find(handle).catch((error: unknown) => {
        if (error instanceof UnknownAccountError) throw new AuthError(error.message, 400);
        throw error;
      });
      // Checked before anything is asked of the account's server, which could be anyone's.
      const reader = readers.withAccount(account.did);
      if (!reader) throw new AuthError(`${account.handle ?? account.did} can't use this library. Ask the person who runs it to add you.`, 403);
      if (account.handle) readers.link(reader.id, account);
      const browser = randomBytes(32).toString("base64url");
      try {
        return { url: (await login.start(account.did, browser)).href, browser };
      } catch (error) {
        console.error(`Sign-in not started: ${reason(error)}`);
        throw new AuthError("Your account's server doesn't answer. Try again later.", 502);
      }
    },

    async finish(params, browser) {
      let account: { did: string; state: string };
      try {
        account = await login.finish(params);
      } catch (error) {
        if (params.get("error") === "access_denied") return { refused: "cancelled" };
        console.error(`Sign-in failed: ${reason(error)}`);
        return { refused: "failed" };
      }
      // Otherwise someone could send a link that signs others in as them.
      if (!browser || !same(browser, account.state)) return { refused: "failed" };
      // Not who began: people can pick another account on the way.
      const reader = readers.withAccount(account.did);
      return reader ? { session: readers.startSession(reader.id) } : { refused: "not-added" };
    },
  };
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
