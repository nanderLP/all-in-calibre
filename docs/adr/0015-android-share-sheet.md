# The installed app is in Android's share sheet

Android lets an installed web app take shared files: the manifest's `share_target` makes the browser post them to `/share`. The service worker answers that request. It keeps the files and opens Import, and the page hands them in like any other Drop.

We didn't let the server take the post. It would have to accept a form that comes from outside the app, which the `Origin` check and the `SameSite=Strict` session cookie are there to refuse. It also couldn't wait for someone whose session is over: now the file stays on the device until they have signed in.

## Consequences

It needs the app installed from a browser that supports it, such as Chrome on Android. iPhones don't, and use the Shortcut (0014).

A file the server didn't answer for stays on the device and is tried again whenever the page opens, for a day.

The manifest lists the file types. `application/octet-stream` is among them because Android has no type for some ebook formats, so the app is also offered for files it then turns down. Plain text and HTML are left out: with them it would be offered for every shared link.
