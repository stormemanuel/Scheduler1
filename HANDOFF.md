# ELS Scheduler handoff

## Repository and working environment

- Repository: `stormemanuel/Scheduler1`, app folder: `ELS562` (Next.js 15.3.8 / TypeScript / Supabase).
- Workspace used in this conversation: `/workspace/Scheduler1`; run app commands in `/workspace/Scheduler1/ELS562`.
- Local branch was `work`; completed changes were pushed with `git push origin HEAD:main` at the user's request. Latest application commit at handoff: `27f31a5`.
- Check current git status and remote history before editing; do not overwrite later work.
- The selected Cloud environment may start again in the next chat. Use its available runtime guidance and wait for readiness when needed. Temporary tooling under `/tmp` may not survive.
- A new chat must be attached to this repository and a Cloud environment to access the app workspace. Repository attachment is not the same as an authenticated live Supabase or deployment connection.
- No secrets belong in this file, commits, logs, or chat. No live database writes or actual contractor messages/emails were performed while developing the recent features.
- Production builds passed locally. A successful push is not proof that the hosting deployment has completed. Live production behavior and Ty's actual PO were not inspected directly.

## User and workflow preferences

The user wants concrete fixes, clear mobile-friendly UI, and completed work rather than plans. They have repeatedly requested pushing completed, tested changes to `main`. Explain meaningful progress, avoid repeated confirmation questions, and keep final replies short with exact UI paths.

Do not send real texts/emails or change actual contractor financial records just because a feature has been developed or a test fixture has passed. Actual sending needs an explicit instruction. Do not silently rewrite previously issued/approved POs or erase approval history.

## Immediate context / what still matters

### Ty's ASH overtime and PO

The user reported Ty's PO did not include OT added in Events → Changes. They identified the event as ASH, but did not clarify whether they meant an already-issued PO or a new preview. We found and fixed a stale client draft path.

Latest commit `27f31a5`:

- PO preview, save and batch send reload current event payroll data.
- Cached day amounts are rebuilt when Events hours/rates/premiums change.
- Separate fees, deductions and day notes are retained.
- Added **Refresh hours from Events** next to the PO actions.
- Added a notice when the current draft total differs from the saved PO total.
- Batch send fetches event data once, prepares verified revisions, then uses the existing version-checked send flow.
- A failed source refresh blocks saving/sending an old PO amount.

**Ty's actual live PO has NOT been revised or resent by the assistant.** Last instructions to the user, after deployment: **Payroll → ASH → Ty → Refresh hours from Events → Save Purchase Order revision → Send selected PO**. Existing PO review tokens stay stable across revisions; downloaded old PDFs remain old files. Preserve the existing revision/review behavior.

### Events estimated payout is still incomplete

The user asked whether the **Estimated payout** at the top of Events includes all OT. We inspected it and answered **no**. This was a question, and no fix was implemented for that header.

In `app/events/events-client.tsx`, the `estimate` memo still uses `rateForCall()` (standard half/full day rate) × assigned count (or needed count when unassigned). It does not use per-assignment OT/DT/hourly/cancellation calculations. Payroll uses the richer saved calculations. Do not claim this Events header has been fixed. If the user requests it, use the same financial rules as Payroll and retain the intended treatment of open positions.

## Recent completed changes (all pushed to main)

- `5d9a2fd`: Invoice/custom event message editing.
  - Send Schedules and Reminders now has **Invoice request / custom message to scheduled techs**.
  - **Write a custom message** clears and focuses the editor; **Select all message text** allows replacement.
  - **Select all techs → Queue message to all N techs**, or choose individual recipients.
  - Local editor state prevents typing/backspace from rerendering the large event/queued-message list.
  - Draft is retained on queue failure. Normal due-now queue/Shortcut behavior remains; no actual messages were sent by development tests.
  - `lib/ui/event-message-editor.tsx`; caller and `queueEventInvoiceMessage` in Events client.
