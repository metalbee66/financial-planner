/**
 * Firebase authentication and real-time data sync.
 * Falls back to localStorage if Firebase is not configured or fails.
 *
 * Save functions:
 *   - fbSave(key, data) is the low-level write helper, exported for use
 *     by save functions in other modules (saveBudgetCY in data.js, etc.).
 *   - It always writes to localStorage and conditionally pushes to Firebase
 *     based on `useFirebase && currentUser`. The pre-ES-module code used a
 *     patchSaveFunctions() trick to swap save impls post-sign-in; that is
 *     no longer needed because fbSave checks state itself at call time.
 */

import { FIREBASE_CONFIG, ALLOWED_EMAILS } from './firebase-config.js';
import { migrateOutgoing, migrateWeekActuals, migrateBudget, makeDefaultBudget, getYearStart, loadBudget, loadWeekActualsFor, showPersistentNotice, DEFAULT_BANK_INBOX, sanitiseBankInbox } from './data.js';
import { FINANCE_YEAR_KEY, budgetKey, actualsKey, ensureFinanceYear, runCutover } from './modules/finance/years.js';
import { DEFAULT_ACCOUNTS, migrateAccounts } from './modules/finance/accounts.js';
// v2.0.2: DEFAULT_PM import removed; firebase-sync no longer reads or writes
// the legacy `pm_dlbooks` key.
import { DEFAULT_PROJECTS, sanitiseProject, sanitiseTask } from './modules/projects/data.js';
import { DEFAULT_DETAILS, sanitiseDetails } from './modules/details/data.js';
import { state } from './state.js';

let firebaseApp = null;
let firebaseDb = null;
let firebaseAuth = null;
export let currentUser = null;
let useFirebase = false;

const HOUSEHOLD_ID = 'family';

// External hooks set by app.js after the modules are wired (avoids a
// hard import cycle from sync → ui-render → sync).
let renderBudgetTab = null;
let renderAccountsTab = null;
let renderProjectsTab = null;
let renderEmailQueueAdmin = null;
let renderBankInbox = null;
let renderDetailsTab = null;

export function registerRenderHooks(hooks) {
    renderBudgetTab = hooks.renderBudgetTab;
    renderAccountsTab = hooks.renderAccountsTab;
    renderProjectsTab = hooks.renderProjectsTab;
    renderEmailQueueAdmin = hooks.renderEmailQueueAdmin;
    renderBankInbox = hooks.renderBankInbox;
    renderDetailsTab = hooks.renderDetailsTab;
}

function isFirebaseConfigured() {
    return FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.apiKey.length > 0;
}

export async function initFirebase() {
    if (!isFirebaseConfigured()) {
        console.log('Firebase not configured — using localStorage.');
        return false;
    }

    try {
        firebaseApp = firebase.initializeApp(FIREBASE_CONFIG);
        firebaseDb = firebase.database();
        firebaseAuth = firebase.auth();
        useFirebase = true;
        console.log('Firebase initialized.');
        return true;
    } catch (e) {
        console.error('Firebase init failed:', e);
        return false;
    }
}

export function getFirebaseAuth() {
    return firebaseAuth;
}

export function isUsingFirebase() {
    return useFirebase;
}

export function setCurrentUser(user) {
    currentUser = user;
}

// ── Authentication ──

export function showLoginScreen() {
    document.getElementById('app-wrapper').style.display = 'none';
    document.getElementById('login-screen').style.display = 'flex';
}

export function showApp() {
    document.getElementById('login-screen').style.display = 'none';
    document.getElementById('app-wrapper').style.display = '';
}

