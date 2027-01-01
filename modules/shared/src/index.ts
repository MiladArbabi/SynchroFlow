// modules/shared/src/index.ts

// --- External contracts ONLY ---
export * from './contracts/canonical-commerce.js';
export * from './contracts/canonical-product.js';
export * from './contracts/onboarding.js';
export * from './contracts/free-tier.js';
export * from './contracts/returns-quality-contract.js';
export * from './contracts/finances-intelligence.js';
export * from './contracts/work-queue-statuses.js';
export * from './contracts/operational-episode.js';
export * from './contracts/location-address.js';
export * from './contracts/location-product.js';
export * from './contracts/rack-levels.js';
export * from './contracts/floor-space.js';
export * from './contracts/access-space.js';
export * from './contracts/data-refresh.js';
export * from './contracts/order-reference.js';

// --- Runtime helpers ---
export * from './modules/module-presence.js';

// --- UI contracts ---
export * from './ui-contracts.js';

// --- Runtime module descriptor (UI loader contract) ---
export { default } from './ui/ModuleEntry.js';

// ⚠️ IMPORTANT
// Activation is intentionally NOT exported from root.
// Consumers MUST import from `@lasyncro/shared/activation`.
