const REJECTION_HEALTH_MIGRATION =
  '20270101120000_0277_shopify_credential_rejection_health.js';
const REJECTION_COLUMN = 'rejected_generation';
const REJECTION_CONSTRAINT = 'shopify_credential_rejected_generation_check';
const REJECTION_TRIGGER = 'shopify_credential_rejection_integrity';
const SHOP_TIMEZONE_MIGRATION =
  '20270125120000_0301_shop_timezone_authority.js';
const PROTECTED_TABLES = [
  'integrations',
  'shopify_admin_credentials',
  'shopify_app_installations',
  'shops',
];
const EXPECTED_REJECTION_TRIGGER_BODY = `BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.rejected_generation IS NOT NULL THEN
      RAISE EXCEPTION 'SHOPIFY_REJECTION_EVIDENCE_NOT_LEASE_OWNED';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.access_token_encrypted IS DISTINCT FROM OLD.access_token_encrypted
     OR NEW.refresh_token_encrypted IS DISTINCT FROM OLD.refresh_token_encrypted THEN
    NEW.rejected_generation := NULL;
    RETURN NEW;
  END IF;

  IF NEW.credential_generation IS DISTINCT FROM OLD.credential_generation THEN
    IF OLD.credential_state = 'ACTIVE'
       AND NEW.credential_state = 'REAUTH_REQUIRED'
       AND OLD.rejected_generation = OLD.credential_generation
       AND NEW.rejected_generation = NEW.credential_generation
       AND NEW.credential_generation = OLD.credential_generation + 1
       AND NEW.rotation_lease_token IS NOT NULL
       AND NEW.rotation_lease_expires_at IS NOT NULL
       AND NEW.rotation_started_at IS NOT NULL THEN
      RETURN NEW;
    END IF;
    NEW.rejected_generation := NULL;
    RETURN NEW;
  END IF;

  IF NEW.rejected_generation IS NOT NULL
     AND NEW.rejected_generation IS DISTINCT FROM NEW.credential_generation THEN
    RAISE EXCEPTION 'SHOPIFY_REJECTION_GENERATION_MISMATCH';
  END IF;

  IF NEW.rejected_generation IS DISTINCT FROM OLD.rejected_generation
     AND NEW.rejected_generation IS NOT NULL THEN
    IF OLD.credential_state = 'ACTIVE'
       AND NEW.credential_state = 'ACTIVE'
       AND OLD.rotation_lease_token IS NOT NULL
       AND NEW.rotation_lease_token IS NULL
       AND NEW.rotation_lease_expires_at IS NULL
       AND NEW.rotation_started_at IS NULL THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'SHOPIFY_REJECTION_EVIDENCE_NOT_LEASE_OWNED';
  END IF;

  RETURN NEW;
END`;

interface CatalogColumn {
  column: {
    attname: string;
    attnotnull: boolean;
    atthasdef: boolean;
    attidentity: string;
    attgenerated: string;
  };
  default: string | null;
  type: string;
}

interface CatalogConstraint {
  name: string;
  definition: string;
}

function approvedRejectionMetadataIsExact(table: CatalogTable): boolean {
  const column = table.columns.find(entry => entry.column.attname === REJECTION_COLUMN);
  const constraint = table.constraints.find(entry => entry.name === REJECTION_CONSTRAINT);
  const trigger = table.triggers.find(entry => entry.trigger.tgname === REJECTION_TRIGGER);
  const normalizedConstraint = constraint?.definition.replace(/[\s()]/g, '');
  const functionAcl = trigger?.function_acl ?? '';
  return !!column && column.type === 'bigint' && !column.column.attnotnull
    && !column.column.atthasdef && column.column.attidentity === ''
    && column.column.attgenerated === '' && column.default === null
    && normalizedConstraint
      === 'CHECKrejected_generationISNULLORrejected_generation=credential_generation'
    && !!trigger && trigger.trigger.tgenabled === 'O' && trigger.trigger.tgtype === 23
    && !trigger.trigger.tgisinternal
    && trigger.function_name === 'clear_shopify_credential_rejection_on_replacement'
    && trigger.function_body.trim() === EXPECTED_REJECTION_TRIGGER_BODY
    && trigger.function_language === 'plpgsql'
    && trigger.function_security_definer === false
    && JSON.stringify(trigger.function_config) === JSON.stringify(['search_path=pg_catalog, pg_temp'])
    && !['sf_app', 'sf_shopify_reconnect_executor', 'sf_shopify_reconnect_owner', 'PUBLIC']
      .some(principal => functionAcl.includes(principal))
    && !['sf_app', 'sf_shopify_reconnect_executor', 'sf_shopify_reconnect_owner']
      .includes(trigger.function_owner);
}

