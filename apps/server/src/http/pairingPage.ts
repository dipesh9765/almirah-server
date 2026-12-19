import type { PairingPayload } from '@almirah/shared';
import QRCode from 'qrcode';

/** A fresh code is issued per page load; reloading before the 5-minute expiry keeps the QR usable. */
const REFRESH_SECONDS = 240;

const STYLE = `
  body { font-family: "Segoe UI", system-ui, sans-serif; margin: 0; min-height: 100vh; display: grid;
         place-items: center; background: #f6f4ef; color: #1f1d1a; }
  main { text-align: center; max-width: 28rem; padding: 2rem; }
  h1 { font-size: 1.5rem; font-weight: 600; margin: 0 0 .5rem; }
  p { line-height: 1.5; margin: .5rem 0; font-size: 1rem; }
  .qr { width: min(24rem, 60vh); aspect-ratio: 1; margin: 1.5rem auto; background: #fff; padding: .5rem;
        border-radius: .75rem; box-shadow: 0 1px 3px rgb(0 0 0 / .12); }
  .qr svg { width: 100%; height: 100%; display: block; }
  .muted { color: #57524a; }
  a { color: #1f5f3a; }`;

export async function renderPairingPage(payload: PairingPayload, madeAt: Date): Promise<string> {
  const svg = await QRCode.toString(JSON.stringify(payload), {
    type: 'svg',
    margin: 2,
    errorCorrectionLevel: 'M',
  });
  const time = madeAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return page(
    `<meta http-equiv="refresh" content="${REFRESH_SECONDS}">`,
    `<h1>Pair a phone</h1>
  <p>Open Almirah on your phone and scan this code. The phone must be on the same Wi-Fi.</p>
  <div class="qr" role="img" aria-label="Pairing QR code">${svg.replace('<svg', '<svg aria-hidden="true"')}</div>
  <p class="muted">Code made at ${escapeHtml(time)}. It works for one phone and expires after 5 minutes;
  this page makes a new one by itself. <a href="/pairing">New code now</a></p>
  <p class="muted">Laptop address: ${escapeHtml(payload.host)}:${payload.port}</p>`,
  );
}

/** Shown instead of a QR the phone could never use. */
export function renderNoNetworkPage(): string {
  return page(
    `<meta http-equiv="refresh" content="15">`,
    `<h1>This laptop isn't on Wi-Fi</h1>
  <p>Connect it to the same Wi-Fi as your phone. This page checks again every few seconds.</p>`,
  );
}

function page(head: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
${head}
<title>Pair a phone · Almirah</title>
<style>${STYLE}
</style>
</head>
<body>
<main>
  ${body}
</main>
</body>
</html>`;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