- `51abffe`: Higher hours after applying OT was a double-preview display problem.
  - User example: Caelan should show 13, but top showed 16 while the saved entry underneath was correct.
  - A successful person's row updated while still selected in a bulk save, so the preview added the same 3 hours again.
  - Separate saved shift hours/applied OT-DT/proposed extra/end-if-applied columns; suppress preview while saving; deselect each successful person immediately; clear the extra-hours field after full success, retain failed selections/amount for retry.
  - No actual saved hours were altered to repair the display.
- `2c0cb30`: Edit applied OT/DT after crew area swaps.
  - **Changes → Add overtime / double time → Applied OT / DT → Edit entry**.
  - Edit hours, OT vs DT, and note; 0 hours removes that entry's added time/pay.
  - Keeps other entries, shift identity and historical revisions; shows current booth and original recorded booth.
  - New ledgers support edits to earlier entries without losing later premiums; older entries are reconstructed when possible.
  - Stale source/entry checks, conflicts and protected audit records; pending rate-only edits are not treated as confirmed pay until finalized.
- `444e426`: Hourly out times and hourly half-day extensions.
  - **Changes → Hourly out time**: individual end time, explicit same-day/next-day selection, optional note.
  - **Half days — can stay / extend** also offers **Extend [name] with hourly pay** at the chosen end time, alongside the full-day extension.
  - Preserve individual start time, use `day_type: 'hourly'`; payroll and client billing estimates use existing rates/break/OT rules.
  - Logs survive later assignment removal. Older OT snapshots are not reused over a later hourly conversion.
- `030d2c3`: Half-day **Can stay: Yes / No** selections now autosave, with Saved status and failure/retry feedback. Previously changing the dropdown only changed a local draft and required a separate Save button. Notes still have an explicit **Save stay note** button.
- `8aff7ca`: **Delete Event** moved off the event overview into **Edit Event**. Named, irreversible-delete confirmation happens before the DELETE request. Cancel makes no request; failure retains the event/editor; success closes the editor. Owner/admin permissions remain.
- `a8a84d9`: Bulk OT and DT.
  - Select multiple people; add extra hours as OT 1.5× or DT 2×.
  - Each person's end extends from their own current end, including midnight.
  - Explicit approved premiums, no duplicate forecast premium, payroll/PO breakdown and printable invoice log.
  - Partial failures identify unsuccessful people; retry only those.
- `6b6820f`, `97dcb96`: Paid 24-hour cancellations.
  - **Changes → 24-hour paid cancellations**; full agreed shift pay: half-day pay for a half day, full-day pay for a full day.
  - Record cancellation payment with **Canceled within 24 hours** label, not worked hours; no automatic worked OT or client charge.
  - Retain original assignment/audit for pay, reopen booking capacity, allow a separate replacement, preserve other dates.
  - Preview plus user attestation; no automatic whole-job payment.
  - Existing DB constraints rejected both cancellation spellings. Compatibility uses accepted existing inactive statuses (`cancelled`, `canceled`, `removed`, `declined`, `no_show_replaced`) with the protected cancellation snapshot identifying actual paid cancellation. Never introduce an unsupported assignment status casually.
- `a1d1004`: Original half-day availability/full-day extensions and Changes view.

Earlier existing features include crew-area swaps preserving each person's custom times, alphabetical attendance/checklists, not-back-next-day print references, day/booth crew lists and dividers, and NMR PDF imports. Read existing code/tests before changing these.

## Architecture and financial invariants

- Main Events UI: `ELS562/app/events/events-client.tsx` (large file; keep changes focused).
- Assignment actions: `app/api/assignments/[id]/route.ts`.
- Changes helpers/UI:
  - `lib/half-day-changes.ts`, `lib/half-day-change-server.ts`, `lib/ui/half-day-changes-panel.tsx`.
  - `lib/overtime-changes.ts`, `lib/overtime-change-server.ts`, `lib/ui/overtime-changes-panel.tsx`.
  - `lib/hourly-out-changes.ts`, `lib/hourly-out-change-server.ts`, `lib/ui/hourly-out-panel.tsx`.
  - `lib/paid-cancellation.ts`, `lib/paid-cancellation-server.ts`, `lib/ui/paid-cancellation-panel.tsx`.
