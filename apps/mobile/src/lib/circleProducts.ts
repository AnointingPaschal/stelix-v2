/**
 * Circle products — one admin-controlled on/off switch per Circle
 * product (Admin → Circle Products, /circle-products). Served in
 * GET /api/sync as the nested `circleProducts` object (flat
 * `circleProductsGateway` / … top-level fields are accepted as a
 * fallback). A product switched off is hidden / disabled in the
 * app within one sync poll (~45s); nothing here is a secret and
 * nothing here replaces the per-method switches on the Circle page
 * or the Console setup behind them.
 *
 * - gateway: the Gateway cards in the Circle wallet (one balance,
 *   send anywhere, withdrawal). Off hides the whole Gateway section.
 * - bridge: the CCTP / USDC mode of the Bridge tab. Off leaves the
 *   normal (LI.FI) bridge untouched — only Circle's USDC
 *   burn-and-mint mode goes away.
 * - eurc / cirbtc: EURC and cirBTC in the Circle wallet's default
 *   token list (and the custodial Arc view, which shares the list).
 *   Off removes that token from the list; USDC is never gated.
 * - usycYield / arc: these REUSE the existing gates (the USYC yield
 *   switch and the ARC token switch on the Circle page) — the
 *   products page shows the same switches, it does not create
 *   parallel state. The parser reads them from the sync payload's
 *   circleUsycYieldEnabled / circleArcEnabled fields as well as
 *   from the nested object, so either shape works.
 * - socialLogin: true when any social method (Google / Apple /
 *   Facebook) is switched on. It is derived from the per-method
 *   flags — the sign-in chooser itself is still driven by
 *   authMethods, so this flag gates nothing in the app; it exists
 *   so the products page can show and set the whole social-login
 *   product at once (the switch turns Google, Apple and Facebook
 *   on or off together; fine-tuning stays on the Circle page).
 *
 * Defaults (nothing saved yet / old payload): the four new products
 * and social login are ON — switching a product off is an explicit
 * admin act. USYC yield and ARC stay OFF by default, matching their
 * existing gates.
 */
export interface CircleProducts {
  gateway: boolean;
  bridge: boolean;
  eurc: boolean;
  cirbtc: boolean;
  usycYield: boolean;
  arc: boolean;
  socialLogin: boolean;
}

export const CIRCLE_PRODUCTS_ALL_ON: CircleProducts = {
  gateway: true,
  bridge: true,
  eurc: true,
  cirbtc: true,
  usycYield: false,
  arc: false,
  socialLogin: true,
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function asBool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : typeof v === 'number' ? v === 1 : fallback;
}

/**
 * Parse the Circle product flags from a GET /api/sync body. Reads
 * the nested `circleProducts` record first (the shape the Worker
 * serves); flat top-level fields (circleProductsGateway, …) are the
 * fallback. usycYield also falls back to the existing
 * circleUsycYieldEnabled field and arc to circleArcEnabled, so the
 * two reused gates parse even from a payload that predates the
 * products object. Every field is optional and validated — a
 * missing or mistyped value falls back to the default, never to a
 * crash or a blank Circle screen.
 */
export function parseCircleProducts(body: unknown): CircleProducts {
  if (!isRecord(body)) return { ...CIRCLE_PRODUCTS_ALL_ON };
  const nested = isRecord(body.circleProducts) ? body.circleProducts : {};
  const pick = (flat: string, short: string): unknown =>
    nested[short] !== undefined ? nested[short] : body[flat];
  return {
    gateway: asBool(pick('circleProductsGateway', 'gateway'), true),
    bridge: asBool(pick('circleProductsBridge', 'bridge'), true),
    eurc: asBool(pick('circleProductsEurc', 'eurc'), true),
    cirbtc: asBool(pick('circleProductsCirbtc', 'cirbtc'), true),
    usycYield: asBool(
      nested.usycYield !== undefined
        ? nested.usycYield
        : body.circleProductsUsycYield !== undefined
          ? body.circleProductsUsycYield
          : body.circleUsycYieldEnabled,
      false,
    ),
    arc: asBool(
      nested.arc !== undefined
        ? nested.arc
        : body.circleProductsArc !== undefined
          ? body.circleProductsArc
          : body.circleArcEnabled,
      false,
    ),
    socialLogin: asBool(pick('circleProductsSocialLogin', 'socialLogin'), true),
  };
}
