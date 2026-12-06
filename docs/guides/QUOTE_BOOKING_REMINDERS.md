# Overdue quote bookings

The daily 07:15 UTC booking reminder checks latest active accepted quotes on England and Wales working mornings. The existing approaching-start-date reminder runs separately. Missing holiday data fails the run before delivery. The booking reminder obeys each manager's Quotes in-app and email preferences.

## Rollout and backlog

Apply the quote scheduling state and booking reminder migrations before enabling the cron. The settings row's accepted_from timestamp defaults to migration time. Before enabling historical acceptances, request /api/quotes/booking-reminders-scheduled?preview=1 using the configured cron bearer secret. This read-only response reports overdue, historical and missing-manager counts. On non-working days it previews eligibility as of the preceding working morning. The office decides whether to include earlier acceptances. Retain the migration timestamp unless that change is approved. To include an approved cohort, set accepted_from on the singleton row to the agreed UTC timestamp.

## Delivery and recovery

The job processes up to 50 eligible quotes per invocation and prioritises unattempted rows. Reinvocation continues the queue. In-app message and recipient creation commit together. Email has a durable per-thread claim. A confirmed provider rejection remains eligible for retry. An uncertain provider response or a delivery process that stopped after claiming requires reconciliation before retrying. A nonzero issue count or a failed run returns HTTP 503. Inspect the restricted quote_booking_reminder_delivery table for missing recipients, rejected deliveries and outstanding claims. After checking provider delivery, mark an outstanding email sent if confirmed, or pending only if confirmed unsent. Fix missing managers in Quotes. Never reset a delivered in-app notice to retry email.

On verified NAS development, this reminder delivers only to the local Mailpit catcher on port 55324. It does not need an external email credential. Open the captured message there to exercise its quote link. Hosted delivery uses the existing quote sender configuration and public app URL.
