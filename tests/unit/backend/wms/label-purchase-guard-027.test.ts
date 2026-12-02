/**
 * SF-PACK-B2-1-CARRIER-PURCHASE-GUARD-027 — switch parsing (pure; no DB, no network).
 * Enabled ONLY for the exact string "true"; everything else, including missing, is disabled (fail closed).
 */
import {
  isLabelPurchaseEnabled, assertLabelPurchaseEnabled, LabelPurchaseDisabledError,
  LABEL_PURCHASE_DISABLED, LABEL_PURCHASE_ENV,
} from 'api-src/services/wms/carriers/labelPurchaseGuard';

const ENV = 'CARRIER_LABEL_PURCHASE_ENABLED';
const original = process.env[ENV];
afterEach(() => { if (original === undefined) delete process.env[ENV]; else process.env[ENV] = original; jest.restoreAllMocks(); });

describe('GUARD-027 isLabelPurchaseEnabled', () => {
  it('uses the documented variable name', () => { expect(LABEL_PURCHASE_ENV).toBe(ENV); });

  it('missing → disabled (default)', () => {
    expect(isLabelPurchaseEnabled({})).toBe(false);
  });

  it('exact "true" → enabled', () => {
    expect(isLabelPurchaseEnabled({ [ENV]: 'true' })).toBe(true);
  });

  it.each(['', 'false', 'TRUE', 'True', '1', 'yes', 'on', ' true', 'true ', 'enabled', '0'])('%j → disabled', (v) => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(isLabelPurchaseEnabled({ [ENV]: v })).toBe(false);
  });

  it('invalid values are logged (without failing open); "", "false" and unset are not', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    isLabelPurchaseEnabled({}); isLabelPurchaseEnabled({ [ENV]: '' }); isLabelPurchaseEnabled({ [ENV]: 'false' });
    expect(warn).not.toHaveBeenCalled();
    isLabelPurchaseEnabled({ [ENV]: 'yes-please' });
    expect(warn).toHaveBeenCalledWith('[CARRIER_LABEL_PURCHASE_CONFIG_INVALID]', expect.objectContaining({ purchasing: 'disabled' }));
    expect(JSON.stringify(warn.mock.calls)).not.toContain('yes-please'); // the raw value is not echoed
  });

  it('reads process.env on every call (no cached decision)', () => {
    delete process.env[ENV];
    expect(isLabelPurchaseEnabled()).toBe(false);
    process.env[ENV] = 'true';
    expect(isLabelPurchaseEnabled()).toBe(true);
    process.env[ENV] = 'false';
    expect(isLabelPurchaseEnabled()).toBe(false);
  });
});

describe('GUARD-027 assertLabelPurchaseEnabled', () => {
  it('throws LabelPurchaseDisabledError with the stable code when disabled', () => {
    delete process.env[ENV];
    let err: unknown;
    try { assertLabelPurchaseEnabled(); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(LabelPurchaseDisabledError);
    expect((err as LabelPurchaseDisabledError).code).toBe(LABEL_PURCHASE_DISABLED);
    expect((err as Error).message).toMatch(/turned off/);
  });

  it('does not throw when enabled', () => {
    process.env[ENV] = 'true';
    expect(() => assertLabelPurchaseEnabled()).not.toThrow();
  });
});
