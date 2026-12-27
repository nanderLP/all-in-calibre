# A key that can only hand in files

Readers want to share a book from their iPhone straight to the Library. iOS doesn't let web apps into the share sheet; an Apple Shortcut can be there, but can't sign in. So a Reader can make a Drop Key and put it into a Shortcut.

The Drop Key works at `POST /api/share` and nowhere else, and that address accepts nothing but a Drop Key. It can't read the Library, see Jobs or sign in. Its answer says only whether the file was taken. We didn't let it work at `/api/drops` beside the session, because then the guard that keeps everything else closed would have to know about it.

## Consequences

The key is a plain secret on a phone. Whoever gets hold of it can add files to the Library until its Reader removes it or makes a new one. Only its hash is stored, so a lost key is replaced, not looked up.

It doesn't depend on the Account: giving a Reader another one leaves it working. Removing the Reader ends it.
