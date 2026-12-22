# Scheduling Implementation

This guide captures the Schedule Board product behaviour and deferred enhancements for Forest Farm Tree Services.

## Current behaviour

- **Enquiries** is available from the dashboard and as a board side panel under Scheduling access. Scheduling managers record intake and can assign an employee before booking. A quoting visit uses one `ENQ-` job and one visit, not a project or quote. Use Enquiries to book or rebook; staffing and conflict checks use the scheduling board. Remove any extra staff and plant before rebooking. Once booked, only the current visit crew and managers have access, not the original intake assignee.
- **Notes** (including existing gate codes) are office-only. Move approved instructions manually to **Additional information** for assigned staff. Neither field supplies customer quote text.
- Required survey templates are snapshotted when selected. Field staff open their enquiry from My Schedule or Enquiries and use **Save** or **Submit survey** in the shared Workbook editor. These are enquiry surveys, not job sheets or personal Workbook drafts. On hold retains the booking but suspends field access. **Complete enquiry** is explicit, including for office-only work without a visit, and requires every mandatory submission. Completion freezes collection.
- In the manager queue, **Awaiting quote** means complete without a link and **Quoted** means linked. Neither changes the enquiry's completion status. Search and queue selection remain in place when returning from details. With Quotes access, use the card link to open the overview, or follow the enquiry reference back from the overview. A linked quote stays with its source enquiry across revisions; if another manager links it first, review the refreshed matches before choosing again.
- **Completed** gives assigned staff read-only access to submitted, crew-visible survey answers. The office retains pricing and private attachments. New arboricultural enquiry surveys accept optional crew size and hours per work item. Existing snapshots are unchanged.
- With Quotes access, **Create quote** uses the saved site and editable submitted survey work items (or the request without a survey). Check customer copy, recipient, estimates and pricing before **Save and link draft**. Enter unclear durations manually; visit length is not job duration. Alternatively confirm **Link existing quote** by reference and job details. **Unlink** restores Awaiting quote without undoing progressed work. Both actions are audited.
- The office can read **Survey summary** and review outstanding checks for pricing. A review records the reviewer and time in the enquiry audit history. A linked draft with outstanding checks requires this review before sending or marking as sent. Review does not authorise work.
- Apply `20261222182500_enquiry_settings.sql` after both Enquiries migrations before enabling this version. The private history and estimates tables start empty. No estimator grants or enquiry types are seeded. Under Enquiries → Enquiry settings, administrators with Quotes access choose required workbooks per type and authorised field estimators. Once types exist, new enquiries must choose one. Existing records keep their requirements.
- A selected field estimator can enter a whole-job internal estimate for an active assignment. Office users need Quotes access. This does not grant permission to send quotes. Enter total estimated cost in pounds, on-site time and travel in whole minutes. Whole-job crew and on-site time take precedence in the draft. Travel, plant and cost are internal context only. No rates are assumed and selling prices remain editable.
- Site map opens OpenStreetMap only at the user’s request. An optional latitude, longitude pair replaces the address in that lookup. Never include gate codes in the address.
- `20261222161500_enquiry_release.sql` preserves booked bounds and assignment history, but ends occupancy at early completion. Before-start completion releases the full slot. Apply after the Enquiries schema and existing move/create assignment routines. The migration checks both routines before replacing their interval checks.
- `20261222133000_enquiries.sql` requires the existing scheduling assignment RPC, Workbook templates and photo versions. The server database role must own the private schema and the existing private Workbook photo storage must be provisioned. Attachments use private database storage (4 MB per file).
- Scheduling is visit-based. Employees and plant remain available for other non-overlapping visits on the same day.
- The original Resources/Calendar layout remains the default. Icon controls in the header select a per-user **Resources | Teams | Calendar** alternative without changing Daily/Weekly or the primary axis. Wide screens give Calendar the largest column; narrower windows stack panels with scrolling rather than shrinking the whole board. Teams scroll independently, and the original daily team strip has bounded height.
- Quick add uses two form columns when space allows, an internally scrolling body and a reachable action footer. Related job/visit/quote/placement dialogs are viewport-constrained.
- Existing unfinished jobs stay in Resources Jobs regardless of elapsed dates or estimated duration. Completed/cancelled jobs are excluded, including returned visits and quote candidates. Opening an existing job edits it; resource visibility never adds or extends visits, employee assignments or plant reservations. Existing unscheduled quote/project eligibility and stage filters remain separate.
- Removing a non-leader from a day team requires confirmation of all that employee's job assignments on that date. Cancel sends no request. A successful removal clears only that membership and those confirmed assignments; other employees, dates, visits and plant reservations remain unchanged. Overlapping pending team, employee, job or visit changes must finish first. A changed assignment set requires refresh and renewed confirmation.
- Safe member removal requires the owner-reviewed migration `20261105120000_schedule_team_member_assignment_removal.sql`. It is service-role-only and atomic, retaining existing leader/settings locks and verifying the assignment set under locks. Assignment/resource-day/visit contention fails promptly with an explicit conflict and rolls back membership rather than waiting in an inverted lock order. A missing RPC is an explicit conflict, not a membership-only fallback. Disposable local PostgreSQL tests cover real create/move/backlog-trigger contention; production inventory and migration approval remain separate steps.
- `20261105121000_schedule_assignment_move_column_qualification.sql` qualifies employee/plant resource columns in the existing move RPC to avoid ambiguous output-variable references under PostgreSQL's default PL/pgSQL policy. It does not alter assignment conflict rules or extend bookings.
- Resources Jobs uses the board's shared job normalization (including tags, customer/site and sequence) and deterministic paginated loading. Job edits/removal project into both board and Resources caches, retaining the overlay until each query independently confirms the change.
- Managers can create quoted work from the board, reserve Project Numbers, place open Projects onto the calendar, and use **Quick add** for emergency jobs.
- Quick add creates a formal Project Number, schedule job, and timed visit in one step for an existing customer/site. No quote or RAMS document upload is required. Failed creates must not leave a visible card after refresh; the Project Number allocation is validated against the manager's five-digit series before insert.
- Project and job numbers are five-digit owner ranges with two-letter initials: Joe `1xxxx-JC`, Matt `8xxxx-MD`, sample data `9xxxx-SD`. Series below 10000 are rejected.
- Compact header actions reveal their labels after a short hover/focus dwell and keep those labels primed for a few seconds so the next click is not icon-only.
- Resource cards expose a dedicated drag handle for touch-first drag-and-drop. Selecting a visit and tapping a resource remains supported.
- Daily team buckets (default five, up to ten via Settings) let managers assemble an organisation-shared crew of up to six employees, including a standing team leader, for the selected date, then drag the whole bucket onto a timed visit. Leaders persist in settings and are implicit members every day. Employees appear in Resources or a bucket, never both. Conflicted people are skipped and reported; the bucket stays filled. This is independent of org team filters.
- When a bucket has no standing team leader, the first added member becomes the display name with an `(auto)` suffix, for example `Paul B's team (auto)`.
- Settings saves require `20261028101000_schedule_team_settings_safe_delete.sql`: it explicitly scopes replacement of standing leaders so database safe-update checks do not reject the save and roll back the visible team count. Apply through the approved migration procedure; the migration does not change saved settings itself.
- Daily view: **Copy teams** sits on the left of the instruction row; calendar display-mode controls stay on the right of the same row. Copy adds another date's crews onto the selected day without changing standing leaders in Settings.
- Board mutations update the local cache immediately and reconcile with the server in the background.