export async function signInWithGoogle() {
    // v2.0.4: reverted PB.6's switch to signInWithRedirect — Brad hit a
    // sign-in loop in production (Google → redirect back → still on login
    // screen → repeat) because the Firebase compat layer doesn't
    // auto-consume the redirect result and third-party cookie restrictions
    // can drop the auth state between hops. Popup is more reliable across
    // browsers; the Cross-Origin-Opener-Policy warnings PB.6 silenced are
    // console-only and don't affect functionality. The ALLOWED_EMAILS gate
    // still lives in shell.js's onAuthStateChanged listener, which fires
    // when the popup completes.
    const provider = new firebase.auth.GoogleAuthProvider();
    try {
        const result = await firebaseAuth.signInWithPopup(provider);
        return result && result.user ? result.user : null;
    } catch (e) {
        console.error('Sign-in error:', e);
        alert('Sign-in failed: ' + e.message);
    }
    return null;
}

export function signOut() {
    if (firebaseAuth) firebaseAuth.signOut();
    currentUser = null;
    showLoginScreen();
}

// ── Data sync ──

function dbRef(path) {
    return firebaseDb.ref(`household/${HOUSEHOLD_ID}/${path}`);
}

/** Always write localStorage; conditionally push to Firebase when user is signed in. */
export function fbSave(key, data) {
    if (useFirebase && currentUser) {
        dbRef(key).set(data).catch(e => console.error('Firebase save error:', key, e));
    }
    localStorage.setItem(key, JSON.stringify(data));
}

// ── Finance year stores (the FinanceStore interface in modules/finance/years.js) ──

function readLocalJson(key) {
    const raw = localStorage.getItem(key);
    return raw === null ? null : JSON.parse(raw); // a corrupt value throws: never read an error as "absent"
}

/** FinanceStore over localStorage only. Never touches Firebase. */
export function makeLocalFinanceStore() {
    return {
        async get(key) { return readLocalJson(key); },
        async createIfAbsent(key, value) {
            if (localStorage.getItem(key) !== null) return false;
            localStorage.setItem(key, JSON.stringify(value));
            return true;
        },
        async setField(key, field, value) {
            localStorage.setItem(key, JSON.stringify({ ...readLocalJson(key), [field]: value }));
        },
        async casMarker(expected, next) {
            const m = readLocalJson(FINANCE_YEAR_KEY);
            if ((m ? m.current : null) !== expected) return false;
            localStorage.setItem(FINANCE_YEAR_KEY, JSON.stringify({ current: next }));
            return true;
        },
    };
}

/** Throw unless the client is connected right now, so no cutover write is ever queued offline. */
async function assertConnected() {
    const snap = await firebaseDb.ref('.info/connected').once('value');
    if (snap.val() !== true) throw new Error('Firebase not connected');
}

/** Resolve once `.info/connected` is true. No timeout: like a once() read, it waits as long as it takes. */
function whenConnected() {
    return new Promise(resolve => {
        const ref = firebaseDb.ref('.info/connected');
        const onValue = snap => { if (snap.val() === true) { ref.off('value', onValue); resolve(); } };
        ref.on('value', onValue);
    });
}

/** FinanceStore over Firebase RTDB (server-authoritative). Successful writes are mirrored to localStorage. */
export function makeFirebaseFinanceStore() {
    return {
        async get(key) {
            await assertConnected();
            const snap = await dbRef(key).get(); // errors propagate: never read an error as "absent"
            return snap.exists() ? snap.val() : null;
        },
        async createIfAbsent(key, value) {
            await assertConnected();
            // A non-null cur means the key exists (keys are never deleted), so aborting on it is safe.
            const res = await dbRef(key).transaction(cur => (cur === null ? value : undefined), undefined, false);
            if (res.committed) localStorage.setItem(key, JSON.stringify(value));
            return res.committed;
        },
        async setField(key, field, value) {
            await assertConnected();
            await dbRef(key + '/' + field).set(value);
            const local = localStorage.getItem(key);
            if (local !== null) localStorage.setItem(key, JSON.stringify({ ...JSON.parse(local), [field]: value }));
        },
        async casMarker(expected, next) {
            await assertConnected();
            let matched = false;
            // The first call may see a stale local cache (often null). Returning `undefined` there would abort
            // without asking the server, so on a mismatch write `cur` back unchanged: the server then either
            // confirms it (no change) or reruns this with the real value.
            const res = await dbRef(FINANCE_YEAR_KEY).transaction(cur => {
                matched = ((cur && cur.current) ?? null) === expected;
                return matched ? { current: next } : cur;
            }, undefined, false);
            const moved = res.committed && matched;
            if (moved) localStorage.setItem(FINANCE_YEAR_KEY, JSON.stringify({ current: next }));
            return moved;
        },
    };
}

