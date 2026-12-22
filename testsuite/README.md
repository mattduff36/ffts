# FFTS Browser Testsuite

The dedicated `testsuite/` folder is the finalise smoke and workflow suite. It complements the main `tests/` Vitest workspace.

## Test Tiers

When checking a local production-mode build against the verified development database, set `$env:TESTSUITE_BASE_URL = 'http://localhost:4000'` in **both** the server and Playwright shells before starting them. Playwright API requests need the localhost hostname for secure cookies over local HTTP. Keep the target preflight and cookie protections enabled.

For the normal development server, let the shared target configuration choose the origin. The scheduling plant browser test also uses this default, so its nested Playwright run can verify the same target as the app.

- API guards in `testsuite/api`
- Playwright UI workflows in `testsuite/ui`
- Shared deterministic fixtures and cleanup in `testsuite/helpers`

For required workbook controls, locate the role and exact accessible name. The visible red asterisk is decorative and excluded from the accessible name.

Run `npm run testsuite:ui -- enquiries.spec.ts --project=admin-tests` for mobile intake. The test uses the development admin session, supplies two matching customer names and intercepts enquiry submissions to simulate a connection loss without saving records. It checks that retrying immediately is possible and that an unchanged request keeps its original ID.

## Role Projects

`testsuite/config/playwright.config.ts` defines setup, unauthenticated auth, lifecycle, employee, manager, admin, permissions, and responsive projects.

## Prerequisites

Use a provisioned dedicated `ffts-development` NAS project and the SSH tunnel described in `docs/guides/LOCAL_DEVELOPMENT.md`. Hosted/client data and all four retained test identities are protected. NAS readiness and hosted permission application were verified on 9 November 2026; see the launch handoff for evidence and remaining configuration work.

Ignored `.env.development.local` must contain `FFTS_DATA_ENVIRONMENT=development`, the exact development API/PG targets, development Supabase keys and a strong private `TESTSUITE_SETUP_PASSWORD`. Never commit or print credentials. Keep hosted credentials in ignored `.env.ffts-hosted.local`; do not leave a hosted `.env.local` fallback for the local app.

The configs, runner and preflight reject hosted/mixed/unknown targets. Preflight checks `/api/development/target` on the running local app before constructing an admin client or authenticating. Production returns 404. Provision only development users with:

```bash
npx tsx scripts/setup-test-users.ts --confirm-development=FFTS_TESTSUITE
```

Use `npm run testsuite:setup:development` for the same confirmed local setup. The obsolete `testsuite:setup:production` command was removed; production confirmation flags cannot authorize hosted setup. Ordinary unit tests never implicitly load `.env.local`; real integration access requires `FFTS_INTEGRATION_TESTS=development` and verified targets. The credential-free launch suite is `npx vitest run --config vitest.launch.config.ts --maxWorkers=1 --no-file-parallelism`; it uses PGlite in memory for real role/ACL/RLS tests and does not start the app or connect to Supabase.

Development setup assigns the Manager and Employee to the active `civils` team by default. Set `TESTSUITE_TEAM_ID` to another active development team to exercise that team's permissions. The Admin has no team. Setup verifies the saved assignments and uses the existing team permission matrix.

The command is idempotent. It writes credentials only to ignored `testsuite/.state/test-users.json` after all three hidden profiles have been verified. Normal tests and `finalise --full` consume this state but never create accounts.

Every direct API/UI command and the combined runner performs a read-only preflight for state/account agreement, roles, permission modules, required tables, and fixture categories. API tests require the application at `http://127.0.0.1:4000`; Playwright starts or reuses it.

## Commands

```bash
npm run testsuite:api
npm run testsuite:ui
npm run testsuite
npx tsx testsuite/runner/run.ts --tag @fleet
npx tsx testsuite/runner/run.ts --grep "reminders"
```

## Data Safety

### Isolated scheduling responsive fixtures

