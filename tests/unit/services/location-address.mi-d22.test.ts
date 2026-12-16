// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 2 — MI-D22 / MI-D25 / MI-D26.
// The one authoritative hierarchical address formatter. Pure: it reads only
// explicit parent links, never parses or rewrites a merchant's code, and the
// display address is never treated as a scan identity unless it IS one.
import {
  formatLocationAddress,
  isAddressScannable,
  locationScanIdentity,
  suggestChildPositionCode,
  type AddressableLocation,
} from '@lasyncro/shared';

const loc = (
  location_code: string,
  parent_location_code: string | null,
  type = 'bin',
  barcode: string | null = null,
): AddressableLocation => ({ location_code, parent_location_code, type, barcode });

const WH = loc('ROOT', null, 'warehouse');
const AISLE = loc('A-01', 'ROOT', 'lane');
const SHELF = loc('PICK-02', 'A-01');
const BIN = loc('B-02', 'PICK-02');
const ALL = [WH, AISLE, SHELF, BIN];

describe('formatLocationAddress (MI-D22)', () => {
  it('joins aisle-shelf-bin from explicit parent links, without the warehouse root', () => {
    expect(formatLocationAddress('B-02', ALL)).toBe('A-01-PICK-02-B-02');
    expect(formatLocationAddress('PICK-02', ALL)).toBe('A-01-PICK-02');
    expect(formatLocationAddress('A-01', ALL)).toBe('A-01');
    expect(formatLocationAddress('ROOT', ALL)).toBe('ROOT');
  });

  it('never duplicates a segment already carried by a merchant-prefixed code', () => {
    const prefixed = [WH, AISLE, loc('A-01-PICK-02', 'A-01'), loc('A-01-PICK-02-B-03', 'A-01-PICK-02')];
    expect(formatLocationAddress('A-01-PICK-02-B-03', prefixed)).toBe('A-01-PICK-02-B-03');
    expect(formatLocationAddress('A-01-PICK-02', prefixed)).toBe('A-01-PICK-02');
  });

  it('preserves merchant case and structure; hierarchy stays optional', () => {
    const merchant = [WH, loc('Aisle 3', 'ROOT', 'lane'), loc('top-shelf', 'Aisle 3')];
    expect(formatLocationAddress('top-shelf', merchant)).toBe('Aisle 3-top-shelf');
    expect(formatLocationAddress('FLAT-1', [WH, loc('FLAT-1', 'ROOT')])).toBe('FLAT-1');
    expect(formatLocationAddress('UNKNOWN', ALL)).toBe('UNKNOWN');
  });

  it('stops at a missing parent and is cycle-safe', () => {
    expect(formatLocationAddress('ORPHAN', [loc('ORPHAN', 'MISSING')])).toBe('ORPHAN');
    const cyclic = [loc('X', 'Y'), loc('Y', 'X')];
    expect(formatLocationAddress('X', cyclic)).toBe('Y-X');
  });
});

describe('scan identity (MI-D24 / MI-D25)', () => {
  it('the scan identity is the existing label authority: barcode override, else location_code', () => {
    expect(locationScanIdentity(BIN)).toBe('B-02');
    expect(locationScanIdentity({ ...BIN, barcode: 'LEGACY-9' })).toBe('LEGACY-9');
  });

  it('a generated address is scannable only when it IS one of the location\'s own identities', () => {
    expect(isAddressScannable('A-01-PICK-02-B-02', BIN)).toBe(false);
    expect(isAddressScannable('A-01-PICK-02-B-02', loc('A-01-PICK-02-B-02', 'A-01-PICK-02'))).toBe(true);
    expect(isAddressScannable('A-01-PICK-02-B-02', { ...BIN, barcode: 'A-01-PICK-02-B-02' })).toBe(true);
    // Exact match only: no case folding or normalisation of identities.
    expect(isAddressScannable('b-02', BIN)).toBe(false);
  });
});

describe('suggestChildPositionCode (MI-D22 canonical suggestion)', () => {
  it('suggests the canonical bin segment under the parent address, skipping used identities', () => {
    const used = [...ALL, loc('X', 'ROOT', 'bin', 'A-01-PICK-02-B-01')];
    expect(suggestChildPositionCode('PICK-02', used)).toBe('A-01-PICK-02-B-02');
    expect(suggestChildPositionCode('PICK-02', [WH, AISLE, SHELF])).toBe('A-01-PICK-02-B-01');
  });

  it('does not repeat an already-prefixed parent and does not invent ancestry', () => {
    const prefixed = [WH, AISLE, loc('A-01-PICK-02', 'A-01')];
    expect(suggestChildPositionCode('A-01-PICK-02', prefixed)).toBe('A-01-PICK-02-B-01');
    expect(suggestChildPositionCode('RACK-A', [WH, AISLE, loc('RACK-A', 'ROOT')])).toBe('RACK-A-B-01');
  });
});