/**
 * Load one year's budget + actuals for the archive views. Signed in: the server copy (mirrored to
 * localStorage). Otherwise localStorage. A failed read or a missing budget rejects: a stale local
 * archive must never stand in for the server copy, or editing its actuals would overwrite it.
 */
export async function loadYear(year) {
    let budget, actuals;
    if (useFirebase && currentUser) {
        const store = makeFirebaseFinanceStore();
        const [b, a] = await Promise.all([store.get(budgetKey(year)), store.get(actualsKey(year))]);
        if (!b) throw new Error(`No budget for ${year}`);
        localStorage.setItem(budgetKey(year), JSON.stringify(b));
        if (a) localStorage.setItem(actualsKey(year), JSON.stringify(a));
        budget = migrateBudget(b);
        actuals = migrateWeekActuals(a || {});
    } else {
        budget = loadBudget(year);
        if (!budget) throw new Error(`No budget for ${year}`);
        actuals = loadWeekActualsFor(year);
    }
    return { budget, actuals };
}

/** Live cutover: once the next planner year has started, advance the year and reload into it. */
export async function checkCutover(store) {
    const cy = state.financeYear;
    if (state.financeSaveBlocked || cy === null || new Date() < getYearStart(cy + 1)) return;
    try {
        await runCutover(store, cy, new Date());
    } catch (e) {
        console.error('Finance cutover failed; will retry:', e);
        return;
    }
    location.reload();
}

/**
 * Write one email-queue entry under /household/family/email_queue/{id} for the
 * n8n drainer (plan §6.3). Always mirrors to a localStorage `email_queue` map
 * keyed by entry id — gives E2E tests + offline-mode debugging visibility into
 * what would have been sent, even when Firebase isn't connected. Re-used by
 * the Phase 6.5 admin panel's Retry button, which overwrites the same id with
 * `sent: false, attempts: 0, failed: false` so n8n picks it up again.
 */
export function enqueueEmail(entry) {
    if (!entry || !entry.id) return;
    if (useFirebase && currentUser) {
        dbRef(`email_queue/${entry.id}`).set(entry)
            .catch(e => console.error('Firebase enqueueEmail error:', entry.id, e));
    }
    const map = readLocalEmailQueue();
    map[entry.id] = entry;
    localStorage.setItem('email_queue', JSON.stringify(map));
}

/**
 * Remove one or more email-queue entries (admin "Clear sent older than 7
 * days" button). Mirrors the remove across Firebase + localStorage.
 */
export function removeEmailQueueEntries(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return;
    if (useFirebase && currentUser) {
        for (const id of ids) {
            dbRef(`email_queue/${id}`).remove()
                .catch(e => console.error('Firebase removeEmailQueueEntries error:', id, e));
        }
    }
    const map = readLocalEmailQueue();
    let touched = false;
    for (const id of ids) {
        if (id in map) { delete map[id]; touched = true; }
    }
    if (touched) localStorage.setItem('email_queue', JSON.stringify(map));
}

/**
 * v2.0.2 one-shot: remove the legacy `pm_dlbooks` data from Firebase and
 * localStorage. Safe to call when neither side has the key — `.remove()`
 * is a no-op on missing keys and `localStorage.removeItem` is unconditional.
 * Called by `maybeCleanupLegacyPMData` in shell.js after the Phase 8.1
 * migration has run on this projects bucket.
 */