These checks do not start Next.js, load application authentication or contact Supabase. They render the real manager board and dialogs in an isolated Vite shell; every API request is fulfilled with fictional in-memory data, and unexpected/external requests fail the check. No credentials, account provisioning or database writes are required.

Run in separate terminals:

```powershell
npx vite --config testsuite\isolated-scheduling\vite.config.mjs
npx playwright test --config testsuite\isolated-scheduling\playwright.config.ts
```

`resource-job-drag.spec.ts` covers existing unfinished Resources jobs dragged onto empty daily headers, daily calendar bodies and weekly dates, saved-visit rendering after reload, click-to-edit, cancelled drags and rejected saves. These tests mock visit writes and preserve the existing server-side planning-date validation; they never create production visits.

Open `http://127.0.0.1:4017/?fixtures=1&date=2026-11-05` for standalone review. The `fixtures` flag installs the same in-memory data in the isolated shell only; removal/completion changes reset on reload, other saves fail explicitly, and no application authentication bypass exists. The harness uses installed Microsoft Edge and reserves the same 132px vertical shell budget plus sidebar space as the scheduling page. Screenshots of both layouts, calendar scroll positions and Quick add at 390x844, 768x1024, 1024x768, 1280x720 and 1440x900 go to ignored `testsuite\reports\scheduling-local\screenshots\`; test output goes to `testsuite\reports\scheduling-local\results\`. Removal checks cover cancellation, overlapping pending job edits, success and denied/conflicting/ambiguous errors without changing a real database. SQL contract tests do not substitute for approved migration execution or database concurrency testing. Typecheck this isolated fixture and its imported application components with `npx tsc --noEmit --project testsuite\isolated-scheduling\tsconfig.json`.

For navigation-panel review, open `http://127.0.0.1:4017/?fixtures&panels&view=week&date=2026-11-05`. The real scheduling page, SidebarNav, panels, forms and sensitive-access boundaries run against fictional APIs. The additional `panels` flag enables in-memory quote/customer creation, editing, common quote status actions and site creation/editing; all changes reset on reload. Unsupported workflows fail explicitly. Nothing is embedded from a full-page route, and no live authentication or database service is used. The existing desktop sidebar is hidden below its normal breakpoint; open a panel on desktop before resizing to review its portrait/landscape layout.

Run focused coverage with `npx playwright test --config testsuite\isolated-scheduling\playwright.config.ts navigation-panels.spec.ts` and `npx vitest run tests\ui\scheduling-nav-panels.test.tsx tests\ui\quote-creation-client.test.tsx --maxWorkers=1 --no-file-parallelism`. Coverage includes route/modifier interception, saved-result/stale-response handling, customer/site/quote saves, scheduling reconciliation during pending edits, failed refreshes, independent permission/PIN boundaries, sensitive expiry, nested Escape/dirty-form behavior and focus return. Panel screenshots are `nav-customers-desktop.png`, `nav-quotes-portrait.png` (390x844) and `nav-quotes-landscape.png` (844x390) under the ignored screenshots directory above. These fictional checks do not establish live API authorization, email delivery, RAMS or attachment-service behavior.

Jobs-primary daily and weekly checks verify that timeline/day columns use the removed label rail's space, while scheduled visit cards retain identity, staffing (including untimed assignments) and compact job menus. Jobs without a visit in the displayed day/week stay off the calendar and remain available in Resources. Off-week completion remains projected even when Resources repeatedly returns stale jobs. Coverage includes 1280x720, portrait and narrow layouts, short-card keyboard/pointer isolation, source-specific controls, removal confirmation, fit/scroll move/resize coordinates, scrolled quote-drop coordinates, and unchanged Teams/Plant axes and Resources. Related screenshots use `jobs-no-column-*.png` in the directory above. All tested saves are intercepted and update only fictional fixture data.

### Disposable local PostgreSQL scheduling checks

