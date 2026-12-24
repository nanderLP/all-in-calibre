import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

/** A login on the CrossPoint Sync server. */
export interface CrossPointAccount {
  username: string;
  password: string;
}

/** Someone who uses this app. The Library is everyone's; what a Reader reads is their own. */
export interface Reader {
  id: string;
  name: string;
  /** Null as long as this Reader has no e-reader connected. */
  crosspoint: CrossPointAccount | null;
}

export interface Passkey {
  /** The WebAuthn credential id, base64url. */
  id: string;
  readerId: string;
  publicKey: Uint8Array<ArrayBuffer>;
  counter: number;
  transports: string[];
  /** The kind of device it was made on, to tell passkeys apart. */
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface ReaderStore {
  create(name: string): Reader;
  get(id: string): Reader | undefined;
  /** By name, ignoring case. */
  named(name: string): Reader | undefined;
  /** In the order they joined. */
  list(): Reader[];
  rename(id: string, name: string): void;
  connect(id: string, crosspoint: CrossPointAccount): void;
  /** Also removes their passkeys, sessions, Invites and Drop Key. */
  remove(id: string): void;

  passkeys(readerId: string): Passkey[];
  passkey(id: string): Passkey | undefined;
  addPasskey(passkey: Omit<Passkey, "createdAt" | "lastUsedAt">): void;
  usedPasskey(id: string, counter: number): void;
  /** Also ends the sessions it started. */
  removePasskey(readerId: string, id: string): void;

  /** Returns the secret for the link; only its hash is kept. */
  invite(readerId: string): string;
  invited(token: string): Reader | undefined;
  /** Uses up the Invite. False when it was used or ran out in the meantime. */
  redeem(token: string): boolean;

  /** Returns the secret for the cookie; only its hash is kept. */
  startSession(passkeyId: string): string;
  session(token: string): Reader | undefined;
  /** Makes a session last its full time again. */
  extendSession(token: string): void;
  endSession(token: string): void;

  /** Returns the secret; only its hash is kept. A Reader has one Drop Key: the one before stops working. */
  makeDropKey(readerId: string): string;
  dropKey(readerId: string): DropKey | undefined;
  /** Whose Drop Key it is. Counts as using it. */
  useDropKey(key: string): Reader | undefined;
  removeDropKey(readerId: string): void;
}

/** Lets something that can't use a passkey hand in files, and nothing else. */
export interface DropKey {
  createdAt: string;
  lastUsedAt: string | null;
}

const DAY_MS = 86_400_000;
export const SESSION_DAYS = 90;
export const INVITE_DAYS = 7;

export function sqliteReaderStore(path: string): ReaderStore {
  // The command line tool writes to the same file while the app runs.
  const db = new DatabaseSync(path, { timeout: 5000 });
  chmodSync(path, 0o600); // It holds sync logins.
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS readers (
      id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, syncUsername TEXT, syncPassword TEXT, createdAt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS passkeys (
      id TEXT PRIMARY KEY, readerId TEXT NOT NULL REFERENCES readers ON DELETE CASCADE, publicKey BLOB NOT NULL, counter INTEGER NOT NULL,
      transports TEXT NOT NULL, label TEXT NOT NULL, createdAt TEXT NOT NULL, lastUsedAt TEXT);
    CREATE TABLE IF NOT EXISTS invites (
      hash TEXT PRIMARY KEY, readerId TEXT NOT NULL REFERENCES readers ON DELETE CASCADE, expiresAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (
      hash TEXT PRIMARY KEY, passkeyId TEXT NOT NULL REFERENCES passkeys ON DELETE CASCADE, expiresAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS dropKeys (
      readerId TEXT PRIMARY KEY REFERENCES readers ON DELETE CASCADE, hash TEXT NOT NULL UNIQUE, createdAt TEXT NOT NULL, lastUsedAt TEXT)`);

  type Row = Record<string, unknown>;
  const toReader = (row: Row): Reader => ({
    id: row.id as string,
    name: row.name as string,
    crosspoint: row.syncUsername === null ? null : { username: row.syncUsername as string, password: row.syncPassword as string },
  });
  const toPasskey = (row: Row) => ({ ...row, publicKey: new Uint8Array(row.publicKey as Uint8Array), transports: JSON.parse(row.transports as string) }) as Passkey;
  const reader = (row: Row | undefined) => (row ? toReader(row) : undefined);

  const store: ReaderStore = {
    create(name) {
      const id = randomUUID();
      db.prepare("INSERT INTO readers (id, name, createdAt) VALUES (?, ?, ?)").run(id, name, new Date().toISOString());
      return store.get(id)!;
    },
    get: (id) => reader(db.prepare("SELECT * FROM readers WHERE id = ?").get(id)),
    named: (name) => reader(db.prepare("SELECT * FROM readers WHERE name = ?").get(name)),
    list: () => db.prepare("SELECT * FROM readers ORDER BY createdAt").all().map(toReader),
    rename: (id, name) => void db.prepare("UPDATE readers SET name = ? WHERE id = ?").run(name, id),
    connect: (id, { username, password }) => void db.prepare("UPDATE readers SET syncUsername = ?, syncPassword = ? WHERE id = ?").run(username, password, id),
    remove: (id) => void db.prepare("DELETE FROM readers WHERE id = ?").run(id),

    passkeys: (readerId) => db.prepare("SELECT * FROM passkeys WHERE readerId = ? ORDER BY createdAt").all(readerId).map(toPasskey),
    passkey(id) {
      const row = db.prepare("SELECT * FROM passkeys WHERE id = ?").get(id);
      return row && toPasskey(row);
    },
    addPasskey({ id, readerId, publicKey, counter, transports, label }) {
      db.prepare("INSERT INTO passkeys (id, readerId, publicKey, counter, transports, label, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
        id, readerId, publicKey, counter, JSON.stringify(transports), label, new Date().toISOString(),
      );
    },
    usedPasskey: (id, counter) => void db.prepare("UPDATE passkeys SET counter = ?, lastUsedAt = ? WHERE id = ?").run(counter, new Date().toISOString(), id),
    removePasskey: (readerId, id) => void db.prepare("DELETE FROM passkeys WHERE id = ? AND readerId = ?").run(id, readerId),

    invite(readerId) {
      const token = secret();
      db.prepare("DELETE FROM invites WHERE expiresAt <= ?").run(Date.now());
      db.prepare("INSERT INTO invites (hash, readerId, expiresAt) VALUES (?, ?, ?)").run(hash(token), readerId, Date.now() + INVITE_DAYS * DAY_MS);
      return token;
    },
    invited: (token) =>
      reader(db.prepare("SELECT readers.* FROM invites JOIN readers ON readers.id = readerId WHERE hash = ? AND expiresAt > ?").get(hash(token), Date.now())),
    redeem: (token) => db.prepare("DELETE FROM invites WHERE hash = ? AND expiresAt > ?").run(hash(token), Date.now()).changes === 1,

    startSession(passkeyId) {
      const token = secret();
      db.prepare("DELETE FROM sessions WHERE expiresAt <= ?").run(Date.now());
      db.prepare("INSERT INTO sessions (hash, passkeyId, expiresAt) VALUES (?, ?, ?)").run(hash(token), passkeyId, Date.now() + SESSION_DAYS * DAY_MS);
      return token;
    },
    session: (token) =>
      reader(
        db
          .prepare(
            "SELECT readers.* FROM sessions JOIN passkeys ON passkeys.id = passkeyId JOIN readers ON readers.id = readerId WHERE hash = ? AND expiresAt > ?",
          )
          .get(hash(token), Date.now()),
      ),
    extendSession: (token) => void db.prepare("UPDATE sessions SET expiresAt = ? WHERE hash = ?").run(Date.now() + SESSION_DAYS * DAY_MS, hash(token)),
    endSession: (token) => void db.prepare("DELETE FROM sessions WHERE hash = ?").run(hash(token)),

    makeDropKey(readerId) {
      const key = secret();
      db.prepare("INSERT OR REPLACE INTO dropKeys (readerId, hash, createdAt) VALUES (?, ?, ?)").run(readerId, hash(key), new Date().toISOString());
      return key;
    },
    dropKey(readerId) {
      const row = db.prepare("SELECT createdAt, lastUsedAt FROM dropKeys WHERE readerId = ?").get(readerId);
      return row && ({ ...row } as unknown as DropKey);
    },
    useDropKey(key) {
      const row = db.prepare("UPDATE dropKeys SET lastUsedAt = ? WHERE hash = ? RETURNING readerId").get(new Date().toISOString(), hash(key));
      return row && store.get(row.readerId as string);
    },
    removeDropKey: (readerId) => void db.prepare("DELETE FROM dropKeys WHERE readerId = ?").run(readerId),
  };
  return store;
}

const secret = () => randomBytes(32).toString("base64url");
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
