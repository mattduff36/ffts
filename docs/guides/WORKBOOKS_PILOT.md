# Private Workbooks pilot

Open /workbooks in the signed-in FFTS production app, or in the verified local development app on port 4000. On production, open Designer to see the starter survey or open a saved customer site and choose Site surveys to start field work. The production migration creates only the private server-managed schema. Production uses real FFTS identities, starts with no jobs or events, and checks due inbox reminders at 07:30 UTC. Preview deployments keep Workbooks disabled. The fixture setup and browser checks below are development-only.

| Stage | Deliverable | Running UI and UX acceptance |
| --- | --- | --- |
| 1. Designer | Edit, preview and publish a frozen template version. | Desktop and phone, keyboard reordering, branch preview, invalid field and focus recovery. |
| 2. Survey | Capture site, repeated items, photos and quote mapping. | Check long site names, numeric inputs, gallery, required errors and draft recovery. |
| 3. Visit | Assign a visit and complete its day assessment. | Check readiness, outstanding checks, narrow-screen actions, acknowledgements and reassignment. |
| 4. Job sheet | Complete items, record sign-off and flag a revisit. | Check partial completion, persisted outcome, keyboard and touch controls and issue layout. |
| 5. Rules and reports | Preview rules, persist follow-ups, select report audience and export. | Inspect report pages, filters, internal/customer differences, reminder outcomes and duplicate protection. |
| 6. Acceptance | Run the full synthetic job and a second template. | Compare desktop and mobile screenshots against DESIGN.md, exercise roles, failures, refresh and repeated submissions. |

Perform the review on each integrated stage. Capture the screen after the interaction, inspect the image, fix defects and repeat affected checks. An unchecked case remains outstanding. Use editable pilot defaults until Joe confirms vocabulary, safety decisions, audience, deadlines, recipients, sign-off and connectivity requirements.

## Running the private pilot

Use the existing development tunnel, development credentials and local FFTS server. Run `npm run dev:workbooks:setup` once per private database, then `npm run dev:workbooks:reminders` in a separate terminal while demonstrating due reminders. The watcher checks every minute and can be restarted. Visit `/workbooks` and choose **Start site survey** at **Willow Field demonstration site**. Access requires an FFTS development account. The private schema is deliberately outside the hosted migrations and exposed database API.

1. In Designer, duplicate the survey or build another template. Preview branching, edit field audiences and publish a version. Existing work retains its original questions.
2. Complete a survey, using repeated work items and captioned photos. Review the commercial lines, then create a native draft quote or link an eligible quote.
3. Book a visit, assign the pack and open it as the assigned crew lead. Record day conditions, wildlife checks and any changed risks. Manager review can be required. A changed visit date requires a fresh assessment.
4. Complete the items and record sign-off and outcome. Further work can be flagged before its return date is known. Native quote revisit tracking also requires an eligible quote scheduling state. When a separate return visit is booked, create its linked assessment pack.
5. Open Reports and rules. Compare crew, customer and internal documents, download a PDF, attach a permitted version to its quote, or save an operational report and export the rows to CSV or Excel. Under Follow-ups, administrators can choose office and plant recipients. Due notifications go to the development FFTS inbox.
6. Review as both office and crew. Try resolving a follow-up and reopening an issued PDF. For changes to a completed job, use the correction workflow so the previous issued version remains available.

## Stage review evidence

| Stage | Observed in the running app |
| --- | --- |
| Designer | Desktop, phone and short landscape view. Keyboard reorder, validation focus and branch preview exercised. Corrected blocked buttons and draft selection. A second equipment handover template was published twice and retired. |
| Survey | Created four work items, used the photo and caption controls, saved and reopened the survey, and created a real development quote. Reviewed long labels, repeated controls and the mobile save bar. |
| Visit | Assigned the dated pack to an employee, checked crew scope, recorded wildlife observations and tested stale-save rejection. A separate rollback test exercised rescheduling and cancellation. |
| Job sheet | Completed four per-item results and retained an undated further-work outcome. Inspected both layouts and corrected the narrow-screen action bar. |
| Rules and reports | Fixed action contrast, ambiguous select labels and off-screen validation. Inspected the generated PDF, downloaded matching CSV and Excel rows, saved a custom report, and verified that repeating customer issue reused the native attachment. |
| Acceptance | Used authenticated office and employee sessions against the private database. Checked the complete survey-to-document journey, follow-ups, role denials, and desktop and phone screenshots. A database test delivered a due inbox reminder twice and verified a single message, with future and dismissed events excluded. |

## Pending decisions for Joe

