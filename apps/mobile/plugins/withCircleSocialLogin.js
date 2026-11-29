/**
 * Expo config plugin — Circle social-login native setup
 * (Item 3, 2026-11-29). Runs at `expo prebuild`; every step is
 * gated on its own setup existing, so prebuild is unchanged until
 * the user supplies the files / values for a method:
 *
 * - Google (Android): `prebuild-sync-src/android/app/google-services.json`
 *   must exist (dropped in by the user — it comes from their own
 *   Firebase project and is gitignored). When present, the Google
 *   Services Gradle plugin is applied to android/app/build.gradle.
 *   The project-level build.gradle in prebuild-sync-src already
 *   carries the `com.google.gms:google-services` classpath.
 * - Google (iOS): handled by the Circle SDK's own `infoplist-config`
 *   plugin in app.json (GIDClientID from IOS_GOOGLE_CLIENT_ID).
 *   GoogleService-Info.plist goes in
 *   `prebuild-sync-src/ios/Stelix/GoogleService-Info.plist` and is
 *   copied into the generated project by the withCopyFiles plugin.
 * - Apple: `apple-signin-entitlements` plugin in app.json adds the
 *   Sign in with Apple entitlement. `appAuthRedirectScheme` below
 *   (default: the app scheme from app.json) is the Android manifest
 *   placeholder Circle's native SDK needs for Apple sign-in.
 * - Facebook (Android): FACEBOOK_APP_ID / FACEBOOK_CLIENT_TOKEN
 *   (env at prebuild time, or plugin options) are written into
 *   Android strings.xml. (iOS): the AppDelegate.swift is patched
 *   with the FBSDKCoreKit import, init and URL-open handler.
 *
 * Nothing here needs a new dependency: the transforms are pure
 * (./circleSocialTransforms.js) and @expo/config-plugins ships with
 * Expo. Any social-login addition needs a fresh prebuild / EAS build
 * — these changes ship in the native build, not in a sync.
 */
'use strict';

const { withAppBuildGradle, withAppDelegate, withStringsXml } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');
const {
  ensureGoogleServicesPlugin,
  patchAppDelegateForFacebook,
  setAppAuthRedirectScheme,
  upsertFacebookStrings,
} = require('./circleSocialTransforms');

function googleServicesJsonPath(projectRoot) {
  return path.join(projectRoot, 'prebuild-sync-src', 'android', 'app', 'google-services.json');
}

const withCircleSocialLogin = (config, options = {}) => {
  const facebookAppId = options.facebookAppId || process.env.FACEBOOK_APP_ID || '';
  const facebookClientToken = options.facebookClientToken || process.env.FACEBOOK_CLIENT_TOKEN || '';
  const appAuthRedirectScheme =
    options.appAuthRedirectScheme || process.env.APPLE_APP_AUTH_REDIRECT_SCHEME || config.scheme || 'stelix';

  config = withAppBuildGradle(config, (cfg) => {
    let gradle = cfg.modResults.contents;
    const projectRoot = cfg.modRequest.projectRoot;
    if (fs.existsSync(googleServicesJsonPath(projectRoot))) {
      const next = ensureGoogleServicesPlugin(gradle);
      if (next !== gradle) {
        console.log('[withCircleSocialLogin] Applied Google Services Gradle plugin (google-services.json found).');
      }
      gradle = next;
    } else {
      console.log(
        '[withCircleSocialLogin] Skipped Google Services plugin — no prebuild-sync-src/android/app/google-services.json yet.',
      );
    }
    const withScheme = setAppAuthRedirectScheme(gradle, appAuthRedirectScheme);
    if (withScheme !== gradle) {
      console.log(`[withCircleSocialLogin] Set appAuthRedirectScheme to "${appAuthRedirectScheme}".`);
    }
    cfg.modResults.contents = withScheme;
    return cfg;
  });

  if (facebookAppId) {
    config = withStringsXml(config, (cfg) => {
      cfg.modResults = upsertFacebookStrings(cfg.modResults, {
        appId: facebookAppId,
        clientToken: facebookClientToken,
      });
      console.log('[withCircleSocialLogin] Added Facebook App ID to Android strings.');
      return cfg;
    });
    config = withAppDelegate(config, (cfg) => {
      const before = cfg.modResults.contents;
      const after = patchAppDelegateForFacebook(before);
      if (after === before) {
        console.warn(
          '[withCircleSocialLogin] Could not patch AppDelegate.swift for Facebook — the generated file did not match the expected shape. Check the FBSDK wiring (import FBSDKCoreKit, ApplicationDelegate init, open-URL handler) after prebuild.',
        );
      } else {
        console.log('[withCircleSocialLogin] Wired FBSDK into AppDelegate.swift.');
      }
      cfg.modResults.contents = after;
      return cfg;
    });
  } else {
    console.log('[withCircleSocialLogin] Skipped Facebook native setup — no FACEBOOK_APP_ID set.');
  }
  return config;
};

module.exports = withCircleSocialLogin;
