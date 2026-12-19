import { afterEach, describe, expect, it, vi } from 'vitest';
import { renameWithRetry } from './fsRetry.js';

const errno = (code: string) => Object.assign(new Error(code), { code });

// The production code blocks on Atomics.wait; stub it so the test is instant and the delays are observable.
const waits = () => vi.spyOn(Atomics, 'wait').mockReturnValue('ok');
afterEach(() => vi.restoreAllMocks());

describe('renameWithRetry', () => {
  it('renames on the first try', () => {
    const wait = waits();
    const rename = vi.fn();
    renameWithRetry('a', 'b', rename);
    expect(rename).toHaveBeenCalledOnce();
    expect(rename).toHaveBeenCalledWith('a', 'b');
    expect(wait).not.toHaveBeenCalled();
  });

  it('retries EBUSY with growing delays, then succeeds', () => {
    const wait = waits();
    const rename = vi
      .fn()
      .mockImplementationOnce(() => {
        throw errno('EBUSY');
      })
      .mockImplementationOnce(() => {
        throw errno('EPERM');
      })
      .mockImplementationOnce(() => undefined);
    renameWithRetry('a', 'b', rename);
    expect(rename).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls.map((c) => c[3])).toEqual([100, 200]);
  });

  it('gives up after the retries and rethrows the retryable error', () => {
    const wait = waits();
    const rename = vi.fn(() => {
      throw errno('EACCES');
    });
    expect(() => {
      renameWithRetry('a', 'b', rename);
    }).toThrow(/EACCES/);
    expect(rename).toHaveBeenCalledTimes(6);
    expect(wait).toHaveBeenCalledTimes(5);
  });

  it.each(['ENOENT', 'EXDEV', 'ENOSPC'])('does not retry %s', (code) => {
    const wait = waits();
    const rename = vi.fn(() => {
      throw errno(code);
    });
    expect(() => {
      renameWithRetry('a', 'b', rename);
    }).toThrow(code);
    expect(rename).toHaveBeenCalledOnce();
    expect(wait).not.toHaveBeenCalled();
  });

  it('rethrows errors without a code immediately', () => {
    const rename = vi.fn(() => {
      throw new Error('weird');
    });
    expect(() => {
      renameWithRetry('a', 'b', rename);
    }).toThrow('weird');
    expect(rename).toHaveBeenCalledOnce();
  });
});