export function deleteLegacyPMData() {
    if (useFirebase && currentUser) {
        dbRef('pm_dlbooks').remove()
            .catch(e => console.error('Firebase deleteLegacyPMData error:', e));
    }
    localStorage.removeItem('pm_dlbooks');
}

function readLocalEmailQueue() {
    try {
        const raw = localStorage.getItem('email_queue');
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
        }
    } catch (e) {
        console.error('email_queue parse error:', e);
    }
    return {};
}

export async function fbLoad(key) {
    if (useFirebase && currentUser) {
        try {
            const snap = await dbRef(key).once('value');
            if (snap.exists()) {
                const val = snap.val();
                // Validate it's meaningful data (has expected structure)
                if (val && typeof val === 'object') {
                    console.log('Firebase loaded:', key);
                    return val;
                }
            }
            console.log('Firebase empty for:', key);
        } catch (e) {
            console.error('Firebase load error:', key, e);
        }
    }
    return null;
}

// Listeners attach before initialSync so its once() reads share the same
// server fetch instead of downloading every key twice. Each listener's first
// event is that same initial value, which initialSync already applies, so it
// is skipped. Later events that land before the modules are mounted are held
// and replayed by enableRealtimeRenders().
let rendersEnabled = false;
const heldEvents = new Map();

function fbListen(key, callback) {
    if (useFirebase && currentUser) {
        let isFirst = true;
        dbRef(key).on('value', (snap) => {
            if (isFirst) { isFirst = false; return; }
            if (!snap.exists()) return;
            if (rendersEnabled) callback(snap.val());
            else heldEvents.set(key, () => callback(snap.val()));
        });
    }
}

export function enableRealtimeRenders() {
    rendersEnabled = true;
    heldEvents.forEach(run => run());
    heldEvents.clear();
}

/** A remote CY budget update. While an archive year is shown in #budget-cy, update state only: the render
 *  would overwrite the archive view. Switching back to CY re-renders from state.budgetCY. */
export function applyRemoteBudgetCY(data) {
    if (!data || !data.outgoings) return;
    data.outgoings.forEach(migrateOutgoing);
    state.budgetCY = data;
    if (renderBudgetTab && state.archiveBudgetYear === null) renderBudgetTab(state.budgetCY, 'cy-');
}

/** Finance listeners need the year, so initialSync registers them once it is known. */
function setupFinanceListeners(cy) {
    fbListen(budgetKey(cy), (data) => {
        applyRemoteBudgetCY(data);
    });

    fbListen(budgetKey(cy + 1), (data) => {
        if (data && data.outgoings) {
            data.outgoings.forEach(migrateOutgoing);
            state.budgetNY = data;
            if (renderBudgetTab) renderBudgetTab(state.budgetNY, 'ny-');
        }
    });

    // Another browser ran the cutover: follow it into the new year.
    fbListen(FINANCE_YEAR_KEY, (v) => {
        if (v?.current !== state.financeYear) location.reload();
    });
}

