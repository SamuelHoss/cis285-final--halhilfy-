/**
 * Seeds the demo group `final-demo` (see demo-data.ts). Run with
 * `npm run seed:demo`; .devcontainer/post-create.sh runs it once when a
 * Codespace is created.
 *
 * Idempotent: if the group already exists, nothing is written, so running it
 * again neither duplicates rows nor undoes changes made to the demo in the app.
 * Everything is written in one transaction, so a failed run leaves nothing
 * half-seeded behind.
 *
 *   npm run seed:demo              create the demo group if it is missing
 *   npm run seed:demo -- --reset   delete the demo group and create it again
 *
 * Only rows of the `final-demo` group are ever written or deleted.
 *
 * Talks to postgres through `pg` rather than Prisma for the reason given in
 * perf/seed.ts: the generated Prisma 7 client is ESM-only and cannot be loaded
 * from the CommonJS context tsx runs this script in.
 */
import { Client } from 'pg'
import { buildDemoData, DEMO_GROUP_ID } from './demo-data'

// Same connection as the Prisma CLI (prisma.config.ts): .env is loaded when
// present, and variables already set in the environment take precedence.
try {
  require('dotenv').config({ quiet: true })
} catch {}

async function main() {
  const reset = process.argv.includes('--reset')
  const connectionString =
    process.env.POSTGRES_URL_NON_POOLING ?? process.env.POSTGRES_PRISMA_URL
  if (!connectionString) {
    throw new Error(
      'POSTGRES_URL_NON_POOLING or POSTGRES_PRISMA_URL must be set (see .env.example).',
    )
  }
  // Report where the seed goes without printing credentials.
  const target = new URL(connectionString)
  console.log(
    `Seeding demo group "${DEMO_GROUP_ID}" into ${target.hostname}:${target.port || 5432}/${target.pathname.slice(1) || '(default database)'}`,
  )

  const client = new Client({ connectionString })
  await client.connect()
  try {
    await client.query('BEGIN')
    const created = await seed(client, reset)
    await client.query('COMMIT')
    console.log(
      created
        ? `Created demo group "${DEMO_GROUP_ID}".`
        : `Demo group "${DEMO_GROUP_ID}" already exists; left unchanged. Use --reset to recreate it.`,
    )
  } catch (error) {
    // If the connection itself failed, ROLLBACK fails too; report the error
    // that caused it rather than that one. Postgres discards the transaction
    // when the connection closes, so nothing is committed either way.
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    await client.end()
  }
}

/** Returns whether the group was created. */
async function seed(client: Client, reset: boolean): Promise<boolean> {
  const { rows: categories } = await client.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM "Category"',
  )
  if (categories[0].count === 0) {
    throw new Error(
      'No categories found. The database is missing its migrations; run `npx prisma migrate deploy` first.',
    )
  }

  if (reset) {
    // Uploaded files live in S3, which this script does not clean up (see
    // purgeGroup in src/lib/group-deletion.ts). Rather than leave them behind,
    // refuse to reset a demo that has attachments. Checked before anything is
    // deleted; the error rolls the transaction back.
    const { rows: documents } = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM "ExpenseDocument" d
       JOIN "Expense" e ON e.id = d."expenseId"
       WHERE e."groupId" = $1`,
      [DEMO_GROUP_ID],
    )
    if (documents[0].count > 0) {
      throw new Error(
        `Reset aborted: the demo group has ${documents[0].count} attached document(s). Remove them from its expenses in the app first, then run the reset again. Nothing was deleted.`,
      )
    }

    // Normally deletes nothing after the check above; it covers a document
    // attached in the meantime. Documents are only detached from a deleted
    // expense (no cascade), so they are removed explicitly. Deleting the group
    // cascades to its participants, expenses, splits, recurring links and
    // activities.
    await client.query(
      'DELETE FROM "ExpenseDocument" WHERE "expenseId" IN (SELECT id FROM "Expense" WHERE "groupId" = $1)',
      [DEMO_GROUP_ID],
    )
    await client.query('DELETE FROM "Group" WHERE id = $1', [DEMO_GROUP_ID])
  }

  const data = buildDemoData()

  // Timestamps are passed as UTC ISO strings, never as Date objects:
  // node-postgres sends a Date in the process's local time zone, and these
  // TIMESTAMP(3) columns (without time zone, which Prisma reads as UTC)
  // discard the offset, so outside UTC every value would shift. Postgres
  // ignores the zone in the string for this column type, storing the UTC time.

  // The group row decides whether this run seeds anything. ON CONFLICT makes
  // a concurrent second run wait for the first to commit, then do nothing.
  const { rowCount } = await client.query(
    `INSERT INTO "Group" (id, name, information, currency, "currencyCode", "createdAt", "isClosed")
     VALUES ($1, $2, $3, $4, $5, $6, false)
     ON CONFLICT (id) DO NOTHING`,
    [
      data.group.id,
      data.group.name,
      data.group.information,
      data.group.currency,
      data.group.currencyCode,
      data.group.createdAt.toISOString(),
    ],
  )
  if (rowCount === 0) return false

  for (const participant of data.participants) {
    await client.query(
      'INSERT INTO "Participant" (id, name, "groupId") VALUES ($1, $2, $3)',
      [participant.id, participant.name, DEMO_GROUP_ID],
    )
  }

  for (const expense of data.expenses) {
    await client.query(
      `INSERT INTO "Expense" (id, "groupId", "expenseDate", title, "categoryId", amount, "paidById",
         "isReimbursement", "splitMode", "createdAt", notes, "recurrenceRule")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'EVENLY', $9, $10, $11)`,
      [
        expense.id,
        DEMO_GROUP_ID,
        expense.expenseDate,
        expense.title,
        expense.categoryId,
        expense.amount,
        expense.paidById,
        expense.isReimbursement,
        expense.createdAt.toISOString(),
        expense.notes,
        expense.recurrenceRule,
      ],
    )
    for (const participantId of expense.paidForIds) {
      await client.query(
        'INSERT INTO "ExpensePaidFor" ("expenseId", "participantId", shares) VALUES ($1, $2, 1)',
        [expense.id, participantId],
      )
    }
    // Shown in the Activity tab, as if each expense had been added in the app.
    await client.query(
      `INSERT INTO "Activity" (id, "groupId", time, "activityType", "participantId", "expenseId", data)
       VALUES ($1, $2, $3, 'CREATE_EXPENSE', $4, $5, $6)`,
      [
        `${expense.id}-created`,
        DEMO_GROUP_ID,
        expense.createdAt.toISOString(),
        expense.paidById,
        expense.id,
        expense.title,
      ],
    )
  }

  for (const link of data.recurringLinks) {
    await client.query(
      `INSERT INTO "RecurringExpenseLink" (id, "groupId", "currentFrameExpenseId", "nextExpenseDate", "anchorDay")
       VALUES ($1, $2, $3, $4, $5)`,
      [
        link.id,
        DEMO_GROUP_ID,
        link.currentFrameExpenseId,
        link.nextExpenseDate.toISOString(),
        link.anchorDay,
      ],
    )
  }

  return true
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
