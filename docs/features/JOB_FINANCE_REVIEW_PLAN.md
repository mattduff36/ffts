# Job finance review version

Owner request: 19 November 2026. The owner subsequently authorised the production migration and production deployment after green checks. Customer quote/invoice values must not be invented or overwritten; named customer records remain a separate reconciliation exercise.

## Scope and decisions

Extend Quotes, Reports and existing timesheet allocations. Keep customer acceptance staff-recorded for this version. Preserve workflow status independently from invoicing. Schedule dates must not start a job. Capture acceptance, actual start and completion dates. All report money is entered net of VAT; invoice requests are excluded from revenue. Gross profit is invoices less assigned costs, never quoted value less costs.

Add WIP at an end-of-day Europe/London cutoff and Completed Jobs for a completion-date range, with invoices/costs through the end date. Include late-entered invoices and costs by document/work date. Reports are restated when backdated documents arrive, not frozen month-end accounts. Export job summaries and invoice detail to Excel and CSV.

Keep dated quote snapshots from installation forward. Flag pre-installation history and missing dates rather than inventing them. Existing historical status/value data cannot guarantee accurate retrospective reconstruction. Group invoices and actual costs by quote thread so revisions retain financial continuity. Keep revision/variation commercial interpretation visible for review.

Provide actual job cost entry separately from chargeable quote line items. Reuse approved/processed/adjusted timesheet hours; retain existing equal allocation across multiple job codes and flag that assumption. Configure effective-dated average labour cost rates; missing rates leave gross profit incomplete. Do not also add old manual labour costs to calculated labour. Explicitly flag missing/unreconciled legacy project costs. Vehicle/plant/hire costs are manual actual amounts initially.

No-charge completion requires a reason, no existing invoices, and retains original value in history. Distinguish no-charge work from zero-value quotes whose pricing is missing or in attachments. Customer portal acceptance, Sage synchronisation, credit-note processing and frozen month-end closes are outside this first version.

## Implementation order and acceptance

1. Additive schema: dates, no-charge reason, quote financial history, actual costs, effective-dated labour rates; protected RLS and no anonymous write paths.
2. Workflow: acceptance/start/completion dates; explicit actual start; no-charge completion; thread invoice totals and atomic invoice entry with duplicate/concurrency safeguards.
3. Reporting: WIP/Completed calculation, dates, warnings, actual expenses, labour rates and traceable invoice exports; existing Reports UI.
4. Verification: focused calculation/API/permission tests, in-memory migration checks, typecheck and focused lint; apply migration only to verified dedicated development target if available. No application build without owner authorisation.
5. Review version: local commit, actual evidence and limitations, client walkthrough checklist and accurate email draft.

## Client walkthrough

Use development-only fictional scenarios: two partial invoices then final balance; invoice entered after cutoff with earlier invoice date; job completed after cutoff; price revision after partial invoicing; cost entered late; missing labour rate; multi-job day; full invoicing before completion; genuine no-charge completion; attachment-only zero value; allowed/denied finance access; Excel/CSV reconciliation.

Pleasley and Trent Vale need separate authorised hosted record review and source documents. Do not populate unknown values or treat client records as disposable fixtures.

## Checkpoint

Implemented in Reports → Quotes → Job finance review. Existing Quotes actions retain staff-recorded acceptance, scheduling and explicit actual start. Financial summaries include invoices from all versions; actual cost entry is independent of quoted selling prices.

Verification before release: 78 focused unit/API/migration/regression tests passed, application typecheck and focused lint passed, dedicated development migration and `db:validate` passed, desktop/mobile browser inspection and Excel download passed. A development-only scenario verified competing invoice submissions, two partial invoices plus the final balance (£1,000 total), £100 actual costs and £900 invoiced gross profit, no-charge billing and rejection of no-charge completion with existing invoices. Exact fictional fixtures were removed.

The financial/data review identified workflow/value snapshot separation, revision editability, explicit invoice write permissions, prior-version invoice requests and labour revision aliases. These were corrected and regression coverage added. The bounded follow-up found that revision inserts also needed to be financial-only snapshots; that correction and its regression tests passed.

Business dates may be supplied when first recorded; existing acceptance/start/completion dates cannot be overwritten through the review form. A reviewed correction workflow, expense reversals and credit notes are follow-up scope. Labour rates are append-only by effective date; entering a backdated rate intentionally restates historical calculations.

Release path: existing local finalise gate (including clean production build), approved additive hosted migration with schema validation, deployment to the already linked FFTS production project, then read-only production verification. Keep hosted credentials separate from development configuration. No GitHub push is implied by the deployment permission under the repository's explicit push wording rule.
