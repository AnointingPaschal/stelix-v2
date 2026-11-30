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
  applyStelixCircleStyling,
  mapWebExecuteError,
  mapWebExecuteResult,
  STELIX_CIRCLE_LOGO_URL,
  STELIX_CIRCLE_RESOURCES,
  STELIX_CIRCLE_THEME_COLOR,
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

describe('STELIX_CIRCLE_THEME_COLOR (2026-11-30 — Stelix colours for Circle’s hosted screens)', () => {
  it('covers every ThemeColor field (52) — no screen is left on Circle’s default', () => {
    expect(Object.keys(STELIX_CIRCLE_THEME_COLOR)).toHaveLength(52);
  });

  it('is white background, navy main text, grey secondary text', () => {
    expect(STELIX_CIRCLE_THEME_COLOR.bg).toBe('#FFFFFF');
    expect(STELIX_CIRCLE_THEME_COLOR.textMain).toBe('#0B1220');
    expect(STELIX_CIRCLE_THEME_COLOR.textMain2).toBe('#64748B');
    expect(STELIX_CIRCLE_THEME_COLOR.textAuxiliary).toBe('#64748B');
    expect(STELIX_CIRCLE_THEME_COLOR.textPlaceholder).toBe('#64748B');
    expect(STELIX_CIRCLE_THEME_COLOR.inputText).toBe('#0B1220');
  });

  it('PIN dots are white with a grey border until filled, then mint', () => {
    expect(STELIX_CIRCLE_THEME_COLOR.pinDotBase).toBe('#FFFFFF');
    expect(STELIX_CIRCLE_THEME_COLOR.pinDotBaseBorder).toBe('#64748B');
    expect(STELIX_CIRCLE_THEME_COLOR.pinDotActivated).toBe('#10B981');
    expect(STELIX_CIRCLE_THEME_COLOR.enteredPinText).toBe('#0B1220');
  });

  it('interactive elements are mint (dark mint for text, mint for fills)', () => {
    expect(STELIX_CIRCLE_THEME_COLOR.textInteractive).toBe('#059669');
    expect(STELIX_CIRCLE_THEME_COLOR.interactiveBg).toBe('#D1FAE5');
    expect(STELIX_CIRCLE_THEME_COLOR.inputBorderFocused).toBe('#10B981');
    expect(STELIX_CIRCLE_THEME_COLOR.textSummaryHighlight).toBe('#059669');
    expect(STELIX_CIRCLE_THEME_COLOR.plainBtnText).toBe('#059669');
  });

  it('the primary button is navy like the app’s own, and the gradient title is mint', () => {
    expect(STELIX_CIRCLE_THEME_COLOR.mainBtnBg).toBe('#0B1220');
    expect(STELIX_CIRCLE_THEME_COLOR.mainBtnText).toBe('#FFFFFF');
    expect(STELIX_CIRCLE_THEME_COLOR.titleGradients).toEqual(['#10B981', '#059669']);
  });

  it('errors stay a plain red — never mint', () => {
    expect(STELIX_CIRCLE_THEME_COLOR.error).toBe('#DC2626');
    expect(STELIX_CIRCLE_THEME_COLOR.inputBorderFocusedError).toBe('#DC2626');
    expect(STELIX_CIRCLE_THEME_COLOR.dropdownBorderError).toBe('#DC2626');
  });

  it('every colour value is a valid 6-digit hex (backdropOpacity is the only number)', () => {
    const hex = /^#[0-9A-F]{6}$/;
    for (const [key, value] of Object.entries(STELIX_CIRCLE_THEME_COLOR)) {
      if (key === 'backdropOpacity') {
        expect(value).toBe(0.5);
      } else if (key === 'titleGradients') {
        expect(value).toEqual(expect.arrayContaining([expect.stringMatching(hex)]));
        expect((value as string[]).length).toBe(2);
      } else {
        expect(typeof value).toBe('string');
        expect(value as string).toMatch(hex);
      }
    }
  });
});

describe('STELIX_CIRCLE_RESOURCES (2026-11-30 — Stelix logo on Circle’s security screens)', () => {
  it('uses the commit-pinned Stelix logo URL on both the intro and confirm screens', () => {
    expect(STELIX_CIRCLE_LOGO_URL).toBe(
      'https://raw.githubusercontent.com/AnointingPaschal/stelix-v2/be5822f26941949b31b79620d47bd56bfe7f1afa/apps/mobile/assets/icon.png',
    );
    expect(STELIX_CIRCLE_RESOURCES.securityIntroMain).toBe(STELIX_CIRCLE_LOGO_URL);
    expect(STELIX_CIRCLE_RESOURCES.securityConfirmMain).toBe(STELIX_CIRCLE_LOGO_URL);
  });
});

describe('applyStelixCircleStyling (2026-11-30 — one call styles the whole Circle flow)', () => {
  it('calls setThemeColor and setResources with the Stelix theme and resources', () => {
    const calls: { theme?: unknown; resources?: unknown } = {};
    applyStelixCircleStyling({
      setThemeColor: (theme) => {
        calls.theme = theme;
      },
      setResources: (resources) => {
        calls.resources = resources;
      },
    });
    expect(calls.theme).toBe(STELIX_CIRCLE_THEME_COLOR);
    expect(calls.resources).toBe(STELIX_CIRCLE_RESOURCES);
  });
});