export function setupRealtimeListeners() {
    fbListen('accounts_data', (data) => {
        if (data && data.banking) {
            state.accountsData = migrateAccounts(data);
            if (renderAccountsTab) renderAccountsTab(state.accountsData);
        }
    });

    fbListen('gl_mappings', (data) => {
        if (data && typeof data === 'object' && !Array.isArray(data)) {
            state.glMappings = data;
        }
    });

    // Task 8.2: pm_dlbooks listener removed — the PM DLBooks (legacy) tab no
    // longer renders, so there's no UI to refresh on remote changes. The data
    // itself is preserved in RTDB; the one-shot Phase 8.1 migration consumes
    // it once per device and writes a flag to prevent re-running.

    fbListen('email_queue', (data) => {
        // n8n drains this key (PATCH sent/attempts/failed/sentAt on each entry,
        // remove via the admin panel). Mirror the live tree into localStorage
        // so the admin panel renders fresh status without a page reload.
        if (data && typeof data === 'object' && !Array.isArray(data)) {
            localStorage.setItem('email_queue', JSON.stringify(data));
        } else {
            localStorage.setItem('email_queue', '{}');
        }
        if (renderEmailQueueAdmin) renderEmailQueueAdmin();
    });

    fbListen('bank_inbox', (data) => {
        // v2.4: n8n PATCHes scraped rows under bank_inbox/{transactions,balances}.
        // One listener fires on either sibling change. sanitiseBankInbox
        // tolerates a partially-populated tree (e.g. only balances so far).
        state.bankInbox = sanitiseBankInbox(data);
        localStorage.setItem('bank_inbox', JSON.stringify(state.bankInbox));
        // Transactions surface in the Import tab; balances in the Accounts view.
        if (renderBankInbox) renderBankInbox();
        if (renderAccountsTab && state.accountsData) renderAccountsTab(state.accountsData);
    });

    fbListen('projects', (data) => {
        if (data && Array.isArray(data.items)) {
            state.projectsData = {
                ...data,
                items: data.items.map(sanitiseProject).filter(Boolean),
                tasks: Array.isArray(data.tasks) ? data.tasks.map(sanitiseTask).filter(Boolean) : [],
                notifications: (data.notifications && typeof data.notifications === 'object' && !Array.isArray(data.notifications))
                    ? data.notifications
                    : {},
                prefs: (data.prefs && typeof data.prefs === 'object' && !Array.isArray(data.prefs))
                    ? data.prefs
                    : {},
                digest_pending: (data.digest_pending && typeof data.digest_pending === 'object' && !Array.isArray(data.digest_pending))
                    ? data.digest_pending
                    : {},
                pm_dlbooks_migrated_to_projects: data.pm_dlbooks_migrated_to_projects === true,
                business_transform_seeded: data.business_transform_seeded === true,
                pm_dlbooks_cleaned: data.pm_dlbooks_cleaned === true,
                business_transform_update_20260525_applied: data.business_transform_update_20260525_applied === true,
                business_transform_extras_20260525_applied: data.business_transform_extras_20260525_applied === true,
            };
            if (renderProjectsTab) renderProjectsTab();
        }
    });

    fbListen('details', (data) => {
        if (data && Array.isArray(data.sections)) {
            state.detailsData = sanitiseDetails(data);
            localStorage.setItem('details', JSON.stringify(state.detailsData));
            if (renderDetailsTab) renderDetailsTab();
        }
    });
}

async function createDefaultBudget(store, year) {
    await store.createIfAbsent(budgetKey(year), makeDefaultBudget(year));
    return store.get(budgetKey(year));
}

/**
 * The budget to use for `year`: the server's if it is that year's, else the local one if it was loaded for that
 * year, else the default. A budget with no `year` field (old cy26 data copied verbatim by the migration) counts
 * as matching. A server copy that exists but is the wrong year or shape is never saved over: finance saves are
 * blocked for the session (with the load-failed notice) and the substitute is only rendered.
 */
function pickBudget(server, local, localMatches, year) {
    const isYear = b => b && b.outgoings && (b.year === undefined || b.year === year);
    if (server != null && !isYear(server)) {
        console.error(`Server budget for ${year} is the wrong year or shape; finance is read-only this session`);
        state.financeSaveBlocked = true;
        showPersistentNotice(FINANCE_LOAD_FAILED_MSG);
    }
    const picked = isYear(server) ? server : (localMatches && isYear(local)) ? local : makeDefaultBudget(year);
    picked.outgoings.forEach(migrateOutgoing);
    return picked;
}

