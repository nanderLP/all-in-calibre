import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { Account } from "./atproto.ts";

/** A login on the CrossPoint Sync server. */
export interface CrossPointAccount {
  username: string;
  password: string;
}

/** Someone who uses this app. The Library is everyone's; what a Reader reads is their own. */
export interface Reader {
  id: string;
  name: string;
  /** Who they are on atproto, null until someone links it. */
  account: Account | null;
  /** Null as long as this Reader has no e-reader connected. */
  crosspoint: CrossPointAccount | null;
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
  /** Also removes their sessions and Drop Key. */
  remove(id: string): void;

  withAccount(did: string): Reader | undefined;
  /** The account this Reader signs in with. Another one than before ends their sessions. */
  link(id: string, account: Account): void;

  /** Returns the secret for the cookie; only its hash is kept. */
  startSession(readerId: string): string;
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

/** Lets something that can't sign in hand in files, and nothing else. */
export interface DropKey {
  createdAt: string;
  lastUsedAt: string | null;
}

const DAY_MS = 86_400_000;
export const SESSION_DAYS = 90;

export function sqliteReaderStore(path: string): ReaderStore {
  // The command line tool writes to the same file while the app runs.
  const db = new DatabaseSync(path, { timeout: 5000 });
  chmodSync(path, 0o600); // It holds sync logins.
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS readers (
      id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, syncUsername TEXT, syncPassword TEXT, createdAt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS accountSessions (
      hash TEXT PRIMARY KEY, readerId TEXT NOT NULL REFERENCES readers ON DELETE CASCADE, expiresAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS dropKeys (
      readerId TEXT PRIMARY KEY REFERENCES readers ON DELETE CASCADE, hash TEXT NOT NULL UNIQUE, createdAt TEXT NOT NULL, lastUsedAt TEXT)`);
  // A database from the time of passkeys keeps its old tables, so that version can still open it (docs/adr/0016).
  const columns = db.prepare("SELECT name FROM pragma_table_info('readers')").all().map(({ name }) => name);
  if (!columns.includes("did")) db.exec("ALTER TABLE readers ADD COLUMN did TEXT; ALTER TABLE readers ADD COLUMN handle TEXT");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS readersByDid ON readers (did)");

  type Row = Record<string, unknown>;
  const toReader = (row: Row): Reader => ({
    id: row.id as string,
    name: row.name as string,
    account: row.did === null ? null : { did: row.did as string, handle: row.handle as string | null },
    crosspoint: row.syncUsername === null ? null : { username: row.syncUsername as string, password: row.syncPassword as string },
  });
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

    withAccount: (did) => reader(db.prepare("SELECT * FROM readers WHERE did = ?").get(did)),
    link(id, { did, handle }) {
      if (store.get(id)?.account?.did !== did) db.prepare("DELETE FROM accountSessions WHERE readerId = ?").run(id);
      db.prepare("UPDATE readers SET did = ?, handle = ? WHERE id = ?").run(did, handle, id);
    },

    startSession(readerId) {
      const token = secret();
      db.prepare("DELETE FROM accountSessions WHERE expiresAt <= ?").run(Date.now());
      db.prepare("INSERT INTO accountSessions (hash, readerId, expiresAt) VALUES (?, ?, ?)").run(hash(token), readerId, Date.now() + SESSION_DAYS * DAY_MS);
      return token;
    },
    session: (token) =>
      reader(
        db
          .prepare(
            "SELECT readers.* FROM accountSessions JOIN readers ON readers.id = readerId WHERE hash = ? AND expiresAt > ?",
          )
          .get(hash(token), Date.now()),
      ),
    extendSession: (token) => void db.prepare("UPDATE accountSessions SET expiresAt = ? WHERE hash = ?").run(Date.now() + SESSION_DAYS * DAY_MS, hash(token)),
    endSession: (token) => void db.prepare("DELETE FROM accountSessions WHERE hash = ?").run(hash(token)),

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