Confirm the wording and permitted answers for access, wildlife and other site risks, who must review an assessment or changed conditions, what counts as customer sign-off, and which fields and photos can appear on each report. Confirm reminder recipients, lead times and non-working dates, and whether crews need to start work offline on a shared device. Templates, field audiences, document layouts, routing and reminder rules have editable pilot defaults. The pilot uses browser draft recovery; fully offline working, real-device camera acceptance and external delivery remain outside the verified pilot.

## Daily safety follow-up

Failed daily checks are retained against their visit, date and risk in the existing workbook JSON and revision history. The server appends the original failure, controls, office discussion, outcome, authenticated responsible user and timestamp; clients cannot replace that history. Changed answers, hidden conditional questions, refreshes, reassignment and result overrides cannot dismiss a saved unresolved check. The assigned visit lead records a documented passing reassessment for each current-day failure before normal sign-off. A repeated failure requires a fresh resolution. Earlier-day failures remain visible without supplying answers or approvals for a new day.

Safety actions are derived from these records for the crew and existing office/owner permissions. They appear in Follow-ups and Open site checks, cannot be dismissed with the generic Resolve action, and do not create notification events or bookings. Internal and crew outputs include the safety audit; customer output excludes the discussion and risk history.

If work remains unsafe, the assigned lead can select Job incomplete and record a separate signed stopped-work record with a reason. Office discussion is optional; stopping does not require completed daily checks, a full follow-up worksheet or an attempted reassessment. It is also available before a failed check has been saved. Every open check retains its history and gains an authenticated stopped-work entry; stopping never resolves a check. The visit reads Unable to proceed, retains its open checks, and cannot be overridden to a completion or invoice-ready result. An office correction with a reason reopens the assessment; the safety gate still applies and the last signed Job incomplete result remains linked until a new result is signed. Existing manual admin reminders remain available. No invoice, notification or return booking is created by the stopped-work outcome.

The free-text controls, office advice and outcome remain editable drafts until recorded. Joe permits lone working; final declaration wording, hospital names and monitoring/escalation details remain pending. No schema migration is needed.

## Confirmed daily assessment changes — December 2026

The booked operative list comes from Scheduling for the visit and day. The assigned workbook lead must actually appear on that booking to submit a normal assessment. A sole operative records zero other operators and signs their own assessment; a larger booked crew cannot omit the other operators' declarations/signatures by entering zero or supplying forged roster data. Existing risk-specific checks and declarations are unchanged. A staffing change after submission clears the current assessment/signatures and returns the active visit to assessment, retaining history and unresolved safety checks. Issued and stopped records remain historical records.

Managers edit the initially empty A&E list under Reports and rules → Daily checks. With no list, the existing free-text input remains available. With a list, Other requires free text before submission. Answers remain text snapshots: editing/removing choices does not replace saved survey answers, daily edits or survey carry-forward. Historic text outside the list appears under Other with its original value. No hospitals have been supplied as application defaults.

## Proposed lone-worker check-ins — not implemented or enabled

Existing Workbooks reminders can provide inbox presentation, recipient routing, deduplication and links. Their due value is a date, each event is delivered once, production currently checks daily, and inbox delivery respects notification preferences. They cannot establish reliable hourly monitoring as they stand. A timestamped check-in session/ledger and a frequent monitored scheduler would be needed; no existing automation is changed by this stage.

1. **Start:** after the normal assessment, the operative explicitly starts a session for this visit/day. A named office owner accepts responsibility, with a named backup and covered hours. Display the last server-confirmed check-in, next deadline and office contact. Joe's suggested hourly interval is a proposal, not a configured deadline.
2. **Check in:** a prominent “I'm OK” action records the authenticated person and server receipt time, then shows the next agreed deadline. Keep every expected, received, late and missed check-in in history; duplicate retries must not create duplicate events.
3. **Missed or offline:** a missed deadline remains visible to the office until someone acknowledges and records the agreed contact/escalation action. An offline tap shows “Pending — office has not received this”; it must not reset the server deadline. Reconnection records both device time and receipt time without erasing an earlier missed check-in. Agree a phone/contact fallback before work where signal is unreliable.
4. **Shift end or stopped work:** explicitly check out, with server confirmation and office acknowledgement of any outstanding concern. Completing a job sheet or recording unsafe work must not silently clear a missed check-in or imply the operative has left safely. No automatic cancellation, rebooking or invoice action.
5. **Decisions before implementation:** interval and grace period, operating hours, primary/backup office ownership and handover, delivery channel and receipt expectations, missed/offline contact sequence and escalation deadlines, and who can close an unresolved session. Agree how scheduler/delivery outages are made visible. Final declaration wording remains unchanged.