/** Apply the non-finance keys loaded by initialSync (on both the normal and the finance-failed path). */
function applyOtherKeys([fbAcct, fbGl, fbEq, fbInbox, fbProjects, fbDetails]) {
    if (fbAcct && fbAcct.banking) {
        const migrated = migrateAccounts(fbAcct);
        state.accountsData = migrated;
        // migrateAccounts returns the same ref when nothing changed; a new object
        // when it rewrote old cards. Persist the one-time upgrade back to Firebase
        // so it's permanent and reaches other devices (idempotent thereafter).
        if (migrated !== fbAcct) fbSave('accounts_data', migrated);
    }

    if (fbGl && typeof fbGl === 'object' && !Array.isArray(fbGl)) state.glMappings = fbGl;

    // v2.0.2: pm_dlbooks load removed. Brad signed off on the cleanup;
    // the key is deleted on next boot via maybeCleanupLegacyPMData and
    // the migration runner gracefully handles undefined state.pmData.

    if (fbEq && typeof fbEq === 'object' && !Array.isArray(fbEq)) {
        localStorage.setItem('email_queue', JSON.stringify(fbEq));
    }

    if (fbInbox) {
        state.bankInbox = sanitiseBankInbox(fbInbox);
        localStorage.setItem('bank_inbox', JSON.stringify(state.bankInbox));
    }

    if (fbProjects && Array.isArray(fbProjects.items)) {
        state.projectsData = {
            ...fbProjects,
            items: fbProjects.items.map(sanitiseProject).filter(Boolean),
            tasks: Array.isArray(fbProjects.tasks) ? fbProjects.tasks.map(sanitiseTask).filter(Boolean) : [],
            notifications: (fbProjects.notifications && typeof fbProjects.notifications === 'object' && !Array.isArray(fbProjects.notifications))
                ? fbProjects.notifications
                : {},
            prefs: (fbProjects.prefs && typeof fbProjects.prefs === 'object' && !Array.isArray(fbProjects.prefs))
                ? fbProjects.prefs
                : {},
            digest_pending: (fbProjects.digest_pending && typeof fbProjects.digest_pending === 'object' && !Array.isArray(fbProjects.digest_pending))
                ? fbProjects.digest_pending
                : {},
            pm_dlbooks_migrated_to_projects: fbProjects.pm_dlbooks_migrated_to_projects === true,
            business_transform_seeded: fbProjects.business_transform_seeded === true,
            pm_dlbooks_cleaned: fbProjects.pm_dlbooks_cleaned === true,
            business_transform_update_20260525_applied: fbProjects.business_transform_update_20260525_applied === true,
            business_transform_extras_20260525_applied: fbProjects.business_transform_extras_20260525_applied === true,
        };
    }

    if (fbDetails && Array.isArray(fbDetails.sections)) {
        state.detailsData = sanitiseDetails(fbDetails);
        localStorage.setItem('details', JSON.stringify(state.detailsData));
    } else {
        // Existing household, first boot after the Details module shipped:
        // seed the defaults so the other device sees the same sections.
        state.detailsData = sanitiseDetails(null);
        fbSave('details', state.detailsData);
    }
}

const FINANCE_LOAD_FAILED_MSG = "Finance couldn't load from the server — finance changes won't be saved. Reload to retry.";

/**
 * Initial sync: settle the finance year (migration + cutover), then load from Firebase,
 * or push defaults when this is a brand-new household (`fresh`).
 * If the finance year step fails, the other keys still load, but finance is read-only for the session
 * (saves refused, a persistent notice shown) and no finance key is written.
 */
