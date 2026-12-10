/**
 * Regression tests for recurring expenses in closed groups: closing pauses a
 * series, reopening resumes it and catches up every occurrence missed while it
 * was closed, and no occurrence is ever created twice.
 *
 * `createRecurringExpenses` (src/lib/api.ts) runs at the start of every
 * `getGroupExpenses` call, so these tests drive it through that public
 * function, and close and reopen groups through the real `setGroupClosed`.
 *
 * Prisma is replaced by a small in-memory database (`db` below) rather than by
 * bare `jest.fn()`s, so that what the code writes is what the next pass reads.
 * It implements only the calls this path makes, and applies the `where` of the
 * due-links query itself: open link, due date, and the closed-group filter. Any
 * filter it does not know makes it throw, so a change to that query cannot be
 * silently ignored here. This exercises the application logic, not Postgres:
 * the SQL Prisma generates for the relation filter is not tested here.
 */
import { getGroupExpenses, setGroupClosed } from './api'
import { prisma } from './prisma'

let mockIdCount = 0
jest.mock('./random', () => ({
  randomId: () => `generated-${++mockIdCount}`,
}))

jest.mock('./prisma', () => ({ prisma: {} }))

type Expense = {
  id: string
  groupId: string
  title: string
  amount: number
  categoryId: number
  paidById: string
  recurrenceRule: string
  expenseDate: Date
  createdAt: Date
  paidFor: { expenseId: string; participantId: string; shares: number }[]
  documents: { id: string; url: string; width: number; height: number }[]
}
type Link = {
  id: string
  groupId: string
  currentFrameExpenseId: string
  nextExpenseDate: Date
  nextExpenseCreatedAt: Date | null
  anchorDay: number | null
}

const db = {
  groups: new Map<string, { id: string; isClosed: boolean }>(),
  expenses: new Map<string, Expense>(),
  links: new Map<string, Link>(),
}

const KNOWN_LINK_FILTERS = [
  'nextExpenseCreatedAt',
  'nextExpenseDate',
  'currentFrameExpense',
]

function withRelations(expense: Expense) {
  return {
    ...expense,
    paidBy: { id: expense.paidById },
    category: null,
    paidFor: expense.paidFor,
    documents: expense.documents,
  }
}

function findDueLinks({ where }: { where: Record<string, any> }) {
  const unknown = Object.keys(where).filter(
    (key) => !KNOWN_LINK_FILTERS.includes(key),
  )
  if (unknown.length > 0)
    throw new Error(`Fake database: unsupported filter ${unknown.join(', ')}`)

  return [...db.links.values()]
    .filter((link) => {
      if (where.nextExpenseCreatedAt === null && link.nextExpenseCreatedAt)
        return false
      if (
        where.nextExpenseDate?.lte &&
        link.nextExpenseDate > where.nextExpenseDate.lte
      )
        return false
      const groupFilter = where.currentFrameExpense?.group
      if (groupFilter && 'isClosed' in groupFilter) {
        const expense = db.expenses.get(link.currentFrameExpenseId)!
        if (db.groups.get(expense.groupId)!.isClosed !== groupFilter.isClosed)
          return false
      }
      return true
    })
    .map((link) => ({
      ...link,
      currentFrameExpense: withRelations(
        db.expenses.get(link.currentFrameExpenseId)!,
      ),
    }))
}

/**
 * Runs `callback` like `prisma.$transaction`: if it throws, whatever it wrote
 * is undone, as Postgres rolls back a failed transaction. Each transaction
 * keeps its own undo log, so transactions running at the same time do not
 * undo each other's writes.
 */
async function transaction(callback: (tx: unknown) => Promise<unknown>) {
  const undo: (() => void)[] = []
  const tx = {
    expense: {
      create: async ({ data }: { data: any }) => {
        const { recurringExpenseLink, paidFor, documents, ...fields } = data
        if (db.expenses.has(fields.id))
          throw new Error(`Unique constraint failed on Expense.id`)
        const expense: Expense = {
          ...fields,
          paidFor: paidFor.createMany.data.map((p: any) => ({
            ...p,
            expenseId: fields.id,
          })),
          documents: documents.createMany.data,
        }
        db.expenses.set(expense.id, expense)
        undo.push(() => db.expenses.delete(expense.id))

        const link: Link = {
          ...recurringExpenseLink.create,
          currentFrameExpenseId: expense.id,
          nextExpenseCreatedAt: null,
        }
        db.links.set(link.id, link)
        undo.push(() => db.links.delete(link.id))
        return withRelations(expense)
      },
    },
    recurringExpenseLink: {
      // Prisma's update throws (P2025) when its `where` matches no row; the
      // `nextExpenseCreatedAt: null` condition is what stops a link that
      // another pass already advanced from being advanced again.
      update: async ({ where, data }: { where: any; data: any }) => {
        const link = db.links.get(where.id)
        if (
          !link ||
          (where.nextExpenseCreatedAt === null && link.nextExpenseCreatedAt)
        )
          throw new Error('Record to update not found.')
        const previous = { ...link }
        Object.assign(link, data)
        undo.push(() => db.links.set(previous.id, previous))
        return link
      },
    },
  }
  try {
    return await callback(tx)
  } catch (error) {
    undo.reverse().forEach((step) => step())
    throw error
  }
}

