/** Who may use the app is decided on the machine that runs it: `node src/server/cli.ts`. */
import { join } from "node:path";
import { atprotoLogin } from "./atproto.ts";
import { loadConfig } from "./config.ts";
import { checkCrossPoint } from "./reading.ts";
import { sqliteReaderStore } from "./readers.ts";

const USAGE = `Usage: node src/server/cli.ts <command>
  add <name> <handle>  Let someone sign in with their atproto account, for example: add Anna anna.bsky.social
                       For a reader there is, this links the account or replaces the one before.
                       With SYNC_USERNAME and SYNC_PASSWORD set, also connects their CrossPoint Sync login.
  list                 Show who can use the app.
  remove <name>        Remove a reader. Their accounts, here and on CrossPoint Sync, stay as they are.`;

const config = loadConfig();
const readers = sqliteReaderStore(join(config.dataDir, "readers.db"));
const [command, ...words] = process.argv.slice(2);
const handle = command === "add" ? words.pop() : undefined;
const name = words.join(" ").trim();

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (command === "add" && name && handle) {
  if (name.length > 40) fail("A name has 1 to 40 characters.");
  const { SYNC_USERNAME: username, SYNC_PASSWORD: password } = process.env;
  const crosspoint = username && password ? { username, password } : null;
  if (crosspoint) {
    if (!config.crosspoint) fail("Set CROSSPOINT_URL before connecting a CrossPoint Sync login.");
    await checkCrossPoint(config.crosspoint.url, crosspoint).catch((error: Error) => fail(error.message));
  }
  // The handle only finds the account. What counts from here on is its DID.
  const account = await atprotoLogin(config.publicUrl).find(handle).catch((error: Error) => fail(error.message));
  const owner = readers.withAccount(account.did);
  if (owner && owner.id !== readers.named(name)?.id) fail(`${owner.name} already signs in with this account.`);
  const reader = readers.named(name) ?? readers.create(name);
  readers.link(reader.id, account);
  if (crosspoint) readers.connect(reader.id, crosspoint);
  console.log(`${reader.name} can sign in as ${account.handle ?? account.did} at ${new URL(config.publicUrl).origin}`);
} else if (command === "list") {
  for (const { name, account, crosspoint } of readers.list()) {
    console.log(`${name}: ${account ? `${account.handle ?? "no handle"} (${account.did})` : "no account, can't sign in"}, CrossPoint Sync ${crosspoint?.username ?? "not connected"}`);
  }
} else if (command === "remove" && name) {
  const reader = readers.named(name) ?? fail(`There is no reader called ${name}.`);
  readers.remove(reader.id);
  console.log(`Removed ${reader.name}.`);
} else {
  fail(USAGE);
}