export async function initialSync() {
    console.log('Starting initial sync...');

    // Keys that don't depend on the finance year start loading now, in parallel —
    // sequential awaits cost one database round trip each (~200ms to asia-southeast1).
    const othersLoaded = Promise.all([
        'accounts_data', 'gl_mappings', 'email_queue', 'bank_inbox', 'projects', 'details',
    ].map(fbLoad));

    const fbStore = makeFirebaseFinanceStore();
    const localYear = state.financeYear;
    let year, fresh, fbCY, fbNY, fbWA;
    try {
        await whenConnected();
        ({ year, fresh } = await ensureFinanceYear(fbStore, new Date()));
        year = await runCutover(fbStore, year, new Date());
        // Attach before reading, so the skipped first event is the read itself and no change slips between.
        setupFinanceListeners(year);
        [fbCY, fbNY, fbWA] = await Promise.all(
            [budgetKey(year), budgetKey(year + 1), actualsKey(year)].map(k => fbStore.get(k)));
        if (!fresh) {
            // Existing household with a budget key missing: create the default for that key only.
            if (fbCY === null) fbCY = await createDefaultBudget(fbStore, year);
            if (fbNY === null) fbNY = await createDefaultBudget(fbStore, year + 1);
        }
    } catch (e) {
        console.error('Finance year setup failed; finance is read-only this session:', e);
        state.financeSaveBlocked = true;
        showPersistentNotice(FINANCE_LOAD_FAILED_MSG);
        applyOtherKeys(await othersLoaded);
        return;
    }
    const others = await othersLoaded;
    state.financeYear = year;
    localStorage.setItem(FINANCE_YEAR_KEY, JSON.stringify({ current: year }));

    if (!fresh) {
        state.budgetCY = pickBudget(fbCY, state.budgetCY, localYear === year, year);
        state.budgetNY = pickBudget(fbNY, state.budgetNY, localYear === year, year + 1);
        state.weekActuals = fbWA ? migrateWeekActuals(fbWA) : loadWeekActualsFor(year);
        // Mirror what came from the server, so the next local pre-render isn't stale.
        if (state.budgetCY === fbCY) localStorage.setItem(budgetKey(year), JSON.stringify(fbCY));
        if (state.budgetNY === fbNY) localStorage.setItem(budgetKey(year + 1), JSON.stringify(fbNY));
        if (fbWA) localStorage.setItem(actualsKey(year), JSON.stringify(fbWA));

        applyOtherKeys(others);
        console.log('Data loaded from Firebase.');
    } else {
        // Brand-new household (ensureFinanceYear said fresh) — push defaults
        console.log('New household, pushing default data...');
        // Ensure we have good defaults
        if (!state.budgetCY || !state.budgetCY.outgoings || state.budgetCY.outgoings.length === 0 || state.budgetCY.year !== year) {
            state.budgetCY = makeDefaultBudget(year);
            state.budgetCY.outgoings.forEach(migrateOutgoing);
        }
        if (!state.budgetNY || !state.budgetNY.outgoings || state.budgetNY.outgoings.length === 0 || state.budgetNY.year !== year + 1) {
            state.budgetNY = makeDefaultBudget(year + 1);
            state.budgetNY.outgoings.forEach(migrateOutgoing);
        }
        if (!state.accountsData || !state.accountsData.banking) {
            state.accountsData = JSON.parse(JSON.stringify(DEFAULT_ACCOUNTS));
        }
        state.weekActuals = loadWeekActualsFor(year);
        // v2.0.2: pm_dlbooks defaulting + push removed. The legacy module is
        // retired; fresh installs shouldn't reintroduce demo PM data.
        if (!state.projectsData || !Array.isArray(state.projectsData.items)) {
            state.projectsData = JSON.parse(JSON.stringify(DEFAULT_PROJECTS));
        }
        if (!state.bankInbox || typeof state.bankInbox !== 'object') {
            state.bankInbox = JSON.parse(JSON.stringify(DEFAULT_BANK_INBOX));
        }
        if (!state.detailsData || !Array.isArray(state.detailsData.sections)) {
            state.detailsData = JSON.parse(JSON.stringify(DEFAULT_DETAILS));
        }

        fbSave(budgetKey(year), state.budgetCY);
        fbSave(budgetKey(year + 1), state.budgetNY);
        fbSave(actualsKey(year), state.weekActuals);
        fbSave('accounts_data', state.accountsData);
        fbSave('gl_mappings', state.glMappings || {});
        fbSave('projects', state.projectsData);
        fbSave('bank_inbox', state.bankInbox);
        fbSave('details', state.detailsData);
        console.log('Default data pushed to Firebase.');
    }
}
