import { useEffect, useState, type ReactNode } from "react";
import { api } from "./api.ts";
import { useAction } from "./parts.tsx";

export function SignIn({ onEntered }: { onEntered: () => Promise<void> }) {
  const [enter, busy, error] = useAction(() => api.signIn().then(onEntered));
  return (
    <Door title="Books" error={error}>
      <button className="btn btn--primary" disabled={busy} onClick={enter}>
        Sign in with a passkey
      </button>
    </Door>
  );
}

/** Opened from an invite link: makes the first passkey, or another one on a new device. */
export function AcceptInvite({ invite, onEntered }: { invite: string; onEntered: () => Promise<void> }) {
  const [name, setName] = useState<string>();
  const [refused, setRefused] = useState<string>();
  const [enter, busy, error] = useAction(() => api.acceptInvite(invite).then(onEntered));
  useEffect(() => void api.invite(invite).then(({ name }) => setName(name), (error: Error) => setRefused(error.message)), [invite]);

  if (refused) {
    return (
      <Door title="This link doesn't work" error={refused}>
        <a className="btn btn--secondary" href="#/">
          Go to sign in
        </a>
      </Door>
    );
  }
  if (!name) return null;
  return (
    <Door title={`Hello ${name}`} error={error}>
      <p>Your device makes a passkey for this page. From then on you sign in with your face, your fingerprint or your device's PIN. There is no password.</p>
      <button className="btn btn--primary" disabled={busy} onClick={enter}>
        Create a passkey
      </button>
    </Door>
  );
}

function Door({ title, error, children }: { title: string; error: string | undefined; children: ReactNode }) {
  return (
    <main className="door">
      <span className="mark" aria-hidden="true" />
      <h1>{title}</h1>
      {children}
      <p className="bad" role="alert">{error}</p>
    </main>
  );
}
