/**
 * Pure string transforms for Circle social-login native setup
 * (Item 3, 2026-11-29). No Expo imports here on purpose: the Expo
 * config plugin (withCircleSocialLogin.js) calls these, and the Jest
 * suite covers them without loading @expo/config-plugins.
 *
 * Every transform is idempotent and a no-op when its anchor is
 * missing — a failed patch never corrupts the generated file; the
 * plugin logs a warning instead and the first prebuild is where it
 * gets verified (the parent handles builds; `npx expo prebuild` is
 * never run from here).
 */
'use strict';

/** Append `apply plugin: 'com.google.gms.google-services'` to the
 *  app-level build.gradle — only meaningful once
 *  google-services.json exists (the plugin checks that first).
 *  No-op when the line is already there. */
function ensureGoogleServicesPlugin(buildGradle) {
  if (typeof buildGradle !== 'string') return buildGradle;
  if (buildGradle.includes('com.google.gms.google-services')) return buildGradle;
  return `${buildGradle.replace(/\s*$/, '')}\n\napply plugin: 'com.google.gms.google-services'\n`;
}

/** Set `manifestPlaceholders = [appAuthRedirectScheme: "<scheme>"]`
 *  inside the `defaultConfig {` block (Apple sign-in on Android
 *  needs it — Circle's native SDK uses AppAuth under the hood).
 *  No-op when the placeholder is already set, when the scheme is
 *  empty, or when no `defaultConfig {` block is found. */
function setAppAuthRedirectScheme(buildGradle, scheme) {
  if (typeof buildGradle !== 'string') return buildGradle;
  const clean = String(scheme || '').trim();
  if (!clean) return buildGradle;
  if (buildGradle.includes('appAuthRedirectScheme')) return buildGradle;
  const anchor = 'defaultConfig {';
  const idx = buildGradle.indexOf(anchor);
  if (idx === -1) return buildGradle;
  const insertAt = idx + anchor.length;
  return (
    `${buildGradle.slice(0, insertAt)}\n        manifestPlaceholders = [appAuthRedirectScheme: '${clean}']` +
    buildGradle.slice(insertAt)
  );
}

/** Upsert the Facebook App ID / Client Token into the Android
 *  strings.xml resource object (the withStringsXml modResults shape:
 *  `{ resources: { string: [{ $: { name }, _: value }] } }`).
 *  Missing pieces are created; existing values are overwritten.
 *  No-op when neither value is given. */
function upsertFacebookStrings(modResults, { appId, clientToken }) {
  if (!modResults || typeof modResults !== 'object') return modResults;
  if (!appId && !clientToken) return modResults;
  if (!modResults.resources) modResults.resources = {};
  if (!Array.isArray(modResults.resources.string)) modResults.resources.string = [];
  const strings = modResults.resources.string;
  const upsert = (name, value) => {
    if (!value) return;
    const existing = strings.find((s) => s && s.$ && s.$.name === name);
    if (existing) existing._ = value;
    else strings.push({ $: { name }, _: value });
  };
  upsert('facebook_app_id', appId);
  upsert('facebook_client_token', clientToken);
  return modResults;
}

/** Wire FBSDKCoreKit into a generated Expo AppDelegate.swift:
 *  `import FBSDKCoreKit`, `ApplicationDelegate.shared.application`
 *  as the first statement of didFinishLaunchingWithOptions, and an
 *  `application(_:open:options:)` handler that offers the URL to
 *  Facebook first and falls through to Expo's handler. Idempotent
 *  (no-op when FBSDKCoreKit is already there, or when the file
 *  already has an open-URL handler) and a no-op returning the input
 *  unchanged when the expected anchors are not found — the plugin
 *  then warns instead of writing a broken file. */
function patchAppDelegateForFacebook(contents) {
  if (typeof contents !== 'string') return contents;
  if (contents.includes('FBSDKCoreKit')) return contents;
  if (contents.includes('open url: URL')) return contents;

  let out = contents;

  // 1. import — right after `import Expo`, else after the first import.
  const expoImport = 'import Expo';
  if (out.includes(expoImport)) {
    out = out.replace(expoImport, `${expoImport}\nimport FBSDKCoreKit`);
  } else {
    const firstImport = out.match(/^import .+$/m);
    if (!firstImport) return contents;
    out = out.replace(firstImport[0], `${firstImport[0]}\nimport FBSDKCoreKit`);
  }

  // 2. init — first statement of didFinishLaunchingWithOptions.
  const launchIdx = out.indexOf('didFinishLaunchingWithOptions');
  if (launchIdx === -1) return contents;
  const bodyOpen = out.indexOf(') -> Bool {', launchIdx);
  if (bodyOpen === -1) return contents;
  const insertAt = bodyOpen + ') -> Bool {'.length;
  out =
    `${out.slice(0, insertAt)}\n    ApplicationDelegate.shared.application(application, didFinishLaunchingWithOptions: launchOptions)` +
    out.slice(insertAt);

  // 3. open-URL handler — before the final closing brace of the class
  // (the file ends with the class `}`).
  const handler = `
  public override func application(
    _ app: UIApplication,
    open url: URL,
    options: [UIApplication.OpenURLOptionsKey: Any] = [:]
  ) -> Bool {
    if ApplicationDelegate.shared.application(
      app,
      open: url,
      sourceApplication: options[UIApplication.OpenURLOptionsKey.sourceApplication] as? String,
      annotation: options[UIApplication.OpenURLOptionsKey.annotation]
    ) {
      return true
    }
    return super.application(app, open: url, options: options)
  }
`;
  const lastBrace = out.lastIndexOf('\n}');
  if (lastBrace === -1) return contents;
  out = `${out.slice(0, lastBrace)}${handler}${out.slice(lastBrace)}`;
  return out;
}

module.exports = {
  ensureGoogleServicesPlugin,
  setAppAuthRedirectScheme,
  upsertFacebookStrings,
  patchAppDelegateForFacebook,
};
