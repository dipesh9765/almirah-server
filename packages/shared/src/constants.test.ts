import { describe, expect, it } from 'vitest';
import * as c from './constants.js';

describe('constants', () => {
  it('have the specified values', () => {
    expect(c.API_VERSION).toBe(1);
    expect(c.DEFAULT_PORT).toBe(47322);
    expect(c.CHUNK_SIZE).toBe(8 * 1024 * 1024);
    expect(c.MAX_CHUNK_BYTES).toBe(c.CHUNK_SIZE);
    expect(c.MAX_CHECK_ITEMS).toBe(500);
    expect(c.PAUSED_RETRY_SECONDS).toBe(900);
    expect(c.UPLOAD_OFFSET_HEADER).toBe('upload-offset');
  });
  it('default port is a valid port', () => {
    expect(c.DEFAULT_PORT).toBeGreaterThan(0);
    expect(c.DEFAULT_PORT).toBeLessThanOrEqual(65535);
  });
});
