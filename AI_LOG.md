# AI Assistance Log

- **Feature:** F1: Close a group (close and reopen)
- **Branch:** `feature/halhilfy-final`
- **AI tools:** ChatGPT (planning), Claude Code in the Codespace (implementation, testing, review and documentation)

## How I worked with AI

- **Phases with review stops.** I gave Claude Code one phase at a time. Each request set restrictions (for example: don't commit, don't change `.devcontainer/` or existing migrations, don't touch the database, don't print credentials). Each phase ended with "stop for review", and I approved, corrected or narrowed the next step before continuing.
- **Prompts below are summaries.** They describe what I asked in each phase; they are not exact copies.
- **Who did what.** "Claude reported" marks results that Claude Code produced by running commands and that I read in its reports. "I verified" marks steps I did or decided myself.

## Timeline

### 1. Architecture exploration and feature planning

- **Tools:** ChatGPT, then Claude Code.
- **Task:** Understand Spliit's structure and plan Close/Reopen Group.
  - With ChatGPT, I outlined the feature, the database, backend and UI changes, the validation rules and the tests. It also helped draft the first feature plan and the first PlantUML diagrams.
  - I then asked Claude Code to confirm the repository and branch, read the plan and `AI_LOG.md`, and inspect the Prisma schema without editing anything.
- **AI output:**
  - From ChatGPT: the feature plan draft, early architecture, sequence and data-model diagrams, and a review of the group and expense tRPC procedures, the shared API functions, the Prisma `Group` model and the header and context components.
  - From Claude Code: a read-only summary of the repository and schema.
- **Reviewed by me:** I committed the planning documents (`597e4f6`).
- **Limitations:**
  - The first plan said a "group owner or authorized user" could reopen a group. Spliit has no accounts, so that was wrong.
  - The first diagrams covered only the feature, not the whole existing system.
  - Both problems were corrected in phase 8.

### 2. Database migration and close/reopen mutation

- **Tool:** Claude Code.
- **Task:** Add `isClosed` to `Group` with a new migration (Phase 1). Do not apply it, edit old migrations or commit.
- **AI output:**
  - `isClosed Boolean @default(false)` in `prisma/schema.prisma`.
  - `prisma/migrations/20261210000000_add_group_is_closed/migration.sql`.
  - Later, the `groups.setClosed` tRPC procedure and `setGroupClosed()` in `src/lib/api.ts`.
- **Migration issue:**
  - **What happened:** Claude ran `prisma generate`, which updated the Prisma client before the migration had been applied, so the running app's group pages failed because the database had no `isClosed` column yet. Claude reported this itself.
  - **How it was resolved:** At my request, Claude first checked which database the app pointed at, without printing credentials. With my approval, it then applied the migration with `npx prisma migrate deploy`.
  - **Evidence:** Claude reported that `prisma migrate status` showed 29 migrations with the schema up to date. A fresh Codespace applies the migration through the existing `postinstall` script. In my later fresh Codespace on merged `main`, setup completed and the app loaded `/groups/final-demo`, so the migration was applied there.
- **Reviewed by me:** the schema and migration diff, and the decision to apply the migration.

### 3. Backend protection for expenses

- **Tool:** Claude Code.
- **Task (Phase 2):** Reject creating, editing and deleting expenses in a closed group on the server, add unit tests, and do no UI work. I told Claude not to claim owner-only permissions.
- **AI output:**
  - `assertGroupIsOpen()`, which returns tRPC `FORBIDDEN`, called from `createExpense`, `updateExpense` and `deleteExpense`.
  - A rule in `updateGroup` against removing participants while closed, since that would delete their expenses.
  - Unit tests in `src/lib/api.test.ts` and `src/trpc/routers/groups/setClosed.procedure.test.ts`.
- **Finding: group-mismatch bypass.**
  - **Problem:** `updateExpense` and `deleteExpense` looked expenses up by ID alone, so a request could pair an open group's ID with a closed group's expense and skip the check.
  - **Fix:** both functions now require the expense to belong to the requested group.
  - **Tests:** two unit tests cover it.
- **Reviewed by me:** the diff and Claude's test report.

### 4. UI controls and closed-group restrictions

- **Tool:** Claude Code.
- **Task (Phase 3):** Add Close/Reopen controls and closed-state UI, without schema changes or owner-only claims.
- **AI output:**
  - The Close/Reopen card on the Settings page (`group-form.tsx`), with a confirmation dialog (`close-group-button.tsx`).
  - The closed-group notice with a Reopen button, and a "Closed" badge in the header.
  - Hidden add-expense, receipt and "Mark as paid" actions, a read-only expense edit form, a closed message on the create page, and locked participant removal.
  - English text in `messages/en-US.json`.