interface CatalogTrigger {
  trigger: { tgname: string; tgenabled: string; tgtype: number; tgisinternal: boolean };
  function: string;
  function_name: string;
  function_body: string;
  function_language: string;
  function_security_definer: boolean;
  function_config: string[] | null;
  function_owner: string;
  function_acl: string | null;
}

interface CatalogTable {
  relname: string;
  columns: CatalogColumn[];
  constraints: CatalogConstraint[];
  triggers: CatalogTrigger[];
  [key: string]: unknown;
}

function parseSnapshot(snapshot: string): CatalogTable[] {
  const parsed: unknown = JSON.parse(snapshot);
  if (!Array.isArray(parsed) || parsed.length !== PROTECTED_TABLES.length) {
    throw new Error('RECONNECT_SECURITY_BOUNDARY_CHANGED');
  }
  const tables = parsed as CatalogTable[];
  if (tables.some((table, index) => table.relname !== PROTECTED_TABLES[index])) {
    throw new Error('RECONNECT_SECURITY_BOUNDARY_CHANGED');
  }
  return tables;
}

function containsRejectionMetadata(table: CatalogTable): boolean {
  return table.columns.some(column => column.column.attname === REJECTION_COLUMN)
    || table.constraints.some(constraint => constraint.name === REJECTION_CONSTRAINT)
    || table.triggers.some(trigger => trigger.trigger.tgname === REJECTION_TRIGGER);
}

function withoutApprovedRejectionMetadata(tables: CatalogTable[]): CatalogTable[] {
  const copy = JSON.parse(JSON.stringify(tables)) as CatalogTable[];
  const credentials = copy.find(table => table.relname === 'shopify_admin_credentials');
  if (!credentials) throw new Error('RECONNECT_SECURITY_BOUNDARY_CHANGED');
  credentials.columns = credentials.columns.filter(
    column => column.column.attname !== REJECTION_COLUMN,
  );
  credentials.constraints = credentials.constraints.filter(
    constraint => constraint.name !== REJECTION_CONSTRAINT,
  );
  credentials.triggers = credentials.triggers.filter(
    trigger => trigger.trigger.tgname !== REJECTION_TRIGGER,
  );
  return copy;
}

/**
 * 0301, owner ratification 2026-12-30: shops.timezone loses NOT NULL and its UTC default. The expected result is the state before
 * with exactly those three catalog values changed, and the state after must be byte-identical to it.
 */
function assertShopTimezoneTransition(beforeSnapshot: string, afterSnapshot: string): void {
  const expected = parseSnapshot(beforeSnapshot);
  parseSnapshot(afterSnapshot);
  const matches = expected.find(table => table.relname === 'shops')!
    .columns.filter(entry => entry.column.attname === 'timezone');
  const [timezone] = matches;
  if (matches.length !== 1 || timezone.type !== 'character varying(100)'
      || timezone.column.attnotnull !== true || timezone.column.atthasdef !== true
      || timezone.default !== "'UTC'::character varying") {
    throw new Error('RECONNECT_SECURITY_BOUNDARY_CHANGED');
  }
  timezone.column.attnotnull = false;
  timezone.column.atthasdef = false;
  timezone.default = null;
  if (JSON.stringify(expected) !== afterSnapshot) {
    throw new Error('RECONNECT_SECURITY_BOUNDARY_CHANGED');
  }
}

export function assertReconnectCatalogTransition(
  migrationName: string,
  beforeSnapshot: string,
  afterSnapshot: string,
): void {
  if (migrationName === SHOP_TIMEZONE_MIGRATION) {
    assertShopTimezoneTransition(beforeSnapshot, afterSnapshot);
    return;
  }
  if (migrationName !== REJECTION_HEALTH_MIGRATION) {
    if (afterSnapshot !== beforeSnapshot) {
      throw new Error('RECONNECT_SECURITY_BOUNDARY_CHANGED');
    }
    return;
  }

  const before = parseSnapshot(beforeSnapshot);
  const after = parseSnapshot(afterSnapshot);
  const beforeCredentials = before.find(table => table.relname === 'shopify_admin_credentials');
  const afterCredentials = after.find(table => table.relname === 'shopify_admin_credentials');
  if (!beforeCredentials || !afterCredentials || containsRejectionMetadata(beforeCredentials)
      || afterCredentials.columns.filter(column => column.column.attname === REJECTION_COLUMN).length !== 1
      || afterCredentials.constraints.filter(
        constraint => constraint.name === REJECTION_CONSTRAINT,
      ).length !== 1
      || afterCredentials.triggers.filter(
        trigger => trigger.trigger.tgname === REJECTION_TRIGGER,
      ).length !== 1
      || !approvedRejectionMetadataIsExact(afterCredentials)
      || JSON.stringify(withoutApprovedRejectionMetadata(after)) !== JSON.stringify(before)) {
    throw new Error('RECONNECT_SECURITY_BOUNDARY_CHANGED');
  }
}
