// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 2 — MI-D22 / MI-D24 / MI-D25 / MI-D26.
//
// The ONE authoritative hierarchical location address formatter, shared by the
// backend (labels, search) and frontend (configuration, inspection, Pick and
// Stow instructions). Canonical human-readable form: aisle-shelf-bin, e.g.
// A-01-PICK-02-B-02.
//
// Rules:
// - Segments come only from explicit parent links (GH-1305); a code is never
//   parsed, split, case-folded or rewritten. Hierarchy stays optional: a
//   location without parents is addressed by its own code.
// - The warehouse root carries no direction and is left out.
// - A segment that already carries the address so far (a merchant-prefixed
//   code such as A-01-PICK-02 under A-01) replaces it rather than repeating it.
// - The address is DISPLAY only. location_code stays the immutable identity;
//   the scan identity stays the existing label authority (barcode override,
//   else location_code). An address is presented as scannable only when it is
//   exactly one of the location's own identities.

export interface AddressableLocation {
  location_code: string;
  parent_location_code: string | null;
  type: string;
  barcode?: string | null;
}

type LocationIndex = ReadonlyMap<string, AddressableLocation>;

function indexLocations(locations: Iterable<AddressableLocation> | LocationIndex): LocationIndex {
  if (locations instanceof Map) return locations as LocationIndex;
  return new Map(Array.from(locations as Iterable<AddressableLocation>, (l) => [l.location_code, l]));
}

/** Codes from the outermost non-root ancestor down to `code` itself. */
export function locationAddressSegments(
  code: string,
  locations: Iterable<AddressableLocation> | LocationIndex,
): string[] {
  const byCode = indexLocations(locations);
  const self = byCode.get(code);
  if (!self || self.type === 'warehouse') return [code];
  const segments: string[] = [];
  const seen = new Set<string>();
  let current: AddressableLocation | undefined = self;
  while (current && current.type !== 'warehouse' && !seen.has(current.location_code)) {
    seen.add(current.location_code);
    segments.unshift(current.location_code);
    current = current.parent_location_code ? byCode.get(current.parent_location_code) : undefined;
  }
  return segments;
}

/** Join segments without repeating an already-carried prefix (case-insensitive compare, case preserved). */
export function joinAddressSegments(segments: readonly string[]): string {
  return segments.reduce((address, raw) => {
    const segment = raw.trim();
    if (!address) return segment;
    const a = address.toUpperCase();
    const s = segment.toUpperCase();
    return s === a || s.startsWith(`${a}-`) ? segment : `${address}-${segment}`;
  }, '');
}

/** The full human-readable address of one location (its own code when unknown or flat). */
export function formatLocationAddress(
  code: string,
  locations: Iterable<AddressableLocation> | LocationIndex,
): string {
  return joinAddressSegments(locationAddressSegments(code, locations));
}

/** The existing label/scan authority: what a printed label encodes. */
export function locationScanIdentity(location: Pick<AddressableLocation, 'location_code' | 'barcode'>): string {
  return location.barcode ?? location.location_code;
}

/** Exact match only — the resolver never normalises merchant identities. */
export function isAddressScannable(
  address: string,
  location: Pick<AddressableLocation, 'location_code' | 'barcode'>,
): boolean {
  return address === location.location_code || (location.barcode != null && address === location.barcode);
}

/** Canonical bin segment for new child positions (aisle-shelf-BIN). */
export const CHILD_POSITION_SEGMENT = 'B';

/**
 * Next free canonical child position code under `parentCode`, e.g.
 * A-01-PICK-02-B-03. Suggestion only: the merchant may edit it; collisions
 * with any existing code or barcode (case-insensitive) are skipped.
 */
export function suggestChildPositionCode(
  parentCode: string,
  locations: Iterable<AddressableLocation> | LocationIndex,
): string {
  const byCode = indexLocations(locations);
  const prefix = formatLocationAddress(parentCode, byCode).toUpperCase();
  const used = new Set<string>();
  for (const l of byCode.values()) {
    used.add(l.location_code.trim().toUpperCase());
    if (l.barcode) used.add(l.barcode.trim().toUpperCase());
  }
  let sequence = 1;
  const candidate = () => `${prefix}-${CHILD_POSITION_SEGMENT}-${String(sequence).padStart(2, '0')}`;
  while (used.has(candidate())) sequence += 1;
  return candidate();
}
