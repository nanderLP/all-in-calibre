import { useState } from "react";
import type { Refusal } from "../server/auth.ts";
import { api } from "./api.ts";
import { useAction } from "./parts.tsx";

const REFUSALS: Record<Refusal, string> = {
  cancelled: "You didn't sign in. Try again when you're ready.",
  "not-added": "This account can't use this library. Ask the person who runs it to add you.",
  failed: "Signing in didn't work, or took too long. Try again.",
};

/** The account's server sends people back to `#/sign-in/<why>` when they aren't signed in. */
const refusal = () => REFUSALS[/^#\/sign-in\/([\w-]+)$/.exec(location.hash)?.[1] as Refusal];

export function SignIn() {
  const [handle, setHandle] = useState("");
  const [refused, setRefused] = useState(refusal);
  const [enter, busy, error] = useAction(() => {
    setRefused(undefined!);
    history.replaceState(null, "", "#/");
    return api.signIn(handle);
  });
  return (
    <main className="door">
      <span className="mark" aria-hidden="true" />
      <h1>Books</h1>
      <p>Sign in with your Bluesky or other atproto account. This page only learns who you are and can't read or change anything in your account.</p>
      <form
        className="fields"
        onSubmit={(event) => {
          event.preventDefault();
          enter();
        }}
      >
        <label>
          Your handle
          <input
            name="username"
            value={handle}
            required
            placeholder="anna.bsky.social"
            autoCapitalize="none"
            autoComplete="username"
            autoCorrect="off"
            spellCheck={false}
            onChange={(event) => setHandle(event.target.value)}
          />
        </label>
        <button className="btn btn--primary" disabled={busy}>
          Sign in
        </button>
      </form>
      <p className="bad" role="alert">{error ?? refused}</p>
    </main>
  );
}
