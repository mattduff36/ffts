# FFTS interface guide

## Start with the screen people already use

FFTS is an operational tool. Office staff scan references, dates, staffing and exceptions across dense screens. Keep that information in a stable order as jobs change state. Use the app's inherited typography, existing field labels, spacing and date formatting. Use the shared primitives in `components/ui`, the theme in `app/globals.css` and the nearest working component as the source for implementation. Module accents vary. A RAMS action inside quote details belongs visually to Quotes, and a booking action on the board belongs to Scheduling.

## Scheduling

- Use `app/(dashboard)/scheduling/components/scheduling-control-styles.ts` for board controls. Its primary action uses emerald with dark text. Outline and ghost variants provide secondary actions. These variants include hover, focus and disabled colours for the dark board. Use the existing variants directly so updates flow through to new controls.
- Preserve the visual distinction between job, employee, plant and team colours. Give a booking or revisit stage a readable text label. Team colour already carries meaning on this board.
- Follow `ScheduleJobDialog.tsx` for long operational forms. It uses a titled dialog, grouped fields, a viewport-limited scrolling body and a sticky action footer. Keep Cancel and the primary action reachable on short screens. For compact controls and contextual help, use `ScheduleCompactControls.tsx`. Give icon-only buttons an accessible action name.
- Keep a booking visible and understandable before staffing. Show its reference, date and time once saved. Preserve the selected day and the user's place on the board. Provide a keyboard- and touch-operable route for any new action also offered by drag and drop.

## Quotes, search and notifications

- Follow `app/(dashboard)/quotes/components/QuotesOverviewTab.tsx` for search and labelled outline badges. Keep the commercial and scheduling states separately named. Place a revisit action beside the job it affects. An undated revisit should read “Revisit required” and accept an empty date until the user books it.
- Follow the existing RAMS panel and acceptance dialog for manager selection, pending feedback and completion. Use an explicit verb such as “Request RAMS”. After a successful change, show the persisted state in the quote. A toast can acknowledge the action while the record remains the place to check it.
- Reuse the surrounding screen's search field and clear behaviour. Keep the query on a failed request or empty result. Distinguish loading, no matches and a load error. For alerts, use the existing notification presentation and email template conventions, with a quote reference and a direct action.
- During a save, prevent duplicate submissions and give the action a visible pending state. Keep entered values on recoverable errors, identify the field or conflict and explain how to proceed. When a dialog closes, return focus to the invoking control or the next logical action.

## Acceptance for changed screens

1. Compare the changed screen with its existing neighbour in the running development app. Check a desktop board, a narrow touch viewport and a short dialog viewport as applicable. Use representative long references and customer names. Check for clipping, hidden footer actions and unintended page scrolling. Timeline scrolling belongs inside the board.
2. Complete the changed action with a keyboard. Inspect focus, visible labels, pending and disabled states, error recovery and the final state after refresh. Check button, field and badge legibility on the actual module background.
3. Use the focused component tests for the affected patterns. The existing `tests/ui/components/scheduling-control-styles.test.tsx` checks board control classes and `tests/ui/components/ui-standardisation.test.tsx` checks shared dialog and view helpers. For a workflow spanning Quotes and Scheduling, verify the result on both screens. Record the viewports and interactions actually checked and disclose any surface that could not be exercised.
