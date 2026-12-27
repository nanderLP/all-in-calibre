# Readers sign in with their atproto account

Readers sign in with the atproto account they already have, for example a Bluesky one, through OAuth. The app no longer has passkeys, so it has no way of its own to lose or recover a login: that is between a Reader and the server of their account. Someone with access to the machine still decides who gets in, by adding a Reader with their handle.

The app stores the account's DID, its permanent id, and compares that when someone comes back from signing in. A handle can move to someone else, so it is only shown. Which accounts may sign in is data in `readers.db`, not in the code.

It asks for the scope `atproto` alone, which says who someone is and gives no access to their data, and it gives the tokens back as soon as it knows. Books, Jobs and Reading Progress don't go into anyone's account: the books are Calibre's, and the progress is CrossPoint Sync's.

`readers.db` stays. It holds what can't be in an account: which Readers there are, their sessions, and their CrossPoint Sync passwords. A PDS doesn't encrypt what it stores, so passwords don't belong there.

E-readers can't sign in like this either. Nothing changes for them: they talk to CrossPoint Sync (0011), and a Shortcut uses a Drop Key (0014).

## Consequences

Accounts that weren't added are refused before their server is asked anything, so a stranger can find out whether a handle was added here. We accept that: the alternative sends everyone who mistypes through a whole sign-in first.

Nobody can sign in while the server of their account is down. Sessions that exist go on.

A Reader from the time of passkeys has no account until `add <name> <handle>` gives them one. Their old session ends then. The tables for passkeys and Invites are left in existing databases, unused, so the version before can be started again; remove them once that isn't wanted any more.

Moving the app to another address is no longer a problem: the login depends on `PUBLIC_URL` being right, but nothing is bound to it.
