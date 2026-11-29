/**
 * Unit tests for the Circle social-login native transforms
 * (apps/mobile/plugins/circleSocialTransforms.js). Pure string
 * functions — no @expo/config-plugins load needed. The Expo plugin
 * itself (withCircleSocialLogin.js) only wires these into prebuild;
 * it is validated by `npx expo config` resolving, not by Jest.
 * Run: npx jest src/lib/__tests__/circleSocialPlugin.test.ts --runInBand
 */
// The transforms are plain CommonJS; a require is the honest import.
const {
  ensureGoogleServicesPlugin,
  patchAppDelegateForFacebook,
  setAppAuthRedirectScheme,
  upsertFacebookStrings,
  // eslint-disable-next-line @typescript-eslint/no-require-imports
} = require('../../../plugins/circleSocialTransforms');

const SAMPLE_APP_BUILD_GRADLE = `apply plugin: "com.android.application"

android {
  namespace 'app.stelix.wallet'
  defaultConfig {
    applicationId 'app.stelix.wallet'
    minSdkVersion 24
  }
}
`;

const SAMPLE_APP_DELEGATE = `import Expo
import React
import ReactAppDependencyProvider

@UIApplicationMain
public class AppDelegate: ExpoAppDelegate {
  var window: UIWindow?

  public override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let delegate = ReactNativeDelegate()
    return true
  }
}
`;

describe('ensureGoogleServicesPlugin', () => {
  it('appends the apply line once, and never twice', () => {
    const once = ensureGoogleServicesPlugin(SAMPLE_APP_BUILD_GRADLE);
    expect(once).toContain("apply plugin: 'com.google.gms.google-services'");
    expect(ensureGoogleServicesPlugin(once)).toBe(once);
  });
});

describe('setAppAuthRedirectScheme', () => {
  it('injects manifestPlaceholders into defaultConfig', () => {
    const out = setAppAuthRedirectScheme(SAMPLE_APP_BUILD_GRADLE, 'stelix');
    expect(out).toContain("manifestPlaceholders = [appAuthRedirectScheme: 'stelix']");
    expect(out).toContain('defaultConfig {');
    expect(setAppAuthRedirectScheme(out, 'stelix')).toBe(out);
  });

  it('is a no-op without a scheme or without a defaultConfig block', () => {
    expect(setAppAuthRedirectScheme(SAMPLE_APP_BUILD_GRADLE, '')).toBe(SAMPLE_APP_BUILD_GRADLE);
    expect(setAppAuthRedirectScheme('no config here', 'stelix')).toBe('no config here');
  });
});

describe('upsertFacebookStrings', () => {
  it('adds facebook_app_id + client token, and overwrites on re-run', () => {
    const modResults = { resources: { string: [] } };
    upsertFacebookStrings(modResults, { appId: '123', clientToken: 'tok' });
    expect(modResults.resources.string).toEqual([
      { $: { name: 'facebook_app_id' }, _: '123' },
      { $: { name: 'facebook_client_token' }, _: 'tok' },
    ]);
    upsertFacebookStrings(modResults, { appId: '456', clientToken: '' });
    expect(modResults.resources.string).toEqual([
      { $: { name: 'facebook_app_id' }, _: '456' },
      { $: { name: 'facebook_client_token' }, _: 'tok' },
    ]);
  });

  it('is a no-op with no values, and creates the shape when missing', () => {
    const empty = {};
    expect(upsertFacebookStrings(empty, { appId: '', clientToken: '' })).toBe(empty);
    const created = upsertFacebookStrings({}, { appId: '1', clientToken: '' });
    expect(created.resources.string).toEqual([{ $: { name: 'facebook_app_id' }, _: '1' }]);
  });
});

describe('patchAppDelegateForFacebook', () => {
  it('adds the FBSDK import, init and open-URL handler', () => {
    const out = patchAppDelegateForFacebook(SAMPLE_APP_DELEGATE);
    expect(out).toContain('import FBSDKCoreKit');
    expect(out).toContain(
      'ApplicationDelegate.shared.application(application, didFinishLaunchingWithOptions: launchOptions)',
    );
    expect(out).toContain('open url: URL');
    expect(out).toContain('ApplicationDelegate.shared.application(');
    expect(out).toContain('return super.application(app, open: url, options: options)');
    // The original body is intact — the patch only adds.
    expect(out).toContain('let delegate = ReactNativeDelegate()');
  });

  it('is idempotent — a second patch changes nothing', () => {
    const once = patchAppDelegateForFacebook(SAMPLE_APP_DELEGATE);
    expect(patchAppDelegateForFacebook(once)).toBe(once);
  });

  it('is a no-op when the anchors are missing (never writes a broken file)', () => {
    expect(patchAppDelegateForFacebook('not swift at all')).toBe('not swift at all');
    expect(patchAppDelegateForFacebook('')).toBe('');
  });
});
