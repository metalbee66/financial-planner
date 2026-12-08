/**
 * Shell — thin entry point for the Family Planner monolith.
 *
 * Responsibilities:
 *   1. Initialise Firebase + run sign-in flow
 *   2. Load all module data into shared state (instant render via localStorage,
 *      then sync from Firebase once authed)
 *   3. Render the top-level module nav from `modules.js`
 *   4. Mount each module exactly once into its own host element; on nav click,
 *      toggle visibility (no remount, so module setup handlers persist)
 *
 * No module-specific logic lives here. Each module owns its own DOM template,
 * sub-nav, edit handlers, and renders.
 */

import {
    loadBudgetCY, loadBudgetNY, loadWeekActuals,
} from './data.js';
import {
    initFirebase, getFirebaseAuth, setCurrentUser, signInWithGoogle, signOut,
    showLoginScreen, showApp, initialSync, setupRealtimeListeners, enableRealtimeRenders,
    registerRenderHooks, fbSave, deleteLegacyPMData,
    makeLocalFinanceStore, makeFirebaseFinanceStore, checkCutover, isUsingFirebase, currentUser,
} from './firebase-sync.js';
import { FIRST_FINANCE_YEAR, ensureFinanceYear, runCutover, plannerYearOf } from './modules/finance/years.js';
import { ALLOWED_EMAILS } from './firebase-config.js';
import { state } from './state.js';
import { MODULES } from './modules.js';

import { loadAccounts } from './modules/finance/accounts.js';
import { loadGlMappings, loadStoredHashes, loadBankInbox, renderBankInboxCard } from './modules/finance/import.js';
import { renderBudgetTab } from './modules/finance/budget.js';
import { renderAccountsTab } from './modules/finance/accounts.js';
// Task 8.2: PM DLBooks module retired. `loadPM` stays imported so the one-shot
// Phase 8.1 migration can still source pmData on a fresh device that boots
// after the v2.0.0 upgrade; renderPMTab is no longer wired into anything.
import { loadPM } from './modules/pm-legacy/pm.js';
import { loadProjects, PROJECTS_KEY } from './modules/projects/data.js';
import { renderProjectsTab, renderEmailQueueAdmin, mountBell } from './modules/projects/index.js';
import { migratePMDLBooksToProjects } from './modules/projects/migrate-pm.js';
import { applyBusinessTransformUpdate20260525 } from './modules/projects/update-businesstransform-20260525.js';
import { applyBusinessTransformExtras20260525 } from './modules/projects/add-businesstransform-extras-20260525.js';
import { loadDetails } from './modules/details/data.js';
import { renderDetailsTab } from './modules/details/index.js';

// Wire render hooks so firebase-sync's realtime listeners can re-render
// when the other user changes data. Registered at module-load time;
// cheap and idempotent.
registerRenderHooks({ renderBudgetTab, renderAccountsTab, renderProjectsTab, renderEmailQueueAdmin, renderBankInbox: renderBankInboxCard, renderDetailsTab });

