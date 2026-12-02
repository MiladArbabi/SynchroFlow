import { createHash } from 'crypto';

export function packExceptionError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
export function assertPackEventId(value: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)) {
    throw packExceptionError('PACK_EXCEPTION_EVENT_INVALID');
  }
}
/** Canonical JSON only: object key order is irrelevant; array order remains evidence. */
export function packEvidenceFingerprint(value: unknown): string {
  const canonical = (v: unknown): string => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
    if (typeof v === 'number' && Number.isSafeInteger(v)) return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
    if (typeof v === 'object' && v && Object.getPrototypeOf(v) === Object.prototype) {
      return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical((v as Record<string, unknown>)[k])).join(',') + '}';
    }
    throw packExceptionError('PACK_EXCEPTION_EVIDENCE_INVALID');
  };
  return createHash('sha256').update(canonical(value)).digest('hex');
}
export function packSourceSet(ids: readonly string[]): string[] {
  if (!ids.length) throw packExceptionError('PACK_EXCEPTION_SOURCE_REQUIRED');
  ids.forEach(assertPackEventId);
  return [...new Set(ids)].sort();
}

export interface PackLineResolutionEvidence {
  version: 1;
  outcome: 'full' | 'partial' | 'hold';
  device_event_id: string;
  payload_fingerprint: string;
  operation_id: string;
  cycle_id: string;
  source_exception_ids: string[];
  ordered_quantity: number;
  original_pick_refs: string[];
  affected_quantity: number;
  present_unit_refs: string[];
  damaged_unit_refs: string[];
  missing_quantity: number;
  usable_refs: string[];
  acquisition_refs: string[];
  disposition_refs: string[];
  reservation_settlement_refs: string[];
  approved_target: number;
  remaining_deficit: number;
  requester_id: number;
  resolver_id: number;
  resolved_at: string;
}
/** Structural validation only. Never proves custody, permission or settlement. */
export function validatePackOrderResolutionEvidence(lines: readonly PackLineResolutionEvidence[]): void {
  const refuse = () => { throw packExceptionError('PACK_EXCEPTION_RESOLUTION_EVIDENCE_INVALID'); };
  if (!lines.length) refuse();
  const events = new Set<string>();
  for (const line of lines) {
    if (line.version !== 1 || !['full', 'partial', 'hold'].includes(line.outcome)) refuse();
    [line.device_event_id, line.operation_id, line.cycle_id].forEach(assertPackEventId);
    if (events.has(line.device_event_id)) refuse();
    events.add(line.device_event_id);
    if (line.operation_id !== lines[0].operation_id || line.cycle_id !== lines[0].cycle_id || line.outcome !== lines[0].outcome) refuse();
    if (!/^[0-9a-f]{64}$/.test(line.payload_fingerprint)) refuse();
    if (!Number.isSafeInteger(line.requester_id) || !Number.isSafeInteger(line.resolver_id) || line.requester_id <= 0 || line.resolver_id <= 0) refuse();
    if (!Array.isArray(line.source_exception_ids) || packSourceSet(line.source_exception_ids).length !== line.source_exception_ids.length) refuse();
    for (const n of [line.ordered_quantity, line.affected_quantity, line.missing_quantity, line.approved_target, line.remaining_deficit]) {
      if (!Number.isSafeInteger(n) || n < 0) refuse();
    }
    if (line.approved_target > line.ordered_quantity || line.affected_quantity > line.ordered_quantity || line.missing_quantity > line.affected_quantity) refuse();
    if (line.remaining_deficit !== line.ordered_quantity - line.approved_target) refuse();
    if (line.outcome === 'full' && line.approved_target !== line.ordered_quantity) refuse();
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(line.resolved_at) || !Number.isFinite(Date.parse(line.resolved_at))) refuse();
    for (const refs of [line.original_pick_refs, line.present_unit_refs, line.damaged_unit_refs, line.usable_refs, line.acquisition_refs, line.disposition_refs, line.reservation_settlement_refs]) {
      if (!Array.isArray(refs) || refs.some(ref => typeof ref !== 'string' || !ref.trim()) || new Set(refs).size !== refs.length) refuse();
    }
    if (line.usable_refs.some(ref => line.damaged_unit_refs.includes(ref) || line.disposition_refs.includes(ref))) refuse();
  }
  if (lines[0].outcome !== 'hold' && lines.every(line => line.approved_target === 0)) refuse();
  if (lines[0].outcome === 'partial' && !lines.some(line => line.approved_target < line.ordered_quantity)) refuse();
}