- **Port 3000 investigation:** I asked Claude to investigate the Codespace's port 3000 not responding, read-only. It found that the port is forwarded before the dev server is ready, which the template README already documents. No fix was possible without editing `.devcontainer/`, which is not allowed, so nothing was changed.
- **Manual browser checks (performed by me):**
  - A closed group showed its closed status and the closed-group notice.
  - Its expenses stayed visible, and the add-expense controls were hidden.
  - Balances and reimbursements stayed visible, and "Mark as paid" was unavailable.
  - Trying to edit an expense showed: "This group is closed, so this expense can’t be edited or deleted. Reopen the group to make changes."
  - Removing a participant was blocked, with a message.
  - Reopening the group brought back the expense controls and "Mark as paid".
- **Not checked manually:** saving from a browser tab opened before the group was closed, and calling the API directly. Server-side rejection of those requests is covered only by the mocked unit tests in phase 3.

### 5. Demo seed: implementation and verification

- **Tool:** Claude Code.
- **Task:**
  1. Write an idempotent `npm run seed:demo` that creates group `final-demo`, then stop before running it.
  2. Review the seed read-only.
  3. Fix only `seedDemo.ts`.
  4. After I ran the seed myself, verify the result read-only.
- **AI output:** `src/scripts/demo-data.ts`, `src/scripts/seedDemo.ts` and the `seed:demo` script in `package.json`. The seed creates 4 participants and 8 expenses, including a monthly recurring expense.
- **Findings from the review, fixed after I approved them:**
  1. **Time zone:** JavaScript dates were written in the container's local time zone into timestamp columns that have no time zone. They are now passed as `.toISOString()`.
  2. **Reset:** `--reset` could orphan uploaded receipt files; it now refuses when receipts are attached.
  3. **Rollback:** a failed rollback could hide the original error; it no longer can.
- **Verification:**
  - I ran `npm run seed:demo`.
  - Claude then ran read-only queries and reported: 1 group, 4 participants, 8 expenses, 27 split rows, 8 activity rows and 1 open recurring link, with the expected balances.
  - The time-zone fix was confirmed only by this read-only database check. There is no automated test of the seed script.

### 6. Automated tests and validation

- **Tool:** Claude Code.
- **Task:** Write unit tests for each phase and run the project's checks.
- **AI output:** 16 new test cases in `api.test.ts`, 4 in `setClosed.procedure.test.ts` and 7 in `recurring-closed-groups.test.ts`.
- **Results (run by Claude and reported to me, latest run on 2026-12-10):**

  | Check                      | Result                      |
  | -------------------------- | --------------------------- |
  | `npm test`                 | 46 suites, 572 tests passed |
  | `npm run check-types`      | Passed                      |
  | `npx oxlint src`           | 0 errors                    |
  | `npm run check-formatting` | Passed                      |
  | `npm run lint`             | 0 errors, 21 warnings       |

- **Lint warnings:** linting the template's committed versions of the same files gives the same 21 warnings, by file and rule, so they are existing warnings, not new ones. Lint is not warning-free.
- **Limitation:** every new test uses mocked Prisma. No integration test against a real PostgreSQL database was run, and the Playwright end-to-end suite couldn't run because Docker isn't available in this environment.

### 7. Recurring expenses: pause, resume and catch-up

- **Tool:** Claude Code.
- **Task (Phase 4):**
  1. Check read-only how recurring expenses behave in closed groups.
  2. Add regression tests and minimal wording changes, without changing business logic and without testing against the live database.
- **AI output:**
  - **Filter:** the recurring-expense query skips closed groups. The recurring links stay open, so after reopening, Spliit's existing catch-up loop creates every missed occurrence once.
  - **Tests:** `src/lib/recurring-closed-groups.test.ts` has 7 tests. It covers pausing, open groups still generating, catch-up, monthly anchor days, no duplicates on re-run, concurrent passes, and pausing again after re-closing.
  - **Wording:** the dialog, notice and Settings text now explain the catch-up.
- **Mutation check (Claude reported):** with the filter removed from a scratch copy, 5 of the 7 tests failed. The 2 duplicate-safety tests passed either way, as expected.
- **Limitations:**
  - The tests use an in-memory Prisma stand-in, not PostgreSQL.
  - A group closed while a recurring pass is already running may still receive that pass's occurrences.
  - The Stats page still lists a closed group's recurring expense as active spending.

### 8. Assignment-compliance audit and documentation corrections

- **Tool:** Claude Code.
- **Task:** A read-only audit of the project against the assignment and rubric, then targeted documentation repairs, one file group at a time.
- **AI output:**
  - **Audit:** it found that the work is not committed, pushed or merged, and that there is no PR, README section or video yet. It also found missing sections in the plan, the false owner-only claim, diagrams that covered only the feature, and this log missing the Claude Code work.
  - **Plan and diagrams:** the plan was rewritten to the professor's outline, and the three diagrams were redrawn from the source code.
  - **This log:** updated.