document.addEventListener('DOMContentLoaded', async () => {
    // Settle the finance year on the localStorage mirror (one-off migration + cutover)
    // so the loads below read that year's keys. initialSync repeats this on Firebase.
    const localStore = makeLocalFinanceStore();
    try {
        state.financeYear = (await ensureFinanceYear(localStore, new Date())).year;
        state.financeYear = await runCutover(localStore, state.financeYear, new Date());
    } catch (e) {
        console.error('Local finance year setup failed:', e);
        state.financeYear = Math.max(FIRST_FINANCE_YEAR, plannerYearOf(new Date()));
    }

    // Load from localStorage first (instant render before Firebase resolves)
    state.budgetCY = loadBudgetCY();
    state.budgetNY = loadBudgetNY();
    state.weekActuals = loadWeekActuals();
    state.accountsData = loadAccounts();
    state.pmData = loadPM();
    state.glMappings = loadGlMappings();
    state.storedTransactionHashes = loadStoredHashes();
    state.bankInbox = loadBankInbox();
    state.projectsData = loadProjects();
    state.detailsData = loadDetails();

    const fbReady = await initFirebase();

    if (fbReady) {
        const firebaseAuth = getFirebaseAuth();
        firebaseAuth.onAuthStateChanged(async (user) => {
            if (user) {
                if (ALLOWED_EMAILS.length > 0 && !ALLOWED_EMAILS.includes(user.email)) {
                    await firebaseAuth.signOut();
                    showLoginScreen();
                    return;
                }
                setCurrentUser(user);
                document.getElementById('sign-out-btn').style.display = '';
                showApp();

                setupRealtimeListeners(); // before initialSync so both share one fetch
                await initialSync();
                maybeRunPMMigration();
                maybeApplyBusinessTransformUpdate20260525();
                maybeAddBusinessTransformExtras20260525();
                maybeCleanupLegacyPMData();
                bootModules();
                enableRealtimeRenders();
            } else {
                showLoginScreen();
            }
        });

        document.getElementById('google-sign-in').onclick = signInWithGoogle;
        document.getElementById('sign-out-btn').onclick = signOut;
    } else {
        // No Firebase — run locally
        showApp();
        maybeRunPMMigration();
        maybeApplyBusinessTransformUpdate20260525();
        maybeAddBusinessTransformExtras20260525();
        maybeCleanupLegacyPMData();
        bootModules();
    }
});

/**
 * Phase 8.1 one-time migration: copy the legacy `pm_dlbooks` tree into the
 * Projects module the first time the app boots after the v2.0.0 upgrade.
 * Idempotent via the `pm_dlbooks_migrated_to_projects` flag on the projects
 * root, so re-running on later loads is a no-op. The legacy `pm_dlbooks`
 * RTDB/localStorage key is intentionally NOT deleted — Task 8.2 retires the
 * tab once the user has confirmed the migration.
 */
function maybeRunPMMigration() {
    if (!state.projectsData || state.projectsData.pm_dlbooks_migrated_to_projects) return;
    const { projects, tasks } = migratePMDLBooksToProjects(state.pmData);
    state.projectsData.items = (state.projectsData.items || []).concat(projects);
    state.projectsData.tasks = (state.projectsData.tasks || []).concat(tasks);
    state.projectsData.pm_dlbooks_migrated_to_projects = true;
    // Persist directly via fbSave so the silent first-boot migration doesn't
    // flash the user-facing "Saved" toast that saveProjects emits.
    fbSave(PROJECTS_KEY, state.projectsData);
    if (projects.length > 0) {
        console.log(`PM DLBooks migration: appended ${projects.length} project(s) and ${tasks.length} task(s) to Projects.`);
    }
}

// Project seeds are NOT auto-applied on boot. They are pulled on demand from
// the admin "Project seeds" panel (Projects → Admin), which runs the same
// applyProjectSeed against the registry in `modules/projects/seeds-registry.js`.
// This lets a newly-deployed project be added explicitly without a relogin.

/**
 * v2.0.3 one-shot: apply the 2026-05-25 status update from the off-repo
 * agent's progress report. Only runs when the v2.0.1 seed has already
 * landed on this projects bucket (otherwise there's nothing to update).
 * Idempotent via `business_transform_update_20260525_applied`.
 */
function maybeApplyBusinessTransformUpdate20260525() {
    if (!state.projectsData) return;
    if (!state.projectsData.business_transform_seeded) return;
    if (state.projectsData.business_transform_update_20260525_applied) return;
    const { report } = applyBusinessTransformUpdate20260525(
        state.projectsData.items,
        state.projectsData.tasks
    );
    state.projectsData.business_transform_update_20260525_applied = true;
    fbSave(PROJECTS_KEY, state.projectsData);
    if (report.unmatched.length > 0) {
        console.warn(
            `Business transform update 2026-05-25: could not match ${report.unmatched.length} row(s):`,
            report.unmatched
        );
    }
    console.log(`Business transform update 2026-05-25: touched ${report.touched} task(s).`);
}

/**
 * v2.0.5 one-shot append: add the three "Recommended additions" from the
 * 2026-05-25 off-repo agent report (Document Services platform + 7
 * children, public-surface security hardening as a Phase 1 Auth child,
 * header-nav IA refactor Phase 2). Only runs once the v2.0.1 seed is
 * present. Idempotent via `business_transform_extras_20260525_applied`.
 */
