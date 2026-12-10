# Feature plan: Close a group

- **Feature:** F1: Close a group (close and reopen)
- **Branches:** `feature/halhilfy-final` (merged as PR #1), `fix/disable-closed-expense-fields` (merged as PR #2) and `fix/disable-closed-group-info` (Information fix: implemented, not yet committed or merged)
- **Base application:** [Spliit](https://github.com/spliit-app/spliit) (MIT License)

When a group is closed, its members can still view everything, but no one can add, edit or delete expenses until the group is reopened. Recurring expenses pause while the group is closed and catch up when it is reopened.

## 1. Existing system

### 1.1 Architecture overview

Spliit is a single Next.js 16 application written in TypeScript. It has no separate backend service: the same Node.js process serves the pages and the API.

- **Pages.** Pages live in the App Router under `src/app/`. Server components such as `src/app/groups/[groupId]/layout.tsx` and `expenses/create/page.tsx` render client components that hold the interactive UI. Text comes from `messages/*.json` through `next-intl`.
- **Client data access.** Client components read and write data through a typed tRPC client with React Query caching (`src/trpc/client.tsx`). It sends batched HTTP requests, serialized with `superjson`, to `/api/trpc`.
- **Server.** The route handler `src/app/api/trpc/[trpc]/route.ts` passes each request to `appRouter` (`src/trpc/routers/_app.ts`). That router is built from the helpers in `src/trpc/init.ts` and contains the `groups` and `categories` routers.
- **Procedures.** Each procedure validates its input with zod, then calls a shared function in `src/lib/api.ts`. Shared form schemas live in `src/lib/schemas.ts`.
- **Database access.** `src/lib/api.ts` holds the business rules and the database access behind every tRPC procedure. It uses the Prisma client from `src/lib/prisma.ts`, a `PrismaClient` with the `PrismaPg` driver adapter. The client is generated from `prisma/schema.prisma` into `src/generated/prisma`.
- **Database.** Data is stored in PostgreSQL 17. Prisma migrations in `prisma/migrations/` are applied by `prisma migrate deploy`, which runs on `npm install` (`postinstall`).
- **Optional services.** These are switched on by environment settings: receipt uploads to S3 through `/api/s3-upload`, receipt scanning with OpenAI through a server action, and a cron route that purges groups scheduled for deletion.
- **No accounts.** Spliit has no user accounts: anyone who has a group's URL can view and change it.

### 1.2 Architecture diagram (`design/final/architecture.puml`)

The diagram shows the existing layers from left to right:

1. The **browser**, running App Router client components and the tRPC React client with React Query.
2. The **Next.js server**: App Router pages, the `/api/trpc` route handler, tRPC initialization and routers, and the shared `src/lib` logic.
3. The **Prisma client**.
4. **PostgreSQL**.

Arrows point in the direction of the calls. Pages render client components. Client components call procedures through the tRPC client. Procedures call `src/lib/api.ts`, which uses Prisma; outside tRPC, only the health check and the purge of deleted groups (`src/lib/health.ts`, `src/lib/group-deletion.ts`) query Prisma directly. Optional S3 and OpenAI services are drawn with dashed lines. The elements added by this feature (the `groups.setClosed` procedure, the close and reopen buttons, and the closed-group notice) are highlighted, so the rest of the diagram can be read as the original system.

### 1.3 Data model diagram (`design/final/data-model.puml`)

The diagram shows all eight Prisma models and three enums from `prisma/schema.prisma`.

- **Group** is the root. It owns its Participants, Expenses and Activity log entries; deleting a Group cascades to all three.
- **Expense** belongs to one Group, is paid by one Participant and has an optional Category.
- **ExpensePaidFor** joins Expense and Participant, with a `shares` weight that the `SplitMode` enum interprets.
- **ExpenseDocument** stores receipt images attached to an expense.
- **RecurringExpenseLink** gives a recurring expense its next occurrence date. Its `currentFrameExpense` relation is one-to-one with the expense it was created from.
- **Activity** records group history, typed by the `ActivityType` enum.

Some ID columns are plain strings with no foreign-key relation: `RecurringExpenseLink.groupId`, `Activity.participantId`, `Activity.expenseId` and `Expense.recurringExpenseLinkId`. The diagram notes them as such rather than drawing relationships for them.

The only field this feature adds is `Group.isClosed`. It is drawn in a separate, labelled section of `Group`.

### 1.4 Request trace: adding an expense

1. **Page.** `src/app/groups/[groupId]/expenses/create/page.tsx` (server component) reads `groupId` from the route and renders `CreateExpenseForm` with the runtime feature flags.
2. **Form container.** `src/app/groups/[groupId]/expenses/create-expense-form.tsx` (client component):
   - loads the group with `trpc.groups.get.useQuery` and the categories with `trpc.categories.list.useQuery`
   - generates an expense ID with `randomId()`
   - renders `ExpenseForm`
3. **Client-side validation.** `src/app/groups/[groupId]/expenses/expense-form.tsx` validates the form with `react-hook-form` and `zodResolver(expenseFormSchema)` from `src/lib/schemas.ts`, then calls `onSubmit(values, participantId)`.
4. **Mutation call.** `CreateExpenseForm` calls `mutateAsync({ groupId, expenseFormValues, participantId, expenseId })` from `trpc.groups.expenses.create.useMutation()`. The tRPC client in `src/trpc/client.tsx` sends it to `/api/trpc` through `httpBatchLink`.
5. **Routing on the server.** `src/app/api/trpc/[trpc]/route.ts` passes the request to `fetchRequestHandler` with `appRouter`. The call is routed through `groups` (`src/trpc/routers/groups/index.ts`) and `expenses` (`src/trpc/routers/groups/expenses/index.ts`) to `createGroupExpenseProcedure` in `src/trpc/routers/groups/expenses/create.procedure.ts`.
6. **Server-side validation.** The procedure validates its input with zod: a non-empty `groupId`, `expenseFormSchema` again on the server, and a 21-character `expenseId`. It then calls `createExpense(expenseFormValues, groupId, participantId, expenseId)`.
7. **Shared logic.** `createExpense` in `src/lib/api.ts`:
   - loads the group with `getGroup`
   - rejects payer or split participants that aren't in the group
   - writes a `CREATE_EXPENSE` entry with `logActivity` (`prisma.activity.create`)
   - calls `prisma.expense.create`, with nested `paidFor.createMany`, `documents.createMany` and, for recurring expenses, `recurringExpenseLink.create`
8. **Database.** The Prisma client (`src/lib/prisma.ts`) runs the `INSERT` statements on PostgreSQL. They insert into the `Expense`, `ExpensePaidFor`, `ExpenseDocument`, `RecurringExpenseLink` and `Activity` tables.
9. **Response.** The procedure returns `{ expenseId }`. The form invalidates `groups.expenses` and `groups.stats` in React Query and navigates back to `/groups/<groupId>`.

This feature adds one step to that trace: `createExpense` calls `assertGroupIsOpen(group)` right after loading the group.

## 2. Existing code I will change

Status is taken from Git. **Created** means the file is new since the template's initial commit (`b197a4e`); **Modified** means the file existed and was changed.

### Database

| File                                                                 | Status   | Purpose                                                                                            |
| -------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------- |
| `prisma/schema.prisma`                                               | Modified | Adds `isClosed Boolean @default(false)` to the `Group` model.                                      |
| `prisma/migrations/20261210000000_add_group_is_closed/migration.sql` | Created  | Adds the `isClosed` column to `"Group"` as `NOT NULL DEFAULT false`, so existing groups stay open. |

### Backend

| File                                             | Status   | Purpose                                                                                                                                              |
| ------------------------------------------------ | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/api.ts`                                 | Modified | Adds the closed-group rule (`assertGroupIsOpen`), `setGroupClosed`, the checks in the expense and group functions, and the recurring-expense filter. |
| `src/trpc/routers/groups/setClosed.procedure.ts` | Created  | Defines the `groups.setClosed` mutation, with zod input validation and a `NOT_FOUND` error.                                                          |
| `src/trpc/routers/groups/index.ts`               | Modified | Registers `setClosed` in the groups router.                                                                                                          |

### UI

| File                                                                | Status   | Purpose                                                                                                                                                       |
| ------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/components/close-group-button.tsx`                             | Created  | `useSetGroupClosed` hook, the `CloseGroupButton` (with a confirmation dialog) and the `ReopenGroupButton`.                                                    |
| `src/app/groups/[groupId]/closed-group-notice.tsx`                  | Created  | Notice shown on every group page while the group is closed, with a Reopen button.                                                                             |
| `src/components/group-form.tsx`                                     | Modified | Settings form: adds the Close/Reopen card, disables removing participants while closed, and disables the Information field with an explanation while closed.  |
| `src/app/groups/[groupId]/layout.client.tsx`                        | Modified | Renders `ClosedGroupNotice` under the group header.                                                                                                           |
| `src/app/groups/[groupId]/group-header.tsx`                         | Modified | Shows a "Closed" badge next to the group name.                                                                                                                |
| `src/app/groups/[groupId]/expenses/page.client.tsx`                 | Modified | Hides the add-expense and create-from-receipt buttons while closed.                                                                                           |
| `src/app/groups/[groupId]/expenses/expense-list.tsx`                | Modified | Hides the "create the first expense" link while closed.                                                                                                       |
| `src/app/groups/[groupId]/expenses/create-expense-form.tsx`         | Modified | Shows a "group is closed" message instead of the form when the create page is opened for a closed group.                                                      |
| `src/app/groups/[groupId]/expenses/edit-expense-form.tsx`           | Modified | Wraps the form in a disabled `fieldset` and passes `readOnly` while closed.                                                                                   |
| `src/app/groups/[groupId]/expenses/expense-form.tsx`                | Modified | Adds a `readOnly` mode: no Save or Delete button, submission ignored, a "Back" button, and the Paid by, Expense Recurrence and Split mode dropdowns disabled. |
| `src/app/groups/[groupId]/reimbursement-list.tsx`                   | Modified | Adds a `canMarkAsPaid` option that hides the "Mark as paid" link.                                                                                             |
| `src/app/groups/[groupId]/balances/balances-and-reimbursements.tsx` | Modified | Turns `canMarkAsPaid` off while the group is closed.                                                                                                          |
| `messages/en-US.json`                                               | Modified | English text for the new UI. Other locales fall back to English.                                                                                              |

### Tests

| File                                                           | Status   | Purpose                                                                                                                                                   |
| -------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/api.test.ts`                                          | Modified | Unit tests for `setGroupClosed` and the closed-group rules in `src/lib/api.ts`, with Prisma mocked.                                                       |
| `src/trpc/routers/groups/setClosed.procedure.test.ts`          | Created  | Unit tests for the `groups.setClosed` procedure: success, idempotency, `NOT_FOUND` and invalid input.                                                     |
| `src/lib/recurring-closed-groups.test.ts`                      | Created  | Tests that recurring expenses pause and catch up, against an in-memory Prisma stand-in.                                                                   |
| `src/app/groups/[groupId]/expenses/edit-expense-form.test.tsx` | Created  | Component tests: the edit form's dropdowns are disabled and cannot be opened while closed, and work again when open or reopened.                          |
| `src/components/group-form.test.tsx`                           | Created  | Component tests: the Information field is disabled with an explanation while closed, other settings still save, and it is editable when open or reopened. |

### Seed and demo

| File                       | Status   | Purpose                                                                                               |
| -------------------------- | -------- | ----------------------------------------------------------------------------------------------------- |
| `src/scripts/demo-data.ts` | Created  | Pure function that builds the `final-demo` group data relative to today's date.                       |
| `src/scripts/seedDemo.ts`  | Created  | Inserts the demo group in one transaction. Does nothing if it already exists; `--reset` recreates it. |
| `package.json`             | Modified | Adds the `seed:demo` script (`tsx ./src/scripts/seedDemo.ts`). No dependencies changed.               |

### Documentation

| File                             | Status   | Purpose                                                                                |
| -------------------------------- | -------- | -------------------------------------------------------------------------------------- |
| `docs/final/feature-plan.md`     | Created  | This plan.                                                                             |
| `design/final/architecture.puml` | Created  | Architecture diagram of the existing system, with the feature's additions highlighted. |
| `design/final/data-model.puml`   | Created  | Data model diagram of all Prisma models and enums.                                     |
| `design/final/sequence.puml`     | Created  | Sequence diagram for closing a group.                                                  |
| `AI_LOG.md`                      | Created  | Record of AI assistance.                                                               |
| `README.md`                      | Modified | Adds the "CIS 285 Final Project" section at the top.                                   |

No files under `.devcontainer/` and no existing migrations are changed.

## 3. Requirements

### 3.1 Functional requirements

**FR1: Close and reopen a group**

- **Given** an open group, **when** a user opens its Settings page, selects **Close group** and confirms in the dialog, **then** `Group.isClosed` becomes `true`, and a "Closed" badge and the closed-group notice appear on every page of the group.
- **Given** a closed group, **when** a user selects **Reopen group** (in Settings or in the closed-group notice), **then** `Group.isClosed` becomes `false` without a confirmation step, and the badge and notice disappear.

**FR2: The server rejects expense changes in a closed group**

- **Given** a closed group, **when** any client sends a request to create, update or delete one of its expenses, **then** the server rejects it with tRPC `FORBIDDEN` and the message "This group is closed. Reopen it to change its expenses.", and writes nothing.
- This applies to requests from stale browser tabs and direct API calls too.
- It also applies when the request pairs an open group's ID with an expense that belongs to a closed group.

**FR3: The UI shows the closed state and hides expense actions**

- **Given** a closed group, **when** a user views it, **then** they can still read all expenses, balances, statistics and activity, but:
  - the add-expense and create-from-receipt buttons are hidden
  - "Mark as paid" is hidden
  - the expense edit page is read-only, with no Save or Delete button, and its Paid by, Expense Recurrence and Split mode dropdowns cannot be opened
  - opening the create-expense URL shows a "group is closed" message instead of the form

**FR4: Participants and information are kept while closed**

- **Given** a closed group, **when** a user saves Settings, **then** changes to the name, currency, participant names or added participants are saved.
- **But** removing an existing participant is disabled in the form and rejected by the server with `FORBIDDEN`, because deleting a participant would also delete the expenses they paid.
- **And** the Information field is disabled, with the message "This group is closed. Reopen it to edit its information." Changing the information is rejected by the server with `FORBIDDEN`; sending it unchanged, as the form does when other settings are saved, is accepted.
- **When** the group is reopened, **then** the Information field can be edited and saved again.

**FR5: Recurring expenses pause and catch up**

- **Given** a closed group with a recurring expense whose next date passes while the group is closed, **when** recurring expenses are generated, **then** no new occurrence is created for that group.
- **When** the group is reopened and recurring expenses are next generated, **then**:
  - every occurrence missed while closed is created exactly once, with its original date
  - monthly series keep their anchor day
  - the series continues from the next date after today

### 3.2 Nonfunctional requirement

**NFR1: Server-side enforcement.** The closed-group rule is enforced in the shared server functions in `src/lib/api.ts` (`createExpense`, `updateExpense`, `deleteExpense`, `updateGroup`), not only in the UI.

- Every request that would change a closed group's expenses, remove its participants or change its information is rejected with `FORBIDDEN` before any database write, whatever the UI shows.
- **Verification:** the unit tests in `src/lib/api.test.ts` call each function directly for a closed group and assert the error and that no write method was called.

### 3.3 Out of scope

- **Authentication or permissions.** Spliit has no user accounts, so anyone with the group's link can close or reopen it. There is no owner-only or role-based permission.
- **Locking other group settings.** Editing the name, currency and participant names, and adding participants, stays allowed while closed; only removing participants and changing the information are blocked.
- **Activity log entries.** Closing or reopening does not add an entry; no `ActivityType` value is added.
- **Automatic closing.** No scheduled or automatic closing and no bulk close.
- **Other screens.** No changes to Stats, global balances or CSV/JSON export for closed groups.
- **Translations.** New text is English only; other locales fall back to the English strings.
- **Real-database tests.** No new integration or end-to-end tests against a real PostgreSQL database are part of this phase.

## 4. Design

### 4.1 Database

- **Field:** `Group.isClosed Boolean @default(false)` in `prisma/schema.prisma`.
- **Migration:** `prisma/migrations/20261210000000_add_group_is_closed/migration.sql`:

  ```sql
  ALTER TABLE "Group" ADD COLUMN "isClosed" BOOLEAN NOT NULL DEFAULT false;
  ```

- The change only adds a column: existing rows become open groups and no data is rewritten.
- A fresh Codespace applies the migration through `prisma migrate deploy` in the `postinstall` script.

### 4.2 API

**New procedure: `groups.setClosed`** (mutation, `src/trpc/routers/groups/setClosed.procedure.ts`)

- **Input** (zod): `{ groupId: z.string().min(1), isClosed: z.boolean() }`. Invalid input is rejected by tRPC with `BAD_REQUEST`.
- **Output:** `{ isClosed }`.
- **Errors:** `NOT_FOUND` ("Group not found.") if no group has that ID.
- **Idempotent:** the request sets an absolute value, so repeating it gives the same result.

**Existing procedures**

- No new read procedure is needed: `groups.get` and `groups.getDetails` already return the whole `Group` row, including `isClosed`.
- `groups.expenses.create`, `groups.expenses.update`, `groups.expenses.delete` and `groups.update` are unchanged. They are protected by the shared logic below.

### 4.3 Shared logic (`src/lib/api.ts`)

- **`GROUP_CLOSED_MESSAGE` and `assertGroupIsOpen(group, message?)`:** `assertGroupIsOpen` throws `TRPCError({ code: 'FORBIDDEN' })` when `group.isClosed` is true, with `GROUP_CLOSED_MESSAGE` unless another message is given.
- **`setGroupClosed(groupId, isClosed)`:** runs `prisma.group.updateMany({ where: { id: groupId }, data: { isClosed } })` and returns `count > 0`.
- **`createExpense`:** calls `assertGroupIsOpen` after loading the group.
- **`updateExpense` and `deleteExpense`:** check that the expense belongs to the group in the request (`existingExpense.groupId === groupId`), then call `assertGroupIsOpen`. `deleteExpense` now loads the group to do this.
- **`updateGroup`:** calls `assertGroupIsOpen` when the update would remove participants, and when it would change the information (`GROUP_CLOSED_INFORMATION_MESSAGE`: "This group is closed. Reopen it to change its information.").
  - The information counts as changed only if it is sent and differs from the stored value, with stored `null` treated as `''`. The Settings form always sends the field, so saving other settings with the information unchanged still works.
- **`createRecurringExpenses`:** the query for due recurring links adds `currentFrameExpense: { group: { isClosed: false } }`.
  - Links of closed groups stay open, so the existing catch-up loop creates the missed occurrences after reopening.
  - This function runs whenever `getGroupExpenses` or `getActiveRecurringExpenses` is called.

### 4.4 UI

**Settings page** (`/groups/[groupId]/edit`, `group-form.tsx`)

- Close/Reopen card with `CloseGroupButton`.
- **Close** opens a confirmation dialog; **Reopen** acts immediately.
- The `useSetGroupClosed` hook ignores repeated clicks while a request is in flight, invalidates `utils.groups` on success, and shows an error toast on failure.
- Participant delete buttons are disabled while closed.
- The Information field is disabled while closed, with the message "This group is closed. Reopen it to edit its information." beneath it. Only the element is disabled, not the form field, so its unchanged value is still submitted.

**All group pages**

- `GroupHeader` shows a "Closed" badge.
- `ClosedGroupNotice` (rendered by `layout.client.tsx`) shows an explanation and a Reopen button.

**Expenses**

- The add and create-from-receipt buttons and the "create the first expense" link are hidden.
- The create page shows a "group is closed" card.
- The edit page is read-only, with a disabled `fieldset` and no Save or Delete button. The Paid by, Expense Recurrence and Split mode dropdowns also get `disabled`, because Radix dropdowns open on pointerdown, which browsers still deliver to buttons inside a disabled `fieldset`.

**Balances**

- "Mark as paid" is hidden (`canMarkAsPaid={false}`).

### 4.5 Sequence diagram (`design/final/sequence.puml`)

The diagram follows the close path: the user and the Settings control, the confirmation dialog, `useSetGroupClosed`, the tRPC client, `/api/trpc`, `groups.setClosed`, `setGroupClosed`, `prisma.group.updateMany`, and PostgreSQL. It continues through the response, `utils.groups.invalidate()` and the refetch of `groups.get`, which updates the badge, notice and expense controls. Alternative paths cover invalid input, a missing group and a failed request.

### 4.6 Demo data

- **Command:** `npm run seed:demo` (`src/scripts/seedDemo.ts`, data from `src/scripts/demo-data.ts`).
- **Group:** `final-demo` ("Weekend Cabin Trip (Demo)"), created **open**.
- **Participants:** four (Alex, Blake, Casey, Drew).
- **Expenses:** eight, including one reimbursement and one monthly recurring subscription.
- **Idempotent:** the group is inserted with `ON CONFLICT (id) DO NOTHING`, and the script stops if the group already exists.
- **Reset:** `--reset` deletes and recreates the group, but refuses if receipt documents are attached.

### 4.7 Tests

- **`src/lib/api.test.ts`:** 23 new test cases.
  - `setGroupClosed`: sets both values, is idempotent, reports a missing group.
  - Closed groups reject create, recurring create, create with a receipt, update, delete and participant removal, but allow other group edits.
  - Update and delete are rejected when an open group's ID is paired with a closed group's expense.
  - Open groups still allow create, update and delete.
  - The recurring query filters on `isClosed`.
  - Information: a closed group rejects changing, clearing or adding it; saves other settings when it is sent unchanged (including stored `null` sent as `''`); an open group saves a change; reopening allows a change again.
- **`src/trpc/routers/groups/setClosed.procedure.test.ts`:** 4 test cases, 7 runs (two are `it.each`): close and reopen, repeated request, `NOT_FOUND`, invalid input `BAD_REQUEST`.
- **`src/lib/recurring-closed-groups.test.ts`:** 7 test cases.
  - A closed group generates nothing, while open groups keep generating.
  - Reopening catches up, keeping the monthly anchor day.
  - Running the pass again after catching up creates no duplicates.
  - Two concurrent catch-up passes create each date once.
  - Closing the group again pauses the series.
- **`src/app/groups/[groupId]/expenses/edit-expense-form.test.tsx`:** 16 test cases rendering the real edit form with mocked tRPC data.
  - Closed: Paid by, Expense Recurrence and Split mode are disabled, keep their values, and cannot be opened or changed with the mouse or keyboard; the read-only message replaces Save and Delete.
  - Open: all three are enabled, and Paid by and Expense Recurrence can be changed.
  - Reopening enables them again.
- **`src/components/group-form.test.tsx`:** 6 test cases rendering the real Settings form.
  - Closed: the Information field is disabled, still shows the text, and shows the explanation; saving a new name submits the information unchanged.
  - Open: the field is enabled and an edit is submitted.
  - Reopening makes it editable again.

## 5. Test results

These are the results of this revision's run on 2026-12-10, except where a row says "earlier run". Every Jest test runs twice, once in each of the project's two time-zone configurations (`America/Los_Angeles` and `Pacific/Auckland`), so the suite total counts each test twice.

### 5.1 Requirement results

| Requirement                               | Test or verification                                                                                                                                                                                                                                                  | Type                                                                                          | Result                                                                                     |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| FR1 Close/reopen (server)                 | `setGroupClosed` tests in `src/lib/api.test.ts`; `groups.setClosed` tests in `setClosed.procedure.test.ts`                                                                                                                                                            | Jest unit, Prisma mocked                                                                      | Pass                                                                                       |
| FR1 Close/reopen (UI)                     | A closed group showed its closed status and notice; reopening restored the expense controls and “Mark as paid”                                                                                                                                                        | Manual browser                                                                                | Pass                                                                                       |
| FR2 Server rejects create/update/delete   | "closed groups › when the group is closed" tests in `src/lib/api.test.ts`                                                                                                                                                                                             | Jest unit, Prisma mocked                                                                      | Pass                                                                                       |
| FR2 Group-mismatch bypass                 | "when an open group is sent with an expense of a closed group" tests                                                                                                                                                                                                  | Jest unit, Prisma mocked                                                                      | Pass                                                                                       |
| FR2 Rejection of a save from a stale tab  | Saving from a tab opened before the group was closed                                                                                                                                                                                                                  | Manual browser                                                                                | **Not tested manually**; server-side rejection covered only by the mocked unit tests above |
| FR2 Rejection of a direct API call        | Calling the expense procedures directly, without the UI                                                                                                                                                                                                               | Manual                                                                                        | **Not tested manually**; server-side rejection covered only by the mocked unit tests above |
| FR3 Closed group stays readable           | Expenses, balances and reimbursements stayed visible while closed                                                                                                                                                                                                     | Manual browser                                                                                | Pass                                                                                       |
| FR3 UI hides expense actions              | Add-expense controls hidden; “Mark as paid” unavailable; attempting to edit an expense showed “This group is closed, so this expense can’t be edited or deleted. Reopen the group to make changes.”                                                                   | Manual browser                                                                                | Pass                                                                                       |
| FR3 Edit-form dropdowns locked            | `edit-expense-form.test.tsx`: Paid by, Expense Recurrence and Split mode disabled and unopenable when closed, working when open and after reopening                                                                                                                   | Jest component, data mocked                                                                   | Pass                                                                                       |
| FR3 Dropdown tests detect the bug         | With `disabled={readOnly}` removed, all 9 closed-group dropdown tests fail; restored, all pass                                                                                                                                                                        | Mutation check, Jest                                                                          | Pass                                                                                       |
| FR3 Edit-form dropdowns (manual)          | After PR #2 was merged: Paid by, Expense Recurrence and Split mode were disabled while closed and worked again after reopening                                                                                                                                        | Manual browser, fresh Codespace on merged `main`                                              | Pass                                                                                       |
| FR4 Participants kept                     | "rejects removing a participant…" and "still allows editing the group…" tests                                                                                                                                                                                         | Jest unit, Prisma mocked                                                                      | Pass                                                                                       |
| FR4 Participant removal blocked (UI)      | Removing a participant of a closed group was blocked, with a message                                                                                                                                                                                                  | Manual browser                                                                                | Pass                                                                                       |
| FR4 Information locked (server)           | "closed groups › group information" tests in `src/lib/api.test.ts`                                                                                                                                                                                                    | Jest unit, Prisma mocked                                                                      | Pass                                                                                       |
| FR4 Information locked (UI)               | `group-form.test.tsx`: field disabled with explanation when closed, other settings still save, editable when open and after reopening                                                                                                                                 | Jest component                                                                                | Pass                                                                                       |
| FR4 Information tests detect the bug      | Server check removed: the 4 rejection tests fail. UI lock removed: 3 of the 6 UI tests fail (disabled, explanation, reopen). Both restored: all pass                                                                                                                  | Mutation check, Jest                                                                          | Pass                                                                                       |
| FR4 Information locked (manual)           | Information disabled while closed; group name and currency still editable; saving other settings worked                                                                                                                                                               | Manual browser, current Codespace on `fix/disable-closed-group-info` with uncommitted changes | Pass (not yet checked in a fresh Codespace)                                                |
| FR5 Recurring pause and catch-up          | All 7 tests in `src/lib/recurring-closed-groups.test.ts`                                                                                                                                                                                                              | Jest unit, in-memory Prisma stand-in                                                          | Pass                                                                                       |
| FR5 Filter actually applied               | Copy of `api.ts` without the `isClosed` filter: 5 of the 7 recurring tests fail (the 2 duplicate-safety tests pass either way); unmodified copy passes                                                                                                                | Mutation check, Jest (earlier run)                                                            | Pass                                                                                       |
| NFR1 Server-side enforcement              | The FR2 and FR4 server tests call `src/lib/api.ts` directly, with no UI involved                                                                                                                                                                                      | Jest unit, Prisma mocked                                                                      | Pass                                                                                       |
| Existing behaviour unchanged              | Full `npm test` suite, including the original tests                                                                                                                                                                                                                   | Jest unit                                                                                     | Pass                                                                                       |
| Migration applies to a real database      | `npx prisma migrate status`: 29 migrations, database schema up to date                                                                                                                                                                                                | Real database, read-only check (earlier run)                                                  | Pass                                                                                       |
| Demo data                                 | Read-only queries after `npm run seed:demo`: 1 `final-demo` group, 4 participants, 8 expenses, 27 split rows, 8 activity rows, 1 open recurring link                                                                                                                  | Real database, read-only check (earlier run)                                                  | Pass                                                                                       |
| Demo page loads                           | `GET /groups/final-demo/expenses` on the local dev server returned HTTP 200                                                                                                                                                                                           | Real server and database, smoke check (earlier run)                                           | Pass                                                                                       |
| Closed rule against real PostgreSQL       | No automated test runs the feature against a real database                                                                                                                                                                                                            | Integration                                                                                   | **Not performed**                                                                          |
| Full user flow                            | The repository's Playwright end-to-end suite needs Docker, which this environment doesn't have                                                                                                                                                                        | End-to-end                                                                                    | **Not performed**                                                                          |
| App starts in a fresh Codespace on `main` | On merged `main` (PR #1 and PR #2): setup completed, the app started, `/groups/final-demo` loaded with the seeded data, and `npm test` passed 48 suites, 604 tests. Closed-group behaviour, including the expense restrictions and the dropdowns, was checked by hand | Manual, fresh Codespace                                                                       | Pass (does not include the Information fix)                                                |

### 5.2 Validation commands

| Command                    | Result                                                                                                                                                            |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm test`                 | 50 suites, 630 tests passed                                                                                                                                       |
| `npm run check-types`      | Passed (exit 0)                                                                                                                                                   |
| `npx oxlint src`           | Exit 0, 0 errors                                                                                                                                                  |
| `npm run lint`             | 0 errors, 21 warnings. The same 21 warnings, by file and rule, appear when the template's committed versions of those files are linted, so the feature adds none. |
| `npm run check-formatting` | Passed ("All matched files use Prettier code style!")                                                                                                             |
| `npx prisma validate`      | Valid (earlier run)                                                                                                                                               |

### 5.3 Notes on test types

- **Mocked Prisma.** Every new Jest test runs without a database. `src/lib/api.test.ts` and `setClosed.procedure.test.ts` replace Prisma (or `src/lib/api.ts`) with `jest.fn()` mocks. `recurring-closed-groups.test.ts` uses an in-memory stand-in that applies the query's `isClosed` filter. The component tests (`edit-expense-form.test.tsx`, `group-form.test.tsx`) render the real forms in jsdom with mocked data and no server.
- **What mocked tests show.** They show that the code checks and filters correctly. They do not show that the SQL Prisma generates behaves the same way on PostgreSQL.
- **Real-database evidence.** The only real-database evidence is the read-only checks listed above.
- **Manual browser checks.** I checked the closed and reopened states by hand in the browser (the "Manual browser" rows in 5.1): the closed status and notice, expenses, balances and reimbursements still visible, add-expense controls and "Mark as paid" hidden, the read-only message on an attempted edit, participant removal blocked, and the controls restored after reopening. These original checks ran on the local development environment.
- **Fresh-Codespace checks.** After PR #1 and PR #2 were merged, I created a fresh Codespace on `main`. Setup completed, the app started, `/groups/final-demo` loaded with the seeded data, and the full suite passed (48 suites, 604 tests). There I checked the closed-group behaviour by hand again, including the expense restrictions and the Paid by, Expense Recurrence and Split mode dropdowns, which were disabled while closed and worked again after reopening.
- **Information fix.** Checked by hand only in the current Codespace on `fix/disable-closed-group-info`, with the changes uncommitted: Information was disabled while closed, the group name and currency stayed editable, and saving worked. It has not been checked in a fresh Codespace, because it is not merged yet.
- **Not tested manually.** Saving from a stale tab and direct API calls; their server-side rejection is covered only by mocked unit tests.

### 5.4 AI review

AI assistance (ChatGPT for planning, Claude Code for implementation and review) is logged in `AI_LOG.md`. Review findings and their resolutions:

1. **Group-mismatch bypass (fixed, tested).** `updateExpense` and `deleteExpense` looked expenses up by ID alone. Sending an open group's ID with a closed group's expense could therefore skip the closed check. Both functions now require `existingExpense.groupId === groupId` before checking the group; two unit tests cover it.
2. **Participant removal (fixed, tested).** Removing a participant cascades to the expenses they paid, which would change a closed group's expenses. `updateGroup` now rejects participant removal while closed.
3. **Time zone in the demo seed (fixed, verified).** `node-postgres` sent JavaScript dates in the container's local time zone into `TIMESTAMP` columns without a time zone, which could shift stored times. The seed now passes `.toISOString()` values. This was verified by read-only database queries after seeding; there is no automated test of the seed script.
4. **Migration (resolved).** The Prisma client was regenerated with `isClosed` before the migration was applied, so group pages failed with a missing column. The migration was applied with `npx prisma migrate deploy` after confirming the target database, and `prisma migrate status` now reports the schema up to date.
5. **Recurring catch-up (kept, tested).** Closed groups are skipped only by the query filter, and their recurring links are left open. Reopening therefore reuses Spliit's existing catch-up loop instead of adding new logic. Regression tests cover catch-up, anchor days, re-runs and concurrent passes, and the mutation check above shows the tests detect a missing filter.
6. **Seed safety (fixed).** `seedDemo.ts --reset` refuses to delete a demo group that has receipt documents, so stored files aren't orphaned. A failed rollback no longer hides the original error.

7. **Expense dropdowns in closed groups (fixed, tested).** Found by my own check in a fresh Codespace: Paid by and Expense Recurrence looked disabled but could still be opened and changed. The disabled `fieldset` does not stop Radix dropdowns, which open on pointerdown. The three dropdowns now get `disabled` themselves; the server already rejected the save.
8. **Information editable in closed groups (fixed, tested).** Found by me: the Information field could still be edited and saved while closed. The field is now disabled with an explanation, and `updateGroup` rejects an information change with `FORBIDDEN`. The group name and currency stay editable by decision.

**Known limitations**

- Anyone with the group link can close or reopen it (see 3.3).
- If a group is closed while a recurring-expense pass is already running, that pass may still create its occurrences.
- The Stats page still lists a closed group's recurring expenses as active spending.
- All new automated tests use mocked Prisma. No integration test against a real PostgreSQL database and no end-to-end test was run.
- Saving from a stale tab and direct API calls were not tested manually; their server-side rejection is covered only by mocked unit tests.

**Behaviour that stays allowed while closed (from the open-vs-closed audit)**

None of these change a closed group's expenses; they are group-level settings or viewing limits, recorded here so the behaviour is explicit.

- **Currency display.** The group currency stays editable by decision. Expense amounts are stored as whole numbers in the currency's smallest unit, and they are displayed by dividing by 10 to the power of the group currency's decimal places (`amountAsDecimal` and `formatCurrency` in `src/lib/utils.ts`). `updateGroup` changes only the group's currency fields, never the expenses. So switching the currency code between currencies with different decimal places, such as US dollars (2) to Japanese yen (0), changes how every stored amount and balance is displayed (by a factor of 100 in that example). A group with no currency code (a custom symbol) is always displayed with 2 decimal places. Spliit's own help text for the field warns about this case.
- **Group deletion.** Deletion is off unless `ENABLE_GROUP_DELETION` is set (it is commented out in `.env.example`). When it is on, a closed group can still be scheduled for deletion from Settings (`groups.delete` → `scheduleGroupDeletion`, which has no closed check). Scheduling sets `deleteAt` 30 days ahead. Until then the group can be restored (`groups.restore`), and it stays closed. After that date the group, with all its expenses, is deleted the next time the purge job runs: `GET /api/cron/purge-deleted-groups`, which needs `CRON_SECRET` and an external scheduler. Without a scheduler, nothing is purged automatically.
- **Participants.** Adding and renaming participants stay allowed. Balances are computed only from expenses (`getBalances` in `src/lib/balances.ts`), so adding a participant with no expenses changes no one's balance. Expenses and their splits refer to participants by ID, so a rename changes only the displayed name.
- **Viewing on the edit page.** On a closed group's expense edit page, the disabled form also disables the buttons that open things. From the code, the expected effects are:
  - **Receipts** (when expense documents are enabled): thumbnails are still shown, but can't be opened in the full-size view.
  - **Collapsed sections:** the custom conversion rate and the advanced options can't be expanded if they are collapsed. Each starts open when it holds non-default data: a stored conversion rate, or a split other than even.
  - This is a code-review finding, not a manual browser test.
