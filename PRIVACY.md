# Almirah privacy policy

_Last updated: 19 December 2026_

Almirah is made by Dipesh Marathe. It copies files from your Android phone to a laptop **that you own**, over your own Wi-Fi. There is no
Almirah account and no Almirah server. The developer never receives your files or information about you.

## What the phone app accesses

| Access | Why |
|---|---|
| Photos and videos, including their location tags | To back them up unchanged to your laptop |
| All files access (optional) | To find and back up PDF, Office and text files. Files are only read |
| Camera | Only to scan the pairing code shown by your laptop |
| Network and Wi-Fi state | To find your laptop and back up only on Wi-Fi |
| Running in the background | To back up new photos without opening the app |

## Where your data goes

Your files, their names, dates and folders, and your phone's name go to your laptop and are stored there,
under your control. The connection is plain HTTP on your local network, protected by a pairing token; it is
not encrypted, so use Almirah on a network you trust.

**Optional: using it away from home.** If you tick "Let my phone connect from anywhere" on the laptop, your
phone's requests travel over HTTPS through [Cloudflare's tunnel service](https://www.cloudflare.com/privacy/)
to your laptop. The files still end up only on your laptop, but they pass through Cloudflare's network, which
ends the encryption on its side and could in principle see them. Cloudflare's own privacy policy applies to
that traffic. This is off until you turn it on, and unticking it turns it off again.

The app has no advertising and no analytics of its own. The code scanner uses Google's ML Kit, which may send
Google diagnostic information such as device model, app version, performance figures and an identifier; it does
not send your camera images. See [Google's ML Kit disclosure](https://developers.google.com/ml-kit/android-data-disclosure).

## Keeping and deleting

Uninstalling the app removes everything it stored on the phone, including the pairing token. Backed-up files
stay on your laptop until you delete them there.

## Children

Almirah is not directed at children under 13.

## Contact

Open an issue at <https://github.com/dipesh9765/almirah-server/issues>.