- **Corrections during this phase:** the audit's summary said there were 2 lint warnings. When the plan was written, Claude reran lint, found 21 (all pre-existing), and documented that number.
- **Outcome:**
  - The work was committed in stages, pushed, and merged into `main` as PR #1.
  - The README's "CIS 285 Final Project" section was added.
  - **Fresh-Codespace test:** done on merged `main` after PR #1 and PR #2. Setup completed, the app started, `/groups/final-demo` loaded with the seeded data, and `npm test` passed 48 suites, 604 tests. I also checked closed-group behaviour by hand there.
  - **Video:** recorded; uploading and submitting it are not yet confirmed.

### 9. Fixes after merging: closed-group controls

- **Tool:** Claude Code.
- **How the issues were found:** by me, after the feature was merged.
  - **Dropdowns:** during my fresh-Codespace check, Paid by and Expense Recurrence on a closed group's edit page looked greyed out, but I could still open them and change the selection.
  - **Information:** the group's Information text could still be edited and saved in Settings while the group was closed.
- **Task:** For each issue, I asked Claude to investigate and explain the cause before changing anything, then approved a minimal fix with tests. For the information fix, I decided the group name and currency stay editable while closed.
- **AI output:**
  - **Dropdowns (branch `fix/disable-closed-expense-fields`, merged as PR #2):**
    - **Cause:** the edit page disables fields with a `<fieldset disabled>`, but Radix dropdowns open on pointerdown, which browsers still deliver to disabled buttons.
    - **Fix:** `disabled={readOnly}` on the Paid by, Expense Recurrence and Split mode dropdowns in `expense-form.tsx`. Claude found Split mode had the same problem.
    - **Tests:** a new `edit-expense-form.test.tsx`.
  - **Information (branch `fix/disable-closed-group-info`):**
    - **Server:** `updateGroup` in `src/lib/api.ts` rejects an information change with `FORBIDDEN` ("This group is closed. Reopen it to change its information."). Information sent unchanged, as the form does when other settings are saved, is accepted.
    - **Settings form:** the Information field in `group-form.tsx` is disabled while closed, with an explanation beneath it.
    - **Tests:** 7 new server tests in `api.test.ts` and a new `group-form.test.tsx`.
- **Verification (run by Claude and reported to me):**
  - **Mutation checks:** with each fix temporarily removed, the new tests failed, 9 for the dropdowns and 4 server plus 3 UI for the information. With the fixes restored, they passed.
  - **Latest checks:**

    | Check                      | Result                                  |
    | -------------------------- | --------------------------------------- |
    | `npm test`                 | 50 suites, 630 tests passed             |
    | `npm run check-types`      | Passed                                  |
    | `npm run check-formatting` | Passed                                  |
    | `npm run lint`             | 0 errors, the same 21 template warnings |

  - **Updated docs:** the feature plan and the README describe the new behaviour.
  - **Test warnings:** the new Settings-form test first printed React "not wrapped in act(...)" warnings, caused by the form's asynchronous validation. I asked for a proper fix: the test now renders inside an async `act()`. No warnings are suppressed and all six tests are unchanged.
- **Manual verification (by me):**
  - **Dropdown fix:** after PR #2 was merged, in a fresh Codespace on `main`. Paid by, Expense Recurrence and Split mode were disabled while closed and worked again after reopening.
  - **Information fix:** in the current Codespace on `fix/disable-closed-group-info`, with the changes uncommitted. Information was disabled while closed, the group name and currency stayed editable, and saving worked. It has not been checked in a fresh Codespace, because it is not merged yet.
- **Open-vs-closed audit:** at my request, Claude then audited, read-only, every action that writes group data. It found no way left to change a closed group's expenses. It recorded behaviour that stays allowed: changing the currency code can change how stored amounts are displayed when the number of decimal places differs; a closed group can still be scheduled for deletion when deletion is enabled; adding and renaming participants is allowed. From reading the code, it also expects that on a closed group's edit page receipts can't be opened full-size and collapsed sections can't be expanded; this was not checked in a browser. These are listed in the feature plan's known limitations for a later decision.
- **Limitations:** the new tests render the forms with mocked data, and no end-to-end test was run for these fixes.

## Review and verification

All AI-generated code and documentation was reviewed before acceptance. I reviewed each phase's diff and report, and asked for corrections, narrower changes or extra checks instead of accepting suggestions automatically. Examples: removing the owner-only claim, the seed fixes, and replacing the first diagrams.

Verification methods used:

- **Jest unit tests**, with Prisma mocked or an in-memory stand-in, and **component tests** of the expense edit form and Settings form with mocked data.
- **Mutation checks** of the recurring-expense filter and of both closed-group control fixes.
- **Type checking** (`npm run check-types`).
- **Linting** (`oxlint`), compared against the template's warnings.
- **Formatting** (Prettier).
- **Source inspection** of the changed code paths.
- **Read-only database checks**: migration status, seeded demo data, and a page load returning HTTP 200 on the local server.
- **Manual browser checks (by me):** closed status and notice, expenses and balances still visible, add-expense controls and "Mark as paid" hidden, the read-only message on an attempted edit, participant removal blocked, and controls restored after reopening (see phase 4). Saving from an outdated tab and direct API calls were not tested manually.
