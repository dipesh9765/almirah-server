import { describe, expect, it, vi } from 'vitest';
import { makeHarness } from '../testing/harness.js';
import { renderNoNetworkPage, renderPairingPage } from './pairingPage.js';

describe('renderPairingPage', () => {
  it('renders an html page with an inline SVG QR and a self-refresh', async () => {
    const html = await renderPairingPage(
      { v: 1, host: '192.168.1.20', port: 47321, code: 'abc' },
      new Date(),
    );
    expect(html).toMatch(/^<!DOCTYPE html>/);
    expect(html).toMatch(/<svg[\s>]/);
    expect(html).toContain('http-equiv="refresh"');
    expect(html).toContain('192.168.1.20:47321');
  });
  it('escapes the host in the visible text', async () => {
    const html = await renderPairingPage(
      { v: 1, host: '"><script>alert(1)</script>&', port: 1, code: 'c' },
      new Date(),
    );
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('&#34;&#62;&#60;script&#62;alert(1)&#60;/script&#62;&#38;');
  });
});

describe('GET /pairing', () => {
  it('serves the page to loopback with no-store, issuing a code that actually pairs', async () => {
    const h = await makeHarness();
    const issued: string[] = [];
    const real = h.app.pairing.issueCode.bind(h.app.pairing);
    vi.spyOn(h.app.pairing, 'issueCode').mockImplementation(() => {
      const code = real();
      issued.push(code);
      return code;
    });
    const res = await h.app.server.inject({ method: 'GET', url: '/pairing' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatch(/<svg[\s>]/);
    expect(issued).toHaveLength(1);
    const paired = await h.call('POST', '/pair', {
      token: null,
      payload: { code: issued[0], deviceName: 'Phone B' },
    });
    expect(paired.status).toBe(200);
  });
  it('needs no bearer token (it is the bootstrap) and issues a fresh code per load', async () => {
    const h = await makeHarness();
    const spy = vi.spyOn(h.app.pairing, 'issueCode');
    await h.app.server.inject({ method: 'GET', url: '/pairing' });
    await h.app.server.inject({ method: 'GET', url: '/pairing' });
    expect(spy.mock.results).toHaveLength(2);
    expect(spy.mock.results[0]?.value).not.toBe(spy.mock.results[1]?.value);
  });
  it.each(['192.168.1.50', '10.0.0.2', '::ffff:192.168.1.50', 'fe80::1'])(
    'is 404 for non-loopback %s and issues no code',
    async (remoteAddress) => {
      const h = await makeHarness();
      const spy = vi.spyOn(h.app.pairing, 'issueCode');
      const res = await h.app.server.inject({ method: 'GET', url: '/pairing', remoteAddress });
      expect(res.statusCode).toBe(404);
      expect(res.body).not.toMatch(/<svg/);
      expect(spy).not.toHaveBeenCalled();
    },
  );
  it.each(['127.0.0.1', '::1', '::ffff:127.0.0.1'])('is served for loopback %s', async (remoteAddress) => {
    const h = await makeHarness();
    const res = await h.app.server.inject({ method: 'GET', url: '/pairing', remoteAddress });
    expect(res.statusCode).toBe(200);
  });
});

describe('GET /pairing hardening', () => {
  it.each(['evil.example:47322', 'evil.example', '192.168.1.50:47322'])(
    'is 404 from loopback when Host is %s (DNS rebinding) and issues no code',
    async (host) => {
      const h = await makeHarness();
      const spy = vi.spyOn(h.app.pairing, 'issueCode');
      const res = await h.app.server.inject({ method: 'GET', url: '/pairing', headers: { host } });
      expect(res.statusCode).toBe(404);
      expect(spy).not.toHaveBeenCalled();
    },
  );
  it.each(['127.0.0.1:47322', 'localhost:47322', '[::1]:47322', 'LOCALHOST'])(
    'serves Host %s',
    async (host) => {
      const h = await makeHarness();
      const res = await h.app.server.inject({ method: 'GET', url: '/pairing', headers: { host } });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-security-policy']).toBe("frame-ancestors 'none'");
    },
  );
});

describe('renderNoNetworkPage', () => {
  it('explains the laptop is offline and shows no QR', () => {
    const html = renderNoNetworkPage();
    expect(html).toContain("isn't on Wi-Fi");
    expect(html).not.toMatch(/<svg/);
  });
});
