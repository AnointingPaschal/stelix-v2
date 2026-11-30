/**
 * Unit tests for the Circle product switches (src/lib/circleProducts.ts).
 * Pure parsing — no network. The admin serves the flags as a nested
 * `circleProducts` object in /api/sync; the parser also tolerates the
 * flat legacy keys and the pre-existing USYC/ARC gate keys, so an old
 * payload can never switch a product off by accident.
 * Run: npx jest src/lib/__tests__/circleProducts.test.ts --runInBand
 */
import {
  CIRCLE_PRODUCTS_ALL_ON,
  parseCircleProducts,
  type CircleProducts,
} from '../circleProducts';

describe('parseCircleProducts', () => {
  it('defaults to the new four + social login ON, USYC yield + ARC OFF, when nothing is present', () => {
    expect(parseCircleProducts(null)).toEqual(CIRCLE_PRODUCTS_ALL_ON);
    expect(parseCircleProducts({})).toEqual(CIRCLE_PRODUCTS_ALL_ON);
    expect(CIRCLE_PRODUCTS_ALL_ON).toEqual({
      gateway: true,
      bridge: true,
      eurc: true,
      cirbtc: true,
      usycYield: false,
      arc: false,
      socialLogin: true,
    });
  });

  it('reads the nested circleProducts object', () => {
    const parsed = parseCircleProducts({ circleProducts: { gateway: false, eurc: false } });
    expect(parsed.gateway).toBe(false);
    expect(parsed.eurc).toBe(false);
    expect(parsed.bridge).toBe(true);
    expect(parsed.cirbtc).toBe(true);
  });

  it('reads the flat circleProducts* keys', () => {
    const parsed = parseCircleProducts({ circleProductsGateway: false, circleProductsBridge: false });
    expect(parsed.gateway).toBe(false);
    expect(parsed.bridge).toBe(false);
    expect(parsed.eurc).toBe(true);
  });

  it('falls back to the pre-existing USYC yield / ARC gate keys', () => {
    expect(parseCircleProducts({ circleUsycYieldEnabled: true }).usycYield).toBe(true);
    expect(parseCircleProducts({ circleArcEnabled: true }).arc).toBe(true);
    expect(parseCircleProducts({ circleArcEnabled: false }).arc).toBe(false);
  });

  it('ignores non-boolean values instead of flipping a switch (0 / 1 still count as off / on)', () => {
    const parsed = parseCircleProducts({ circleProducts: { gateway: 'no', bridge: 0, eurc: 1 } });
    expect(parsed.gateway).toBe(true); // 'no' is not a boolean — ignored, default stays ON
    expect(parsed.bridge).toBe(false); // 0 counts as off
    expect(parsed.eurc).toBe(true); // 1 counts as on
  });

  it('treats a non-object circleProducts as absent', () => {
    expect(parseCircleProducts({ circleProducts: 'off' })).toEqual(CIRCLE_PRODUCTS_ALL_ON);
    expect(parseCircleProducts({ circleProducts: [] })).toEqual(CIRCLE_PRODUCTS_ALL_ON);
  });

  it('never returns the same object it was handed (no aliasing)', () => {
    const input = { circleProducts: { gateway: false } };
    const parsed = parseCircleProducts(input);
    expect(parsed).not.toBe(input.circleProducts);
    const products: CircleProducts = parsed;
    expect(products.gateway).toBe(false);
  });
});
