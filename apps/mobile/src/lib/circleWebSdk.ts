/**
 * Circle Web SDK loader — web build only.
 *
 * This file is the DEFAULT resolution of `./circleWebSdk` (native +
 * Jest/Node). Metro resolves `circleWebSdk.web.ts` instead on the web
 * build, so `@circle-fin/w3s-pw-web-sdk` never enters the native
 * bundle (it needs browser globals + node built-ins Metro cannot
 * resolve for native) and is never attempted under Jest (no
 * `document` there). The web implementation lives in
 * `circleWebSdk.web.ts`; this stub only ever returns null.
 */
import type { CircleSdk } from './circle';

/** Web SDK loader on a platform that cannot run it: always null. */
export async function loadWebCircleSdk(): Promise<CircleSdk | null> {
  return null;
}

/** No Circle challenge UI exists on a platform that cannot run the
 *  Web SDK: always a no-op (mirrors dismissCircleChallengeUi in
 *  circleWebSdk.web.ts so a static import typechecks everywhere). */
export function dismissCircleChallengeUi(): void {
  return;
}