Object.assign(prisma, {
  $transaction: transaction,
  recurringExpenseLink: { findMany: async (args: any) => findDueLinks(args) },
  expense: {
    findMany: async ({ where }: { where: { groupId: string } }) =>
      [...db.expenses.values()].filter((e) => e.groupId === where.groupId),
  },
  group: {
    updateMany: async ({ where, data }: { where: any; data: any }) => {
      const group = db.groups.get(where.id)
      if (!group) return { count: 0 }
      Object.assign(group, data)
      return { count: 1 }
    },
  },
})

const utc = (year: number, month: number, day: number, hour = 0) =>
  new Date(Date.UTC(year, month - 1, day, hour))
const day = (date: Date) => date.toISOString().slice(0, 10)

/** A group with one recurring series whose first occurrence is `firstDate`. */
function addSeries({
  groupId,
  isClosed = false,
  recurrenceRule,
  firstDate,
  nextExpenseDate,
  anchorDay,
}: {
  groupId: string
  isClosed?: boolean
  recurrenceRule: 'DAILY' | 'MONTHLY'
  firstDate: Date
  nextExpenseDate: Date
  anchorDay: number | null
}) {
  db.groups.set(groupId, { id: groupId, isClosed })
  const expenseId = `${groupId}-first`
  db.expenses.set(expenseId, {
    id: expenseId,
    groupId,
    title: 'Subscription',
    amount: 1000,
    categoryId: 0,
    paidById: `${groupId}-alice`,
    recurrenceRule,
    expenseDate: firstDate,
    createdAt: firstDate,
    paidFor: [
      { expenseId, participantId: `${groupId}-alice`, shares: 1 },
      { expenseId, participantId: `${groupId}-bob`, shares: 1 },
    ],
    documents: [],
  })
  db.links.set(`${groupId}-link`, {
    id: `${groupId}-link`,
    groupId,
    currentFrameExpenseId: expenseId,
    nextExpenseDate,
    nextExpenseCreatedAt: null,
    anchorDay,
  })
}

const expensesOf = (groupId: string) =>
  [...db.expenses.values()]
    .filter((e) => e.groupId === groupId)
    .sort((a, b) => a.expenseDate.getTime() - b.expenseDate.getTime())

const openLinksOf = (groupId: string) =>
  [...db.links.values()].filter(
    (l) => l.groupId === groupId && l.nextExpenseCreatedAt === null,
  )

/** The (one) open link must point at the latest occurrence of the series. */
function expectSeriesHead(groupId: string, nextExpenseDate: Date) {
  const open = openLinksOf(groupId)
  expect(open).toHaveLength(1)
  expect(open[0].nextExpenseDate).toEqual(nextExpenseDate)
  expect(open[0].currentFrameExpenseId).toBe(expensesOf(groupId).at(-1)!.id)
}

// A daily series whose next occurrence was due three days before "now".
const NOW = utc(2026, 3, 10, 12)
const dailySeries = (groupId: string, isClosed: boolean) =>
  addSeries({
    groupId,
    isClosed,
    recurrenceRule: 'DAILY',
    firstDate: utc(2026, 3, 6),
    nextExpenseDate: utc(2026, 3, 7),
    anchorDay: null,
  })

beforeEach(() => {
  db.groups.clear()
  db.expenses.clear()
  db.links.clear()
  mockIdCount = 0
  jest.useFakeTimers({ now: NOW })
})

afterEach(() => jest.useRealTimers())

