// Manifest-bound historical migration convergence.
// Generated from verified reconciliation evidence.
// PostgreSQL certification and execution authorization pending.
import type { ConvergencePlan } from './historicalMigrationConvergence.js';

export const HISTORICAL_MIGRATION_MANIFEST = {
  "status": "CANDIDATE_NOT_ENABLED",
  "fingerprint_version": 1,
  "fingerprint_encoding": "SHA256 of UTF-8 compact JSON array of ordered name/checksum pairs",
  "dependency_review": "STATIC_FAMILY_ORDER_BOUND_RUNTIME_UNVERIFIED",
  "migration_execution_authorized": false,
  "source_evidence_sha256": {
    "migration-reconciliation/proposed-exact-reconciliation-plans.json": "e81c5a465356663be18ec6af8bf0f6b46dcfe4e6f379f0f476d70f1ad62b8201",
    "environment-history.json": "baa32ce5f34ce35caeb51a4b36c42e73118bb909815e45d6e3d719dba49099d7",
    "migration-reconciliation/pack-validation-history.json": "42d11880b37bc4d6dfa1fd3d4891d9fdbd1c7d6a12099976e496901173f50753",
    "migration-reconciliation/pack-validation-checksums.json": "dbed00896964126cdf3aa2c9eaec8a999fdbd56f85fc894292fedc3c4fd797a8"
  },
  "provenance": {
    "development": {
      "original_fingerprint": "f84fd3d36d503003e4b7a34ff7250dc8e517633b88fe369cb15a4d4afd490079",
      "original_fingerprint_status": "CALCULATION_PROVENANCE_UNRECOVERED",
      "verified_fingerprint_v1": "96344a82e1e8a74e52bc868515daf0d8818161eefe827712000f8cea4945e886"
    },
    "isolated_pack_validation": {
      "original_fingerprint": "b1da1bb77818ad3e56bae67d184515ce1efa230efd0e9c5cccbe022495b5dce0",
      "original_fingerprint_status": "CALCULATION_PROVENANCE_UNRECOVERED",
      "verified_fingerprint_v1": "4fcedcd8ec099a10998f71dacc7c57736077c3d711e3d6aa5d96157ec49b6ecc"
    },
    "scanact_line_disposable_clone": {
      "verified_fingerprint_v1": "48f8e3204deb2aa296d7584d329d805372d62d13a32de2226584ea425a6d710b",
      "evidence": "read-only knex_migrations + migration_checksums of synchroflow_db (dev) and synchroflow_test_scanact_a2_a1b8a59c, identical 236 name/checksum pairs; compiled-artifact checksums from integration/pack-scan-act-20261202",
      "scope": "DISPOSABLE_CLONE_ONLY",
      "runner_admission": "NOT_ADMITTED"
    },
    "pack_acceptance_reference": {
      "verified_fingerprint_v1": "fde9e98097d0b6bc813de1d64b719dac0e65dc5cb3c3bda31ab83fb112043ba6",
      "convergence": "NOT_REQUIRED_CHRONOLOGICAL_TAIL (pending 0248, 0249)"
    }
  },
  "plans": [
    {
      "id": "development",
      "initial": [
        {
          "name": "20260212160151_0001_sovereign_baseline.js",
          "checksum": "7e114dd6c64afa2a13f993cf71d9a2e179a8ac004bf6ecb05a9f746917a6b798"
        },
        {
          "name": "20260212160403_0002_external_order_identity_map.js",
          "checksum": "ff0b1fd14e1c262af027456e02473736120870563ad894d9a54add8b81db2a80"
        },
        {
          "name": "20260212160532_0003_products_sovereign.js",
          "checksum": "dda958eaa126484a0d6df9fa421ca85397e27fffe36b3d3c8e701e7bfe239968"
        },
        {
          "name": "20260212160639_0004_external_product_identity_map.js",
          "checksum": "e63cd8b4e12374f6cc1e0c2559152bd1a2e6b895d16fec7886d9443f156e0d1a"
        },
        {
          "name": "20260212160915_0005_order_line_items_sovereign.js",
          "checksum": "b1b5185f2884e738ed2db3cbd349eb4ce2807177c281b25301a92c2f544c5ac7"
        },
        {
          "name": "20260212162006_0006_order_fulfillment_status_sovereign.js",
          "checksum": "db4c633be94793fbc000803d942044266f038d481cb6db28205385b14868a40f"
        },
        {
          "name": "20260212162408_0007_order_revenue_units_sovereign.js",
          "checksum": "c2a946d42315fba0935262f54f38ef5536a85ae23a1a05ee69df986531feb194"
        },
        {
          "name": "20260212162717_0008_refund_executions_sovereign.js",
          "checksum": "bb8231cbb0e152615f5fc30d112862b1a3f954feb98991f60f7ca002de37cf92"
        },
        {
          "name": "20260212162906_0009_blocking_events_sovereign.js",
          "checksum": "c58c7f8135730d5e50a19f8147c4b49b5c6113034e76d19536e2287faddbfc93"
        },
        {
          "name": "20260213093224_0010_users_core.js",
          "checksum": "b569a9676a2c36187937f54bd4777a8abc0298cce4b1c0a238e56182e3842aa5"
        },
        {
          "name": "20260213093909_0011_refresh_tokens.js",
          "checksum": "0c133e69f91ea86b6e24c18b85290296f4a3772bfcec3587e2a14d2328fb148f"
        },
        {
          "name": "20260213094303_0012_user_sessions.js",
          "checksum": "b8525e53e878957735a6ce495801d0d4ce53996c35fe9e0437bc6706c9c467fd"
        },
        {
          "name": "20260213094441_0013_shop_memberships.js",
          "checksum": "828772224d1c2d2f743b9c27b5e06d9226d88272d33a713df7fef4dd5aceddf9"
        },
        {
          "name": "20260213094649_0014_shopify_app_installations.js",
          "checksum": "9654ff8bb7334134769279525238ea2336df03ceaf42d35aa608f46329b411e0"
        },
        {
          "name": "20260213094915_0015_integrations_core.js",
          "checksum": "c117050305f6769112c605eb65a6cb72d3416c9f8e3d42756f4c388d0c55ae7f"
        },
        {
          "name": "20260213095051_0016_integration_webhook_events.js",
          "checksum": "fb9bc554d6f3302eb5a753b13ced412c02fa267917697092fe7a9d55e835c1fe"
        },
        {
          "name": "20260213095252_0017_customers.js",
          "checksum": "1def23805e7975e6e26a156def7226f89d836a8e9a7aa14d50d75675a4c3ff2f"
        },
        {
          "name": "20260213095428_0018_domain_events.js",
          "checksum": "4ade5356a7747e68d6b5c38fd29051877921a115f39d3de8c88d084b4a2825d6"
        },
        {
          "name": "20260213095555_0019_shop_ingestion_events.js",
          "checksum": "fdff69eb52f5f3e63534b987005c17215ea82bf5b2d96e042c136430158ae5eb"
        },
        {
          "name": "20260213104454_0020_extend_shop_memberships_schema.js",
          "checksum": "30f6a4a7a64bc135e0921e3bd22b8584892dbb5b23c77b7e367a103aec5989f0"
        },
        {
          "name": "20260213114034_0021_integration_oauth_states.js",
          "checksum": "eaa1c5911ceed89daa9344ac4acf5e3d12812590d17603007c2bc139987d1ba5"
        },
        {
          "name": "20260213114414_0022_shop_module_entitlements.js",
          "checksum": "faf687844897e20b7b071e9ed835aa6296f8c5840decb66cb41644a9308f9fea"
        },
        {
          "name": "20260213114500_0022b_create_lifecycle_audit_events.js",
          "checksum": "4baa473e7fe5aa6e203885dbb11e4bbb9a3df2b0648cd8a1ebc212a13b388df9"
        },
        {
          "name": "20260213114609_0023_user_lifecycle_snapshot.js",
          "checksum": "bae5e4bde1255f0e1f4dbae97840f83fdf945e8b9498c94de935644da3484282"
        },
        {
          "name": "20260213114928_0024_extend_integrations_sync_columns.js",
          "checksum": "8a1646d490ae7e92daf4c9334964b16a67817333f9d78715f1aa7e842de52a90"
        },
        {
          "name": "20260213122131_0025_restore_shopify_products_compat.js",
          "checksum": "02fa7c75346298ec9d177af23eab9cd1f19f7a585457d44be087d71b875e64cc"
        },
        {
          "name": "20260214091059_0027_create_variants_table.js",
          "checksum": "52950b7f46eb0db9cacf4529c65739a5efadb4712b38189f4d3e394a141ad7ef"
        },
        {
          "name": "20260214091356_0028_external_product_identity_map_variant_refactor.js",
          "checksum": "a2349efdd489fa059493f3c7a4331cdd8e6240b1e70f5a78b411e4c4998d99c9"
        },
        {
          "name": "20260214094510_0029_add_unique_external_line_item_constraint.js",
          "checksum": "3db0412fd027db53e32061fae10c4a8843d6c2033594f3ee8b29d9cb086766bb"
        },
        {
          "name": "20260214101114_0030_restore_lifecycle_and_activation_infrastructure.js",
          "checksum": "820dec94f7733a80947714a5098805863f2eb52d45b90457b9379652ee18dd60"
        },
        {
          "name": "20260214101611_0031_fix_activation_audit_events_schema.js",
          "checksum": "f89d8aa117a5cd2e4dd27db57c289dc0c8802c81e0bb7c67e4967bac1495540d"
        },
        {
          "name": "20260214102848_0032_create_ft0_state.js",
          "checksum": "c1d1d8b57e0fb71fbae4d38da6e8b404a2bff973cd02a6f105c8548c23f4cf5a"
        },
        {
          "name": "20260214120547_0033_variant_atomic_phase1.js",
          "checksum": "7eb4edf4bafeb00ed4a304c3779796c6080ed516d59b1e52689d9f24f46b676d"
        },
        {
          "name": "20260214130606_0034_create_ft2_state.js",
          "checksum": "fda5bf710a4d40daffa7afe46b0f97e6346393de355ff1ace3cdc76aceffbfdb"
        },
        {
          "name": "20260214133012_0035_enforce_unique_order_fulfillment.js",
          "checksum": "7ac53fba8fade9924f2b82cedeb3c825af957519d00b381b1b1a5cb51562fd8f"
        },
        {
          "name": "20260214134845_0036_add_obligation_evaluated_at_to_order_fulfillment.js",
          "checksum": "606cc0059a710c765ef8bb67bb693fe7dcac7188ecb5c33c83bad2f9151bbf97"
        },
        {
          "name": "20260214150348_0037_create_inventory_ledger_and_projection.js",
          "checksum": "885875c4b3951e951a67c1a513b1638bf77e3e11c9e5c3b6153c1126b3f8cd17"
        },
        {
          "name": "20260214204725_0038_add_variant_to_revenue_units.js",
          "checksum": "4fa1509a865a9a17dceedebec81be7b26ce20e92102bdbaa3313488b712a10e2"
        },
        {
          "name": "20260214205530_0039_enforce_variant_not_null_on_revenue_units.js",
          "checksum": "f074854d1950a8a39a616a2852a86f291cb9bfc04a6f0dc0c44093f7a0ee5d57"
        },
        {
          "name": "20260214205922_0040_enforce_order_variant_uniqueness_on_revenue_units.js",
          "checksum": "f9ad81efea58eab5d07b4a1d658add192a4cb2a7a663375962329a7a901788a9"
        },
        {
          "name": "20260215065113_0041_enforce_fulfilled_quantity_check_on_order_revenue_units.js",
          "checksum": "71c23082a4c6d1aaf63fa2e2d46e9ecc85b4782226dd025e18b3902b69cce633"
        },
        {
          "name": "20260215065526_0042_enforce_fulfilled_quantity_nonnegative_on_revenue_units.js",
          "checksum": "8c7e8087b207ed9b17bde9064877090717a6b0b6447588e74ba33e169c703d17"
        },
        {
          "name": "20260215070107_0043_enforce_fulfilled_quantity_bounds.js",
          "checksum": "b3b80137222c77f320aa9afaeff4d9e65001e209eb0bd774af3509e8a82cd5c3"
        },
        {
          "name": "20260215080733_0044_unify_fulfilled_quantity_constraints.js",
          "checksum": "2f17a1cf1b4b9b489aea4a7a56bdd799cae318950bae1cb54898828c1115b590"
        },
        {
          "name": "20260217190645_0045_create_system_readiness_state.js",
          "checksum": "614e1fe1a5ac92bf4cd0b6f4f5e6bcfe31360bf97957563aaa5c9b40e55a2974"
        },
        {
          "name": "20260217191419_0046_create_expansion_eligibility_state.js",
          "checksum": "6ed19e32bf3d38790b0ba551878f39512baa6fda7832f341c6f44ba7147d3ab2"
        },
        {
          "name": "20260217191719_0047_create_lifecycle_events.js",
          "checksum": "e5bea17ef6eb2e0063042e4087fc5299021edd577e92b396abf4980724154ed9"
        },
        {
          "name": "20260218120212_0048_create_warehouse_locations.js",
          "checksum": "0407ed63faa9616c736cbab01128d7cc2bc1f406a531f83fc6ff4a05bcd4c655"
        },
        {
          "name": "20260218121835_0049_fix_warehouse_locations_pk.js",
          "checksum": "dfd3e34005663272d4a8671428b9d1eade66080bfa2bf8ab3efb870d294c8d74"
        },
        {
          "name": "20260218123055_0050_add_shop_id_to_inventory_movements.js",
          "checksum": "b506e9aa795b5b387f75f56acaf70d693066e47f4d40a1fe5704d052ca89c081"
        },
        {
          "name": "20260225112625_0052_order_revenue_units_net_view.js",
          "checksum": "4dda171cc8ae43cd41fc4a0677333cc6ab2a919adae8d51edda9436a5ac262a0"
        },
        {
          "name": "20260225115235_0053_order_risk_snapshot.js",
          "checksum": "5493006ccfb60ce68b323d826fdbc174d4641873a4a71b0c955b61d9356c0cfd"
        },
        {
          "name": "20260225130645_0054_order_risk_snapshot_indexes.js",
          "checksum": "5f0e8e644c62de88da9c57f8b766a7d4e37d381b7549e353298f10a2239f36be"
        },
        {
          "name": "20260225131055_0055_order_margin_snapshot.js",
          "checksum": "5df1bfcc03cdf7935ea2790cdc03ba889f3538106294adff2aad7e828b1e2714"
        },
        {
          "name": "20260225131705_0056_revenue_projection_daily.js",
          "checksum": "e7ef715588a4b2a95a3165bacdb316979da51d1a8e69ec7d473983349601ff65"
        },
        {
          "name": "20260225132315_0057_order_constraint_events.js",
          "checksum": "6ae351fe7c7d12a1fdbb29034c4c72536703fcbd69697615a9d7351cc2bfacae"
        },
        {
          "name": "20260225164125_0058_order_age_snapshot.js",
          "checksum": "e0438dfaee0b35aa7e0b764f81d27eb173efdf21228f0c30a78f4ede91b61204"
        },
        {
          "name": "20260225193035_0059_daily_operational_brief_snapshot.js",
          "checksum": "d1121405925f3e6e9078c55af6dbbb778591996b9238c32eaa6f26570a69d955"
        },
        {
          "name": "20260226130005_0060_orders_operational_control_snapshot.js",
          "checksum": "c9e95c61ce8a7196fa9dc94a9ee90f449fa6ddd4beb8882be91d6b5207139e6d"
        },
        {
          "name": "20260227161645_0061_create_projection_cursors.js",
          "checksum": "19fb0241fd9c424ac887a52850156d7f9010b67bd663f6132a533fc673b46fbe"
        },
        {
          "name": "20260228142405_0062_domain_event_outbox.js",
          "checksum": "87ec734e3f327da334d2709307eb68a937829fd693b195ebb94e18a083d89f8f"
        },
        {
          "name": "20260311180605_0063_add_oldest_exception_order_age_hours.js",
          "checksum": "19dea33b44a3cd6510e14b7ecf35607b309b76ec77117e490c9e87a9f01d7dd7"
        },
        {
          "name": "20260315163301_0064_create_shop_snapshot_jobs.js",
          "checksum": "bbe7a7e28a7ede3a25c1de935006db5e165483a71d952a44c0f3a43c145f3e7b"
        },
        {
          "name": "20260317165401_0065_enforce_snapshot_immutability.js",
          "checksum": "900c925fec1b2a240082f99188f3c954d79f9474ae8fb1d75833297eca66a833"
        },
        {
          "name": "20260317181602_0066_migration_checksums.js",
          "checksum": "fef0c7ad3ae8d8db5da0c30bbe50190737871a65bd2ba5b3ccd18b5f6424edfd"
        },
        {
          "name": "20260318150701_0067_create_shop_operational_settings.js",
          "checksum": "32bca5a18e5217a35853d1e46f764c45c68d2ee409276bf46b6384bbd8259fe7"
        },
        {
          "name": "20260319170501_0068_domain_events_payload_id_event_time_idx.js",
          "checksum": "efd9e385683f2ec123a9e435445cd2e63cb34e25d98e3e03a16e88ed4642f9b2"
        },
        {
          "name": "20260319175602_0069_add_block_lifecycle_tracking.js",
          "checksum": "1c2514f52b5fca9b0d9a87f1da2fca24f8dc6ddb3086337ded0dd938f3272f16"
        },
        {
          "name": "20260320124601_0070_create_order_constraints.js",
          "checksum": "16e0e0758afdf271e6fc271428271b8aa4a803bcabd9ebf3b4b771093cd8270e"
        },
        {
          "name": "20260322193801_0071_fix_snapshot_date_to_timestamp.js",
          "checksum": "b5a5fa8e8d9bbf971f1a37f9eff6d2fcbac6882f7a696aaf9b5f407c69049dd4"
        },
        {
          "name": "20260323152601_0072_fix_oocs_primary_key.js",
          "checksum": "83dfc878c5fa90a8cf8be58f0f43121f328f29abc1318adb5fd69e7f85a13ae4"
        },
        {
          "name": "20260330202101_0073_create_decisions_table.js",
          "checksum": "7ea39221a49b1320e6d849df20785dcb5b13b69d4dd1c9402369c7717944cada"
        },
        {
          "name": "20260401133201_0074_create_fulfillment_executions.js",
          "checksum": "76676ab24c9fe744329775bde0e59e97a7aa4c8860b8d0dc0ce659dfe095c362"
        },
        {
          "name": "20260402151801_0075_create_decision_execution_queue.js",
          "checksum": "990f83677b476fb669ddc234e8d6a74ae3d7d03d998580e219c3c2db1dd98947"
        },
        {
          "name": "20260402190002_0076_enforce_projection_single_writer.js",
          "checksum": "54291dc5f47c04292da4ec035d293c2bc2c4798651c0ec7d1f7304c2979e8b87"
        },
        {
          "name": "20260403123001_0077_enforce_order_fulfillment_history_dedup.js",
          "checksum": "11f1f0720ed44d93f9ba1b4ed25eb91f7f7a969a7f86d3b61274b370d1979e00"
        },
        {
          "name": "20260403193002_0078_create_commands_table.js",
          "checksum": "60eda02db8dbb39c174017557d5b63bd9900c6cde98046eae755a847991c7c3c"
        },
        {
          "name": "20260407142601_0079_create_alerts_table.js",
          "checksum": "20b357ac448580cda5fc7f784658fef422603a80e754b64a558f0495b3de8460"
        },
        {
          "name": "20260407174702_0080_fix_reconciliation_correction_sign_check.js",
          "checksum": "c1b9fe604d54bb1b5ae11170357081753f31650edeb72f73575dda90e00f14d5"
        },
        {
          "name": "20260408163901_0081_create_pick_batches.js",
          "checksum": "3cab72110223fe52e61d736fc4ceaf9381f823002fb6d5bfc2a447b5f6ed8aaf"
        },
        {
          "name": "20260408164702_0082_create_pick_batch_orders.js",
          "checksum": "f055b879082cc9e4cb06401c79de457f0b864a4d4a36aea3929318fcd77f173c"
        },
        {
          "name": "20260408165403_0083_create_pick_exceptions.js",
          "checksum": "96e9faf681c88e9a7a8465ad4883676992aa03152599f52a9a6ea7d3b9312a2b"
        },
        {
          "name": "20260408165604_0084_create_stow_tasks.js",
          "checksum": "0c02a750287ded679162ce474edc455bd3633ac41deb80056bb1f759cee629a2"
        },
        {
          "name": "20260408165605_0085_create_pick_scan_log.js",
          "checksum": "976b348984e099b0879bcba1ee4e56082345f7d185ef0e2be9f70b87f5a2a9e1"
        },
        {
          "name": "20260408165606_0086_create_pack_scan_log.js",
          "checksum": "238cf10d2fe0b1341f2afc8b54c1882ea95526ea0e33336315058055871de934"
        },
        {
          "name": "20260408170207_0087_create_shop_wms_settings.js",
          "checksum": "04da854b68105e39a8e55f5a8e2c2841b26b3b356185cd2ce7384b228c2f2950"
        },
        {
          "name": "20260408191308_0088_create_warehouse_status_tables.js",
          "checksum": "952b3d1db30edb34921da000cf0db27d83b51cc8fad826cb5d5b1840e47a0b6a"
        },
        {
          "name": "20260412151201_0089_create_push_subscriptions.js",
          "checksum": "7031c6233a2f6c83379b1f20c0b807fde06042886ddeda4064d6eb60e3cb7772"
        },
        {
          "name": "20260413143001_0090_create_shop_subscriptions.js",
          "checksum": "465d1ed6656d9fc1ba818345d7bd7799635b9e7187f3f180de6d1c6b6b7513f6"
        },
        {
          "name": "20260415131701_0091_create_shop_usage_metrics.js",
          "checksum": "64d7766b98be4cff40768ee2a7d97ce222c1ceaa0fbbbb9cbb0df017d5ecb156"
        },
        {
          "name": "20260415150202_0092_create_morning_brief_snapshots.js",
          "checksum": "d49ef923a0f7be511a43596a587eb235840c8681308d8fcfbe64df6d474a20ad"
        },
        {
          "name": "20260416132101_0093_create_exchange_rates.js",
          "checksum": "51ff10206001d4f53e59179664896fc7ced97487db0b4eab4d272c08c963a8b2"
        },
        {
          "name": "20260416184402_0094_create_suppliers.js",
          "checksum": "b33a1b5fb9ad008d7f8080410237fe0d4cfacb61fcdeb66b0a139430576398ef"
        },
        {
          "name": "20260416184503_0095_create_purchase_orders.js",
          "checksum": "cfeaba91f26da67b03ddd51ef3f54d954b59a96bbf2d0e5d8fe1e38b2367d941"
        },
        {
          "name": "20260416184604_0096_create_purchase_order_line_items.js",
          "checksum": "6c113f8469a2201ca82cb6bf2294b2a2879220fd2599e11773878fc5f512c806"
        },
        {
          "name": "20260417165201_0097_create_receive_jobs.js",
          "checksum": "0497e90e7d46861e1bb3aaf2c5df170ed918410aa13e1fde0ac7e35e2afd8016"
        },
        {
          "name": "20260417165202_0098_create_receive_job_lines.js",
          "checksum": "e506c171c2865d96e5246fefe9fce97f106700a7d2f607c37ef60a93101b5296"
        },
        {
          "name": "20260417165303_0099_create_receive_exceptions.js",
          "checksum": "7d42ff1734d283ecea23977d6661773d55845cb3e61037ab074a0653621c2a99"
        },
        {
          "name": "20260417171405_0100_create_barcode_print_jobs.js",
          "checksum": "32b661b6601ff28b75e46b32d80d8407dd84b74a884a48dc67ed9a89509d1cba"
        },
        {
          "name": "20260421120901_0101_create_shop_role_permissions.js",
          "checksum": "025846bdab96ea1f9ca0dd87e802b6b9f1eeffb5205c227c43c4797c9154d22c"
        },
        {
          "name": "20260424134501_0102_order_fulfillment_priority_flags.js",
          "checksum": "51a9b8278f5eeba803873f5089ea2eb2211bbe118524683391754b7f467bb8fc"
        },
        {
          "name": "20260429190901_0103_create_problem_center_tasks.js",
          "checksum": "92e449772a811f1aa40c6bd28561f5e22a59c6d14d9d6b3446c6f7a55712bfc3"
        },
        {
          "name": "20260506145501_0104_create_waitlist_signups.js",
          "checksum": "c065beca84b2e2a3dcce9379b5e7db65cbb8b190e7f961125a17919d97ce942d"
        },
        {
          "name": "20260510122901_0105_create_app_role_and_grants.js",
          "checksum": "21413bacd6b499d9bebc3c2ac518c4e619d13252bb0ab47989126d4fa45d7948"
        },
        {
          "name": "20260513143901_0106_create_printers.js",
          "checksum": "255a4f4e73c8db1656cc517323868fa219fecbf261e263ec9007c8a048f5e4ab"
        },
        {
          "name": "20260518121701_0107_add_operator_tracking_to_inventory_movements.js",
          "checksum": "ff1ce4315b6467b4e22e7c8504b16e8460ce6b74774b2d413ea91297182405f6"
        },
        {
          "name": "20260518194402_0108_add_floor_coordinates_to_warehouse_locations.js",
          "checksum": "6e14ad2cd59fb44a2bb8cd6024eccdd0312139d39234581b57b342a02c01e3f3"
        },
        {
          "name": "20260526134001_0110_receive_job_lines_nullable_variant.js",
          "checksum": "4d496d2d2289d76dd3a6e4c569425b92c748cd61a2ad81787cc376a1230d2afd"
        },
        {
          "name": "20260530170501_0111_create_pack_decision_requests.js",
          "checksum": "22bcff0b7413ed0809774cb0652c2407b45eb56aa61670ed6b8a18715b6d1ee0"
        },
        {
          "name": "20260602161701_0112_invoice_infrastructure.js",
          "checksum": "6008282a10083c52e76ec70dbd9e3034f4e0619100cbca63ab580bd3b45dbd6e"
        },
        {
          "name": "20260603141001_0113_carrier_integration.js",
          "checksum": "39fb086669cb6a084d8a911afb6ecf6fe7e42b5ef5a1e0b9fa9d1da303053059"
        },
        {
          "name": "20260603160001_0114_shipping_cost_ingestion.js",
          "checksum": "71ee709c770dff862c43fab286355e8af3f55a8f3088f22d7a1b0520d83bd4e7"
        },
        {
          "name": "20260603204702_0115_create_inventory_units.js",
          "checksum": "3813fa2a32964bf5bba8f95b39598ae9c9e2fb0015b5d03e080eced74c8eb102"
        },
        {
          "name": "20260606113701_0116_add_location_transfer_movement_type.js",
          "checksum": "438ed150d7d8c34bfc714824564447cca87ecc9e75101d2e66fa455e41d8e77d"
        },
        {
          "name": "20260625110801_0117_create_pilot_applications.js",
          "checksum": "b8c88b4aac1fea92a30e89f82e1954d9fb728d14b9deb9ac8d679918889b1508"
        },
        {
          "name": "20260702213201_0118_carrier_tracking_webhooks.js",
          "checksum": "a2853a87765e02bfb5eb162b734af96f39210eb79efa11cfc331e38c1a978b3a"
        },
        {
          "name": "20260702213502_0118a_return_jobs_carrier_event_fk.js",
          "checksum": "18b61b4e9f1f6f1c1ba2b050bac7956059d85facbc83e7e3ff3e4c752c19fe75"
        },
        {
          "name": "20260702215402_0119_carrier_webhook_tokens.js",
          "checksum": "86ff649e283810f6b45fb032d4500d71be8ebaa685b94b2abdcfe97aca6455c9"
        },
        {
          "name": "20260703140602_0121_create_shop_sender_addresses.js",
          "checksum": "90f049b7297eda89c15b1d6f52d952f9cd63caaab9bf7dad34ff5733c7e3ad7d"
        },
        {
          "name": "20260704155601_0122_return_jobs_carrier_linkage.js",
          "checksum": "5729d191910b4638f977172afce37009daf81888c9ae083dc4ff6608a3db9025"
        },
        {
          "name": "20260704161002_0123_carrier_status_fault_category.js",
          "checksum": "3d15c3e4219c0135644317ddca6340a8d61dd97f378ad42fe66dc4f4070a3a4a"
        },
        {
          "name": "20260710140801_0122_create_supplier_product_preferences.js",
          "checksum": "3d1ac7ef4298f0a21d2b4e19d5cc69effe1b45d9a5e38281c53c83bb73f5a8e8"
        },
        {
          "name": "20260710174402_0123_create_reorder_requests.js",
          "checksum": "2ad9ac8a4e131e7b52d66928ddab9cf81fbc827ea03d74111901a5a48206ea44"
        },
        {
          "name": "20260720140001_0124_add_shop_gid_to_installations.js",
          "checksum": "86ddb7cead87bb76f3b05734ed72d44ddb63bb001340fc0509b2807f45c03c14"
        },
        {
          "name": "20260723140000_0126_dedupe_and_create_open_module_unique_index.js",
          "checksum": "6ee82681bd2cdc30c1287c0caf94aed3cb92e0b5e28de090430332d83c21091b"
        },
        {
          "name": "20260725201001_0127_add_location_label_printer_role.js",
          "checksum": "bc733b003b97dca4de47cfe28a0d8defae98a085376703be0ebdbf217292acb7"
        },
        {
          "name": "20260728120000_0128_backfill_warehouses_table.js",
          "checksum": "3022baf017cbd05fae8ecbcca2654495e209e62a1646ee643f29c0a30bd899b3"
        },
        {
          "name": "20260728140000_0129_backfill_missing_batch1_tables.js",
          "checksum": "efa1c99c9721ac0a716b509b84dfda845f15147e541720053e9d911b21014783"
        },
        {
          "name": "20260728150000_0130_add_shop_id_rls_order_reconciliation_intents.js",
          "checksum": "a16e305bd130dee46dc7d5a8c89c54ff529215e68eedcff129f3c33f87085a5e"
        },
        {
          "name": "20260728160000_0131_fix_rls_policy_drift_commands_deq_returnjobs.js",
          "checksum": "ac7586d56ddcbf67a011310acf0fe707c0dacf13ec14c427ba4505dc3b628740"
        },
        {
          "name": "20260728170000_0132_backfill_missing_columns_suppliers_shopopsettings.js",
          "checksum": "ba3213818699d95c251f47e2897d1ee1105c32f323262978e344998b6f9240db"
        },
        {
          "name": "20260728180000_0133_backfill_enum_values_fulfillment_stow.js",
          "checksum": "faa83c0088cb8386cc7befbda1b3ce2e2dce18c29c7dc00ab864818ce66a0b71"
        },
        {
          "name": "20260728190000_0134_backfill_inventory_movements_shop_ref_unique.js",
          "checksum": "296df3d58914461e4cb1cb22a28537af2838e95dd410ca4cfe5850b24b07018d"
        },
        {
          "name": "20260729000000_0135_fix_shop_module_entitlements_write_policy.js",
          "checksum": "41897e8c357d07aeb69429103f2072763cf1f6ec63f91936fc44d24d27e4647f"
        },
        {
          "name": "20260804120000_0136_add_product_barcode_identity.js",
          "checksum": "2839846ebb3e0e86c7d1c886f2aff6aa52e64fd650bc58fd4549a6897eddfab3"
        },
        {
          "name": "20260805120000_0137_enforce_runtime_rls_boundary.js",
          "checksum": "83c0d0b62ca1aa6fccad7f5e79a35f429fdb7c00e37e6c82e18a06844b426132"
        },
        {
          "name": "20260805200000_0138_close_tenant_zero_rls_paths.js",
          "checksum": "7f0221e41fa4abc8560007002d25c9e80aa31d2c9966cbceb47f72118707aaed"
        },
        {
          "name": "20260805210000_0139_enforce_activation_audit_tenant_scope.js",
          "checksum": "badc24d3c35299b1362d01b731060b3405ecc022ed4c65cdd9070e67d4c1e68c"
        },
        {
          "name": "20260806170000_0140_scope_shopify_billing_sweep_to_active_installs.js",
          "checksum": "0dc7ad9ecf504846507f7df0c89e30a9687843afca9f4208525015b5b8bc46fd"
        },
        {
          "name": "20260807184500_0141_repair_lifecycle_founder_identity.js",
          "checksum": "91ab417153988370ffbcda7823346d06e5e3567407501f3462b753e5036d9218"
        },
        {
          "name": "20260809160500_0142_create_pick_reservation_allocations.js",
          "checksum": "2a0245856d3c1f5a2fc9dd9229f6032d12fe2b73e7a4cee57d68948372f877c1"
        },
        {
          "name": "20260809163500_0143_add_pick_allocation_identity.js",
          "checksum": "a137a0afa87daf59b70d9418b2442b3a8c6edfdcb9147838613bd77a913007d4"
        },
        {
          "name": "20260810200700_0144_derive_sellable_quantity.js",
          "checksum": "8e9192b6b01b6027f0165d59909f8040cfb647b7db4bfc899b3c2ecb4635ef46"
        },
        {
          "name": "20260810231500_0145_constrain_decision_execution_status.js",
          "checksum": "7daf6c99253e721b7e051ef54a0cb1144b4a9969a0a1a4ed7b9ce8d8f309ae7c"
        },
        {
          "name": "20260812130000_0146_add_stow_task_quantity_placed.js",
          "checksum": "9758c504d1fb18a93cc6afdc75d7a6af4dd2beca9fe7e54ba1b876a388bef95f"
        },
        {
          "name": "20260814130000_0147_add_pick_removal_movement_type.js",
          "checksum": "fad42b55f64bd885684ff287bdab72d528b0b83337bc1b3aac037aac96a586da"
        },
        {
          "name": "20260814144000_0148_add_fulfillment_removal_movement_type.js",
          "checksum": "59c0585ba2c5d04b3e11c618a2643808c859a5738c05e98b77c9bc770024a992"
        },
        {
          "name": "20260815131000_0149_add_dock_face_to_warehouse_locations.js",
          "checksum": "89e4c98013a8bac93bb2ea1e76ddfa2bc47bc3a03e9bc4588c16b425330803df"
        },
        {
          "name": "20260815154500_0150_harden_dock_face_zone_check.js",
          "checksum": "9c9ed4212e18538052be9cf58aee58fd42179602ab76ba700d31a1e4552aab66"
        },
        {
          "name": "20260817200000_0151_unique_pending_reorder_request.js",
          "checksum": "acbf345c1998868fe715eae7bbb40369d1f9b9862cd9041f2f44aec4c7bc34f9"
        },
        {
          "name": "20260817230000_0152_add_shop_timezone_source.js",
          "checksum": "8ce3cbf22b1650de4d8b571eff865780632bccce232d3f6e176d0ccef28bacc1"
        },
        {
          "name": "20260820170000_0153_create_inventory_recount_tasks.js",
          "checksum": "ee49c4c54de55974a33e8cec10526d1f68fa73c0f96b33b71b03d74d99051d65"
        },
        {
          "name": "20260821120000_0154_create_domain_event_projection_failures.js",
          "checksum": "57cfac6ca62aae67c59b8b53a4f40b964c4fdeb095455d3e255d930ed16eade7"
        },
        {
          "name": "20260821160000_0155_add_shopify_location_to_warehouses.js",
          "checksum": "9cf27ac5bd1b697d4d1a3e77450dc39c3ce4303610e4577fb6c9b1557058205f"
        },
        {
          "name": "20260821180000_0156_add_allow_overage_to_shop_subscriptions.js",
          "checksum": "a669b0675d8f421380dbb37c125f3ad63147535990ef5b29a1e8b3e2f361c056"
        },
        {
          "name": "20260821193000_0157_make_billing_outbox_durable.js",
          "checksum": "fd8afe23236ad88a2f40ba9466d99fc5d8b3a619507288a4a3501f82ed6a773e"
        },
        {
          "name": "20260821210000_0158_add_skip_reason_to_recount_lines.js",
          "checksum": "2fdcd1b66d708816190bc85ff41f19df37d4222c12ae973dc04feb7265d53e9d"
        },
        {
          "name": "20260822120000_0159_add_count_window_to_recount_lines.js",
          "checksum": "0ef06074a6b87f581162103e0e97f79b046531f36525c46985257a4db28680ea"
        },
        {
          "name": "20260823132500_0160_create_inventory_recount_findings.js",
          "checksum": "cda6fd65094c03f54404162650f81691fa560fb9821b7d8b2b580b2d5c6c7394"
        },
        {
          "name": "20260823160000_0161_add_recount_finding_idempotency.js",
          "checksum": "f808d049a644036ca3161050dd9a844fa05e86886c5c5d2493a68a8ace22e6d1"
        },
        {
          "name": "20260826130000_0162_add_locations_recount_scope.js",
          "checksum": "39e7e3550067edf8a246046ed41dc89e49caf9e739ad9895dba4a6310b291e37"
        },
        {
          "name": "20260826180000_0163_add_claim_generation_to_recount_tasks.js",
          "checksum": "20d600995050d3b5ea78e7a9b595a779c481254127f8994b6ac529b079f1ab35"
        },
        {
          "name": "20260827120000_0164_create_order_intake_exceptions.js",
          "checksum": "a4902616a42d7a21b583c4dbd3d43823455a6ad3cd89267ee6af6215371440f1"
        },
        {
          "name": "20260828120000_0165_repair_refund_execution_line_item_decision_columns.js",
          "checksum": "dada6f59e37c989c2ca3cda6d7123d1037c64dfd91046df626f23c896347c48d"
        },
        {
          "name": "20260906120000_0166_repair_refund_execution_line_item_scan_intake_columns.js",
          "checksum": "b9a9dfb59d017476824c3abb320dad9efdfce089f864c2557c40cfe4b371f8e6"
        },
        {
          "name": "20260908120000_0167_create_shop_subscription_transitions.js",
          "checksum": "780db650d368b4974bda980225af28e26c0a5b8333b0f7de3248254b9627366c"
        },
        {
          "name": "20260908140000_0168_create_decision_interventions.js",
          "checksum": "df6eb1266fea3b03ab259ee082d2c01ad05c26c40ac46b93ccdf66eee38a98cf"
        },
        {
          "name": "20260909120000_0169_pick_exception_event_identity.js",
          "checksum": "87b83b06d21fa6f0a2655e351a2fa082c67d1a5fbd7802ea3264bc78ffce16f5"
        },
        {
          "name": "20260911120000_0170_backfill_missing_product_barcode_identity.js",
          "checksum": "a4a9ed53d43b97ca3e7f9f72ec221e3358bfb8c5c749091de1face2d4b18fc26"
        },
        {
          "name": "20260911130000_0171_create_stock_protection_policy.js",
          "checksum": "bead8925cbcf4c925fc36c021431038d9afb2b5e404d5007a98a1a51d76882b6"
        },
        {
          "name": "20260913120000_0172_add_treatment_to_alerts.js",
          "checksum": "d360c5debf9d846629fc950d9394827f180d504874475cf15963c4a9de8103fb"
        },
        {
          "name": "20260913133000_0173_receive_reconciliation_accounting.js",
          "checksum": "fa25e43fa98f5f64c1bb751e022fb97b53dd5dcacf7043ecf07e9d65e37a9486"
        },
        {
          "name": "20260913150000_0174_receive_line_provisional_sellable.js",
          "checksum": "6fb856bc7f7d5f1a2998f77befa3bf09c440634768214571fa4179d8d53365d5"
        },
        {
          "name": "20260913160000_0175_stock_protection_reconciliation_tenants.js",
          "checksum": "0a6ca5efe4344a54f086797197273808083cc0ba6fd484d8cd838ef71ea9d545"
        },
        {
          "name": "20260915120000_0176_carrier_tracking_event_type_unknown.js",
          "checksum": "28f7533acaf7e664ba6e38ed3b5c9a78882cd78923d4061486bd7f2f0d2cf48f"
        },
        {
          "name": "20260915160000_0178_close_historical_non_effective_entitlements.js",
          "checksum": "f190796df39d2289bfca8647fe7a8ed7e819b744f539bdf4b1c234df3f3859f8"
        },
        {
          "name": "20260915170000_0179_purchase_order_display_number.js",
          "checksum": "56f52157a313f92df10a24a8f9913113ffbe03b3241279104ea207e7414ced60"
        },
        {
          "name": "20260916130000_0180_carrier_tracking_reconciliation_metadata.js",
          "checksum": "04a1147ba8b4cb0d997a586a4938465edbf1b864afb1cfce3b35516f08c30a93"
        },
        {
          "name": "20260916133000_0181_inventory_reconciliation_conflicts.js",
          "checksum": "a0a15c1c143fc8bc5f71d828af1b3d00600d8ca8dc583c0e46aba805a80f578b"
        },
        {
          "name": "20260916140000_0182_carrier_tracking_reconciliation_tenants.js",
          "checksum": "58dbeb69b4307be5d524e3af518372ab89cbc501862fced2adb7535ed20683d5"
        },
        {
          "name": "20260916153000_0183_reconciliation_conflict_recount_link.js",
          "checksum": "4b449ee90bb027f683e104f1057ab5117510a6156f86bd1b4ecdc12fcc972a71"
        },
        {
          "name": "20260917100000_0184_stow_receive_lineage.js",
          "checksum": "56e5772c3ee6ac43a0e599864e8cedf5b96597009bc90edbb9cc8190c5527fd0"
        },
        {
          "name": "20260917110000_0185_stow_operator_assignment.js",
          "checksum": "f0f5982b723c3aedaba26069c3396d1c8dc2ccfc4dfb9aadea2b59389df626ec"
        },
        {
          "name": "20260918100000_0186_repair_carrier_settings_schema_drift.js",
          "checksum": "421286e2d44d36bb37ceeab700868be61155857aa6f2d7320b3a04765c2779f5"
        },
        {
          "name": "20260922120000_0187_create_notification_history_tables.js",
          "checksum": "f36b5c0a7e2df852a15df5c78eb7dab522e6e50a5fff0ce97d18e16a4437c43e"
        },
        {
          "name": "20260923140000_0193_add_shop_wms_settings_bootstrap_model.js",
          "checksum": "cf32da6fd84edcab1cb53c8720ce82f5cf1cb0375f63e28b3dfbd5412c3e9773"
        },
        {
          "name": "20260923150000_0194_create_shopify_opening_inventory_expectations.js",
          "checksum": "7d44626795a841ac8db90cf5f67a2121f7e57d9ef7afc956d0a37bfe1ce58d18"
        },
        {
          "name": "20260923160000_0195_inventory_unit_recount_lineage.js",
          "checksum": "07d470585c090742612969b3059e137a0f5ebf6d702068371af3ec08ddd435dd"
        },
        {
          "name": "20260923170000_0196_add_recount_purpose_and_scope_location.js",
          "checksum": "0a697a2d9866380c76359827cc4f50a9c6e9e8cb4e00c7668a0b2e2039f65f7e"
        },
        {
          "name": "20260923180000_0197_add_opening_inventory_reconcile_movement.js",
          "checksum": "c40da88270249d5431d6d5b8fab9cacab418f913d066b6e24079f597691558f2"
        },
        {
          "name": "20260923190000_0198_add_opening_inventory_reconciliation_started_at.js",
          "checksum": "9118de6474742264abce2ff371e9997907f3a3303921ac515688c5fd52e02cc5"
        },
        {
          "name": "20260923200000_0199_create_opening_inventory_cutover_persistence.js",
          "checksum": "f954e3860833f892a2db2103ba970179966ffe55b0d311321e6300756e5a125e"
        },
        {
          "name": "20261001120000_0200_create_opening_inventory_shopify_snapshots.js",
          "checksum": "04a10852f6885193486c861047c5a2cedbd08e05a6bbc09654caea33d3ea9251"
        },
        {
          "name": "20261002123000_0201_create_opening_inventory_cutover_generations.js",
          "checksum": "e7a614f8a36cd228f398e4f49bd9442d463f44c7fb03d3043f6b6500bb92c97a"
        },
        {
          "name": "20261002193000_0202_add_opening_inventory_cutover_shop_gid.js",
          "checksum": "0d2a85a69ee61e50fc2a05b016f7ddafcf1a0ef8b6520d097a0da9004cc50146"
        },
        {
          "name": "20261002230500_0203_create_opening_inventory_cutover_execution_state.js",
          "checksum": "cea8c8c9e2d5097fab63fcb7ec11ee9db617007a28f75e77094cf5a340b2b1aa"
        },
        {
          "name": "20261004120000_0204_create_pick_scan_unit_lineage.js",
          "checksum": "bfa1e7bd68599cfeb2f198c6015a0345e4422aedd6f7cf4a85276979b50e3fe5"
        },
        {
          "name": "20261006190000_0204_create_shopify_admin_credentials.js",
          "checksum": "8f49b60b5c5599a6ccb3f759116fc067ab88fc8b70b756ae97284a6deafa71b2"
        },
        {
          "name": "20261007120000_0204_seed_gh1222_warehouse_management_permissions.js",
          "checksum": "ad04e5af94d884ae3631a9054cfa588675ea64e6cda1c4c1d3ef1421582beb32"
        },
        {
          "name": "20261007120000_0205_harden_shopify_admin_credential_state.js",
          "checksum": "5919fa14093e844c72e531465517878fe190154ff5ba9ac81266deb35583bbdd"
        },
        {
          "name": "20261007134500_0205_seed_gh1223_order_authorization.js",
          "checksum": "691ee7f4e884239109615d708abaafa6a8027f2328dd76b713648e3914643317"
        },
        {
          "name": "20261009190000_0207_drop_legacy_shopify_admin_credential_shadows.js",
          "checksum": "8cd4b0d11417f4a00675621371d23185ddd227fc641076a1efc018ef9a456c7b"
        },
        {
          "name": "20261011120000_0208_receive_delivery_accounting.js",
          "checksum": "a3a3fba6d992a4f072779587a9b45dfe399b5a4065d454ad1e8162fb4426bae6"
        },
        {
          "name": "20261012150000_0209_receive_line_count_confirmation.js",
          "checksum": "f27e438b4f5e17c5397970a11836081ba4318c8d764794363212527b943ba2ce"
        },
        {
          "name": "20261013150000_0210_receive_grouped_reconciliation.js",
          "checksum": "75e06a24e87beebc326d09c4717000d334b765733f334cc785eaed850c87901e"
        },
        {
          "name": "20261013160000_0211_receive_count_confirmation_events_privileges.js",
          "checksum": "77213b06ac93651cdbeb8424eb85bd9ac4afa481125af4f25c3e9fa4ee024cb0"
        },
        {
          "name": "20261016120000_0212_authorize_shopify_reconnect_sync_reset.js",
          "checksum": "9635376881613962242dc695569614d460ea57a4da4fe27ed97f0582d56e1e50"
        },
        {
          "name": "20261016150000_0215_harden_reconnect_and_priority_function_authority.js",
          "checksum": "997bdfdce9f9d7a21cd6a04042572ea1b2177af0d4da8efe3680b7af724d528e"
        },
        {
          "name": "20261018120000_0216_durable_shopify_sync_dispatch.js",
          "checksum": "b65c6e4d4a75dd42071fe8355a812cab306c3aa68b89cc28d4cadcef2e05aff3"
        },
        {
          "name": "20261019120000_0217_shopify_manual_recovery.js",
          "checksum": "4e5f8856104561737cdfe6cf707c2bf0defaa4fe02969ae0123f5bd7e8845dbe"
        },
        {
          "name": "20261020120000_0218_create_shopify_product_source_watermarks.js",
          "checksum": "e7c3eb4ec191187b9758d0b967a5bba32e0b6dff363af9cc2e047759709a1b3a"
        },
        {
          "name": "20261021120000_0219_create_shopify_app_disconnect_attempts.js",
          "checksum": "f1f9637b1428835953ab042d15ff11983c62b1be621f962809d6c636265565d3"
        },
        {
          "name": "20261021130000_0220_add_state_bound_shopify_reconnect_proof.js",
          "checksum": "89b7bbaa9ec80470a01747f3977568087f9ad52535a6c2470e432453de5c93a1"
        },
        {
          "name": "20261021140000_0221_create_purchase_order_idempotency_keys.js",
          "checksum": "73bdadbe200967361a1f65bb5333767be3fc7d500f7e5250d2d9f2ddc503f8e5"
        },
        {
          "name": "20261025120000_0222_create_shop_authorization_foundation.js",
          "checksum": "68de06cb4f0dd06881edd1710abbeb81af06e0d8570cd99ff087ed8242783653"
        },
        {
          "name": "20261027120000_0223_receive_line_recount_supersession.js",
          "checksum": "7eb9f9f2865630a70436c43994d2582c12bb534ecb114bccc155c7b82dee30aa"
        },
        {
          "name": "20261028120000_0224_receive_recoverable_exception_foundation.js",
          "checksum": "7055ee92117bf5a0b33c1d07851a6f2d5d96dc655ea03dfb219653e32d06f4c1"
        },
        {
          "name": "20261028150000_0225_receive_finalization_held_recoverable.js",
          "checksum": "993fce0fe5572dc683a01cdf671ed6ce20328884f275633b924535f57abd1d00"
        },
        {
          "name": "20261029120000_0226_receive_held_custody_events.js",
          "checksum": "ab9a11a24bb90ad122e422cf930874a07ad57763493c02c98fbb7fd3f7f7dfad"
        },
        {
          "name": "20261029150000_0227_receive_held_recovery_foundation.js",
          "checksum": "a46170b3df3c62498cb6319f919fa289e73b5b02d4a5a4dfbb02274c92b0d2a3"
        },
        {
          "name": "20261101120000_0228_shopify_recovery_inventory_sync.js",
          "checksum": "a7d7708aea253a0bc790cde51fa082130f5c38807eeec1984636a262ce95674b"
        },
        {
          "name": "20261108120000_0229_harden_location_hierarchy.js",
          "checksum": "3291912cf30b7fe9dc5fbd99544f9092520f765256d40216fe47a700f97c560e"
        },
        {
          "name": "20261109120000_0230_add_enforce_location_capacity.js",
          "checksum": "8df42e7c79a0617217a13a8b222ab2a13e7510f6a3b005a7513c10c5a7b0abda"
        },
        {
          "name": "20261109150000_0231_problem_bin_quarantine_custody.js",
          "checksum": "656dc1ccba3e4d8c5ed803f110b48234085a3b2470b5928cff560653ddd9a8e5"
        },
        {
          "name": "20261110150000_0232_problem_bin_resolution.js",
          "checksum": "da8b61d28d352a31fa283e96b94bbde39f4a4116fcaaee9818089c900cba2cca"
        },
        {
          "name": "20261112120000_0233_pick_assignment_recovery.js",
          "checksum": "4639572961bd16ba1a63363b8b4eb6b54f209acbd37e713065428101dac88b79"
        },
        {
          "name": "20261119120000_0234_pick_quantity_custody.js",
          "checksum": "9915eaedaba2d8519c576887ed0551d71fa34129871382e285576bf618b92fe7"
        },
        {
          "name": "20261125190000_0235_free_stow_operations.js",
          "checksum": "e5d067c331c3030fbd3f5d296826c761793e2079a0be78822a47ec5f7954d3fc"
        },
        {
          "name": "20261126190000_0236_problem_bin_registration.js",
          "checksum": "dca681c7ee28aa9e434e0c5330ad93be44a0c3bca9ea4e751631d3a0311f9e8e"
        },
        {
          "name": "20261126200000_0237_problem_bin_aggregate_custody.js",
          "checksum": "7255c6b0d7e4e20a53b057c3a165c270f05915259f9237b378af1fd0ffe164c3"
        },
        {
          "name": "20261127120000_0238_problem_bin_registration_cohort.js",
          "checksum": "62262ea4b34240e0ad21e6ce90c4768bb3930286aabdf3c2bc3e2976e05e0705"
        },
        {
          "name": "20261128120000_0239_shopify_recount_correction_sync.js",
          "checksum": "deabfa2d2c5b5c6f02f239a56f51439b31e2fdb8768ceebace4edd76b97509ef"
        }
      ],
      "append": [
        {
          "name": "20261123120000_0235_pack_order_sessions.js",
          "checksum": "5f0ff5afec188b02b9444fb713d7d2dc6efae7987a264ffcd83f94e8e93e9e55"
        },
        {
          "name": "20261126120000_0236_carrier_label_purchase_attempts.js",
          "checksum": "9759e6933dd5be3a009ce9bc24d828a32eaf0a4d50f652b063c297f887468b60"
        },
        {
          "name": "20261127120000_0237_carrier_label_legacy_quarantine.js",
          "checksum": "0b40b7832f5e96f56a70bad41e07ef9584ad76da4dd175054d12dfe85fa2f321"
        },
        {
          "name": "20261128120000_0238_order_line_shopify_fulfillments.js",
          "checksum": "2016f00d9b9bb33d04c3e03309bdb6620ddc7d36aa2b2b9433b5686b4606768f"
        },
        {
          "name": "20261129120000_0239_fulfillment_increment_and_authorized_regression.js",
          "checksum": "f70cf940c40e53038662a4ea991853c9b05c1245c87c0508743f5f867faf30f7"
        },
        {
          "name": "20261129120000_0240_problem_bin_registration_sql_guards.js",
          "checksum": "851c33b62cdcdf0c996a0513ed71b922e31207becd925fc4fb98cbd08a69dd9c"
        },
        {
          "name": "20261130120000_0240_shopify_fulfillment_writebacks.js",
          "checksum": "ec138f6d57a273dfbbe26d38c5ca710c074b64f93bbf5764679a1fc8f8eae23a"
        },
        {
          "name": "20261201120000_0241_shopify_writeback_recovery.js",
          "checksum": "8e94ff591b90ba62c6267e138361e4865580d35f6bc30a9d09d1da200d0fdf8b"
        },
        {
          "name": "20261202120000_0242_shopify_writeback_locator_paging.js",
          "checksum": "4a8800c768c59eb06e023647f5127aeeaf0e50906590d1ae304e65ec384f8a85"
        }
      ],
      "dependencies": [
        {
          "before": "20261119120000_0234_pick_quantity_custody.js",
          "after": "20261123120000_0235_pack_order_sessions.js"
        },
        {
          "before": "20261123120000_0235_pack_order_sessions.js",
          "after": "20261126120000_0236_carrier_label_purchase_attempts.js"
        },
        {
          "before": "20261126120000_0236_carrier_label_purchase_attempts.js",
          "after": "20261127120000_0237_carrier_label_legacy_quarantine.js"
        },
        {
          "before": "20261127120000_0237_carrier_label_legacy_quarantine.js",
          "after": "20261128120000_0238_order_line_shopify_fulfillments.js"
        },
        {
          "before": "20261128120000_0238_order_line_shopify_fulfillments.js",
          "after": "20261129120000_0239_fulfillment_increment_and_authorized_regression.js"
        },
        {
          "before": "20261129120000_0239_fulfillment_increment_and_authorized_regression.js",
          "after": "20261130120000_0240_shopify_fulfillment_writebacks.js"
        },
        {
          "before": "20261130120000_0240_shopify_fulfillment_writebacks.js",
          "after": "20261201120000_0241_shopify_writeback_recovery.js"
        },
        {
          "before": "20261201120000_0241_shopify_writeback_recovery.js",
          "after": "20261202120000_0242_shopify_writeback_locator_paging.js"
        },
        {
          "before": "20261119120000_0234_pick_quantity_custody.js",
          "after": "20261125190000_0235_free_stow_operations.js"
        },
        {
          "before": "20261125190000_0235_free_stow_operations.js",
          "after": "20261126190000_0236_problem_bin_registration.js"
        },
        {
          "before": "20261126190000_0236_problem_bin_registration.js",
          "after": "20261126200000_0237_problem_bin_aggregate_custody.js"
        },
        {
          "before": "20261126200000_0237_problem_bin_aggregate_custody.js",
          "after": "20261127120000_0238_problem_bin_registration_cohort.js"
        },
        {
          "before": "20261127120000_0238_problem_bin_registration_cohort.js",
          "after": "20261128120000_0239_shopify_recount_correction_sync.js"
        },
        {
          "before": "20261128120000_0239_shopify_recount_correction_sync.js",
          "after": "20261129120000_0240_problem_bin_registration_sql_guards.js"
        }
      ]
    },
    {
      "id": "isolated_pack_validation",
      "initial": [
        {
          "name": "20260212160151_0001_sovereign_baseline.js",
          "checksum": "7e114dd6c64afa2a13f993cf71d9a2e179a8ac004bf6ecb05a9f746917a6b798"
        },
        {
          "name": "20260212160403_0002_external_order_identity_map.js",
          "checksum": "ff0b1fd14e1c262af027456e02473736120870563ad894d9a54add8b81db2a80"
        },
        {
          "name": "20260212160532_0003_products_sovereign.js",
          "checksum": "dda958eaa126484a0d6df9fa421ca85397e27fffe36b3d3c8e701e7bfe239968"
        },
        {
          "name": "20260212160639_0004_external_product_identity_map.js",
          "checksum": "e63cd8b4e12374f6cc1e0c2559152bd1a2e6b895d16fec7886d9443f156e0d1a"
        },
        {
          "name": "20260212160915_0005_order_line_items_sovereign.js",
          "checksum": "b1b5185f2884e738ed2db3cbd349eb4ce2807177c281b25301a92c2f544c5ac7"
        },
        {
          "name": "20260212162006_0006_order_fulfillment_status_sovereign.js",
          "checksum": "db4c633be94793fbc000803d942044266f038d481cb6db28205385b14868a40f"
        },
        {
          "name": "20260212162408_0007_order_revenue_units_sovereign.js",
          "checksum": "c2a946d42315fba0935262f54f38ef5536a85ae23a1a05ee69df986531feb194"
        },
        {
          "name": "20260212162717_0008_refund_executions_sovereign.js",
          "checksum": "bb8231cbb0e152615f5fc30d112862b1a3f954feb98991f60f7ca002de37cf92"
        },
        {
          "name": "20260212162906_0009_blocking_events_sovereign.js",
          "checksum": "c58c7f8135730d5e50a19f8147c4b49b5c6113034e76d19536e2287faddbfc93"
        },
        {
          "name": "20260213093224_0010_users_core.js",
          "checksum": "b569a9676a2c36187937f54bd4777a8abc0298cce4b1c0a238e56182e3842aa5"
        },
        {
          "name": "20260213093909_0011_refresh_tokens.js",
          "checksum": "0c133e69f91ea86b6e24c18b85290296f4a3772bfcec3587e2a14d2328fb148f"
        },
        {
          "name": "20260213094303_0012_user_sessions.js",
          "checksum": "b8525e53e878957735a6ce495801d0d4ce53996c35fe9e0437bc6706c9c467fd"
        },
        {
          "name": "20260213094441_0013_shop_memberships.js",
          "checksum": "828772224d1c2d2f743b9c27b5e06d9226d88272d33a713df7fef4dd5aceddf9"
        },
        {
          "name": "20260213094649_0014_shopify_app_installations.js",
          "checksum": "9654ff8bb7334134769279525238ea2336df03ceaf42d35aa608f46329b411e0"
        },
        {
          "name": "20260213094915_0015_integrations_core.js",
          "checksum": "c117050305f6769112c605eb65a6cb72d3416c9f8e3d42756f4c388d0c55ae7f"
        },
        {
          "name": "20260213095051_0016_integration_webhook_events.js",
          "checksum": "fb9bc554d6f3302eb5a753b13ced412c02fa267917697092fe7a9d55e835c1fe"
        },
        {
          "name": "20260213095252_0017_customers.js",
          "checksum": "1def23805e7975e6e26a156def7226f89d836a8e9a7aa14d50d75675a4c3ff2f"
        },
        {
          "name": "20260213095428_0018_domain_events.js",
          "checksum": "4ade5356a7747e68d6b5c38fd29051877921a115f39d3de8c88d084b4a2825d6"
        },
        {
          "name": "20260213095555_0019_shop_ingestion_events.js",
          "checksum": "fdff69eb52f5f3e63534b987005c17215ea82bf5b2d96e042c136430158ae5eb"
        },
        {
          "name": "20260213104454_0020_extend_shop_memberships_schema.js",
          "checksum": "30f6a4a7a64bc135e0921e3bd22b8584892dbb5b23c77b7e367a103aec5989f0"
        },
        {
          "name": "20260213114034_0021_integration_oauth_states.js",
          "checksum": "eaa1c5911ceed89daa9344ac4acf5e3d12812590d17603007c2bc139987d1ba5"
        },
        {
          "name": "20260213114414_0022_shop_module_entitlements.js",
          "checksum": "faf687844897e20b7b071e9ed835aa6296f8c5840decb66cb41644a9308f9fea"
        },
        {
          "name": "20260213114500_0022b_create_lifecycle_audit_events.js",
          "checksum": "4baa473e7fe5aa6e203885dbb11e4bbb9a3df2b0648cd8a1ebc212a13b388df9"
        },
        {
          "name": "20260213114609_0023_user_lifecycle_snapshot.js",
          "checksum": "bae5e4bde1255f0e1f4dbae97840f83fdf945e8b9498c94de935644da3484282"
        },
        {
          "name": "20260213114928_0024_extend_integrations_sync_columns.js",
          "checksum": "8a1646d490ae7e92daf4c9334964b16a67817333f9d78715f1aa7e842de52a90"
        },
        {
          "name": "20260213122131_0025_restore_shopify_products_compat.js",
          "checksum": "02fa7c75346298ec9d177af23eab9cd1f19f7a585457d44be087d71b875e64cc"
        },
        {
          "name": "20260214091059_0027_create_variants_table.js",
          "checksum": "52950b7f46eb0db9cacf4529c65739a5efadb4712b38189f4d3e394a141ad7ef"
        },
        {
          "name": "20260214091356_0028_external_product_identity_map_variant_refactor.js",
          "checksum": "a2349efdd489fa059493f3c7a4331cdd8e6240b1e70f5a78b411e4c4998d99c9"
        },
        {
          "name": "20260214094510_0029_add_unique_external_line_item_constraint.js",
          "checksum": "3db0412fd027db53e32061fae10c4a8843d6c2033594f3ee8b29d9cb086766bb"
        },
        {
          "name": "20260214101114_0030_restore_lifecycle_and_activation_infrastructure.js",
          "checksum": "820dec94f7733a80947714a5098805863f2eb52d45b90457b9379652ee18dd60"
        },
        {
          "name": "20260214101611_0031_fix_activation_audit_events_schema.js",
          "checksum": "f89d8aa117a5cd2e4dd27db57c289dc0c8802c81e0bb7c67e4967bac1495540d"
        },
        {
          "name": "20260214102848_0032_create_ft0_state.js",
          "checksum": "c1d1d8b57e0fb71fbae4d38da6e8b404a2bff973cd02a6f105c8548c23f4cf5a"
        },
        {
          "name": "20260214120547_0033_variant_atomic_phase1.js",
          "checksum": "7eb4edf4bafeb00ed4a304c3779796c6080ed516d59b1e52689d9f24f46b676d"
        },
        {
          "name": "20260214130606_0034_create_ft2_state.js",
          "checksum": "fda5bf710a4d40daffa7afe46b0f97e6346393de355ff1ace3cdc76aceffbfdb"
        },
        {
          "name": "20260214133012_0035_enforce_unique_order_fulfillment.js",
          "checksum": "7ac53fba8fade9924f2b82cedeb3c825af957519d00b381b1b1a5cb51562fd8f"
        },
        {
          "name": "20260214134845_0036_add_obligation_evaluated_at_to_order_fulfillment.js",
          "checksum": "606cc0059a710c765ef8bb67bb693fe7dcac7188ecb5c33c83bad2f9151bbf97"
        },
        {
          "name": "20260214150348_0037_create_inventory_ledger_and_projection.js",
          "checksum": "885875c4b3951e951a67c1a513b1638bf77e3e11c9e5c3b6153c1126b3f8cd17"
        },
        {
          "name": "20260214204725_0038_add_variant_to_revenue_units.js",
          "checksum": "4fa1509a865a9a17dceedebec81be7b26ce20e92102bdbaa3313488b712a10e2"
        },
        {
          "name": "20260214205530_0039_enforce_variant_not_null_on_revenue_units.js",
          "checksum": "f074854d1950a8a39a616a2852a86f291cb9bfc04a6f0dc0c44093f7a0ee5d57"
        },
        {
          "name": "20260214205922_0040_enforce_order_variant_uniqueness_on_revenue_units.js",
          "checksum": "f9ad81efea58eab5d07b4a1d658add192a4cb2a7a663375962329a7a901788a9"
        },
        {
          "name": "20260215065113_0041_enforce_fulfilled_quantity_check_on_order_revenue_units.js",
          "checksum": "71c23082a4c6d1aaf63fa2e2d46e9ecc85b4782226dd025e18b3902b69cce633"
        },
        {
          "name": "20260215065526_0042_enforce_fulfilled_quantity_nonnegative_on_revenue_units.js",
          "checksum": "8c7e8087b207ed9b17bde9064877090717a6b0b6447588e74ba33e169c703d17"
        },
        {
          "name": "20260215070107_0043_enforce_fulfilled_quantity_bounds.js",
          "checksum": "b3b80137222c77f320aa9afaeff4d9e65001e209eb0bd774af3509e8a82cd5c3"
        },
        {
          "name": "20260215080733_0044_unify_fulfilled_quantity_constraints.js",
          "checksum": "2f17a1cf1b4b9b489aea4a7a56bdd799cae318950bae1cb54898828c1115b590"
        },
        {
          "name": "20260217190645_0045_create_system_readiness_state.js",
          "checksum": "614e1fe1a5ac92bf4cd0b6f4f5e6bcfe31360bf97957563aaa5c9b40e55a2974"
        },
        {
          "name": "20260217191419_0046_create_expansion_eligibility_state.js",
          "checksum": "6ed19e32bf3d38790b0ba551878f39512baa6fda7832f341c6f44ba7147d3ab2"
        },
        {
          "name": "20260217191719_0047_create_lifecycle_events.js",
          "checksum": "e5bea17ef6eb2e0063042e4087fc5299021edd577e92b396abf4980724154ed9"
        },
        {
          "name": "20260218120212_0048_create_warehouse_locations.js",
          "checksum": "0407ed63faa9616c736cbab01128d7cc2bc1f406a531f83fc6ff4a05bcd4c655"
        },
        {
          "name": "20260218121835_0049_fix_warehouse_locations_pk.js",
          "checksum": "dfd3e34005663272d4a8671428b9d1eade66080bfa2bf8ab3efb870d294c8d74"
        },
        {
          "name": "20260218123055_0050_add_shop_id_to_inventory_movements.js",
          "checksum": "b506e9aa795b5b387f75f56acaf70d693066e47f4d40a1fe5704d052ca89c081"
        },
        {
          "name": "20260225112625_0052_order_revenue_units_net_view.js",
          "checksum": "4dda171cc8ae43cd41fc4a0677333cc6ab2a919adae8d51edda9436a5ac262a0"
        },
        {
          "name": "20260225115235_0053_order_risk_snapshot.js",
          "checksum": "5493006ccfb60ce68b323d826fdbc174d4641873a4a71b0c955b61d9356c0cfd"
        },
        {
          "name": "20260225130645_0054_order_risk_snapshot_indexes.js",
          "checksum": "5f0e8e644c62de88da9c57f8b766a7d4e37d381b7549e353298f10a2239f36be"
        },
        {
          "name": "20260225131055_0055_order_margin_snapshot.js",
          "checksum": "5df1bfcc03cdf7935ea2790cdc03ba889f3538106294adff2aad7e828b1e2714"
        },
        {
          "name": "20260225131705_0056_revenue_projection_daily.js",
          "checksum": "e7ef715588a4b2a95a3165bacdb316979da51d1a8e69ec7d473983349601ff65"
        },
        {
          "name": "20260225132315_0057_order_constraint_events.js",
          "checksum": "6ae351fe7c7d12a1fdbb29034c4c72536703fcbd69697615a9d7351cc2bfacae"
        },
        {
          "name": "20260225164125_0058_order_age_snapshot.js",
          "checksum": "e0438dfaee0b35aa7e0b764f81d27eb173efdf21228f0c30a78f4ede91b61204"
        },
        {
          "name": "20260225193035_0059_daily_operational_brief_snapshot.js",
          "checksum": "d1121405925f3e6e9078c55af6dbbb778591996b9238c32eaa6f26570a69d955"
        },
        {
          "name": "20260226130005_0060_orders_operational_control_snapshot.js",
          "checksum": "c9e95c61ce8a7196fa9dc94a9ee90f449fa6ddd4beb8882be91d6b5207139e6d"
        },
        {
          "name": "20260227161645_0061_create_projection_cursors.js",
          "checksum": "19fb0241fd9c424ac887a52850156d7f9010b67bd663f6132a533fc673b46fbe"
        },
        {
          "name": "20260228142405_0062_domain_event_outbox.js",
          "checksum": "87ec734e3f327da334d2709307eb68a937829fd693b195ebb94e18a083d89f8f"
        },
        {
          "name": "20260311180605_0063_add_oldest_exception_order_age_hours.js",
          "checksum": "19dea33b44a3cd6510e14b7ecf35607b309b76ec77117e490c9e87a9f01d7dd7"
        },
        {
          "name": "20260315163301_0064_create_shop_snapshot_jobs.js",
          "checksum": "bbe7a7e28a7ede3a25c1de935006db5e165483a71d952a44c0f3a43c145f3e7b"
        },
        {
          "name": "20260317165401_0065_enforce_snapshot_immutability.js",
          "checksum": "900c925fec1b2a240082f99188f3c954d79f9474ae8fb1d75833297eca66a833"
        },
        {
          "name": "20260317181602_0066_migration_checksums.js",
          "checksum": "fef0c7ad3ae8d8db5da0c30bbe50190737871a65bd2ba5b3ccd18b5f6424edfd"
        },
        {
          "name": "20260318150701_0067_create_shop_operational_settings.js",
          "checksum": "32bca5a18e5217a35853d1e46f764c45c68d2ee409276bf46b6384bbd8259fe7"
        },
        {
          "name": "20260319170501_0068_domain_events_payload_id_event_time_idx.js",
          "checksum": "efd9e385683f2ec123a9e435445cd2e63cb34e25d98e3e03a16e88ed4642f9b2"
        },
        {
          "name": "20260319175602_0069_add_block_lifecycle_tracking.js",
          "checksum": "1c2514f52b5fca9b0d9a87f1da2fca24f8dc6ddb3086337ded0dd938f3272f16"
        },
        {
          "name": "20260320124601_0070_create_order_constraints.js",
          "checksum": "16e0e0758afdf271e6fc271428271b8aa4a803bcabd9ebf3b4b771093cd8270e"
        },
        {
          "name": "20260322193801_0071_fix_snapshot_date_to_timestamp.js",
          "checksum": "b5a5fa8e8d9bbf971f1a37f9eff6d2fcbac6882f7a696aaf9b5f407c69049dd4"
        },
        {
          "name": "20260323152601_0072_fix_oocs_primary_key.js",
          "checksum": "83dfc878c5fa90a8cf8be58f0f43121f328f29abc1318adb5fd69e7f85a13ae4"
        },
        {
          "name": "20260330202101_0073_create_decisions_table.js",
          "checksum": "7ea39221a49b1320e6d849df20785dcb5b13b69d4dd1c9402369c7717944cada"
        },
        {
          "name": "20260401133201_0074_create_fulfillment_executions.js",
          "checksum": "76676ab24c9fe744329775bde0e59e97a7aa4c8860b8d0dc0ce659dfe095c362"
        },
        {
          "name": "20260402151801_0075_create_decision_execution_queue.js",
          "checksum": "990f83677b476fb669ddc234e8d6a74ae3d7d03d998580e219c3c2db1dd98947"
        },
        {
          "name": "20260402190002_0076_enforce_projection_single_writer.js",
          "checksum": "54291dc5f47c04292da4ec035d293c2bc2c4798651c0ec7d1f7304c2979e8b87"
        },
        {
          "name": "20260403123001_0077_enforce_order_fulfillment_history_dedup.js",
          "checksum": "11f1f0720ed44d93f9ba1b4ed25eb91f7f7a969a7f86d3b61274b370d1979e00"
        },
        {
          "name": "20260403193002_0078_create_commands_table.js",
          "checksum": "60eda02db8dbb39c174017557d5b63bd9900c6cde98046eae755a847991c7c3c"
        },
        {
          "name": "20260407142601_0079_create_alerts_table.js",
          "checksum": "20b357ac448580cda5fc7f784658fef422603a80e754b64a558f0495b3de8460"
        },
        {
          "name": "20260407174702_0080_fix_reconciliation_correction_sign_check.js",
          "checksum": "c1b9fe604d54bb1b5ae11170357081753f31650edeb72f73575dda90e00f14d5"
        },
        {
          "name": "20260408163901_0081_create_pick_batches.js",
          "checksum": "3cab72110223fe52e61d736fc4ceaf9381f823002fb6d5bfc2a447b5f6ed8aaf"
        },
        {
          "name": "20260408164702_0082_create_pick_batch_orders.js",
          "checksum": "f055b879082cc9e4cb06401c79de457f0b864a4d4a36aea3929318fcd77f173c"
        },
        {
          "name": "20260408165403_0083_create_pick_exceptions.js",
          "checksum": "96e9faf681c88e9a7a8465ad4883676992aa03152599f52a9a6ea7d3b9312a2b"
        },
        {
          "name": "20260408165604_0084_create_stow_tasks.js",
          "checksum": "0c02a750287ded679162ce474edc455bd3633ac41deb80056bb1f759cee629a2"
        },
        {
          "name": "20260408165605_0085_create_pick_scan_log.js",
          "checksum": "976b348984e099b0879bcba1ee4e56082345f7d185ef0e2be9f70b87f5a2a9e1"
        },
        {
          "name": "20260408165606_0086_create_pack_scan_log.js",
          "checksum": "238cf10d2fe0b1341f2afc8b54c1882ea95526ea0e33336315058055871de934"
        },
        {
          "name": "20260408170207_0087_create_shop_wms_settings.js",
          "checksum": "04da854b68105e39a8e55f5a8e2c2841b26b3b356185cd2ce7384b228c2f2950"
        },
        {
          "name": "20260408191308_0088_create_warehouse_status_tables.js",
          "checksum": "952b3d1db30edb34921da000cf0db27d83b51cc8fad826cb5d5b1840e47a0b6a"
        },
        {
          "name": "20260412151201_0089_create_push_subscriptions.js",
          "checksum": "7031c6233a2f6c83379b1f20c0b807fde06042886ddeda4064d6eb60e3cb7772"
        },
        {
          "name": "20260413143001_0090_create_shop_subscriptions.js",
          "checksum": "465d1ed6656d9fc1ba818345d7bd7799635b9e7187f3f180de6d1c6b6b7513f6"
        },
        {
          "name": "20260415131701_0091_create_shop_usage_metrics.js",
          "checksum": "64d7766b98be4cff40768ee2a7d97ce222c1ceaa0fbbbb9cbb0df017d5ecb156"
        },
        {
          "name": "20260415150202_0092_create_morning_brief_snapshots.js",
          "checksum": "d49ef923a0f7be511a43596a587eb235840c8681308d8fcfbe64df6d474a20ad"
        },
        {
          "name": "20260416132101_0093_create_exchange_rates.js",
          "checksum": "51ff10206001d4f53e59179664896fc7ced97487db0b4eab4d272c08c963a8b2"
        },
        {
          "name": "20260416184402_0094_create_suppliers.js",
          "checksum": "b33a1b5fb9ad008d7f8080410237fe0d4cfacb61fcdeb66b0a139430576398ef"
        },
        {
          "name": "20260416184503_0095_create_purchase_orders.js",
          "checksum": "cfeaba91f26da67b03ddd51ef3f54d954b59a96bbf2d0e5d8fe1e38b2367d941"
        },
        {
          "name": "20260416184604_0096_create_purchase_order_line_items.js",
          "checksum": "6c113f8469a2201ca82cb6bf2294b2a2879220fd2599e11773878fc5f512c806"
        },
        {
          "name": "20260417165201_0097_create_receive_jobs.js",
          "checksum": "0497e90e7d46861e1bb3aaf2c5df170ed918410aa13e1fde0ac7e35e2afd8016"
        },
        {
          "name": "20260417165202_0098_create_receive_job_lines.js",
          "checksum": "e506c171c2865d96e5246fefe9fce97f106700a7d2f607c37ef60a93101b5296"
        },
        {
          "name": "20260417165303_0099_create_receive_exceptions.js",
          "checksum": "7d42ff1734d283ecea23977d6661773d55845cb3e61037ab074a0653621c2a99"
        },
        {
          "name": "20260417171405_0100_create_barcode_print_jobs.js",
          "checksum": "32b661b6601ff28b75e46b32d80d8407dd84b74a884a48dc67ed9a89509d1cba"
        },
        {
          "name": "20260421120901_0101_create_shop_role_permissions.js",
          "checksum": "025846bdab96ea1f9ca0dd87e802b6b9f1eeffb5205c227c43c4797c9154d22c"
        },
        {
          "name": "20260424134501_0102_order_fulfillment_priority_flags.js",
          "checksum": "51a9b8278f5eeba803873f5089ea2eb2211bbe118524683391754b7f467bb8fc"
        },
        {
          "name": "20260429190901_0103_create_problem_center_tasks.js",
          "checksum": "92e449772a811f1aa40c6bd28561f5e22a59c6d14d9d6b3446c6f7a55712bfc3"
        },
        {
          "name": "20260506145501_0104_create_waitlist_signups.js",
          "checksum": "c065beca84b2e2a3dcce9379b5e7db65cbb8b190e7f961125a17919d97ce942d"
        },
        {
          "name": "20260510122901_0105_create_app_role_and_grants.js",
          "checksum": "21413bacd6b499d9bebc3c2ac518c4e619d13252bb0ab47989126d4fa45d7948"
        },
        {
          "name": "20260513143901_0106_create_printers.js",
          "checksum": "255a4f4e73c8db1656cc517323868fa219fecbf261e263ec9007c8a048f5e4ab"
        },
        {
          "name": "20260518121701_0107_add_operator_tracking_to_inventory_movements.js",
          "checksum": "ff1ce4315b6467b4e22e7c8504b16e8460ce6b74774b2d413ea91297182405f6"
        },
        {
          "name": "20260518194402_0108_add_floor_coordinates_to_warehouse_locations.js",
          "checksum": "6e14ad2cd59fb44a2bb8cd6024eccdd0312139d39234581b57b342a02c01e3f3"
        },
        {
          "name": "20260526134001_0110_receive_job_lines_nullable_variant.js",
          "checksum": "4d496d2d2289d76dd3a6e4c569425b92c748cd61a2ad81787cc376a1230d2afd"
        },
        {
          "name": "20260530170501_0111_create_pack_decision_requests.js",
          "checksum": "22bcff0b7413ed0809774cb0652c2407b45eb56aa61670ed6b8a18715b6d1ee0"
        },
        {
          "name": "20260602161701_0112_invoice_infrastructure.js",
          "checksum": "6008282a10083c52e76ec70dbd9e3034f4e0619100cbca63ab580bd3b45dbd6e"
        },
        {
          "name": "20260603141001_0113_carrier_integration.js",
          "checksum": "39fb086669cb6a084d8a911afb6ecf6fe7e42b5ef5a1e0b9fa9d1da303053059"
        },
        {
          "name": "20260603160001_0114_shipping_cost_ingestion.js",
          "checksum": "71ee709c770dff862c43fab286355e8af3f55a8f3088f22d7a1b0520d83bd4e7"
        },
        {
          "name": "20260603204702_0115_create_inventory_units.js",
          "checksum": "3813fa2a32964bf5bba8f95b39598ae9c9e2fb0015b5d03e080eced74c8eb102"
        },
        {
          "name": "20260606113701_0116_add_location_transfer_movement_type.js",
          "checksum": "438ed150d7d8c34bfc714824564447cca87ecc9e75101d2e66fa455e41d8e77d"
        },
        {
          "name": "20260625110801_0117_create_pilot_applications.js",
          "checksum": "b8c88b4aac1fea92a30e89f82e1954d9fb728d14b9deb9ac8d679918889b1508"
        },
        {
          "name": "20260702213201_0118_carrier_tracking_webhooks.js",
          "checksum": "a2853a87765e02bfb5eb162b734af96f39210eb79efa11cfc331e38c1a978b3a"
        },
        {
          "name": "20260702213502_0118a_return_jobs_carrier_event_fk.js",
          "checksum": "18b61b4e9f1f6f1c1ba2b050bac7956059d85facbc83e7e3ff3e4c752c19fe75"
        },
        {
          "name": "20260702215402_0119_carrier_webhook_tokens.js",
          "checksum": "86ff649e283810f6b45fb032d4500d71be8ebaa685b94b2abdcfe97aca6455c9"
        },
        {
          "name": "20260703140602_0121_create_shop_sender_addresses.js",
          "checksum": "90f049b7297eda89c15b1d6f52d952f9cd63caaab9bf7dad34ff5733c7e3ad7d"
        },
        {
          "name": "20260704155601_0122_return_jobs_carrier_linkage.js",
          "checksum": "5729d191910b4638f977172afce37009daf81888c9ae083dc4ff6608a3db9025"
        },
        {
          "name": "20260704161002_0123_carrier_status_fault_category.js",
          "checksum": "3d15c3e4219c0135644317ddca6340a8d61dd97f378ad42fe66dc4f4070a3a4a"
        },
        {
          "name": "20260710140801_0122_create_supplier_product_preferences.js",
          "checksum": "3d1ac7ef4298f0a21d2b4e19d5cc69effe1b45d9a5e38281c53c83bb73f5a8e8"
        },
        {
          "name": "20260710174402_0123_create_reorder_requests.js",
          "checksum": "2ad9ac8a4e131e7b52d66928ddab9cf81fbc827ea03d74111901a5a48206ea44"
        },
        {
          "name": "20260720140001_0124_add_shop_gid_to_installations.js",
          "checksum": "86ddb7cead87bb76f3b05734ed72d44ddb63bb001340fc0509b2807f45c03c14"
        },
        {
          "name": "20260723140000_0126_dedupe_and_create_open_module_unique_index.js",
          "checksum": "6ee82681bd2cdc30c1287c0caf94aed3cb92e0b5e28de090430332d83c21091b"
        },
        {
          "name": "20260725201001_0127_add_location_label_printer_role.js",
          "checksum": "bc733b003b97dca4de47cfe28a0d8defae98a085376703be0ebdbf217292acb7"
        },
        {
          "name": "20260728120000_0128_backfill_warehouses_table.js",
          "checksum": "3022baf017cbd05fae8ecbcca2654495e209e62a1646ee643f29c0a30bd899b3"
        },
        {
          "name": "20260728140000_0129_backfill_missing_batch1_tables.js",
          "checksum": "efa1c99c9721ac0a716b509b84dfda845f15147e541720053e9d911b21014783"
        },
        {
          "name": "20260728150000_0130_add_shop_id_rls_order_reconciliation_intents.js",
          "checksum": "a16e305bd130dee46dc7d5a8c89c54ff529215e68eedcff129f3c33f87085a5e"
        },
        {
          "name": "20260728160000_0131_fix_rls_policy_drift_commands_deq_returnjobs.js",
          "checksum": "ac7586d56ddcbf67a011310acf0fe707c0dacf13ec14c427ba4505dc3b628740"
        },
        {
          "name": "20260728170000_0132_backfill_missing_columns_suppliers_shopopsettings.js",
          "checksum": "ba3213818699d95c251f47e2897d1ee1105c32f323262978e344998b6f9240db"
        },
        {
          "name": "20260728180000_0133_backfill_enum_values_fulfillment_stow.js",
          "checksum": "faa83c0088cb8386cc7befbda1b3ce2e2dce18c29c7dc00ab864818ce66a0b71"
        },
        {
          "name": "20260728190000_0134_backfill_inventory_movements_shop_ref_unique.js",
          "checksum": "296df3d58914461e4cb1cb22a28537af2838e95dd410ca4cfe5850b24b07018d"
        },
        {
          "name": "20260729000000_0135_fix_shop_module_entitlements_write_policy.js",
          "checksum": "41897e8c357d07aeb69429103f2072763cf1f6ec63f91936fc44d24d27e4647f"
        },
        {
          "name": "20260804120000_0136_add_product_barcode_identity.js",
          "checksum": "2839846ebb3e0e86c7d1c886f2aff6aa52e64fd650bc58fd4549a6897eddfab3"
        },
        {
          "name": "20260805120000_0137_enforce_runtime_rls_boundary.js",
          "checksum": "83c0d0b62ca1aa6fccad7f5e79a35f429fdb7c00e37e6c82e18a06844b426132"
        },
        {
          "name": "20260805200000_0138_close_tenant_zero_rls_paths.js",
          "checksum": "7f0221e41fa4abc8560007002d25c9e80aa31d2c9966cbceb47f72118707aaed"
        },
        {
          "name": "20260805210000_0139_enforce_activation_audit_tenant_scope.js",
          "checksum": "badc24d3c35299b1362d01b731060b3405ecc022ed4c65cdd9070e67d4c1e68c"
        },
        {
          "name": "20260806170000_0140_scope_shopify_billing_sweep_to_active_installs.js",
          "checksum": "0dc7ad9ecf504846507f7df0c89e30a9687843afca9f4208525015b5b8bc46fd"
        },
        {
          "name": "20260807184500_0141_repair_lifecycle_founder_identity.js",
          "checksum": "91ab417153988370ffbcda7823346d06e5e3567407501f3462b753e5036d9218"
        },
        {
          "name": "20260809160500_0142_create_pick_reservation_allocations.js",
          "checksum": "2a0245856d3c1f5a2fc9dd9229f6032d12fe2b73e7a4cee57d68948372f877c1"
        },
        {
          "name": "20260809163500_0143_add_pick_allocation_identity.js",
          "checksum": "a137a0afa87daf59b70d9418b2442b3a8c6edfdcb9147838613bd77a913007d4"
        },
        {
          "name": "20260810200700_0144_derive_sellable_quantity.js",
          "checksum": "8e9192b6b01b6027f0165d59909f8040cfb647b7db4bfc899b3c2ecb4635ef46"
        },
        {
          "name": "20260810231500_0145_constrain_decision_execution_status.js",
          "checksum": "7daf6c99253e721b7e051ef54a0cb1144b4a9969a0a1a4ed7b9ce8d8f309ae7c"
        },
        {
          "name": "20260812130000_0146_add_stow_task_quantity_placed.js",
          "checksum": "9758c504d1fb18a93cc6afdc75d7a6af4dd2beca9fe7e54ba1b876a388bef95f"
        },
        {
          "name": "20260814130000_0147_add_pick_removal_movement_type.js",
          "checksum": "fad42b55f64bd885684ff287bdab72d528b0b83337bc1b3aac037aac96a586da"
        },
        {
          "name": "20260814144000_0148_add_fulfillment_removal_movement_type.js",
          "checksum": "59c0585ba2c5d04b3e11c618a2643808c859a5738c05e98b77c9bc770024a992"
        },
        {
          "name": "20260815131000_0149_add_dock_face_to_warehouse_locations.js",
          "checksum": "89e4c98013a8bac93bb2ea1e76ddfa2bc47bc3a03e9bc4588c16b425330803df"
        },
        {
          "name": "20260815154500_0150_harden_dock_face_zone_check.js",
          "checksum": "9c9ed4212e18538052be9cf58aee58fd42179602ab76ba700d31a1e4552aab66"
        },
        {
          "name": "20260817200000_0151_unique_pending_reorder_request.js",
          "checksum": "acbf345c1998868fe715eae7bbb40369d1f9b9862cd9041f2f44aec4c7bc34f9"
        },
        {
          "name": "20260817230000_0152_add_shop_timezone_source.js",
          "checksum": "8ce3cbf22b1650de4d8b571eff865780632bccce232d3f6e176d0ccef28bacc1"
        },
        {
          "name": "20260820170000_0153_create_inventory_recount_tasks.js",
          "checksum": "ee49c4c54de55974a33e8cec10526d1f68fa73c0f96b33b71b03d74d99051d65"
        },
        {
          "name": "20260821120000_0154_create_domain_event_projection_failures.js",
          "checksum": "57cfac6ca62aae67c59b8b53a4f40b964c4fdeb095455d3e255d930ed16eade7"
        },
        {
          "name": "20260821160000_0155_add_shopify_location_to_warehouses.js",
          "checksum": "9cf27ac5bd1b697d4d1a3e77450dc39c3ce4303610e4577fb6c9b1557058205f"
        },
        {
          "name": "20260821180000_0156_add_allow_overage_to_shop_subscriptions.js",
          "checksum": "a669b0675d8f421380dbb37c125f3ad63147535990ef5b29a1e8b3e2f361c056"
        },
        {
          "name": "20260821193000_0157_make_billing_outbox_durable.js",
          "checksum": "fd8afe23236ad88a2f40ba9466d99fc5d8b3a619507288a4a3501f82ed6a773e"
        },
        {
          "name": "20260821210000_0158_add_skip_reason_to_recount_lines.js",
          "checksum": "2fdcd1b66d708816190bc85ff41f19df37d4222c12ae973dc04feb7265d53e9d"
        },
        {
          "name": "20260822120000_0159_add_count_window_to_recount_lines.js",
          "checksum": "0ef06074a6b87f581162103e0e97f79b046531f36525c46985257a4db28680ea"
        },
        {
          "name": "20260823132500_0160_create_inventory_recount_findings.js",
          "checksum": "cda6fd65094c03f54404162650f81691fa560fb9821b7d8b2b580b2d5c6c7394"
        },
        {
          "name": "20260823160000_0161_add_recount_finding_idempotency.js",
          "checksum": "f808d049a644036ca3161050dd9a844fa05e86886c5c5d2493a68a8ace22e6d1"
        },
        {
          "name": "20260826130000_0162_add_locations_recount_scope.js",
          "checksum": "39e7e3550067edf8a246046ed41dc89e49caf9e739ad9895dba4a6310b291e37"
        },
        {
          "name": "20260826180000_0163_add_claim_generation_to_recount_tasks.js",
          "checksum": "20d600995050d3b5ea78e7a9b595a779c481254127f8994b6ac529b079f1ab35"
        },
        {
          "name": "20260827120000_0164_create_order_intake_exceptions.js",
          "checksum": "a4902616a42d7a21b583c4dbd3d43823455a6ad3cd89267ee6af6215371440f1"
        },
        {
          "name": "20260828120000_0165_repair_refund_execution_line_item_decision_columns.js",
          "checksum": "dada6f59e37c989c2ca3cda6d7123d1037c64dfd91046df626f23c896347c48d"
        },
        {
          "name": "20260906120000_0166_repair_refund_execution_line_item_scan_intake_columns.js",
          "checksum": "b9a9dfb59d017476824c3abb320dad9efdfce089f864c2557c40cfe4b371f8e6"
        },
        {
          "name": "20260908120000_0167_create_shop_subscription_transitions.js",
          "checksum": "780db650d368b4974bda980225af28e26c0a5b8333b0f7de3248254b9627366c"
        },
        {
          "name": "20260908140000_0168_create_decision_interventions.js",
          "checksum": "df6eb1266fea3b03ab259ee082d2c01ad05c26c40ac46b93ccdf66eee38a98cf"
        },
        {
          "name": "20260909120000_0169_pick_exception_event_identity.js",
          "checksum": "87b83b06d21fa6f0a2655e351a2fa082c67d1a5fbd7802ea3264bc78ffce16f5"
        },
        {
          "name": "20260911120000_0170_backfill_missing_product_barcode_identity.js",
          "checksum": "a4a9ed53d43b97ca3e7f9f72ec221e3358bfb8c5c749091de1face2d4b18fc26"
        },
        {
          "name": "20260911130000_0171_create_stock_protection_policy.js",
          "checksum": "bead8925cbcf4c925fc36c021431038d9afb2b5e404d5007a98a1a51d76882b6"
        },
        {
          "name": "20260913120000_0172_add_treatment_to_alerts.js",
          "checksum": "d360c5debf9d846629fc950d9394827f180d504874475cf15963c4a9de8103fb"
        },
        {
          "name": "20260913133000_0173_receive_reconciliation_accounting.js",
          "checksum": "fa25e43fa98f5f64c1bb751e022fb97b53dd5dcacf7043ecf07e9d65e37a9486"
        },
        {
          "name": "20260913150000_0174_receive_line_provisional_sellable.js",
          "checksum": "6fb856bc7f7d5f1a2998f77befa3bf09c440634768214571fa4179d8d53365d5"
        },
        {
          "name": "20260913160000_0175_stock_protection_reconciliation_tenants.js",
          "checksum": "0a6ca5efe4344a54f086797197273808083cc0ba6fd484d8cd838ef71ea9d545"
        },
        {
          "name": "20260915120000_0176_carrier_tracking_event_type_unknown.js",
          "checksum": "28f7533acaf7e664ba6e38ed3b5c9a78882cd78923d4061486bd7f2f0d2cf48f"
        },
        {
          "name": "20260915160000_0178_close_historical_non_effective_entitlements.js",
          "checksum": "f190796df39d2289bfca8647fe7a8ed7e819b744f539bdf4b1c234df3f3859f8"
        },
        {
          "name": "20260915170000_0179_purchase_order_display_number.js",
          "checksum": "56f52157a313f92df10a24a8f9913113ffbe03b3241279104ea207e7414ced60"
        },
        {
          "name": "20260916130000_0180_carrier_tracking_reconciliation_metadata.js",
          "checksum": "04a1147ba8b4cb0d997a586a4938465edbf1b864afb1cfce3b35516f08c30a93"
        },
        {
          "name": "20260916133000_0181_inventory_reconciliation_conflicts.js",
          "checksum": "a0a15c1c143fc8bc5f71d828af1b3d00600d8ca8dc583c0e46aba805a80f578b"
        },
        {
          "name": "20260916140000_0182_carrier_tracking_reconciliation_tenants.js",
          "checksum": "58dbeb69b4307be5d524e3af518372ab89cbc501862fced2adb7535ed20683d5"
        },
        {
          "name": "20260916153000_0183_reconciliation_conflict_recount_link.js",
          "checksum": "4b449ee90bb027f683e104f1057ab5117510a6156f86bd1b4ecdc12fcc972a71"
        },
        {
          "name": "20260917100000_0184_stow_receive_lineage.js",
          "checksum": "56e5772c3ee6ac43a0e599864e8cedf5b96597009bc90edbb9cc8190c5527fd0"
        },
        {
          "name": "20260917110000_0185_stow_operator_assignment.js",
          "checksum": "f0f5982b723c3aedaba26069c3396d1c8dc2ccfc4dfb9aadea2b59389df626ec"
        },
        {
          "name": "20260918100000_0186_repair_carrier_settings_schema_drift.js",
          "checksum": "421286e2d44d36bb37ceeab700868be61155857aa6f2d7320b3a04765c2779f5"
        },
        {
          "name": "20260922120000_0187_create_notification_history_tables.js",
          "checksum": "f36b5c0a7e2df852a15df5c78eb7dab522e6e50a5fff0ce97d18e16a4437c43e"
        },
        {
          "name": "20260923140000_0193_add_shop_wms_settings_bootstrap_model.js",
          "checksum": "cf32da6fd84edcab1cb53c8720ce82f5cf1cb0375f63e28b3dfbd5412c3e9773"
        },
        {
          "name": "20260923150000_0194_create_shopify_opening_inventory_expectations.js",
          "checksum": "7d44626795a841ac8db90cf5f67a2121f7e57d9ef7afc956d0a37bfe1ce58d18"
        },
        {
          "name": "20260923160000_0195_inventory_unit_recount_lineage.js",
          "checksum": "07d470585c090742612969b3059e137a0f5ebf6d702068371af3ec08ddd435dd"
        },
        {
          "name": "20260923170000_0196_add_recount_purpose_and_scope_location.js",
          "checksum": "0a697a2d9866380c76359827cc4f50a9c6e9e8cb4e00c7668a0b2e2039f65f7e"
        },
        {
          "name": "20260923180000_0197_add_opening_inventory_reconcile_movement.js",
          "checksum": "c40da88270249d5431d6d5b8fab9cacab418f913d066b6e24079f597691558f2"
        },
        {
          "name": "20260923190000_0198_add_opening_inventory_reconciliation_started_at.js",
          "checksum": "9118de6474742264abce2ff371e9997907f3a3303921ac515688c5fd52e02cc5"
        },
        {
          "name": "20260923200000_0199_create_opening_inventory_cutover_persistence.js",
          "checksum": "f954e3860833f892a2db2103ba970179966ffe55b0d311321e6300756e5a125e"
        },
        {
          "name": "20261001120000_0200_create_opening_inventory_shopify_snapshots.js",
          "checksum": "04a10852f6885193486c861047c5a2cedbd08e05a6bbc09654caea33d3ea9251"
        },
        {
          "name": "20261002123000_0201_create_opening_inventory_cutover_generations.js",
          "checksum": "e7a614f8a36cd228f398e4f49bd9442d463f44c7fb03d3043f6b6500bb92c97a"
        },
        {
          "name": "20261002193000_0202_add_opening_inventory_cutover_shop_gid.js",
          "checksum": "0d2a85a69ee61e50fc2a05b016f7ddafcf1a0ef8b6520d097a0da9004cc50146"
        },
        {
          "name": "20261002230500_0203_create_opening_inventory_cutover_execution_state.js",
          "checksum": "cea8c8c9e2d5097fab63fcb7ec11ee9db617007a28f75e77094cf5a340b2b1aa"
        },
        {
          "name": "20261004120000_0204_create_pick_scan_unit_lineage.js",
          "checksum": "bfa1e7bd68599cfeb2f198c6015a0345e4422aedd6f7cf4a85276979b50e3fe5"
        },
        {
          "name": "20261006190000_0204_create_shopify_admin_credentials.js",
          "checksum": "8f49b60b5c5599a6ccb3f759116fc067ab88fc8b70b756ae97284a6deafa71b2"
        },
        {
          "name": "20261007120000_0204_seed_gh1222_warehouse_management_permissions.js",
          "checksum": "ad04e5af94d884ae3631a9054cfa588675ea64e6cda1c4c1d3ef1421582beb32"
        },
        {
          "name": "20261007120000_0205_harden_shopify_admin_credential_state.js",
          "checksum": "5919fa14093e844c72e531465517878fe190154ff5ba9ac81266deb35583bbdd"
        },
        {
          "name": "20261007134500_0205_seed_gh1223_order_authorization.js",
          "checksum": "691ee7f4e884239109615d708abaafa6a8027f2328dd76b713648e3914643317"
        },
        {
          "name": "20261009190000_0207_drop_legacy_shopify_admin_credential_shadows.js",
          "checksum": "8cd4b0d11417f4a00675621371d23185ddd227fc641076a1efc018ef9a456c7b"
        },
        {
          "name": "20261011120000_0208_receive_delivery_accounting.js",
          "checksum": "a3a3fba6d992a4f072779587a9b45dfe399b5a4065d454ad1e8162fb4426bae6"
        },
        {
          "name": "20261012150000_0209_receive_line_count_confirmation.js",
          "checksum": "f27e438b4f5e17c5397970a11836081ba4318c8d764794363212527b943ba2ce"
        },
        {
          "name": "20261013150000_0210_receive_grouped_reconciliation.js",
          "checksum": "75e06a24e87beebc326d09c4717000d334b765733f334cc785eaed850c87901e"
        },
        {
          "name": "20261013160000_0211_receive_count_confirmation_events_privileges.js",
          "checksum": "77213b06ac93651cdbeb8424eb85bd9ac4afa481125af4f25c3e9fa4ee024cb0"
        },
        {
          "name": "20261016120000_0212_authorize_shopify_reconnect_sync_reset.js",
          "checksum": "9635376881613962242dc695569614d460ea57a4da4fe27ed97f0582d56e1e50"
        },
        {
          "name": "20261016150000_0215_harden_reconnect_and_priority_function_authority.js",
          "checksum": "997bdfdce9f9d7a21cd6a04042572ea1b2177af0d4da8efe3680b7af724d528e"
        },
        {
          "name": "20261018120000_0216_durable_shopify_sync_dispatch.js",
          "checksum": "b65c6e4d4a75dd42071fe8355a812cab306c3aa68b89cc28d4cadcef2e05aff3"
        },
        {
          "name": "20261019120000_0217_shopify_manual_recovery.js",
          "checksum": "4e5f8856104561737cdfe6cf707c2bf0defaa4fe02969ae0123f5bd7e8845dbe"
        },
        {
          "name": "20261020120000_0218_create_shopify_product_source_watermarks.js",
          "checksum": "e7c3eb4ec191187b9758d0b967a5bba32e0b6dff363af9cc2e047759709a1b3a"
        },
        {
          "name": "20261021120000_0219_create_shopify_app_disconnect_attempts.js",
          "checksum": "f1f9637b1428835953ab042d15ff11983c62b1be621f962809d6c636265565d3"
        },
        {
          "name": "20261021130000_0220_add_state_bound_shopify_reconnect_proof.js",
          "checksum": "89b7bbaa9ec80470a01747f3977568087f9ad52535a6c2470e432453de5c93a1"
        },
        {
          "name": "20261021140000_0221_create_purchase_order_idempotency_keys.js",
          "checksum": "73bdadbe200967361a1f65bb5333767be3fc7d500f7e5250d2d9f2ddc503f8e5"
        },
        {
          "name": "20261025120000_0222_create_shop_authorization_foundation.js",
          "checksum": "68de06cb4f0dd06881edd1710abbeb81af06e0d8570cd99ff087ed8242783653"
        },
        {
          "name": "20261027120000_0223_receive_line_recount_supersession.js",
          "checksum": "7eb9f9f2865630a70436c43994d2582c12bb534ecb114bccc155c7b82dee30aa"
        },
        {
          "name": "20261028120000_0224_receive_recoverable_exception_foundation.js",
          "checksum": "7055ee92117bf5a0b33c1d07851a6f2d5d96dc655ea03dfb219653e32d06f4c1"
        },
        {
          "name": "20261028150000_0225_receive_finalization_held_recoverable.js",
          "checksum": "993fce0fe5572dc683a01cdf671ed6ce20328884f275633b924535f57abd1d00"
        },
        {
          "name": "20261029120000_0226_receive_held_custody_events.js",
          "checksum": "ab9a11a24bb90ad122e422cf930874a07ad57763493c02c98fbb7fd3f7f7dfad"
        },
        {
          "name": "20261029150000_0227_receive_held_recovery_foundation.js",
          "checksum": "a46170b3df3c62498cb6319f919fa289e73b5b02d4a5a4dfbb02274c92b0d2a3"
        },
        {
          "name": "20261101120000_0228_shopify_recovery_inventory_sync.js",
          "checksum": "a7d7708aea253a0bc790cde51fa082130f5c38807eeec1984636a262ce95674b"
        },
        {
          "name": "20261108120000_0229_harden_location_hierarchy.js",
          "checksum": "3291912cf30b7fe9dc5fbd99544f9092520f765256d40216fe47a700f97c560e"
        },
        {
          "name": "20261109120000_0230_add_enforce_location_capacity.js",
          "checksum": "8df42e7c79a0617217a13a8b222ab2a13e7510f6a3b005a7513c10c5a7b0abda"
        },
        {
          "name": "20261109150000_0231_problem_bin_quarantine_custody.js",
          "checksum": "656dc1ccba3e4d8c5ed803f110b48234085a3b2470b5928cff560653ddd9a8e5"
        },
        {
          "name": "20261110150000_0232_problem_bin_resolution.js",
          "checksum": "da8b61d28d352a31fa283e96b94bbde39f4a4116fcaaee9818089c900cba2cca"
        },
        {
          "name": "20261112120000_0233_pick_assignment_recovery.js",
          "checksum": "4639572961bd16ba1a63363b8b4eb6b54f209acbd37e713065428101dac88b79"
        },
        {
          "name": "20261119120000_0234_pick_quantity_custody.js",
          "checksum": "9915eaedaba2d8519c576887ed0551d71fa34129871382e285576bf618b92fe7"
        },
        {
          "name": "20261123120000_0235_pack_order_sessions.js",
          "checksum": "5f0ff5afec188b02b9444fb713d7d2dc6efae7987a264ffcd83f94e8e93e9e55"
        },
        {
          "name": "20261126120000_0236_carrier_label_purchase_attempts.js",
          "checksum": "9759e6933dd5be3a009ce9bc24d828a32eaf0a4d50f652b063c297f887468b60"
        },
        {
          "name": "20261127120000_0237_carrier_label_legacy_quarantine.js",
          "checksum": "0b40b7832f5e96f56a70bad41e07ef9584ad76da4dd175054d12dfe85fa2f321"
        },
        {
          "name": "20261128120000_0238_order_line_shopify_fulfillments.js",
          "checksum": "2016f00d9b9bb33d04c3e03309bdb6620ddc7d36aa2b2b9433b5686b4606768f"
        },
        {
          "name": "20261129120000_0239_fulfillment_increment_and_authorized_regression.js",
          "checksum": "f70cf940c40e53038662a4ea991853c9b05c1245c87c0508743f5f867faf30f7"
        },
        {
          "name": "20261130120000_0240_shopify_fulfillment_writebacks.js",
          "checksum": "ec138f6d57a273dfbbe26d38c5ca710c074b64f93bbf5764679a1fc8f8eae23a"
        },
        {
          "name": "20261201120000_0241_shopify_writeback_recovery.js",
          "checksum": "8e94ff591b90ba62c6267e138361e4865580d35f6bc30a9d09d1da200d0fdf8b"
        },
        {
          "name": "20261202120000_0242_shopify_writeback_locator_paging.js",
          "checksum": "4a8800c768c59eb06e023647f5127aeeaf0e50906590d1ae304e65ec384f8a85"
        }
      ],
      "append": [
        {
          "name": "20261125190000_0235_free_stow_operations.js",
          "checksum": "e5d067c331c3030fbd3f5d296826c761793e2079a0be78822a47ec5f7954d3fc"
        },
        {
          "name": "20261126190000_0236_problem_bin_registration.js",
          "checksum": "dca681c7ee28aa9e434e0c5330ad93be44a0c3bca9ea4e751631d3a0311f9e8e"
        },
        {
          "name": "20261126200000_0237_problem_bin_aggregate_custody.js",
          "checksum": "7255c6b0d7e4e20a53b057c3a165c270f05915259f9237b378af1fd0ffe164c3"
        },
        {
          "name": "20261127120000_0238_problem_bin_registration_cohort.js",
          "checksum": "62262ea4b34240e0ad21e6ce90c4768bb3930286aabdf3c2bc3e2976e05e0705"
        },
        {
          "name": "20261128120000_0239_shopify_recount_correction_sync.js",
          "checksum": "deabfa2d2c5b5c6f02f239a56f51439b31e2fdb8768ceebace4edd76b97509ef"
        },
        {
          "name": "20261129120000_0240_problem_bin_registration_sql_guards.js",
          "checksum": "851c33b62cdcdf0c996a0513ed71b922e31207becd925fc4fb98cbd08a69dd9c"
        }
      ],
      "dependencies": [
        {
          "before": "20261119120000_0234_pick_quantity_custody.js",
          "after": "20261123120000_0235_pack_order_sessions.js"
        },
        {
          "before": "20261123120000_0235_pack_order_sessions.js",
          "after": "20261126120000_0236_carrier_label_purchase_attempts.js"
        },
        {
          "before": "20261126120000_0236_carrier_label_purchase_attempts.js",
          "after": "20261127120000_0237_carrier_label_legacy_quarantine.js"
        },
        {
          "before": "20261127120000_0237_carrier_label_legacy_quarantine.js",
          "after": "20261128120000_0238_order_line_shopify_fulfillments.js"
        },
        {
          "before": "20261128120000_0238_order_line_shopify_fulfillments.js",
          "after": "20261129120000_0239_fulfillment_increment_and_authorized_regression.js"
        },
        {
          "before": "20261129120000_0239_fulfillment_increment_and_authorized_regression.js",
          "after": "20261130120000_0240_shopify_fulfillment_writebacks.js"
        },
        {
          "before": "20261130120000_0240_shopify_fulfillment_writebacks.js",
          "after": "20261201120000_0241_shopify_writeback_recovery.js"
        },
        {
          "before": "20261201120000_0241_shopify_writeback_recovery.js",
          "after": "20261202120000_0242_shopify_writeback_locator_paging.js"
        },
        {
          "before": "20261119120000_0234_pick_quantity_custody.js",
          "after": "20261125190000_0235_free_stow_operations.js"
        },
        {
          "before": "20261125190000_0235_free_stow_operations.js",
          "after": "20261126190000_0236_problem_bin_registration.js"
        },
        {
          "before": "20261126190000_0236_problem_bin_registration.js",
          "after": "20261126200000_0237_problem_bin_aggregate_custody.js"
        },
        {
          "before": "20261126200000_0237_problem_bin_aggregate_custody.js",
          "after": "20261127120000_0238_problem_bin_registration_cohort.js"
        },
        {
          "before": "20261127120000_0238_problem_bin_registration_cohort.js",
          "after": "20261128120000_0239_shopify_recount_correction_sync.js"
        },
        {
          "before": "20261128120000_0239_shopify_recount_correction_sync.js",
          "after": "20261129120000_0240_problem_bin_registration_sql_guards.js"
        }
      ]
    },
    {
      "id": "scanact_line_disposable_clone",
      "initial": [
        {
          "name": "20260212160151_0001_sovereign_baseline.js",
          "checksum": "7e114dd6c64afa2a13f993cf71d9a2e179a8ac004bf6ecb05a9f746917a6b798"
        },
        {
          "name": "20260212160403_0002_external_order_identity_map.js",
          "checksum": "ff0b1fd14e1c262af027456e02473736120870563ad894d9a54add8b81db2a80"
        },
        {
          "name": "20260212160532_0003_products_sovereign.js",
          "checksum": "dda958eaa126484a0d6df9fa421ca85397e27fffe36b3d3c8e701e7bfe239968"
        },
        {
          "name": "20260212160639_0004_external_product_identity_map.js",
          "checksum": "e63cd8b4e12374f6cc1e0c2559152bd1a2e6b895d16fec7886d9443f156e0d1a"
        },
        {
          "name": "20260212160915_0005_order_line_items_sovereign.js",
          "checksum": "b1b5185f2884e738ed2db3cbd349eb4ce2807177c281b25301a92c2f544c5ac7"
        },
        {
          "name": "20260212162006_0006_order_fulfillment_status_sovereign.js",
          "checksum": "db4c633be94793fbc000803d942044266f038d481cb6db28205385b14868a40f"
        },
        {
          "name": "20260212162408_0007_order_revenue_units_sovereign.js",
          "checksum": "c2a946d42315fba0935262f54f38ef5536a85ae23a1a05ee69df986531feb194"
        },
        {
          "name": "20260212162717_0008_refund_executions_sovereign.js",
          "checksum": "bb8231cbb0e152615f5fc30d112862b1a3f954feb98991f60f7ca002de37cf92"
        },
        {
          "name": "20260212162906_0009_blocking_events_sovereign.js",
          "checksum": "c58c7f8135730d5e50a19f8147c4b49b5c6113034e76d19536e2287faddbfc93"
        },
        {
          "name": "20260213093224_0010_users_core.js",
          "checksum": "b569a9676a2c36187937f54bd4777a8abc0298cce4b1c0a238e56182e3842aa5"
        },
        {
          "name": "20260213093909_0011_refresh_tokens.js",
          "checksum": "0c133e69f91ea86b6e24c18b85290296f4a3772bfcec3587e2a14d2328fb148f"
        },
        {
          "name": "20260213094303_0012_user_sessions.js",
          "checksum": "b8525e53e878957735a6ce495801d0d4ce53996c35fe9e0437bc6706c9c467fd"
        },
        {
          "name": "20260213094441_0013_shop_memberships.js",
          "checksum": "828772224d1c2d2f743b9c27b5e06d9226d88272d33a713df7fef4dd5aceddf9"
        },
        {
          "name": "20260213094649_0014_shopify_app_installations.js",
          "checksum": "9654ff8bb7334134769279525238ea2336df03ceaf42d35aa608f46329b411e0"
        },
        {
          "name": "20260213094915_0015_integrations_core.js",
          "checksum": "c117050305f6769112c605eb65a6cb72d3416c9f8e3d42756f4c388d0c55ae7f"
        },
        {
          "name": "20260213095051_0016_integration_webhook_events.js",
          "checksum": "fb9bc554d6f3302eb5a753b13ced412c02fa267917697092fe7a9d55e835c1fe"
        },
        {
          "name": "20260213095252_0017_customers.js",
          "checksum": "1def23805e7975e6e26a156def7226f89d836a8e9a7aa14d50d75675a4c3ff2f"
        },
        {
          "name": "20260213095428_0018_domain_events.js",
          "checksum": "4ade5356a7747e68d6b5c38fd29051877921a115f39d3de8c88d084b4a2825d6"
        },
        {
          "name": "20260213095555_0019_shop_ingestion_events.js",
          "checksum": "fdff69eb52f5f3e63534b987005c17215ea82bf5b2d96e042c136430158ae5eb"
        },
        {
          "name": "20260213104454_0020_extend_shop_memberships_schema.js",
          "checksum": "30f6a4a7a64bc135e0921e3bd22b8584892dbb5b23c77b7e367a103aec5989f0"
        },
        {
          "name": "20260213114034_0021_integration_oauth_states.js",
          "checksum": "eaa1c5911ceed89daa9344ac4acf5e3d12812590d17603007c2bc139987d1ba5"
        },
        {
          "name": "20260213114414_0022_shop_module_entitlements.js",
          "checksum": "faf687844897e20b7b071e9ed835aa6296f8c5840decb66cb41644a9308f9fea"
        },
        {
          "name": "20260213114500_0022b_create_lifecycle_audit_events.js",
          "checksum": "4baa473e7fe5aa6e203885dbb11e4bbb9a3df2b0648cd8a1ebc212a13b388df9"
        },
        {
          "name": "20260213114609_0023_user_lifecycle_snapshot.js",
          "checksum": "bae5e4bde1255f0e1f4dbae97840f83fdf945e8b9498c94de935644da3484282"
        },
        {
          "name": "20260213114928_0024_extend_integrations_sync_columns.js",
          "checksum": "8a1646d490ae7e92daf4c9334964b16a67817333f9d78715f1aa7e842de52a90"
        },
        {
          "name": "20260213122131_0025_restore_shopify_products_compat.js",
          "checksum": "02fa7c75346298ec9d177af23eab9cd1f19f7a585457d44be087d71b875e64cc"
        },
        {
          "name": "20260214091059_0027_create_variants_table.js",
          "checksum": "52950b7f46eb0db9cacf4529c65739a5efadb4712b38189f4d3e394a141ad7ef"
        },
        {
          "name": "20260214091356_0028_external_product_identity_map_variant_refactor.js",
          "checksum": "a2349efdd489fa059493f3c7a4331cdd8e6240b1e70f5a78b411e4c4998d99c9"
        },
        {
          "name": "20260214094510_0029_add_unique_external_line_item_constraint.js",
          "checksum": "3db0412fd027db53e32061fae10c4a8843d6c2033594f3ee8b29d9cb086766bb"
        },
        {
          "name": "20260214101114_0030_restore_lifecycle_and_activation_infrastructure.js",
          "checksum": "820dec94f7733a80947714a5098805863f2eb52d45b90457b9379652ee18dd60"
        },
        {
          "name": "20260214101611_0031_fix_activation_audit_events_schema.js",
          "checksum": "f89d8aa117a5cd2e4dd27db57c289dc0c8802c81e0bb7c67e4967bac1495540d"
        },
        {
          "name": "20260214102848_0032_create_ft0_state.js",
          "checksum": "c1d1d8b57e0fb71fbae4d38da6e8b404a2bff973cd02a6f105c8548c23f4cf5a"
        },
        {
          "name": "20260214120547_0033_variant_atomic_phase1.js",
          "checksum": "7eb4edf4bafeb00ed4a304c3779796c6080ed516d59b1e52689d9f24f46b676d"
        },
        {
          "name": "20260214130606_0034_create_ft2_state.js",
          "checksum": "fda5bf710a4d40daffa7afe46b0f97e6346393de355ff1ace3cdc76aceffbfdb"
        },
        {
          "name": "20260214133012_0035_enforce_unique_order_fulfillment.js",
          "checksum": "7ac53fba8fade9924f2b82cedeb3c825af957519d00b381b1b1a5cb51562fd8f"
        },
        {
          "name": "20260214134845_0036_add_obligation_evaluated_at_to_order_fulfillment.js",
          "checksum": "606cc0059a710c765ef8bb67bb693fe7dcac7188ecb5c33c83bad2f9151bbf97"
        },
        {
          "name": "20260214150348_0037_create_inventory_ledger_and_projection.js",
          "checksum": "885875c4b3951e951a67c1a513b1638bf77e3e11c9e5c3b6153c1126b3f8cd17"
        },
        {
          "name": "20260214204725_0038_add_variant_to_revenue_units.js",
          "checksum": "4fa1509a865a9a17dceedebec81be7b26ce20e92102bdbaa3313488b712a10e2"
        },
        {
          "name": "20260214205530_0039_enforce_variant_not_null_on_revenue_units.js",
          "checksum": "f074854d1950a8a39a616a2852a86f291cb9bfc04a6f0dc0c44093f7a0ee5d57"
        },
        {
          "name": "20260214205922_0040_enforce_order_variant_uniqueness_on_revenue_units.js",
          "checksum": "f9ad81efea58eab5d07b4a1d658add192a4cb2a7a663375962329a7a901788a9"
        },
        {
          "name": "20260215065113_0041_enforce_fulfilled_quantity_check_on_order_revenue_units.js",
          "checksum": "71c23082a4c6d1aaf63fa2e2d46e9ecc85b4782226dd025e18b3902b69cce633"
        },
        {
          "name": "20260215065526_0042_enforce_fulfilled_quantity_nonnegative_on_revenue_units.js",
          "checksum": "8c7e8087b207ed9b17bde9064877090717a6b0b6447588e74ba33e169c703d17"
        },
        {
          "name": "20260215070107_0043_enforce_fulfilled_quantity_bounds.js",
          "checksum": "b3b80137222c77f320aa9afaeff4d9e65001e209eb0bd774af3509e8a82cd5c3"
        },
        {
          "name": "20260215080733_0044_unify_fulfilled_quantity_constraints.js",
          "checksum": "2f17a1cf1b4b9b489aea4a7a56bdd799cae318950bae1cb54898828c1115b590"
        },
        {
          "name": "20260217190645_0045_create_system_readiness_state.js",
          "checksum": "614e1fe1a5ac92bf4cd0b6f4f5e6bcfe31360bf97957563aaa5c9b40e55a2974"
        },
        {
          "name": "20260217191419_0046_create_expansion_eligibility_state.js",
          "checksum": "6ed19e32bf3d38790b0ba551878f39512baa6fda7832f341c6f44ba7147d3ab2"
        },
        {
          "name": "20260217191719_0047_create_lifecycle_events.js",
          "checksum": "e5bea17ef6eb2e0063042e4087fc5299021edd577e92b396abf4980724154ed9"
        },
        {
          "name": "20260218120212_0048_create_warehouse_locations.js",
          "checksum": "0407ed63faa9616c736cbab01128d7cc2bc1f406a531f83fc6ff4a05bcd4c655"
        },
        {
          "name": "20260218121835_0049_fix_warehouse_locations_pk.js",
          "checksum": "dfd3e34005663272d4a8671428b9d1eade66080bfa2bf8ab3efb870d294c8d74"
        },
        {
          "name": "20260218123055_0050_add_shop_id_to_inventory_movements.js",
          "checksum": "b506e9aa795b5b387f75f56acaf70d693066e47f4d40a1fe5704d052ca89c081"
        },
        {
          "name": "20260225112625_0052_order_revenue_units_net_view.js",
          "checksum": "4dda171cc8ae43cd41fc4a0677333cc6ab2a919adae8d51edda9436a5ac262a0"
        },
        {
          "name": "20260225115235_0053_order_risk_snapshot.js",
          "checksum": "5493006ccfb60ce68b323d826fdbc174d4641873a4a71b0c955b61d9356c0cfd"
        },
        {
          "name": "20260225130645_0054_order_risk_snapshot_indexes.js",
          "checksum": "5f0e8e644c62de88da9c57f8b766a7d4e37d381b7549e353298f10a2239f36be"
        },
        {
          "name": "20260225131055_0055_order_margin_snapshot.js",
          "checksum": "5df1bfcc03cdf7935ea2790cdc03ba889f3538106294adff2aad7e828b1e2714"
        },
        {
          "name": "20260225131705_0056_revenue_projection_daily.js",
          "checksum": "e7ef715588a4b2a95a3165bacdb316979da51d1a8e69ec7d473983349601ff65"
        },
        {
          "name": "20260225132315_0057_order_constraint_events.js",
          "checksum": "6ae351fe7c7d12a1fdbb29034c4c72536703fcbd69697615a9d7351cc2bfacae"
        },
        {
          "name": "20260225164125_0058_order_age_snapshot.js",
          "checksum": "e0438dfaee0b35aa7e0b764f81d27eb173efdf21228f0c30a78f4ede91b61204"
        },
        {
          "name": "20260225193035_0059_daily_operational_brief_snapshot.js",
          "checksum": "d1121405925f3e6e9078c55af6dbbb778591996b9238c32eaa6f26570a69d955"
        },
        {
          "name": "20260226130005_0060_orders_operational_control_snapshot.js",
          "checksum": "c9e95c61ce8a7196fa9dc94a9ee90f449fa6ddd4beb8882be91d6b5207139e6d"
        },
        {
          "name": "20260227161645_0061_create_projection_cursors.js",
          "checksum": "19fb0241fd9c424ac887a52850156d7f9010b67bd663f6132a533fc673b46fbe"
        },
        {
          "name": "20260228142405_0062_domain_event_outbox.js",
          "checksum": "87ec734e3f327da334d2709307eb68a937829fd693b195ebb94e18a083d89f8f"
        },
        {
          "name": "20260311180605_0063_add_oldest_exception_order_age_hours.js",
          "checksum": "19dea33b44a3cd6510e14b7ecf35607b309b76ec77117e490c9e87a9f01d7dd7"
        },
        {
          "name": "20260315163301_0064_create_shop_snapshot_jobs.js",
          "checksum": "bbe7a7e28a7ede3a25c1de935006db5e165483a71d952a44c0f3a43c145f3e7b"
        },
        {
          "name": "20260317165401_0065_enforce_snapshot_immutability.js",
          "checksum": "900c925fec1b2a240082f99188f3c954d79f9474ae8fb1d75833297eca66a833"
        },
        {
          "name": "20260317181602_0066_migration_checksums.js",
          "checksum": "fef0c7ad3ae8d8db5da0c30bbe50190737871a65bd2ba5b3ccd18b5f6424edfd"
        },
        {
          "name": "20260318150701_0067_create_shop_operational_settings.js",
          "checksum": "32bca5a18e5217a35853d1e46f764c45c68d2ee409276bf46b6384bbd8259fe7"
        },
        {
          "name": "20260319170501_0068_domain_events_payload_id_event_time_idx.js",
          "checksum": "efd9e385683f2ec123a9e435445cd2e63cb34e25d98e3e03a16e88ed4642f9b2"
        },
        {
          "name": "20260319175602_0069_add_block_lifecycle_tracking.js",
          "checksum": "1c2514f52b5fca9b0d9a87f1da2fca24f8dc6ddb3086337ded0dd938f3272f16"
        },
        {
          "name": "20260320124601_0070_create_order_constraints.js",
          "checksum": "16e0e0758afdf271e6fc271428271b8aa4a803bcabd9ebf3b4b771093cd8270e"
        },
        {
          "name": "20260322193801_0071_fix_snapshot_date_to_timestamp.js",
          "checksum": "b5a5fa8e8d9bbf971f1a37f9eff6d2fcbac6882f7a696aaf9b5f407c69049dd4"
        },
        {
          "name": "20260323152601_0072_fix_oocs_primary_key.js",
          "checksum": "83dfc878c5fa90a8cf8be58f0f43121f328f29abc1318adb5fd69e7f85a13ae4"
        },
        {
          "name": "20260330202101_0073_create_decisions_table.js",
          "checksum": "7ea39221a49b1320e6d849df20785dcb5b13b69d4dd1c9402369c7717944cada"
        },
        {
          "name": "20260401133201_0074_create_fulfillment_executions.js",
          "checksum": "76676ab24c9fe744329775bde0e59e97a7aa4c8860b8d0dc0ce659dfe095c362"
        },
        {
          "name": "20260402151801_0075_create_decision_execution_queue.js",
          "checksum": "990f83677b476fb669ddc234e8d6a74ae3d7d03d998580e219c3c2db1dd98947"
        },
        {
          "name": "20260402190002_0076_enforce_projection_single_writer.js",
          "checksum": "54291dc5f47c04292da4ec035d293c2bc2c4798651c0ec7d1f7304c2979e8b87"
        },
        {
          "name": "20260403123001_0077_enforce_order_fulfillment_history_dedup.js",
          "checksum": "11f1f0720ed44d93f9ba1b4ed25eb91f7f7a969a7f86d3b61274b370d1979e00"
        },
        {
          "name": "20260403193002_0078_create_commands_table.js",
          "checksum": "60eda02db8dbb39c174017557d5b63bd9900c6cde98046eae755a847991c7c3c"
        },
        {
          "name": "20260407142601_0079_create_alerts_table.js",
          "checksum": "20b357ac448580cda5fc7f784658fef422603a80e754b64a558f0495b3de8460"
        },
        {
          "name": "20260407174702_0080_fix_reconciliation_correction_sign_check.js",
          "checksum": "c1b9fe604d54bb1b5ae11170357081753f31650edeb72f73575dda90e00f14d5"
        },
        {
          "name": "20260408163901_0081_create_pick_batches.js",
          "checksum": "3cab72110223fe52e61d736fc4ceaf9381f823002fb6d5bfc2a447b5f6ed8aaf"
        },
        {
          "name": "20260408164702_0082_create_pick_batch_orders.js",
          "checksum": "f055b879082cc9e4cb06401c79de457f0b864a4d4a36aea3929318fcd77f173c"
        },
        {
          "name": "20260408165403_0083_create_pick_exceptions.js",
          "checksum": "96e9faf681c88e9a7a8465ad4883676992aa03152599f52a9a6ea7d3b9312a2b"
        },
        {
          "name": "20260408165604_0084_create_stow_tasks.js",
          "checksum": "0c02a750287ded679162ce474edc455bd3633ac41deb80056bb1f759cee629a2"
        },
        {
          "name": "20260408165605_0085_create_pick_scan_log.js",
          "checksum": "976b348984e099b0879bcba1ee4e56082345f7d185ef0e2be9f70b87f5a2a9e1"
        },
        {
          "name": "20260408165606_0086_create_pack_scan_log.js",
          "checksum": "238cf10d2fe0b1341f2afc8b54c1882ea95526ea0e33336315058055871de934"
        },
        {
          "name": "20260408170207_0087_create_shop_wms_settings.js",
          "checksum": "04da854b68105e39a8e55f5a8e2c2841b26b3b356185cd2ce7384b228c2f2950"
        },
        {
          "name": "20260408191308_0088_create_warehouse_status_tables.js",
          "checksum": "952b3d1db30edb34921da000cf0db27d83b51cc8fad826cb5d5b1840e47a0b6a"
        },
        {
          "name": "20260412151201_0089_create_push_subscriptions.js",
          "checksum": "7031c6233a2f6c83379b1f20c0b807fde06042886ddeda4064d6eb60e3cb7772"
        },
        {
          "name": "20260413143001_0090_create_shop_subscriptions.js",
          "checksum": "465d1ed6656d9fc1ba818345d7bd7799635b9e7187f3f180de6d1c6b6b7513f6"
        },
        {
          "name": "20260415131701_0091_create_shop_usage_metrics.js",
          "checksum": "64d7766b98be4cff40768ee2a7d97ce222c1ceaa0fbbbb9cbb0df017d5ecb156"
        },
        {
          "name": "20260415150202_0092_create_morning_brief_snapshots.js",
          "checksum": "d49ef923a0f7be511a43596a587eb235840c8681308d8fcfbe64df6d474a20ad"
        },
        {
          "name": "20260416132101_0093_create_exchange_rates.js",
          "checksum": "51ff10206001d4f53e59179664896fc7ced97487db0b4eab4d272c08c963a8b2"
        },
        {
          "name": "20260416184402_0094_create_suppliers.js",
          "checksum": "b33a1b5fb9ad008d7f8080410237fe0d4cfacb61fcdeb66b0a139430576398ef"
        },
        {
          "name": "20260416184503_0095_create_purchase_orders.js",
          "checksum": "cfeaba91f26da67b03ddd51ef3f54d954b59a96bbf2d0e5d8fe1e38b2367d941"
        },
        {
          "name": "20260416184604_0096_create_purchase_order_line_items.js",
          "checksum": "6c113f8469a2201ca82cb6bf2294b2a2879220fd2599e11773878fc5f512c806"
        },
        {
          "name": "20260417165201_0097_create_receive_jobs.js",
          "checksum": "0497e90e7d46861e1bb3aaf2c5df170ed918410aa13e1fde0ac7e35e2afd8016"
        },
        {
          "name": "20260417165202_0098_create_receive_job_lines.js",
          "checksum": "e506c171c2865d96e5246fefe9fce97f106700a7d2f607c37ef60a93101b5296"
        },
        {
          "name": "20260417165303_0099_create_receive_exceptions.js",
          "checksum": "7d42ff1734d283ecea23977d6661773d55845cb3e61037ab074a0653621c2a99"
        },
        {
          "name": "20260417171405_0100_create_barcode_print_jobs.js",
          "checksum": "32b661b6601ff28b75e46b32d80d8407dd84b74a884a48dc67ed9a89509d1cba"
        },
        {
          "name": "20260421120901_0101_create_shop_role_permissions.js",
          "checksum": "025846bdab96ea1f9ca0dd87e802b6b9f1eeffb5205c227c43c4797c9154d22c"
        },
        {
          "name": "20260424134501_0102_order_fulfillment_priority_flags.js",
          "checksum": "51a9b8278f5eeba803873f5089ea2eb2211bbe118524683391754b7f467bb8fc"
        },
        {
          "name": "20260429190901_0103_create_problem_center_tasks.js",
          "checksum": "92e449772a811f1aa40c6bd28561f5e22a59c6d14d9d6b3446c6f7a55712bfc3"
        },
        {
          "name": "20260506145501_0104_create_waitlist_signups.js",
          "checksum": "c065beca84b2e2a3dcce9379b5e7db65cbb8b190e7f961125a17919d97ce942d"
        },
        {
          "name": "20260510122901_0105_create_app_role_and_grants.js",
          "checksum": "21413bacd6b499d9bebc3c2ac518c4e619d13252bb0ab47989126d4fa45d7948"
        },
        {
          "name": "20260513143901_0106_create_printers.js",
          "checksum": "255a4f4e73c8db1656cc517323868fa219fecbf261e263ec9007c8a048f5e4ab"
        },
        {
          "name": "20260518121701_0107_add_operator_tracking_to_inventory_movements.js",
          "checksum": "ff1ce4315b6467b4e22e7c8504b16e8460ce6b74774b2d413ea91297182405f6"
        },
        {
          "name": "20260518194402_0108_add_floor_coordinates_to_warehouse_locations.js",
          "checksum": "6e14ad2cd59fb44a2bb8cd6024eccdd0312139d39234581b57b342a02c01e3f3"
        },
        {
          "name": "20260526134001_0110_receive_job_lines_nullable_variant.js",
          "checksum": "4d496d2d2289d76dd3a6e4c569425b92c748cd61a2ad81787cc376a1230d2afd"
        },
        {
          "name": "20260530170501_0111_create_pack_decision_requests.js",
          "checksum": "22bcff0b7413ed0809774cb0652c2407b45eb56aa61670ed6b8a18715b6d1ee0"
        },
        {
          "name": "20260602161701_0112_invoice_infrastructure.js",
          "checksum": "6008282a10083c52e76ec70dbd9e3034f4e0619100cbca63ab580bd3b45dbd6e"
        },
        {
          "name": "20260603141001_0113_carrier_integration.js",
          "checksum": "39fb086669cb6a084d8a911afb6ecf6fe7e42b5ef5a1e0b9fa9d1da303053059"
        },
        {
          "name": "20260603160001_0114_shipping_cost_ingestion.js",
          "checksum": "71ee709c770dff862c43fab286355e8af3f55a8f3088f22d7a1b0520d83bd4e7"
        },
        {
          "name": "20260603204702_0115_create_inventory_units.js",
          "checksum": "3813fa2a32964bf5bba8f95b39598ae9c9e2fb0015b5d03e080eced74c8eb102"
        },
        {
          "name": "20260606113701_0116_add_location_transfer_movement_type.js",
          "checksum": "438ed150d7d8c34bfc714824564447cca87ecc9e75101d2e66fa455e41d8e77d"
        },
        {
          "name": "20260625110801_0117_create_pilot_applications.js",
          "checksum": "b8c88b4aac1fea92a30e89f82e1954d9fb728d14b9deb9ac8d679918889b1508"
        },
        {
          "name": "20260702213201_0118_carrier_tracking_webhooks.js",
          "checksum": "a2853a87765e02bfb5eb162b734af96f39210eb79efa11cfc331e38c1a978b3a"
        },
        {
          "name": "20260702213502_0118a_return_jobs_carrier_event_fk.js",
          "checksum": "18b61b4e9f1f6f1c1ba2b050bac7956059d85facbc83e7e3ff3e4c752c19fe75"
        },
        {
          "name": "20260702215402_0119_carrier_webhook_tokens.js",
          "checksum": "86ff649e283810f6b45fb032d4500d71be8ebaa685b94b2abdcfe97aca6455c9"
        },
        {
          "name": "20260703140602_0121_create_shop_sender_addresses.js",
          "checksum": "90f049b7297eda89c15b1d6f52d952f9cd63caaab9bf7dad34ff5733c7e3ad7d"
        },
        {
          "name": "20260704155601_0122_return_jobs_carrier_linkage.js",
          "checksum": "5729d191910b4638f977172afce37009daf81888c9ae083dc4ff6608a3db9025"
        },
        {
          "name": "20260704161002_0123_carrier_status_fault_category.js",
          "checksum": "3d15c3e4219c0135644317ddca6340a8d61dd97f378ad42fe66dc4f4070a3a4a"
        },
        {
          "name": "20260710140801_0122_create_supplier_product_preferences.js",
          "checksum": "3d1ac7ef4298f0a21d2b4e19d5cc69effe1b45d9a5e38281c53c83bb73f5a8e8"
        },
        {
          "name": "20260710174402_0123_create_reorder_requests.js",
          "checksum": "2ad9ac8a4e131e7b52d66928ddab9cf81fbc827ea03d74111901a5a48206ea44"
        },
        {
          "name": "20260720140001_0124_add_shop_gid_to_installations.js",
          "checksum": "86ddb7cead87bb76f3b05734ed72d44ddb63bb001340fc0509b2807f45c03c14"
        },
        {
          "name": "20260723140000_0126_dedupe_and_create_open_module_unique_index.js",
          "checksum": "6ee82681bd2cdc30c1287c0caf94aed3cb92e0b5e28de090430332d83c21091b"
        },
        {
          "name": "20260725201001_0127_add_location_label_printer_role.js",
          "checksum": "bc733b003b97dca4de47cfe28a0d8defae98a085376703be0ebdbf217292acb7"
        },
        {
          "name": "20260728120000_0128_backfill_warehouses_table.js",
          "checksum": "3022baf017cbd05fae8ecbcca2654495e209e62a1646ee643f29c0a30bd899b3"
        },
        {
          "name": "20260728140000_0129_backfill_missing_batch1_tables.js",
          "checksum": "efa1c99c9721ac0a716b509b84dfda845f15147e541720053e9d911b21014783"
        },
        {
          "name": "20260728150000_0130_add_shop_id_rls_order_reconciliation_intents.js",
          "checksum": "a16e305bd130dee46dc7d5a8c89c54ff529215e68eedcff129f3c33f87085a5e"
        },
        {
          "name": "20260728160000_0131_fix_rls_policy_drift_commands_deq_returnjobs.js",
          "checksum": "ac7586d56ddcbf67a011310acf0fe707c0dacf13ec14c427ba4505dc3b628740"
        },
        {
          "name": "20260728170000_0132_backfill_missing_columns_suppliers_shopopsettings.js",
          "checksum": "ba3213818699d95c251f47e2897d1ee1105c32f323262978e344998b6f9240db"
        },
        {
          "name": "20260728180000_0133_backfill_enum_values_fulfillment_stow.js",
          "checksum": "faa83c0088cb8386cc7befbda1b3ce2e2dce18c29c7dc00ab864818ce66a0b71"
        },
        {
          "name": "20260728190000_0134_backfill_inventory_movements_shop_ref_unique.js",
          "checksum": "296df3d58914461e4cb1cb22a28537af2838e95dd410ca4cfe5850b24b07018d"
        },
        {
          "name": "20260729000000_0135_fix_shop_module_entitlements_write_policy.js",
          "checksum": "41897e8c357d07aeb69429103f2072763cf1f6ec63f91936fc44d24d27e4647f"
        },
        {
          "name": "20260804120000_0136_add_product_barcode_identity.js",
          "checksum": "2839846ebb3e0e86c7d1c886f2aff6aa52e64fd650bc58fd4549a6897eddfab3"
        },
        {
          "name": "20260805120000_0137_enforce_runtime_rls_boundary.js",
          "checksum": "83c0d0b62ca1aa6fccad7f5e79a35f429fdb7c00e37e6c82e18a06844b426132"
        },
        {
          "name": "20260805200000_0138_close_tenant_zero_rls_paths.js",
          "checksum": "7f0221e41fa4abc8560007002d25c9e80aa31d2c9966cbceb47f72118707aaed"
        },
        {
          "name": "20260805210000_0139_enforce_activation_audit_tenant_scope.js",
          "checksum": "badc24d3c35299b1362d01b731060b3405ecc022ed4c65cdd9070e67d4c1e68c"
        },
        {
          "name": "20260806170000_0140_scope_shopify_billing_sweep_to_active_installs.js",
          "checksum": "0dc7ad9ecf504846507f7df0c89e30a9687843afca9f4208525015b5b8bc46fd"
        },
        {
          "name": "20260807184500_0141_repair_lifecycle_founder_identity.js",
          "checksum": "91ab417153988370ffbcda7823346d06e5e3567407501f3462b753e5036d9218"
        },
        {
          "name": "20260809160500_0142_create_pick_reservation_allocations.js",
          "checksum": "2a0245856d3c1f5a2fc9dd9229f6032d12fe2b73e7a4cee57d68948372f877c1"
        },
        {
          "name": "20260809163500_0143_add_pick_allocation_identity.js",
          "checksum": "a137a0afa87daf59b70d9418b2442b3a8c6edfdcb9147838613bd77a913007d4"
        },
        {
          "name": "20260810200700_0144_derive_sellable_quantity.js",
          "checksum": "8e9192b6b01b6027f0165d59909f8040cfb647b7db4bfc899b3c2ecb4635ef46"
        },
        {
          "name": "20260810231500_0145_constrain_decision_execution_status.js",
          "checksum": "7daf6c99253e721b7e051ef54a0cb1144b4a9969a0a1a4ed7b9ce8d8f309ae7c"
        },
        {
          "name": "20260812130000_0146_add_stow_task_quantity_placed.js",
          "checksum": "9758c504d1fb18a93cc6afdc75d7a6af4dd2beca9fe7e54ba1b876a388bef95f"
        },
        {
          "name": "20260814130000_0147_add_pick_removal_movement_type.js",
          "checksum": "fad42b55f64bd885684ff287bdab72d528b0b83337bc1b3aac037aac96a586da"
        },
        {
          "name": "20260814144000_0148_add_fulfillment_removal_movement_type.js",
          "checksum": "59c0585ba2c5d04b3e11c618a2643808c859a5738c05e98b77c9bc770024a992"
        },
        {
          "name": "20260815131000_0149_add_dock_face_to_warehouse_locations.js",
          "checksum": "89e4c98013a8bac93bb2ea1e76ddfa2bc47bc3a03e9bc4588c16b425330803df"
        },
        {
          "name": "20260815154500_0150_harden_dock_face_zone_check.js",
          "checksum": "9c9ed4212e18538052be9cf58aee58fd42179602ab76ba700d31a1e4552aab66"
        },
        {
          "name": "20260817200000_0151_unique_pending_reorder_request.js",
          "checksum": "acbf345c1998868fe715eae7bbb40369d1f9b9862cd9041f2f44aec4c7bc34f9"
        },
        {
          "name": "20260817230000_0152_add_shop_timezone_source.js",
          "checksum": "8ce3cbf22b1650de4d8b571eff865780632bccce232d3f6e176d0ccef28bacc1"
        },
        {
          "name": "20260820170000_0153_create_inventory_recount_tasks.js",
          "checksum": "ee49c4c54de55974a33e8cec10526d1f68fa73c0f96b33b71b03d74d99051d65"
        },
        {
          "name": "20260821120000_0154_create_domain_event_projection_failures.js",
          "checksum": "57cfac6ca62aae67c59b8b53a4f40b964c4fdeb095455d3e255d930ed16eade7"
        },
        {
          "name": "20260821160000_0155_add_shopify_location_to_warehouses.js",
          "checksum": "9cf27ac5bd1b697d4d1a3e77450dc39c3ce4303610e4577fb6c9b1557058205f"
        },
        {
          "name": "20260821180000_0156_add_allow_overage_to_shop_subscriptions.js",
          "checksum": "a669b0675d8f421380dbb37c125f3ad63147535990ef5b29a1e8b3e2f361c056"
        },
        {
          "name": "20260821193000_0157_make_billing_outbox_durable.js",
          "checksum": "fd8afe23236ad88a2f40ba9466d99fc5d8b3a619507288a4a3501f82ed6a773e"
        },
        {
          "name": "20260821210000_0158_add_skip_reason_to_recount_lines.js",
          "checksum": "2fdcd1b66d708816190bc85ff41f19df37d4222c12ae973dc04feb7265d53e9d"
        },
        {
          "name": "20260822120000_0159_add_count_window_to_recount_lines.js",
          "checksum": "0ef06074a6b87f581162103e0e97f79b046531f36525c46985257a4db28680ea"
        },
        {
          "name": "20260823132500_0160_create_inventory_recount_findings.js",
          "checksum": "cda6fd65094c03f54404162650f81691fa560fb9821b7d8b2b580b2d5c6c7394"
        },
        {
          "name": "20260823160000_0161_add_recount_finding_idempotency.js",
          "checksum": "f808d049a644036ca3161050dd9a844fa05e86886c5c5d2493a68a8ace22e6d1"
        },
        {
          "name": "20260826130000_0162_add_locations_recount_scope.js",
          "checksum": "39e7e3550067edf8a246046ed41dc89e49caf9e739ad9895dba4a6310b291e37"
        },
        {
          "name": "20260826180000_0163_add_claim_generation_to_recount_tasks.js",
          "checksum": "20d600995050d3b5ea78e7a9b595a779c481254127f8994b6ac529b079f1ab35"
        },
        {
          "name": "20260827120000_0164_create_order_intake_exceptions.js",
          "checksum": "a4902616a42d7a21b583c4dbd3d43823455a6ad3cd89267ee6af6215371440f1"
        },
        {
          "name": "20260828120000_0165_repair_refund_execution_line_item_decision_columns.js",
          "checksum": "dada6f59e37c989c2ca3cda6d7123d1037c64dfd91046df626f23c896347c48d"
        },
        {
          "name": "20260906120000_0166_repair_refund_execution_line_item_scan_intake_columns.js",
          "checksum": "b9a9dfb59d017476824c3abb320dad9efdfce089f864c2557c40cfe4b371f8e6"
        },
        {
          "name": "20260908120000_0167_create_shop_subscription_transitions.js",
          "checksum": "780db650d368b4974bda980225af28e26c0a5b8333b0f7de3248254b9627366c"
        },
        {
          "name": "20260908140000_0168_create_decision_interventions.js",
          "checksum": "df6eb1266fea3b03ab259ee082d2c01ad05c26c40ac46b93ccdf66eee38a98cf"
        },
        {
          "name": "20260909120000_0169_pick_exception_event_identity.js",
          "checksum": "87b83b06d21fa6f0a2655e351a2fa082c67d1a5fbd7802ea3264bc78ffce16f5"
        },
        {
          "name": "20260911120000_0170_backfill_missing_product_barcode_identity.js",
          "checksum": "a4a9ed53d43b97ca3e7f9f72ec221e3358bfb8c5c749091de1face2d4b18fc26"
        },
        {
          "name": "20260911130000_0171_create_stock_protection_policy.js",
          "checksum": "bead8925cbcf4c925fc36c021431038d9afb2b5e404d5007a98a1a51d76882b6"
        },
        {
          "name": "20260913120000_0172_add_treatment_to_alerts.js",
          "checksum": "d360c5debf9d846629fc950d9394827f180d504874475cf15963c4a9de8103fb"
        },
        {
          "name": "20260913133000_0173_receive_reconciliation_accounting.js",
          "checksum": "fa25e43fa98f5f64c1bb751e022fb97b53dd5dcacf7043ecf07e9d65e37a9486"
        },
        {
          "name": "20260913150000_0174_receive_line_provisional_sellable.js",
          "checksum": "6fb856bc7f7d5f1a2998f77befa3bf09c440634768214571fa4179d8d53365d5"
        },
        {
          "name": "20260913160000_0175_stock_protection_reconciliation_tenants.js",
          "checksum": "0a6ca5efe4344a54f086797197273808083cc0ba6fd484d8cd838ef71ea9d545"
        },
        {
          "name": "20260915120000_0176_carrier_tracking_event_type_unknown.js",
          "checksum": "28f7533acaf7e664ba6e38ed3b5c9a78882cd78923d4061486bd7f2f0d2cf48f"
        },
        {
          "name": "20260915160000_0178_close_historical_non_effective_entitlements.js",
          "checksum": "f190796df39d2289bfca8647fe7a8ed7e819b744f539bdf4b1c234df3f3859f8"
        },
        {
          "name": "20260915170000_0179_purchase_order_display_number.js",
          "checksum": "56f52157a313f92df10a24a8f9913113ffbe03b3241279104ea207e7414ced60"
        },
        {
          "name": "20260916130000_0180_carrier_tracking_reconciliation_metadata.js",
          "checksum": "04a1147ba8b4cb0d997a586a4938465edbf1b864afb1cfce3b35516f08c30a93"
        },
        {
          "name": "20260916133000_0181_inventory_reconciliation_conflicts.js",
          "checksum": "a0a15c1c143fc8bc5f71d828af1b3d00600d8ca8dc583c0e46aba805a80f578b"
        },
        {
          "name": "20260916140000_0182_carrier_tracking_reconciliation_tenants.js",
          "checksum": "58dbeb69b4307be5d524e3af518372ab89cbc501862fced2adb7535ed20683d5"
        },
        {
          "name": "20260916153000_0183_reconciliation_conflict_recount_link.js",
          "checksum": "4b449ee90bb027f683e104f1057ab5117510a6156f86bd1b4ecdc12fcc972a71"
        },
        {
          "name": "20260917100000_0184_stow_receive_lineage.js",
          "checksum": "56e5772c3ee6ac43a0e599864e8cedf5b96597009bc90edbb9cc8190c5527fd0"
        },
        {
          "name": "20260917110000_0185_stow_operator_assignment.js",
          "checksum": "f0f5982b723c3aedaba26069c3396d1c8dc2ccfc4dfb9aadea2b59389df626ec"
        },
        {
          "name": "20260918100000_0186_repair_carrier_settings_schema_drift.js",
          "checksum": "421286e2d44d36bb37ceeab700868be61155857aa6f2d7320b3a04765c2779f5"
        },
        {
          "name": "20260922120000_0187_create_notification_history_tables.js",
          "checksum": "f36b5c0a7e2df852a15df5c78eb7dab522e6e50a5fff0ce97d18e16a4437c43e"
        },
        {
          "name": "20260923140000_0193_add_shop_wms_settings_bootstrap_model.js",
          "checksum": "cf32da6fd84edcab1cb53c8720ce82f5cf1cb0375f63e28b3dfbd5412c3e9773"
        },
        {
          "name": "20260923150000_0194_create_shopify_opening_inventory_expectations.js",
          "checksum": "7d44626795a841ac8db90cf5f67a2121f7e57d9ef7afc956d0a37bfe1ce58d18"
        },
        {
          "name": "20260923160000_0195_inventory_unit_recount_lineage.js",
          "checksum": "07d470585c090742612969b3059e137a0f5ebf6d702068371af3ec08ddd435dd"
        },
        {
          "name": "20260923170000_0196_add_recount_purpose_and_scope_location.js",
          "checksum": "0a697a2d9866380c76359827cc4f50a9c6e9e8cb4e00c7668a0b2e2039f65f7e"
        },
        {
          "name": "20260923180000_0197_add_opening_inventory_reconcile_movement.js",
          "checksum": "c40da88270249d5431d6d5b8fab9cacab418f913d066b6e24079f597691558f2"
        },
        {
          "name": "20260923190000_0198_add_opening_inventory_reconciliation_started_at.js",
          "checksum": "9118de6474742264abce2ff371e9997907f3a3303921ac515688c5fd52e02cc5"
        },
        {
          "name": "20260923200000_0199_create_opening_inventory_cutover_persistence.js",
          "checksum": "f954e3860833f892a2db2103ba970179966ffe55b0d311321e6300756e5a125e"
        },
        {
          "name": "20261001120000_0200_create_opening_inventory_shopify_snapshots.js",
          "checksum": "04a10852f6885193486c861047c5a2cedbd08e05a6bbc09654caea33d3ea9251"
        },
        {
          "name": "20261002123000_0201_create_opening_inventory_cutover_generations.js",
          "checksum": "e7a614f8a36cd228f398e4f49bd9442d463f44c7fb03d3043f6b6500bb92c97a"
        },
        {
          "name": "20261002193000_0202_add_opening_inventory_cutover_shop_gid.js",
          "checksum": "0d2a85a69ee61e50fc2a05b016f7ddafcf1a0ef8b6520d097a0da9004cc50146"
        },
        {
          "name": "20261002230500_0203_create_opening_inventory_cutover_execution_state.js",
          "checksum": "cea8c8c9e2d5097fab63fcb7ec11ee9db617007a28f75e77094cf5a340b2b1aa"
        },
        {
          "name": "20261004120000_0204_create_pick_scan_unit_lineage.js",
          "checksum": "bfa1e7bd68599cfeb2f198c6015a0345e4422aedd6f7cf4a85276979b50e3fe5"
        },
        {
          "name": "20261006190000_0204_create_shopify_admin_credentials.js",
          "checksum": "8f49b60b5c5599a6ccb3f759116fc067ab88fc8b70b756ae97284a6deafa71b2"
        },
        {
          "name": "20261007120000_0204_seed_gh1222_warehouse_management_permissions.js",
          "checksum": "ad04e5af94d884ae3631a9054cfa588675ea64e6cda1c4c1d3ef1421582beb32"
        },
        {
          "name": "20261007120000_0205_harden_shopify_admin_credential_state.js",
          "checksum": "5919fa14093e844c72e531465517878fe190154ff5ba9ac81266deb35583bbdd"
        },
        {
          "name": "20261007134500_0205_seed_gh1223_order_authorization.js",
          "checksum": "691ee7f4e884239109615d708abaafa6a8027f2328dd76b713648e3914643317"
        },
        {
          "name": "20261009190000_0207_drop_legacy_shopify_admin_credential_shadows.js",
          "checksum": "8cd4b0d11417f4a00675621371d23185ddd227fc641076a1efc018ef9a456c7b"
        },
        {
          "name": "20261011120000_0208_receive_delivery_accounting.js",
          "checksum": "a3a3fba6d992a4f072779587a9b45dfe399b5a4065d454ad1e8162fb4426bae6"
        },
        {
          "name": "20261012150000_0209_receive_line_count_confirmation.js",
          "checksum": "f27e438b4f5e17c5397970a11836081ba4318c8d764794363212527b943ba2ce"
        },
        {
          "name": "20261013150000_0210_receive_grouped_reconciliation.js",
          "checksum": "75e06a24e87beebc326d09c4717000d334b765733f334cc785eaed850c87901e"
        },
        {
          "name": "20261013160000_0211_receive_count_confirmation_events_privileges.js",
          "checksum": "77213b06ac93651cdbeb8424eb85bd9ac4afa481125af4f25c3e9fa4ee024cb0"
        },
        {
          "name": "20261016120000_0212_authorize_shopify_reconnect_sync_reset.js",
          "checksum": "9635376881613962242dc695569614d460ea57a4da4fe27ed97f0582d56e1e50"
        },
        {
          "name": "20261016150000_0215_harden_reconnect_and_priority_function_authority.js",
          "checksum": "997bdfdce9f9d7a21cd6a04042572ea1b2177af0d4da8efe3680b7af724d528e"
        },
        {
          "name": "20261018120000_0216_durable_shopify_sync_dispatch.js",
          "checksum": "b65c6e4d4a75dd42071fe8355a812cab306c3aa68b89cc28d4cadcef2e05aff3"
        },
        {
          "name": "20261019120000_0217_shopify_manual_recovery.js",
          "checksum": "4e5f8856104561737cdfe6cf707c2bf0defaa4fe02969ae0123f5bd7e8845dbe"
        },
        {
          "name": "20261020120000_0218_create_shopify_product_source_watermarks.js",
          "checksum": "e7c3eb4ec191187b9758d0b967a5bba32e0b6dff363af9cc2e047759709a1b3a"
        },
        {
          "name": "20261021120000_0219_create_shopify_app_disconnect_attempts.js",
          "checksum": "f1f9637b1428835953ab042d15ff11983c62b1be621f962809d6c636265565d3"
        },
        {
          "name": "20261021130000_0220_add_state_bound_shopify_reconnect_proof.js",
          "checksum": "89b7bbaa9ec80470a01747f3977568087f9ad52535a6c2470e432453de5c93a1"
        },
        {
          "name": "20261021140000_0221_create_purchase_order_idempotency_keys.js",
          "checksum": "73bdadbe200967361a1f65bb5333767be3fc7d500f7e5250d2d9f2ddc503f8e5"
        },
        {
          "name": "20261025120000_0222_create_shop_authorization_foundation.js",
          "checksum": "68de06cb4f0dd06881edd1710abbeb81af06e0d8570cd99ff087ed8242783653"
        },
        {
          "name": "20261027120000_0223_receive_line_recount_supersession.js",
          "checksum": "7eb9f9f2865630a70436c43994d2582c12bb534ecb114bccc155c7b82dee30aa"
        },
        {
          "name": "20261028120000_0224_receive_recoverable_exception_foundation.js",
          "checksum": "7055ee92117bf5a0b33c1d07851a6f2d5d96dc655ea03dfb219653e32d06f4c1"
        },
        {
          "name": "20261028150000_0225_receive_finalization_held_recoverable.js",
          "checksum": "993fce0fe5572dc683a01cdf671ed6ce20328884f275633b924535f57abd1d00"
        },
        {
          "name": "20261029120000_0226_receive_held_custody_events.js",
          "checksum": "ab9a11a24bb90ad122e422cf930874a07ad57763493c02c98fbb7fd3f7f7dfad"
        },
        {
          "name": "20261029150000_0227_receive_held_recovery_foundation.js",
          "checksum": "a46170b3df3c62498cb6319f919fa289e73b5b02d4a5a4dfbb02274c92b0d2a3"
        },
        {
          "name": "20261101120000_0228_shopify_recovery_inventory_sync.js",
          "checksum": "a7d7708aea253a0bc790cde51fa082130f5c38807eeec1984636a262ce95674b"
        },
        {
          "name": "20261108120000_0229_harden_location_hierarchy.js",
          "checksum": "3291912cf30b7fe9dc5fbd99544f9092520f765256d40216fe47a700f97c560e"
        },
        {
          "name": "20261109120000_0230_add_enforce_location_capacity.js",
          "checksum": "8df42e7c79a0617217a13a8b222ab2a13e7510f6a3b005a7513c10c5a7b0abda"
        },
        {
          "name": "20261109150000_0231_problem_bin_quarantine_custody.js",
          "checksum": "656dc1ccba3e4d8c5ed803f110b48234085a3b2470b5928cff560653ddd9a8e5"
        },
        {
          "name": "20261110150000_0232_problem_bin_resolution.js",
          "checksum": "da8b61d28d352a31fa283e96b94bbde39f4a4116fcaaee9818089c900cba2cca"
        },
        {
          "name": "20261112120000_0233_pick_assignment_recovery.js",
          "checksum": "4639572961bd16ba1a63363b8b4eb6b54f209acbd37e713065428101dac88b79"
        },
        {
          "name": "20261119120000_0234_pick_quantity_custody.js",
          "checksum": "9915eaedaba2d8519c576887ed0551d71fa34129871382e285576bf618b92fe7"
        },
        {
          "name": "20261125190000_0235_free_stow_operations.js",
          "checksum": "e5d067c331c3030fbd3f5d296826c761793e2079a0be78822a47ec5f7954d3fc"
        },
        {
          "name": "20261126190000_0236_problem_bin_registration.js",
          "checksum": "dca681c7ee28aa9e434e0c5330ad93be44a0c3bca9ea4e751631d3a0311f9e8e"
        },
        {
          "name": "20261126200000_0237_problem_bin_aggregate_custody.js",
          "checksum": "7255c6b0d7e4e20a53b057c3a165c270f05915259f9237b378af1fd0ffe164c3"
        },
        {
          "name": "20261127120000_0238_problem_bin_registration_cohort.js",
          "checksum": "62262ea4b34240e0ad21e6ce90c4768bb3930286aabdf3c2bc3e2976e05e0705"
        },
        {
          "name": "20261128120000_0239_shopify_recount_correction_sync.js",
          "checksum": "deabfa2d2c5b5c6f02f239a56f51439b31e2fdb8768ceebace4edd76b97509ef"
        },
        {
          "name": "20261129120000_0240_problem_bin_registration_sql_guards.js",
          "checksum": "851c33b62cdcdf0c996a0513ed71b922e31207becd925fc4fb98cbd08a69dd9c"
        },
        {
          "name": "20261206130000_0247_problem_bin_terminal_noncommitment.js",
          "checksum": "7a67cbcea54d30cf0e0457ab9fcf6e3ab567f5b7739bfe1bcdadd20b7f721fa3"
        },
        {
          "name": "20261207130000_0248_recount_operation_recovery.js",
          "checksum": "99b31df449f7510524fe3618513f50f75706c631e1563ce93a8a98f9755e1097"
        },
        {
          "name": "20261207140000_0249_problem_bin_physical_presence.js",
          "checksum": "1d834dad35e0d8a15f2bf67e9c7925edd72771f2ca95dcdf9726f05b910c15c7"
        }
      ],
      "append": [
        {
          "name": "20261123120000_0235_pack_order_sessions.js",
          "checksum": "5f0ff5afec188b02b9444fb713d7d2dc6efae7987a264ffcd83f94e8e93e9e55"
        },
        {
          "name": "20261126120000_0236_carrier_label_purchase_attempts.js",
          "checksum": "9759e6933dd5be3a009ce9bc24d828a32eaf0a4d50f652b063c297f887468b60"
        },
        {
          "name": "20261127120000_0237_carrier_label_legacy_quarantine.js",
          "checksum": "0b40b7832f5e96f56a70bad41e07ef9584ad76da4dd175054d12dfe85fa2f321"
        },
        {
          "name": "20261128120000_0238_order_line_shopify_fulfillments.js",
          "checksum": "2016f00d9b9bb33d04c3e03309bdb6620ddc7d36aa2b2b9433b5686b4606768f"
        },
        {
          "name": "20261129120000_0239_fulfillment_increment_and_authorized_regression.js",
          "checksum": "f70cf940c40e53038662a4ea991853c9b05c1245c87c0508743f5f867faf30f7"
        },
        {
          "name": "20261130120000_0240_shopify_fulfillment_writebacks.js",
          "checksum": "ec138f6d57a273dfbbe26d38c5ca710c074b64f93bbf5764679a1fc8f8eae23a"
        },
        {
          "name": "20261201120000_0241_shopify_writeback_recovery.js",
          "checksum": "8e94ff591b90ba62c6267e138361e4865580d35f6bc30a9d09d1da200d0fdf8b"
        },
        {
          "name": "20261202120000_0242_shopify_writeback_locator_paging.js",
          "checksum": "4a8800c768c59eb06e023647f5127aeeaf0e50906590d1ae304e65ec384f8a85"
        },
        {
          "name": "20261203120000_0243_pack_outbound_custody.js",
          "checksum": "61672ad556084eae29a5227701611c5d468355850b97534bb76f75c806e31543"
        },
        {
          "name": "20261203130000_0244_pack_exception_cycle_foundation.js",
          "checksum": "ae4c87fc9b668c9d27d54f3afb6856f5918ffbba9afc1db3d544f0a3032b5d68"
        },
        {
          "name": "20261204130000_0245_pick_residual_settlement_events.js",
          "checksum": "fc1a4bf8ff6b92e99c4b67a5a18be1281f9a6d5d40bac2c05dd89c4e656696f5"
        },
        {
          "name": "20261205130000_0246_pack_atomic_resolution.js",
          "checksum": "c69a52e5d5bfd555f2189599f6da996fde8fb6983ffd22a2ee925f47b6bd39c2"
        }
      ],
      "dependencies": [
        {
          "before": "20261119120000_0234_pick_quantity_custody.js",
          "after": "20261123120000_0235_pack_order_sessions.js"
        },
        {
          "before": "20261123120000_0235_pack_order_sessions.js",
          "after": "20261126120000_0236_carrier_label_purchase_attempts.js"
        },
        {
          "before": "20261126120000_0236_carrier_label_purchase_attempts.js",
          "after": "20261127120000_0237_carrier_label_legacy_quarantine.js"
        },
        {
          "before": "20261127120000_0237_carrier_label_legacy_quarantine.js",
          "after": "20261128120000_0238_order_line_shopify_fulfillments.js"
        },
        {
          "before": "20261128120000_0238_order_line_shopify_fulfillments.js",
          "after": "20261129120000_0239_fulfillment_increment_and_authorized_regression.js"
        },
        {
          "before": "20261129120000_0239_fulfillment_increment_and_authorized_regression.js",
          "after": "20261130120000_0240_shopify_fulfillment_writebacks.js"
        },
        {
          "before": "20261130120000_0240_shopify_fulfillment_writebacks.js",
          "after": "20261201120000_0241_shopify_writeback_recovery.js"
        },
        {
          "before": "20261201120000_0241_shopify_writeback_recovery.js",
          "after": "20261202120000_0242_shopify_writeback_locator_paging.js"
        },
        {
          "before": "20261202120000_0242_shopify_writeback_locator_paging.js",
          "after": "20261203120000_0243_pack_outbound_custody.js"
        },
        {
          "before": "20261203120000_0243_pack_outbound_custody.js",
          "after": "20261203130000_0244_pack_exception_cycle_foundation.js"
        },
        {
          "before": "20261203130000_0244_pack_exception_cycle_foundation.js",
          "after": "20261204130000_0245_pick_residual_settlement_events.js"
        },
        {
          "before": "20261204130000_0245_pick_residual_settlement_events.js",
          "after": "20261205130000_0246_pack_atomic_resolution.js"
        }
      ]
    }
  ],
  "execution_prerequisites": {
    "carrier_0237": "SEPARATE_CONTROLLED_MAINTENANCE_CUTOVER",
    "postgresql_compatibility": "CERTIFICATION_PENDING",
    "production_and_deployed_staging": "NOT_ADMITTED"
  }
} as const;

export const HISTORICAL_CONVERGENCE_PLANS: readonly ConvergencePlan[] =
  HISTORICAL_MIGRATION_MANIFEST.plans;
