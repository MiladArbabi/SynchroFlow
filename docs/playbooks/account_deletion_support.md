# Personal account deletion requests

GH-979 uses a restricted support process for personal LaSyncro accounts. Customers can request it at `contact@lasyncro.com`. This process is independent of Shopify app uninstall and the Shopify customer and shop privacy webhooks.

## Intake and authority

1. Open a restricted case outside the database and assign an opaque case UUID. Establish the exact internal user ID and record the account's workspace memberships, including revoked memberships, home workspace, owner roles and any Shopify founder binding. Keep account identifiers and source evidence in the access-restricted case.
2. Prove control through a previously verified account channel. For password accounts, use a challenge delivered independently to the address already verified on the account. For Shopify-only accounts, establish the verified provider owner identity and match its stable IDs to the existing LaSyncro founder binding through an authorized support channel. A matching sender, a profile email, an uninstall or a Shopify privacy receipt is insufficient. Leave the case pending if that proof is unavailable.
3. Obtain and record explicit confirmation from the verified requester to erase their personal LaSyncro account across its workspaces. Record separate opaque UUIDs for the identity verification and deletion confirmation records. Both records must identify the same case and subject. Explain the effect on access and the preservation of shared operational history.
4. Review the surviving ownership in each workspace. A sole owner, an unresolved Shopify founder binding or a verified personal identifier embedded in a workspace's name requires an approved workspace disposition through the applicable workspace process before continuing. Coordinate any outstanding pick, pack, receive, stow, Problem Center, recount or return work with authorized workspace operators through the existing workflows. Preserve operational rows and audit history. If a valid handoff is unavailable, leave the case open with the specific blocker.
5. Inventory account-identifying data outside the rows handled by the executor. Include merchant-entered workspace fields or free text, mail/support records, notifications already delivered, applicable external services and logs, and snapshots. Preserve shared business data. Record and escalate any confirmed personal residue that lacks an approved erasure or retention disposition. A retained numeric historical actor reference alone is expected.

## Restricted database execution

The founder or a designated privacy operator with the established restricted privacy administration access runs `scripts/privacy/erase-personal-account.cjs`. Use individually attributable nonpersonal operator references in `PERSONAL_ERASURE_OPERATORS`. Restrict access to the configured migration-owner credentials as for the founder privacy completion command. The application and Shopify privacy executor roles cannot call the function. Runtime authentication and ordinary membership administration supply no execution authority.

Set the intended database endpoint explicitly using `PGHOST`, `PGPORT`, `PGDATABASE`, `PGMIGRATION_USER` and `PGMIGRATION_PASSWORD` through the restricted operational environment. Review the environment, case, verified target and evidence before running the command. Store the evidence file with mode `0600` under the invoking operator's ownership. Its four fields are `case_id` (case UUID), `subject_user_id` (integer), `identity_verification` (evidence UUID), and `deletion_confirmation` (separate evidence UUID). Use opaque references only.

```sh
node scripts/privacy/erase-personal-account.cjs \
  --user-id "$subject_id" --case-id "$case_id" --confirm-case-id "$case_id" \
  --operator "$operator_ref" --evidence-file "$case_evidence_file"
```

- `DATABASE_ERASED` means the transaction verified the database postconditions and committed the audit receipt. `ALREADY_ERASED` rechecks the postconditions for the same case and subject. Save the outcome and case reference outside the database. Retry the identical case after a retryable database conflict or safely resolved operational hold.
- `PERSONAL_ERASURE_SOLE_OWNER`, `PERSONAL_ERASURE_FOUNDER_DISPOSITION_REQUIRED`, `PERSONAL_ERASURE_WORKSPACE_NAME_REVIEW` and `PERSONAL_ERASURE_ACTIVE_ASSIGNMENT` leave the account intact. Record the hold, resolve the workspace naming, authority or work through its supported process, and rerun the same verified case. A case or evidence mismatch requires review of the source records.
- The executor removes session, credential, handoff, private preference and membership data across the subject's workspaces. It retains an immutable non-authenticating actor row detached from the former home workspace, so operational foreign keys survive even if that workspace is later removed. The old account loses request-time admission and cannot receive new sessions. Never substitute shop redaction, uninstall, membership removal or ad hoc SQL.

## External evidence, backups and case closure

Record deletion, verified absence or approved retention and confirmed expiry for each applicable external record. Check current app logs and log drains, support/ticket and mail systems, and provider-held account/profile or notification data where applicable. Use the existing restricted provider and Fly procedures in the privacy decision contract. Record attributable scope, operator, UTC time and secure evidence reference. Keep raw logs, credentials and case correspondence out of database receipts and command output.

Apply the founder-controlled restoration release gate. In the independent case record, retain the exact internal subject and opaque case/evidence references required to reapply an erasure against a quarantined pre-erasure backup. Confirm applicable backup expiry from actual infrastructure and record the evidence. Before serving restored data, verify every later applicable individual erasure or reapply it and check the same postconditions. Deny release if case coverage or reapplication cannot be proved. The database audit lives inside backups and cannot establish erasures that occurred after the snapshot.

Keep the case open until the database outcome, external and backup obligations, and any approved retention exceptions are evidenced. Then confirm fulfillment through the verified requester channel. No production execution, provider fulfillment or backup restore is established by the disposable integration tests.
