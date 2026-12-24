import { useState, type FormEvent } from "react";
import { api, type EReaderSetup, type Me, type ShortcutSetup } from "./api.ts";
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
      <Shortcut me={me} onMe={onMe} />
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

/** iPhones don't let web apps into the share sheet, but a Shortcut can hand files to this one. */
function Shortcut({ me, onMe }: Omit<Props, "onSignOut">) {
  const [setup, setSetup] = useState<ShortcutSetup>();
  const [make, making, makeError] = useAction(async () => {
    setSetup(await api.makeDropKey());
    onMe(await api.me());
  });
  const [remove, removing, removeError] = useAction(async () => {
    onMe(await api.removeDropKey());
    setSetup(undefined);
  });
  const key = me.dropKey;
  return (
    <section>
      <h2>Share from your iPhone</h2>
      <p className="muted">
        A Shortcut puts this library in the iPhone's share sheet. It needs an upload key, which can add books and nothing else.
      </p>
      {setup ? (
        <ShortcutSteps setup={setup} />
      ) : (
        key && (
          <p>
            Your key was made on {day(key.createdAt)}
            {key.lastUsedAt ? ` and last used on ${day(key.lastUsedAt)}` : " and not used yet"}. A new key replaces it.
          </p>
        )
      )}
      <div className="btn-row">
        {!setup && (
          <button className="btn btn--secondary" disabled={making} onClick={() => make()}>
            {key ? "Make a new key" : "Make an upload key"}
          </button>
        )}
        {setup && (
          <button className="btn btn--secondary" onClick={() => setSetup(undefined)}>
            Done
          </button>
        )}
        {key && (
          <button className="btn btn--secondary" disabled={removing} onClick={() => remove()}>
            Remove the key
          </button>
        )}
      </div>
      <p className="bad" role="alert">{makeError ?? removeError}</p>
    </section>
  );
}

function ShortcutSteps({ setup }: { setup: ShortcutSetup }) {
  return (
    <>
      <p>Do this on your iPhone now: the key is shown only this once.</p>
      <ol className="steps">
        <li>In the Shortcuts app, make a new shortcut and name it, for example "Add to Books".</li>
        <li>
          Open its details (the i button) and turn on <b>Show in Share Sheet</b>. In the block that appears at the top, tap <b>Any</b> and leave only <b>Files</b> on.
        </li>
        <li>
          Add the action <b>Get Contents of URL</b> with this address:
          <Copy value={setup.url} />
        </li>
        <li>
          Tap <b>Show More</b> and set the method to <b>POST</b>. Add a header named <b>Authorization</b> with this text:
          <Copy value={`Bearer ${setup.key}`} />
        </li>
        <li>
          Set Request Body to <b>Form</b>. Add a field of the type <b>File</b>, name it <b>file</b>, and choose <b>Shortcut Input</b> as its value.
        </li>
        <li>
          Add the action <b>Show Notification</b> with <b>Contents of URL</b> as its text, so you see whether it worked.
        </li>
      </ol>
      <p className="muted">Then share a book and pick the Shortcut. The first time, allow it to connect to this library.</p>
    </>
  );
}

function Copy({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="copy">
      <code className="mono">{value}</code>
      <button className="btn btn--secondary" onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true), () => {})}>
        {copied ? "Copied" : "Copy"}
      </button>
    </span>
  );
}

const day = (moment: string) => formatDay(dayOf(moment), { day: "numeric", month: "short", year: "numeric" });

const submit = (action: () => void) => (event: FormEvent) => {
  event.preventDefault();
  action();
};
