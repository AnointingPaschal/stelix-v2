/**
 * Circle Web SDK mapping — pure result/error translation between the
 * Web SDK's callback shapes and the app's RN-style `CircleSdk`
 * interface (see lib/circleWebSdk.web.ts).
 *
 * The mapping functions live in the `.web.ts` file, imported here by
 * its explicit path (Jest's moduleFileExtensions has no platform
 * variants, so the plain './circleWebSdk' import resolves the native
 * stub instead — which is itself tested below: it always returns
 * null, so the Web SDK never loads under Jest/Node).
 */
/* eslint-disable import/no-duplicates -- the web-aware resolver
 * sees both import paths below as circleWebSdk.web.ts, but at runtime
 * (and under Jest) they are different files: the plain path is the
 * native stub, the explicit .web path is the real implementation. */
import { loadWebCircleSdk } from '../circleWebSdk';
import {
  mapWebExecuteError,
  mapWebExecuteResult,
} from '../circleWebSdk.web';

describe('loadWebCircleSdk (native stub — the real loader is the .web.ts file)', () => {
  it('always returns null: the Web SDK never loads on native or under Jest', async () => {
    await expect(loadWebCircleSdk()).resolves.toBeNull();
  });
});

describe('mapWebExecuteResult', () => {
  it('passes status through and keeps data when Circle sends it', () => {
    const mapped = mapWebExecuteResult({
      type: 'SIGN_TRANSACTION',
      status: 'COMPLETE',
      data: { txHash: '0xabc', signedTransaction: '0x123', signature: '0xdef' },
    });
    expect(mapped).toEqual({
      result: {
        status: 'COMPLETE',
        data: { txHash: '0xabc', signedTransaction: '0x123', signature: '0xdef' },
      },
    });
  });

  it('a plain challenge result (no data — e.g. a transfer) maps to no data, not a fake hash', () => {
    const mapped = mapWebExecuteResult({ type: 'CREATE_TRANSACTION', status: 'COMPLETE' });
    expect(mapped).toEqual({ result: { status: 'COMPLETE', data: undefined } });
  });

  it('passes non-COMPLETE statuses through untouched', () => {
    expect(mapWebExecuteResult({ type: 'INITIALIZE', status: 'FAILED' }).result.status).toBe('FAILED');
    expect(mapWebExecuteResult({ type: 'INITIALIZE', status: 'EXPIRED' }).result.status).toBe('EXPIRED');
  });
});

describe('mapWebExecuteError', () => {
  it('keeps the numeric code as a (code) prefix, like the native SDK errors', () => {
    const err = mapWebExecuteError({ code: -1, message: 'Something broke.' });
    expect(err.message).toBe('(-1) Something broke.');
  });

  it('a string code is kept as-is', () => {
    expect(mapWebExecuteError({ code: '155107', message: 'PIN already set.' }).message).toBe(
      '(155107) PIN already set.',
    );
  });

  it('an error without a message falls back to the plain failure line', () => {
    expect(mapWebExecuteError({ code: 12 }).message).toMatch(/could not complete/i);
    expect(mapWebExecuteError(null).message).toMatch(/could not complete/i);
    expect(mapWebExecuteError({}).message).toMatch(/could not complete/i);
  });

  it('an error without a code has no prefix', () => {
    expect(mapWebExecuteError({ message: 'Network error.' }).message).toBe('Network error.');
  });
});
