import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { helloProofInput, type PairRequest, type PairResponse } from '@almirah/shared';
import type { Device, DevicesRepo } from '../db/devicesRepo.js';
import { AppError } from '../errors.js';

const CODE_TTL_MS = 5 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 5;
const RATE_WINDOW_MS = 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 10;
/** last_seen_at is informational; writing it on every 8 MB chunk would cost an fsync each time. */
const TOUCH_INTERVAL_MS = 60 * 1000;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** One-time pairing codes (shown as a QR on the laptop) and the device tokens they are exchanged for. */
export class Pairing {
  private readonly codes = new Map<string, number>(); // code → expiry (ms)
  private readonly requestsByIp = new Map<string, number[]>();
  private readonly lastTouched = new Map<string, number>(); // device id → ms
  private failedAttempts = 0;

  constructor(
    private readonly devices: DevicesRepo,
    private readonly now: () => Date,
  ) {}

  issueCode(): string {
    const nowMs = this.now().getTime();
    for (const [old, expiry] of this.codes) if (expiry < nowMs) this.codes.delete(old);
    // A fresh QR starts a fresh guess budget; old wrong guesses must not wipe it.
    this.failedAttempts = 0;
    const code = randomBytes(24).toString('base64url');
    this.codes.set(code, nowMs + CODE_TTL_MS);
    return code;
  }

  pair(req: PairRequest, ip: string): PairResponse {
    this.limitRate(ip);
    const nowMs = this.now().getTime();
    const expiry = this.codes.get(req.code);
    if (expiry === undefined || expiry < nowMs) {
      // Too many wrong guesses invalidate every outstanding code; the user simply shows a new QR.
      if (++this.failedAttempts >= MAX_FAILED_ATTEMPTS) {
        this.codes.clear();
        this.failedAttempts = 0;
      }
      throw new AppError('unauthorized', 401, 'Pairing code is invalid or expired');
    }
    this.codes.delete(req.code);
    this.failedAttempts = 0;

    const token = randomBytes(32).toString('base64url');
    const nowIso = this.now().toISOString();
    if (req.deviceId !== undefined && this.devices.exists(req.deviceId)) {
      this.devices.replaceToken(req.deviceId, req.deviceName, hashToken(token), nowIso);
      return { deviceId: req.deviceId, token };
    }
    const deviceId = randomUUID();
    this.devices.insert(deviceId, req.deviceName, hashToken(token), nowIso);
    return { deviceId, token };
  }

  /** The answer to a phone's /hello challenge; undefined when this laptop doesn't know the device. */
  helloProof(deviceId: string, nonce: string): string | undefined {
    const tokenHash = this.devices.tokenHashOf(deviceId);
    return tokenHash === undefined ? undefined : hashToken(helloProofInput(tokenHash, nonce));
  }

  authenticate(token: string): Device | undefined {
    const device = this.devices.findByTokenHash(hashToken(token));
    if (!device) return undefined;
    const now = this.now();
    if (now.getTime() - (this.lastTouched.get(device.id) ?? 0) >= TOUCH_INTERVAL_MS) {
      this.devices.touch(device.id, now.toISOString());
      this.lastTouched.set(device.id, now.getTime());
    }
    return device;
  }

  private limitRate(ip: string): void {
    const nowMs = this.now().getTime();
    for (const [other, times] of this.requestsByIp) {
      if (times.every((t) => nowMs - t >= RATE_WINDOW_MS)) this.requestsByIp.delete(other);
    }
    const recent = (this.requestsByIp.get(ip) ?? []).filter((t) => nowMs - t < RATE_WINDOW_MS);
    if (recent.length >= MAX_REQUESTS_PER_WINDOW) {
      throw new AppError('rate_limited', 429, 'Too many pairing attempts; wait a minute', {
        retryAfterSeconds: 60,
      });
    }
    recent.push(nowMs);
    this.requestsByIp.set(ip, recent);
  }
}
