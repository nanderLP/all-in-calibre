import { useCallback, useEffect, useState } from "react";
import { App } from "./App.tsx";
import { api, SIGNED_OUT, SignedOutError, type Me } from "./api.ts";
import { AcceptInvite, SignIn } from "./SignIn.tsx";

const RETRY_MS = 5000;

const inviteFromHash = () => /^#\/invite\/([\w-]+)$/.exec(location.hash)?.[1];

/** What the service worker kept for the Reader who was here (sw.js) must not reach the next one. */
const forget = () => Promise.all(["data", "books"].map((name) => ("caches" in window ? caches.delete(name) : false)));

/** Finds out who is here. Everything else in the app is for a Reader who is signed in. */
export function Root() {
  /** Null when nobody is signed in, undefined as long as that isn't known. */
  const [me, setMe] = useState<Me | null>();
  const [error, setError] = useState<string>();
  const [invite, setInvite] = useState(inviteFromHash);

  const load = useCallback(
    () =>
      api.me().then(
        (me) => (setMe(me), setError(undefined)),
        (error: Error) => error instanceof SignedOutError || setError(error.message),
      ),
    [],
  );
  useEffect(() => {
    const onSignedOut = () => void forget().then(() => setMe(null));
    const onHash = () => setInvite(inviteFromHash());
    addEventListener(SIGNED_OUT, onSignedOut);
    addEventListener("hashchange", onHash);
    void load();
    return () => {
      removeEventListener(SIGNED_OUT, onSignedOut);
      removeEventListener("hashchange", onHash);
    };
  }, [load]);
  useEffect(() => {
    if (!error || me !== undefined) return;
    const timer = setInterval(() => void load(), RETRY_MS);
    return () => clearInterval(timer);
  }, [error, me, load]);

  const entered = async () => {
    await forget();
    if (inviteFromHash()) {
      history.replaceState(null, "", "#/");
      setInvite(undefined);
    }
    await load();
  };
  const signOut = async () => {
    await api.signOut();
    await forget();
    history.replaceState(null, "", "#/");
    setMe(null);
  };

  if (invite) return <AcceptInvite key={invite} invite={invite} onEntered={entered} />;
  if (me) return <App key={me.id} me={me} onMe={setMe} onSignOut={signOut} />;
  if (me === null) return <SignIn onEntered={entered} />;
  return error ? (
    <main className="wrap state" role="alert">
      <h2>Your server can't be reached</h2>
      <p>This page keeps trying.</p>
    </main>
  ) : null;
}