function maybeAddBusinessTransformExtras20260525() {
    if (!state.projectsData) return;
    if (!state.projectsData.business_transform_seeded) return;
    if (state.projectsData.business_transform_extras_20260525_applied) return;
    const { tasks, report } = applyBusinessTransformExtras20260525(
        state.projectsData.items,
        state.projectsData.tasks
    );
    state.projectsData.tasks = tasks;
    state.projectsData.business_transform_extras_20260525_applied = true;
    fbSave(PROJECTS_KEY, state.projectsData);
    if (report.unmatched.length > 0) {
        console.warn(
            `Business transform extras 2026-05-25: could not match ${report.unmatched.length} row(s):`,
            report.unmatched
        );
    }
    console.log(`Business transform extras 2026-05-25: added ${report.addedCount} task(s).`);
}

/**
 * v2.0.2 one-shot cleanup: delete the legacy `pm_dlbooks` Firebase +
 * localStorage key now that Brad has signed off on the Phase 8.1 migration.
 * Gated on the migration flag — never deletes pmData on a device that
 * hasn't migrated yet. Idempotent via `pm_dlbooks_cleaned` on the projects
 * root; flag survives across devices via the same firebase-sync path as
 * the other migration flags.
 */
function maybeCleanupLegacyPMData() {
    if (!state.projectsData) return;
    if (!state.projectsData.pm_dlbooks_migrated_to_projects) return;
    if (state.projectsData.pm_dlbooks_cleaned) return;
    deleteLegacyPMData();
    state.projectsData.pm_dlbooks_cleaned = true;
    fbSave(PROJECTS_KEY, state.projectsData);
    console.log('Legacy pm_dlbooks data removed from Firebase + localStorage.');
}

let modulesBooted = false;

// The open module survives a reload (per device), so a reload doesn't drop you
// back on the first module. Finance and Projects remember their own sub-tabs.
const ACTIVE_MODULE_KEY = 'ui_active_module';

function bootModules() {
    if (modulesBooted) return;
    modulesBooted = true;

    const nav = document.getElementById('top-nav');
    const host = document.getElementById('module-host');
    if (!nav || !host) {
        console.error('Shell: missing #top-nav or #module-host elements');
        return;
    }

    const moduleEls = {};

    // Render top nav + mount each module's content (hidden except first)
    MODULES.forEach((mod, index) => {
        const btn = document.createElement('button');
        btn.className = 'top-nav-btn' + (index === 0 ? ' active' : '');
        btn.dataset.module = mod.id;
        btn.textContent = mod.label;
        btn.addEventListener('click', () => activateModule(mod.id));
        nav.appendChild(btn);

        const moduleEl = document.createElement('div');
        moduleEl.className = 'module-content';
        moduleEl.id = 'module-' + mod.id;
        moduleEl.style.display = index === 0 ? '' : 'none';
        host.appendChild(moduleEl);
        moduleEls[mod.id] = moduleEl;

        mod.mount(moduleEl);
    });

    function activateModule(id) {
        localStorage.setItem(ACTIVE_MODULE_KEY, id);
        for (const k in moduleEls) {
            moduleEls[k].style.display = k === id ? '' : 'none';
        }
        nav.querySelectorAll('.top-nav-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.module === id);
        });
    }

    const savedModule = localStorage.getItem(ACTIVE_MODULE_KEY);
    if (savedModule && moduleEls[savedModule]) activateModule(savedModule);

    // Notification bell lives in the shell header but is owned by the
    // projects module (data + UI). Pass an activator so notification clicks
    // can flip to the Projects tab from any module.
    const bellHost = document.getElementById('notif-bell-host');
    if (bellHost) {
        mountBell({
            host: bellHost,
            onActivateProjects: () => activateModule('projects'),
        });
    }

    // Live cutover: the app may stay open past the start of the next planner year.
    const checkNow = () => checkCutover(
        isUsingFirebase() && currentUser ? makeFirebaseFinanceStore() : makeLocalFinanceStore());
    window.addEventListener('focus', checkNow);
    setInterval(checkNow, 60 * 60 * 1000);
}
