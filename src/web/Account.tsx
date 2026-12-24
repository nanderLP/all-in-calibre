import { useState, type FormEvent } from "react";
import { api, type EReaderSetup, type Me } from "./api.ts";
import { dayOf, formatDay } from "./dates.ts";
import { useAction } from "./parts.tsx";

interface Props {
  me: Me;
  onMe: (me: Me) => void;
  onSignOut: () => void;
}

export function Account({ me, onMe, onSignOut }: Props) {
  return (
    <div className="wrap account">
      <Name me={me} onMe={onMe} />
      <Passkeys me={me} onMe={onMe} />
      {me.canSync && <EReader me={me} onMe={onMe} />}
      <div>
        <button className="btn btn--secondary" onClick={onSignOut}>
          Sign out
        </button>
      </div>
    </div>
  );
}

function Name({ me, onMe }: Omit<Props, "onSignOut">) {
  const [name, setName] = useState(me.name);
  const [save, busy, error] = useAction(async () => {
    const saved = await api.rename(name);
    setName(saved.name);
    onMe(saved);
  });
  return (
    <section>
      <h2>Your name</h2>
      <p className="muted">Shown to everyone who uses this library.</p>
      <form className="fields" onSubmit={submit(save)}>
        <label>
          <span className="sr-only">Name</span>
          <input value={name} maxLength={40} required autoComplete="off" onChange={(event) => setName(event.target.value)} />
        </label>
        <button className="btn btn--secondary" disabled={busy || name.trim() === me.name}>
          Save
        </button>
      </form>
      <p className="bad" role="alert">{error}</p>
    </section>
  );
}

function Passkeys({ me, onMe }: Omit<Props, "onSignOut">) {
  const [add, adding, addError] = useAction(() => api.addPasskey().then(onMe));
  const [remove, removing, removeError] = useAction((id: string) => api.removePasskey(id).then(onMe));
  const day = (moment: string) => formatDay(dayOf(moment), { day: "numeric", month: "short", year: "numeric" });
  return (
    <section>
      <h2>Passkeys</h2>
      <p className="muted">A second one, on another device, lets you in when you lose the first.</p>
      <ul className="files">
        {me.passkeys.map((passkey) => (
          <li key={passkey.id}>
            <span>{passkey.label}</span>
            <span className="muted small">
              Added {day(passkey.createdAt)}
              {passkey.lastUsedAt && `, last used ${day(passkey.lastUsedAt)}`}
            </span>
            {me.passkeys.length > 1 && (
              <button className="quiet" disabled={removing} onClick={() => remove(passkey.id)}>
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      <button className="btn btn--secondary" disabled={adding} onClick={() => add()}>
        Add a passkey
      </button>
      <p className="bad" role="alert">{addError ?? removeError}</p>
    </section>
  );
}

function EReader({ me, onMe }: Omit<Props, "onSignOut">) {
  const [setup, setSetup] = useState<EReaderSetup>();
  const [changing, setChanging] = useState(false);
  const [show, busy, error] = useAction(() => api.eReader().then(setSetup));
  if (me.syncUsername === null || changing) {
    return (
      <section>
        <h2>Your e-reader</h2>
        <p className="muted">Enter the username and password your e-reader uses for CrossPoint Sync.</p>
        <SyncLogin
          me={me}
          onMe={(me) => {
            setSetup(undefined);
            setChanging(false);
            onMe(me);
          }}
        />
      </section>
    );
  }
  return (
    <section>
      <h2>Your e-reader</h2>
      <p className="muted">
        Connected as {me.syncUsername}. These settings sync your reading and let the e-reader download books from the library.
      </p>
      {setup && (
        <dl className="setup">
          <dt>Sync server</dt>
          <dd className="mono">{setup.syncUrl}</dd>
          <dt>OPDS catalogue</dt>
          <dd className="mono">{setup.opdsUrl}</dd>
          <dt>Username</dt>
          <dd className="mono">{setup.username}</dd>
          <dt>Password</dt>
          <dd className="mono">{setup.password}</dd>
        </dl>
      )}
      <div className="btn-row">
        <button className="btn btn--secondary" disabled={busy} onClick={() => (setup ? setSetup(undefined) : show())}>
          {setup ? "Hide the settings" : "Show the settings"}
        </button>
        <button className="btn btn--secondary" onClick={() => setChanging(true)}>
          Change the login
        </button>
      </div>
      <p className="bad" role="alert">{error}</p>
    </section>
  );
}

function SyncLogin({ me, onMe }: Omit<Props, "onSignOut">) {
  const [username, setUsername] = useState(me.syncUsername ?? "");
  const [password, setPassword] = useState("");
  const [connect, busy, error] = useAction(() => api.connectSync(username.trim(), password).then(onMe));
  return (
    <>
      <form className="fields" onSubmit={submit(connect)}>
        <label>
          Username
          <input value={username} required autoCapitalize="none" autoComplete="off" spellCheck={false} onChange={(event) => setUsername(event.target.value)} />
        </label>
        <label>
          Password
          <input type="password" value={password} required autoComplete="off" onChange={(event) => setPassword(event.target.value)} />
        </label>
        <button className="btn btn--primary" disabled={busy}>
          Connect
        </button>
      </form>
      <p className="bad" role="alert">{error}</p>
    </>
  );
}

const submit = (action: () => void) => (event: FormEvent) => {
  event.preventDefault();
  action();
};
