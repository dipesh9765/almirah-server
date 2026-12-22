# Reaching the laptop from outside the home network

Almirah's phone app normally finds the laptop on the home Wi-Fi. With **Let my phone connect from anywhere**
switched on in the laptop's tray menu, the same phone can also reach it over mobile data or any other network.

## How it works

- The laptop runs Cloudflare's `cloudflared` program, which connects **out** to Cloudflare and receives an
  address like `https://quiet-river-lamp-cake.trycloudflare.com`. No router setting, no open port.
- That address forwards to the laptop's normal Almirah server, so every route works unchanged, over HTTPS.
- It is **off** until the user ticks the tray item. The choice is remembered across restarts.
- Without a `remote` section in `config.json` the address is random and changes whenever `cloudflared`
  restarts (laptop restart, crash, sleep for a long time). See "Fixed address" below to avoid that.

## What the phone app must do

The laptop side is finished; the phone app (a separate project) needs these changes:

1. **Learn the address while on the home network.** After pairing, and every time the app finds the laptop
   on the local network, call `GET /remote` with the usual `Authorization: Bearer <token>` header:

   ```json
   { "url": "https://quiet-river-lamp-cake.trycloudflare.com" }
   ```

   `url` is `null` when internet access is off or not ready yet. Store the latest non-null value (and clear
   it when the laptop says `null`).

2. **Fall back to it.** When the local address does not answer, use the stored `url` as the base for the
   same requests (`/hello`, `/status`, `/files`, `/files/:id/thumb`, `/files/:id/content`, uploads…).
   Verify the laptop the same way as on the home network: send `GET /hello?device=<id>&nonce=<random>` and
   check `proof`.

3. **Pairing stays local.** `POST /pair` and the pairing page are refused (404) for requests that come
   through the tunnel, so a phone must be paired on the home Wi-Fi first.

4. **Expect slower, metered traffic.** Use thumbnails first and fetch originals on tap; keep large uploads
   on Wi-Fi if the user wants (that is a phone-app choice, the laptop accepts either).

5. **When the stored address stops working** and the laptop is not on the local network, show something like
   "Your laptop's internet address changed. Open Almirah once on your home Wi-Fi to reconnect." The next
   `GET /remote` on the home network fixes it.

## Fixed address (optional)

For an address that never changes, make a tunnel in the Cloudflare dashboard (Zero Trust > Networks >
Tunnels > Create a tunnel > Cloudflared), add a public hostname that points to
`http://127.0.0.1:47322` (or your configured port), and put these in `~/.almirah/config.json`:

```json
{
  "remote": {
    "tunnelToken": "the long token Cloudflare shows",
    "publicUrl": "https://almirah.example.com"
  }
}
```

This needs a Cloudflare account and a domain, so it suits one owner rather than everyone who installs
Almirah. Treat the token like a password: anyone holding it can run a tunnel for that hostname.

## Security notes

- Requests through the tunnel are still protected by the pairing token (256 random bits). Nothing is
  served without it except `GET /hello`, which reveals only that this is an Almirah laptop.
- Traffic is encrypted between the phone and Cloudflare, and between Cloudflare and the laptop, but
  **Cloudflare terminates the encryption**, so in principle it can see the traffic. See `PRIVACY.md`.
- Quick tunnels (`trycloudflare.com`) are meant by Cloudflare for testing and carry no uptime promise. Fine
  for personal use; for a product used by many people, a relay run by the Almirah project (or WebRTC with a
  relay fallback) is the next step.
- If the user no longer wants internet access, unticking the menu item stops `cloudflared` immediately.
