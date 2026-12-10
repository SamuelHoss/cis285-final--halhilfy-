/**
 * The demo group seeded by `npm run seed:demo` (see seedDemo.ts): a weekend
 * trip shared by four people, with expenses spread over the last two weeks, a
 * reimbursement and a monthly recurring expense. Enough to show every group
 * tab (expenses, balances, reimbursements, stats, activity) and to try closing
 * and reopening the group.
 *
 * Pure data, with no database access, so it can be unit tested. Every id is
 * fixed and starts with `final-demo`, so the seed only ever touches its own
 * rows. Dates are relative to `today`, so the demo looks current whenever the
 * Codespace is created.
 */
import { nextRecurringDate } from '../lib/recurrence'

export const DEMO_GROUP_ID = 'final-demo'

// Category ids inserted by migration 20240108194443_add_categories.
const CATEGORY = {
  payment: 1,
  sports: 6,
  foodAndDrink: 7,
  diningOut: 8,
  groceries: 9,
  gasFuel: 31,
  hotel: 32,
  tvPhoneInternet: 41,
} as const

const PARTICIPANTS = {
  alex: { id: `${DEMO_GROUP_ID}-alex`, name: 'Alex' },
  blake: { id: `${DEMO_GROUP_ID}-blake`, name: 'Blake' },
  casey: { id: `${DEMO_GROUP_ID}-casey`, name: 'Casey' },
  drew: { id: `${DEMO_GROUP_ID}-drew`, name: 'Drew' },
}
type ParticipantKey = keyof typeof PARTICIPANTS
const EVERYONE = Object.keys(PARTICIPANTS) as ParticipantKey[]

export type DemoExpense = {
  id: string
  title: string
  /** In cents: the group's currency is USD. */
  amount: number
  categoryId: number
  paidById: string
  /** Split evenly between these participants (stored as one share each). */
  paidForIds: string[]
  /** A date-only value, as `YYYY-MM-DD`, for the `@db.Date` column. */
  expenseDate: string
  createdAt: Date
  isReimbursement: boolean
  recurrenceRule: 'NONE' | 'MONTHLY'
  notes: string | null
}

export type DemoRecurringLink = {
  id: string
  currentFrameExpenseId: string
  nextExpenseDate: Date
  anchorDay: number
}

export type DemoData = {
  group: {
    id: string
    name: string
    information: string
    currency: string
    currencyCode: string
    createdAt: Date
  }
  participants: { id: string; name: string }[]
  expenses: DemoExpense[]
  recurringLinks: DemoRecurringLink[]
}

const toDateOnly = (date: Date) => date.toISOString().slice(0, 10)

/**
 * Builds the demo group as of `today`. The same `today` always gives the same
 * data.
 */
export function buildDemoData(today: Date = new Date()): DemoData {
  // Calendar date at UTC midnight, the way the app stores expense dates.
  const day = (daysAgo: number) =>
    new Date(
      Date.UTC(
        today.getUTCFullYear(),
        today.getUTCMonth(),
        today.getUTCDate() - daysAgo,
      ),
    )
  const firstOfMonth = new Date(
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1),
  )

  let sequence = 0
  const expense = ({
    key,
    title,
    amount,
    categoryId,
    paidBy,
    paidFor = EVERYONE,
    date,
    isReimbursement = false,
    recurrenceRule = 'NONE',
    notes = null,
  }: {
    key: string
    title: string
    amount: number
    categoryId: number
    paidBy: ParticipantKey
    paidFor?: ParticipantKey[]
    date: Date
    isReimbursement?: boolean
    recurrenceRule?: 'NONE' | 'MONTHLY'
    notes?: string | null
  }): DemoExpense => {
    sequence += 1
    return {
      id: `${DEMO_GROUP_ID}-${key}`,
      title,
      amount,
      categoryId,
      paidById: PARTICIPANTS[paidBy].id,
      paidForIds: paidFor.map((key) => PARTICIPANTS[key].id),
      expenseDate: toDateOnly(date),
      // Noon on the expense date, a minute apart, so that the list (sorted by
      // date, then creation time) and the activity log keep a stable order.
      createdAt: new Date(date.getTime() + 12 * 3600_000 + sequence * 60_000),
      isReimbursement,
      recurrenceRule,
      notes,
    }
  }

  const expenses = [
    expense({
      key: 'cabin',
      title: 'Cabin rental (2 nights)',
      amount: 48000,
      categoryId: CATEGORY.hotel,
      paidBy: 'alex',
      date: day(12),
      notes: 'Booked online; includes the cleaning fee.',
    }),
    expense({
      key: 'groceries',
      title: 'Groceries for the cabin',
      amount: 12650,
      categoryId: CATEGORY.groceries,
      paidBy: 'blake',
      date: day(12),
    }),
    expense({
      key: 'gas',
      title: 'Gas for the drive',
      amount: 6400,
      categoryId: CATEGORY.gasFuel,
      paidBy: 'drew',
      paidFor: ['alex', 'casey', 'drew'],
      date: day(11),
    }),
    expense({
      key: 'dinner',
      title: 'Dinner at the lakeside grill',
      amount: 18400,
      categoryId: CATEGORY.diningOut,
      paidBy: 'casey',
      date: day(10),
    }),
    expense({
      key: 'kayaks',
      title: 'Kayak rentals',
      amount: 9000,
      categoryId: CATEGORY.sports,
      paidBy: 'alex',
      paidFor: ['alex', 'blake', 'casey'],
      date: day(10),
    }),
    expense({
      key: 'coffee',
      title: 'Coffee and snacks',
      amount: 2350,
      categoryId: CATEGORY.foodAndDrink,
      paidBy: 'blake',
      date: day(3),
    }),
    expense({
      key: 'reimbursement',
      title: 'Reimbursement',
      amount: 5000,
      categoryId: CATEGORY.payment,
      paidBy: 'blake',
      paidFor: ['alex'],
      date: day(2),
      isReimbursement: true,
    }),
    expense({
      key: 'streaming',
      title: 'Shared streaming subscription',
      amount: 1999,
      categoryId: CATEGORY.tvPhoneInternet,
      paidBy: 'alex',
      date: firstOfMonth,
      recurrenceRule: 'MONTHLY',
    }),
  ]

  // Next occurrence on the 1st of next month: never already due, so viewing
  // the group does not generate copies of it right after seeding.
  const recurringLinks = expenses
    .filter((e) => e.recurrenceRule === 'MONTHLY')
    .map((e) => ({
      id: `${e.id}-link`,
      currentFrameExpenseId: e.id,
      nextExpenseDate: nextRecurringDate('MONTHLY', firstOfMonth, 1),
      anchorDay: 1,
    }))

  return {
    group: {
      id: DEMO_GROUP_ID,
      name: 'Weekend Cabin Trip (Demo)',
      information:
        'Demo group for the CIS 285 final project. Try the Close group button in the group settings: expenses become read-only until the group is reopened.',
      currency: '$',
      currencyCode: 'USD',
      createdAt: new Date(day(14).getTime() + 9 * 3600_000),
    },
    participants: Object.values(PARTICIPANTS),
    expenses,
    recurringLinks,
  }
}