- OT/DT, hourly and cancellation records use protected JSON audit notes in `assignment_notes`; generic note endpoints cannot forge/delete these.
- OT/DT ledgers contain original base pay/end, stable individual entries, cumulative approved premiums and revision metadata. Snapshot application must match the current individual times; later hourly conversions delimit older OT series.
- Swap helper `lib/crew-area-swap.ts` keeps assignment IDs/crew identity and materializes original effective times/day type when changing sub-call. OT follows the person, not the destination call defaults.
- `lib/payroll-data.ts` builds actual payroll calls using individual times/day types and saved financial notes. Preserve distinctions between crew pay and client billing.
- `lib/payroll-calculations.ts` handles existing rate matching and estimates. Explicit Changes OT/DT must not be counted again as forecast OT in payroll/PO.
- PO editor: `app/payroll/payroll-client.tsx`.
  - `purchaseOrderDraftFor`, `purchaseOrderSourceKey`, `purchaseOrderDraftFromEvents`.
  - `fetchAndStorePayrollEventDetails`, `refreshPurchaseOrderFromEvents`, `savePurchaseOrder`, `sendPurchaseOrders`.
- PO persistence/delivery/revisions: `app/api/payroll/route.ts` and existing review routes/helpers.
- Do not erase/change previously approved financial documents automatically. Save a revision and use the normal send/review flow.
- Existing queue safeguards: `invalidateShowScheduleStatus`, `recordRemovedAssignmentsAndCancelQueue` in `lib/supabase-server.ts`. Queue status schema compatibility matters; old deployments reject newer enum/check values. Historical sent messages must remain intact.
- Events refresh uses `eventAssignmentRevisionRef` to prevent old in-flight reads overwriting newly saved assignments/notes. Preserve that guard.

## Verification and useful commands

Run commands from `ELS562`. Latest relevant change passed:

- `node tests/po-events-refresh.cjs`: actual client functions with mocked network; stale ASH/Ty PO, fresh OT and reductions, preserved fees/deductions/notes, source failure/removal blocking, explicit refresh, intentional unchanged-source edits, batch fetch once and version-checked send ordering.
- `node tests/payroll-persistence.cjs`: 22 checks passed.
- `node tests/purchase-order-review.cjs`: 20 checks passed, no live mail.
- `npm run build`: passed production build after the latest application change.

Other recent regressions:

- `tests/invoice-message-browser.cjs`: real app CSS, 240 crew/500 queue messages, backspace scroll/focus retention, no full event rerender per keystroke, exact custom body/all or selected recipients, one recipient per person, retry, reset.
- `tests/overtime-hours-browser.cjs`: Caelan 10 + 3 = 13; never previews 16 during/after save; partial batch behavior.
- `tests/edit-overtime.cjs`, `tests/edit-overtime-browser.cjs`: old OT entries after an actual area swap, edits and zero removal, preserved later DT, correct payroll/PO amounts, stale/conflict/failure safeguards.
- `tests/overtime-changes.cjs`, `tests/overtime-changes-browser.cjs`.
- `tests/hourly-out-changes.cjs`, `tests/hourly-out-browser.cjs`.
- `tests/half-day-changes.cjs`, `tests/half-day-changes-browser.cjs`.
- `tests/paid-cancellation.cjs`, `tests/paid-cancellation-browser.cjs`.
- `tests/crew-area-swap.cjs`, `tests/delete-event-browser.cjs`, `tests/invoice-text-timing.cjs`.

Browser scripts use Chromium at `/usr/bin/chromium` and temporary dependencies (last location `/tmp/els-ot-browser/node_modules`, esbuild + playwright-core). Many accept `BROWSER_TEST_MODULES`. If missing, install into a writable temporary prefix/cache rather than exposing or changing secrets. These fixtures mock delivery/database operations and do not send live contractor messages. Some tests extract real TypeScript functions into a VM; update mocks/dependencies when modifying imports.

Do not repeat all tests for every small change. Run checks relevant to the change; complete a production build when shipping code.
