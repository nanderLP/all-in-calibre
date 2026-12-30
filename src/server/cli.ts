/** Who may use the app is decided on the machine that runs it: `node src/server/cli.ts`. */
import { join } from "node:path";
import { loadConfig } from "./config.ts";
import { checkCrossPoint } from "./reading.ts";
import { INVITE_DAYS, sqliteReaderStore } from "./readers.ts";

const USAGE = `Usage: node src/server/cli.ts <command>
  invite <name>   Print a link to add a passkey for this reader. Makes the reader if there is none by that name.
                  With SYNC_USERNAME and SYNC_PASSWORD set, also connects their CrossPoint Sync login.
  list            Show who can use the app.
  remove <name>   Remove a reader with their passkeys. Their CrossPoint Sync account stays as it is.`;

const config = loadConfig();
const readers = sqliteReaderStore(join(config.dataDir, "readers.db"));
const [command, ...words] = process.argv.slice(2);
const name = words.join(" ").trim();

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (command === "invite" && name) {
  if (name.length > 40) fail("A name has 1 to 40 characters.");
  const { SYNC_USERNAME: username, SYNC_PASSWORD: password } = process.env;
  const crosspoint = username && password ? { username, password } : null;
  if (crosspoint) {
    if (!config.crosspoint) fail("Set CROSSPOINT_URL before connecting a CrossPoint Sync login.");
    await checkCrossPoint(config.crosspoint.url, crosspoint).catch((error: Error) => fail(error.message));
  }
  const reader = readers.named(name) ?? readers.create(name);
  if (crosspoint) readers.connect(reader.id, crosspoint);
  // After the #, so it never reaches a server log.
  console.log(`${new URL(config.publicUrl).origin}/#/invite/${readers.invite(reader.id)}`);
  console.error(`For ${reader.name}. Works once, within ${INVITE_DAYS} days. Whoever opens it first gets in as ${reader.name}.`);
} else if (command === "list") {
  for (const { id, name, crosspoint } of readers.list()) {
    console.log(`${name}: passkeys ${readers.passkeys(id).length}, CrossPoint Sync ${crosspoint?.username ?? "not connected"}`);
  }
} else if (command === "remove" && name) {
  const reader = readers.named(name) ?? fail(`There is no reader called ${name}.`);
  readers.remove(reader.id);
  console.log(`Removed ${reader.name}.`);
} else {
  fail(USAGE);
}