## Employee My Schedule

- `/scheduling/my` is a mobile-first, read-only daily job list. It opens on today in Europe/London; the date picker and previous/next day controls preserve the selected date in `?date=`. An expandable week overview retains weekly navigation and assignment counts.
- Timed jobs are chronological; day-level work is labelled **Time to be confirmed**. Cards show saved job/visit instructions, assignment notes, address/directions, visit status, allocated plant (including asset identifiers), and crew assigned to the exact same job/date/visit.
- Customer contact name, phone and email come from the linked customer, explicitly labelled **Customer contact**. Linked site name and notes come from the existing customer site. Missing information is omitted; no contact is assumed to be on site. Commercial customer notes and prices are not exposed.
- The self endpoint retains scheduling permission checks, uses only the authenticated user, scopes visits and related resources to their assignments, omits cancelled/queued/missing visits and cancelled jobs, and preserves completed history. Responses are private/no-store. Query cache keys include the user and week, with no previous-user placeholder data.
- Refresh and retry remain available; a failed refresh labels retained data as potentially out of date. This is an online view, not an offline job pack or a work-completion workflow.

## Optimistic mutation contract

- The manager board renders each confirmed scheduling action from an in-memory operation ledger before its network request resolves. The ledger projects over React Query's latest server data, so a refetch cannot hide pending work.
- Assignment create/move/delete/restore/override and day-team-to-visit go through one mutation coordinator. Admission always projects a valid later intention. Persistence is queued only when exclusive business claims overlap an in-flight command.
- Assignment persistence coordinates by `resource_type + resource_id + work_date`, matching PostgreSQL advisory locks. Two employees on the same job do not block each other. Shared job/visit claims do not exclusive-lock sibling assignments.
- Additive creates stay additive. Repeated unsent moves of the same assignment coalesce to the latest target and keep the original request ID. An executing move plus a newer move keeps the newest projection and queues a new request ID.
- Ambiguous TypeError/5xx failures keep the projection and retry the same request ID with bounded backoff. Genuine 409 conflicts are not swallowed.
- Board, Jobs queue, resource availability, and plant-unavailability changes are projected together. Numeric employee-capacity totals remain server-authoritative because the board does not contain the complete shift and absence basis needed to calculate exact totals locally.
- Confirmations remain safety gates. Visit-return dialogs open immediately, but their final action remains disabled until the authoritative fingerprint and assignment count are available.
- Successful responses replace provisional IDs and fields with authoritative entities. Reconciliation is scoped to the affected week or sidebar query and never blocks the initiating interaction.
- A rejected or stale request removes only its own operation. Concurrent successful or pending changes are preserved; whole-board snapshot rollback and broad scheduling-board invalidation are prohibited.
- Cross-tab optimistic state is intentionally not shared. Other tabs converge when their server data is refreshed.
- Assigning a resource onto a still-provisional `optimistic:*` visit remains deferred. The current wait toast and client ID guard stay in place.