`tests\integration\db\schedule-member-removal-local-pg.test.ts` executes actual assignment/member RPCs and the backlog trigger, including held visit/assignment/resource locks and concurrent create/move rollback. Set `SCHEDULING_TEST_POSTGRES_URL` explicitly to a disposable loopback database whose name starts with `ffts_scheduling_test`; there is no fallback to application connection strings. The local database user must be able to create schemas and the test roles. The fixture creates fictional rows in a random schema and drops that schema afterward; it never applies migrations to application tables. Stop/remove only the dedicated local cluster you created when finished.

```powershell
$env:SCHEDULING_TEST_POSTGRES_URL = 'postgresql://local_test_user@127.0.0.1:55439/ffts_scheduling_test_review'
npx vitest run tests\integration\db\schedule-member-removal-local-pg.test.ts --maxWorkers=1 --no-file-parallelism
```

The `disposable-scheduling` project runs only this test and loads no application environment files. The loopback check rejects the application tunnel port 55322, URL parameters and non-test database names. Use only letters, digits and underscores after the required database prefix.

An absent/nonlocal/non-test target fails explicitly. These checks establish local PostgreSQL behavior, not production schema compatibility or authorization to deploy either migration.

- Never edit or delete a pre-existing row.
- Tag created records with the current `TESTSUITE-<timestamp>` run tag.
- Register every created record with cleanup helpers.
- Use fictional names, approved `@ffts.test` addresses, and `ZZ99` fleet identifiers.
- Skip a workflow when its isolated prerequisites cannot be created safely.
- Treat cleanup residue as a failed run; investigate the printed table/id pairs rather than broadly deleting production rows.

Generated reports and auth state are written under ignored `testsuite/reports/` and `testsuite/.state/`.

Scheduling smoke coverage includes the retirement of crew-offer controls. Meeting preview checks must preserve existing sample records and keep their test artifacts under `testsuite/reports/`.

## Workbooks pilot acceptance

Start the verified local development app and initialise the private pilot first. The online editing lifecycle requires the additive `supabase/migrations/20261217193000_workbook_private_run_drafts.sql` migration, applied by the authorised database owner using the migration guide. It creates user/run-scoped private drafts and Designer draft-version metadata, separate from official revisions; browser roles have no direct access. Do not apply it implicitly from tests or use hosted/client data.

Run `npx playwright test --config testsuite/config/playwright.config.ts --project workbooks-pilot` to create a synthetic four-item survey and exercise the office and assigned employee workflows. The journey leaves its quote, visit, workbook and issued attachment available for inspection, and writes screenshots to the Playwright test output directory. Then run `npm run testsuite:api -- testsuite/api/workbooks-reminders.test.ts testsuite/api/workbooks-schedule.test.ts`. Both database checks roll back their writes. The schedule check uses a completed browser fixture and skips if none exists.

### Online editing lifecycle acceptance

Run the focused local checks with `npx vitest run tests/unit/workbooks tests/ui/workbook`. Private autosave accepts incomplete answers and unfinished Designer labels. Confirm visible saving/saved/error/retry states, latest-input ordering during an in-flight save, per-user recovery, stale-revision/version conflict review and explicit discard. Private saves never submit, sign, advance, publish or replace official revision history. **Save to workbook** records official field answers and safety follow-up; Submit, Record unable to proceed and Publish remain explicit actions. Existing encrypted device/session recovery safeguards remain; this is not a new offline mode.

In the running development app, check desktop 1440×940, narrow touch 320×740 and short 844×390 viewports against neighbouring Workbook screens. Use long customer names/references. Complete the changed actions with a keyboard: worksheet Next/Previous, linked validation summaries (including repeatable, conditional, daily, stopped-work and completion controls), Designer publication errors, and recovery/leave dialogs. Verify section error counts, inline field feedback, focus return, pending/disabled controls, recoverable server failures retaining input, sticky-header clearance, nested scrolling and restored worksheet/scroll after reopening. New surveys must require a deliberate customer-site selection.