describe('recurring expenses of closed groups', () => {
  it('generates nothing for a closed group and leaves its series untouched', async () => {
    dailySeries('closed', true)

    await getGroupExpenses('closed')

    expect(expensesOf('closed')).toHaveLength(1)
    expect(db.links.get('closed-link')).toEqual({
      id: 'closed-link',
      groupId: 'closed',
      currentFrameExpenseId: 'closed-first',
      nextExpenseDate: utc(2026, 3, 7),
      nextExpenseCreatedAt: null,
      anchorDay: null,
    })
  })

  it('keeps generating for open groups while another group is closed', async () => {
    dailySeries('open', false)
    dailySeries('closed', true)

    // The pass covers every group, whichever one is being viewed.
    await getGroupExpenses('closed')

    expect(expensesOf('open').map((e) => day(e.expenseDate))).toEqual([
      '2026-03-06',
      '2026-03-07',
      '2026-03-08',
      '2026-03-09',
      '2026-03-10',
    ])
    expectSeriesHead('open', utc(2026, 3, 11))
    expect(expensesOf('closed')).toHaveLength(1)
  })

  it('resumes after reopening and catches up every occurrence missed while closed', async () => {
    dailySeries('trip', false)
    jest.setSystemTime(utc(2026, 3, 6, 12))
    await getGroupExpenses('trip')
    expect(expensesOf('trip')).toHaveLength(1) // next one not due yet

    await setGroupClosed('trip', true)
    jest.setSystemTime(NOW) // four occurrences come due while closed
    await getGroupExpenses('trip')
    expect(expensesOf('trip')).toHaveLength(1)
    expect(openLinksOf('trip')[0].nextExpenseDate).toEqual(utc(2026, 3, 7))

    await setGroupClosed('trip', false)
    await getGroupExpenses('trip')

    const generated = expensesOf('trip').slice(1)
    expect(generated.map((e) => day(e.expenseDate))).toEqual([
      '2026-03-07',
      '2026-03-08',
      '2026-03-09',
      '2026-03-10',
    ])
    // Each occurrence is a full copy of the series, with its own id and splits.
    for (const expense of generated) {
      expect(expense).toMatchObject({
        groupId: 'trip',
        title: 'Subscription',
        amount: 1000,
        paidById: 'trip-alice',
        recurrenceRule: 'DAILY',
      })
      expect(expense.paidFor.map((p) => p.expenseId)).toEqual([
        expense.id,
        expense.id,
      ])
    }
    // Every superseded link is closed off; only the newest one stays open.
    expect(
      [...db.links.values()].filter((l) => l.nextExpenseCreatedAt !== null),
    ).toHaveLength(4)
    expectSeriesHead('trip', utc(2026, 3, 11))
  })

  it('keeps the anchor day of a monthly series when catching up after reopening', async () => {
    addSeries({
      groupId: 'rent',
      isClosed: true,
      recurrenceRule: 'MONTHLY',
      firstDate: utc(2026, 1, 31),
      nextExpenseDate: utc(2026, 2, 28),
      anchorDay: 31,
    })
    jest.setSystemTime(utc(2026, 4, 15, 12))
    await getGroupExpenses('rent')
    expect(expensesOf('rent')).toHaveLength(1)

    await setGroupClosed('rent', false)
    await getGroupExpenses('rent')

    // Clamped to 28 February and 30 April, back on the 31st in March.
    expect(expensesOf('rent').map((e) => day(e.expenseDate))).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
    ])
    expectSeriesHead('rent', utc(2026, 4, 30))
    expect(openLinksOf('rent')[0].anchorDay).toBe(31)
  })

  it('creates no duplicates when the pass runs again after catching up', async () => {
    dailySeries('trip', true)
    await setGroupClosed('trip', false)

    await getGroupExpenses('trip')
    const afterFirstPass = expensesOf('trip').map((e) => e.id)
    await getGroupExpenses('trip')
    await getGroupExpenses('trip')

    expect(expensesOf('trip').map((e) => e.id)).toEqual(afterFirstPass)
    expect(afterFirstPass).toHaveLength(5)
    expectSeriesHead('trip', utc(2026, 3, 11))
  })

  it('creates each missed occurrence once when two viewers catch up at the same time', async () => {
    dailySeries('trip', true)
    await setGroupClosed('trip', false)
    const consoleError = jest.spyOn(console, 'error').mockImplementation()

    // Both passes read the same due link before either writes.
    await Promise.all([getGroupExpenses('trip'), getGroupExpenses('trip')])
    // The two passes did collide: the losing one's link update matched no
    // row, its transaction was rolled back, and it stopped (and logged).
    expect(consoleError).toHaveBeenCalledWith(
      'Failed to created recurringExpense for expenseId: %s',
      expect.any(String),
    )
    // Whatever the losing pass left due, the next pass finishes.
    await getGroupExpenses('trip')
    consoleError.mockRestore()

    const dates = expensesOf('trip').map((e) => day(e.expenseDate))
    expect(dates).toEqual([
      '2026-03-06',
      '2026-03-07',
      '2026-03-08',
      '2026-03-09',
      '2026-03-10',
    ])
    expect(new Set(dates).size).toBe(dates.length)
    expectSeriesHead('trip', utc(2026, 3, 11))
  })

  it('pauses again when the group is closed after catching up', async () => {
    dailySeries('trip', false)
    await getGroupExpenses('trip')
    expect(expensesOf('trip')).toHaveLength(5)

    await setGroupClosed('trip', true)
    jest.setSystemTime(utc(2026, 3, 13, 12))
    await getGroupExpenses('trip')

    expect(expensesOf('trip')).toHaveLength(5)
    expectSeriesHead('trip', utc(2026, 3, 11))
  })
})