## Assignment idempotency

- Client assignment mutations mint a stable `request_id` when the logical command is created and reuse it across retries.
- Server wrappers `create_schedule_assignment_v2`, `create_schedule_assignments_bulk_v2`, `move_schedule_assignment_v2`, and `delete_schedule_assignment_v2` follow the visit-transition pattern: request-id advisory lock, input hash, stored result, exact replay, and `REQUEST_ID_REUSED` on changed input.
- These wrappers call the proven v1 overlap/move functions. They do not take a second resource-day advisory lock. If a v2 RPC is missing, the API falls back to v1.
- The `schedule_assignment_mutation_requests` table has no foreign key to assignment rows, so delete replay survives the deleted row.
- A development-only delay can be injected with `NEXT_PUBLIC_SCHEDULING_MUTATION_DELAY_MS` when `NODE_ENV=development`.

## Future Enhancements (Deferred)

These ideas are intentionally deferred and must not be treated as current scope:

- Expanding team-bucket editor and leaders on extra teams 6–10.
- Saved team templates and standing multi-day crews for emergency call-outs.
- Weekly-view team buckets.
- Cross-tab realtime schedule synchronisation.
- Dependent optimistic commands that assign onto a visit that still has an `optimistic:*` ID.
- Full decomposition of the Schedule Board monolith beyond the Quick add dialog, day-team buckets, and cache helpers already extracted.

## Related files

- Board UI: `app/(dashboard)/scheduling/components/SchedulingManagerBoard.tsx`
- Compact header controls: `app/(dashboard)/scheduling/components/ScheduleCompactControls.tsx`
- Copy teams: `app/(dashboard)/scheduling/components/ScheduleCopyDayTeamsControl.tsx`
- Quick add dialog: `app/(dashboard)/scheduling/components/ScheduleBoardQuickAddDialog.tsx`
- Cache helpers: `app/(dashboard)/scheduling/components/scheduling-board-cache.ts`
- Persistence: `supabase/migrations/20260810214500_schedule_board_quick_add_v1.sql`, `supabase/migrations/20260901170000_schedule_day_teams.sql`, `supabase/migrations/20260901210000_schedule_assignment_mutation_requests.sql`, `supabase/migrations/20260920133000_quote_project_reference_owner_ranges.sql`
- Mutation coordinator: `app/(dashboard)/scheduling/components/scheduling-mutation-coordinator.ts`, `app/(dashboard)/scheduling/components/scheduling-mutation-claims.ts`
- Day teams UI: `app/(dashboard)/scheduling/components/ScheduleDayTeamBuckets.tsx`
- Day-team names: `lib/utils/scheduling-day-teams.ts`
- Sample data: `docs/guides/SCHEDULING_SAMPLE_DATA_RUNBOOK.md`