Exercise tab/run/template switching and internal links while dirty: Stay retains input; Save and leave waits for successful persistence; failed saves/discards stay in the editor; Discard and leave is explicit. Refresh/close use the browser's native confirmation, not an asynchronous custom save dialog. Back/Forward use the guarded dialog where the browser provides cancellable Navigation API traversal; older browsers cannot reliably guard same-document history traversal, so verify the target browser and rely on private/device recovery there. Dirty Workbooks also defer the shared deployment-version reload.

The pilot's successful assessment submission now waits for the exact advance response, checks its persisted `job-sheet` stage and performs a read-back before looking for Issue job sheet. It retains the earlier invalid-submission assertion and safety denials. The workspace also ignores superseded list responses and retains the committed run when a subsequent refresh fails. This distinguishes a failed transition from a rendering/reload problem; it does not establish the cause of an earlier Loading workbooks screenshot without a fresh browser run. Local component coverage does not replace database application, typecheck or these real-browser/visual checks.

### Daily safety follow-up acceptance

Run `npx playwright test --config testsuite/config/playwright.config.ts --project workbooks-safety --workers 1 --output testsuite/reports/safety-local/browser` and `npm run testsuite:api -- testsuite/api/workbooks-safety.test.ts testsuite/api/workbooks-schedule.test.ts` against the verified dedicated development app. A completed synthetic pilot journey and the online-draft migration above are prerequisites; the safety ledger itself needs no additional migration.

The safety browser journey creates uniquely named `TESTSUITE-safety-` workbooks and separately tagged visits with genuine operative assignments, using the existing synthetic pilot job as their source. It exercises device/server draft recovery, both safety outcomes, multiple failures, direct API and admin-override denials, normal job completion, keyboard submission, and desktop/mobile/short viewports. The browser fixture deletes only its exact owned workbook IDs, dependent history/events and tagged visits/assignments in a transaction; it leaves the source quote, visit and workbook unchanged. Unexpected issued outputs or delivered messages block cleanup. If interrupted, inspect the exact IDs reported by the failed test and use `cleanupSafetyRuns` from `testsuite/helpers/workbook-safety.ts` after confirming ownership. Do not broadly delete fixtures by prefix. API checks roll back all writes and cover reassignment, new visits and rescheduled-day independence.

Screenshots and browser results are under ignored `testsuite/reports/safety-local/browser/`. Focused unit coverage is `tests/unit/workbooks-safety.test.ts`, alongside the existing fieldwork and workbook-output tests.

## Site-contact acceptance

Run `npx playwright test --config testsuite/config/playwright.config.ts --project site-contacts --workers 1 --output testsuite/reports/site-contacts-local/browser` against the verified dedicated development app. The journey creates one uniquely tagged customer with a shared correspondence/billing address and two sites with different primary and billing contacts. It covers customer-form and inline site creation, validation recovery, persisted edits, site switching, legacy omitted/empty contact fields, deliberate quote overrides, saved quote/PDF snapshots and the linked site's current billing details. Screenshots and extracted PDF text are saved with the browser results.

The PO email preview is enabled by a read-only response projection of the synthetic draft, with mutations blocked. It does not send email or change the quote's workflow status. The test deletes only its exact owned customer and unissued draft quotes; unexpected operational records stop cleanup. If interrupted, inspect the printed run tag and call `cleanupSiteContactFixture` from `testsuite/helpers/site-contacts.ts` with that exact tag and creating profile ID. Do not broadly delete records by prefix or reset numbering sequences.

Focused regression coverage includes `tests/unit/site-contact-defaults.test.ts`, `tests/unit/customer-sites.test.ts`, the customer/quote form component tests, `tests/integration/api/customer-sites-create-route.test.ts` and `tests/unit/quote-pdf-defaults.test.ts`. Primary contact name and email each fall back independently to the customer. Quote contact/address fields remain saved snapshots; billing contacts currently come from the linked site's current record.

