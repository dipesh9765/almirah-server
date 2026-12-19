# Almirah — laptop app

Back up your Android phone's photos, videos and documents to your own Windows laptop over home Wi-Fi.
No cloud, no account, no subscription. This repository is the laptop side; the phone app is **Almirah** on
Google Play.

## Install (Windows 10 or 11)

1. Press **Code → Download ZIP** above and unzip it somewhere it can stay (Almirah runs from that folder).
2. Double-click **`setup.bat`**.
3. When the browser opens, scan the code with the Almirah phone app.

`setup.bat` installs Node.js, FFmpeg and Tesseract (with winget) if they are missing, downloads the
text-reading models for English, Hindi and Marathi, builds the app, and asks for administrator approval to
start it at logon and open its port to your **private** network only.

Backups go to `D:\Almirah` (or `Almirah` in your user folder if there is no `D:` drive). Settings are in
`~/.almirah/config.json`.

- **Remove it:** double-click `uninstall-autostart.bat`. Your backed-up files are not touched.
- **Something wrong:** run `check-autostart.bat` and read `autostart-report.txt`.
- **Update:** quit Almirah from the tray, replace the folder with a new download, run `setup.bat` again.

## Security

The phone and laptop talk over plain HTTP on your home network, protected by a pairing token. Use it only on
a network you trust, and never forward its port to the internet. Privacy: [PRIVACY.md](PRIVACY.md).

## Development

```powershell
npm ci --ignore-scripts   # without the flag npm tries to compile SQLite, which needs Visual Studio
npm test
```

MIT licence, see [LICENSE](LICENSE).
