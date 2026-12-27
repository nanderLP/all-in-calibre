# Readers sign in with passkeys, by invite only

_Replaced by [0016](0016-sign-in-with-an-atproto-account.md), except for what it says about e-readers and the CrossPoint Sync password._

The app is on the public internet and used by more than one person, so it needs to know who is there. Readers sign in with a passkey and nothing else: there is no password to guess, reuse or phish. There is no sign-up page either. Someone with access to the machine makes an Invite, a link that works once; the same command is the way back in after a lost passkey.

The Invite's secret comes after the `#` of the link, so it never reaches a server log. The database keeps only hashes of Invites and sessions.

E-readers can't use passkeys. They never talk to this app: they sync, and download books through OPDS, at CrossPoint Sync, each Reader with their own login there. The app doesn't offer a second, weaker way in for them. The one exception, for handing in files, is in ADR 0014.

## Consequences

Passkeys are bound to `PUBLIC_URL`. When the address changes, every Reader needs a new Invite.

The app must send a Reader's CrossPoint Sync password to that server, and shows it to its owner for setting up an e-reader, so it can't be hashed. It is stored as it is, in a file only the app can read. An encryption key next to it on the same machine would protect little.

All Readers are equal: each may import, approve and reject for everyone.