The December 2026 Windows verification used `npm run dev -- --turbopack` after the default Webpack development server repeatedly read an incomplete generated manifest before reaching API handlers. This is a local test-runtime workaround; no application compiler configuration or deployment was changed. The journey also covers mobile customer-history rows and verifies that PATCH tolerates creation tokens from older edit clients. Create requests retain their idempotency token; edit payloads omit it.

Saved manual contact overrides survive reopening and master-data refreshes. An explicit site change in a reopened quote currently reapplies that site's defaults because manual/default provenance is not persisted. The component regression records this boundary; changing it, or freezing billing contacts per quote, remains a policy decision for Matt.

## Confirmed Joe workbook feedback acceptance

Run the focused unit/component tests in `tests/unit/workbooks-joe.test.ts` and `tests/ui/workbook-hospital.test.tsx`, alongside the existing fieldwork, safety and output tests. Run development database tests with `npx vitest run --config testsuite/config/vitest.config.ts --no-file-parallelism testsuite/api/workbooks-joe.test.ts testsuite/api/workbooks-safety.test.ts testsuite/api/workbooks-schedule.test.ts`. These tests roll back their owned visits, staffing, settings and workbook changes.

The expanded `workbooks-safety` browser project verifies genuine solo staffing, editable A&E choices, legacy/Other answers, survey-to-day carry-forward, a signed reason-only stop with no office worksheet, reopening and the retained safety gate. It uses real development settings while preserving and restoring the original A&E list; concurrent list changes block restoration instead of being overwritten, and owned fixtures are still cleaned. It never invokes reminder delivery or sends messages. Fixture creation is one atomic statement; cleanup logs exact workbook and owned visit IDs. Do not reset numbering or delete broadly by prefix.

December 2026 evidence: `testsuite/reports/workbook-joe-local/`; browser screenshots use the desktop 1440×940, phone 390×844 and short 844×390 viewports. Command: `npx playwright test --config testsuite/config/playwright.config.ts --project workbooks-safety --workers 1 --output testsuite/reports/workbook-joe-local/browser`. The local development server uses the previously verified Turbopack workaround; no build or deployment is required.

## Workbook answer tiles acceptance

Run `npx vitest run tests/ui/workbook-answer-choices.test.tsx tests/ui/workbook-hospital.test.tsx tests/unit/workbooks-fieldwork.test.ts tests/unit/workbooks-safety.test.ts tests/unit/workbooks-joe.test.ts tests/unit/workbook-outputs.test.ts` for answer values, clearing, explicit outcomes, inherited read-only state, legacy values, Designer conditionals and failed-check tracking.

The existing `workbooks-safety` browser journey also covers native radio keyboard navigation, touch selection, reversal, conditional details, draft/reload, explicit job results, stopped/resumed work and server bypass protection. Run `npx playwright test --config testsuite/config/playwright.config.ts --project workbooks-safety --workers 1 --output testsuite/reports/workbook-answers-local/browser` against the verified dedicated development app. It captures desktop 1440×940, narrow phone 320×740 and short 844×390 screenshots, including long labels and matching Designer preview. All fixture ownership, settings restoration and exact-ID cleanup safeguards above still apply; preview interactions do not publish a template. The pilot journey selectors use the same accessible answer groups.

Evidence is under ignored `testsuite/reports/workbook-answers-local/`. After the online-draft prerequisite above, these checks need no additional migration or build and involve no hosted fixture, message or reminder delivery.

The Workbooks pilot journey opens a synthetic 600×400 PNG full screen, draws and saves a pen mark (screenshot `02-photo-markup.png`), then adds two custom risks and controls before the visit lead signs the assessment. It staffs only its new synthetic booking on the verified development target and removes that assignment by its returned ID during cleanup.

The safety test allows 45 seconds for the first Workbooks fetch and the pilot allows 45 seconds for the final quote lookup so a cold development server can compile those routes.

The site-contact journey waits for the server to reject an invalid email before checking the field, and allows 45 seconds for quote reads. The retired crew-offer check waits for the Scheduling action control after the initial document loads.
