/**
 * Shared mutable state across modules.
 *
 * Replaces the cross-file globals (`budgetCY`, `budgetNY`, `weekActuals`,
 * `accountsData`, `pmData`, `glMappings`, `storedTransactionHashes`,
 * `importedTransactions`) that the pre-ES-module version relied on.
 *
 * Modules import the same `state` object identity, so reassigning a property
 * here is visible to all other modules — same semantics as the old globals,
 * just scoped to a single named import.
 */

export const state = {
    // Current finance year (CY); NY is financeYear + 1. Set at boot from `finance_year`.
    financeYear: null,
    // Archived year currently shown in Budget CY (null = the current year); realtime renders skip while set.
    archiveBudgetYear: null,
    // True when Firebase sync couldn't settle the finance year: finance saves are refused for the session.
    financeSaveBlocked: false,
    budgetCY: null,
    budgetNY: null,
    weekActuals: {},
    accountsData: null,
    pmData: null,
    glMappings: {},
    storedTransactionHashes: new Set(),
    importedTransactions: [],
    // v2.4: scraped bank data ingested via n8n → Firebase `bank_inbox`.
    // { transactions: { [txHash]: row }, balances: { [accountSlug]: record } }
    bankInbox: { transactions: {}, balances: {} },
    // Projects module (Phase 1+): { items: [...], (later) prefs, notifications, ... }
    projectsData: null,
    // Details module: { people: [...], sections: [...] } — see modules/details/data.js
    detailsData: null,
};
