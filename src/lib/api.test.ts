import { TRPCError } from '@trpc/server'
import {
  createExpense,
  deleteExpense,
  getGroupExpenses,
  GROUP_CLOSED_INFORMATION_MESSAGE,
  GROUP_CLOSED_MESSAGE,
  setGroupClosed,
  updateExpense,
  updateGroup,
} from './api'
import { prisma } from './prisma'
import { ExpenseFormValues } from './schemas'

jest.mock('./prisma', () => ({
  prisma: {
    $transaction: jest.fn(),
    activity: { create: jest.fn() },
    expense: {
      create: jest.fn(),
      delete: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    group: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
    recurringExpenseLink: { findMany: jest.fn() },
  },
}))

let mockIdCount = 0
jest.mock('./random', () => ({
  randomId: () => `random-id-${++mockIdCount}`,
}))

describe('getGroupExpenses', () => {
  it('copies the documents of a recurring expense to the next occurrence instead of moving them', async () => {
    const document = {
      id: 'document-1',
      url: 'https://example.com/receipt.jpg',
      width: 800,
      height: 600,
      expenseId: 'expense-1',
    }
    const currentFrameExpense = {
      id: 'expense-1',
      groupId: 'group-1',
      title: 'Rent',
      amount: 1000,
      categoryId: 0,
      paidById: 'participant-1',
      recurrenceRule: 'DAILY',
      createdAt: new Date(),
      category: null,
      paidBy: { id: 'participant-1' },
      paidFor: [
        { expenseId: 'expense-1', participantId: 'participant-1', shares: 1 },
      ],
      documents: [document],
    }

    const createExpense = jest.fn(async ({ data }) => ({
      ...currentFrameExpense,
      id: data.id,
      createdAt: new Date(),
    }))
    const transaction = {
      expense: { create: createExpense },
      recurringExpenseLink: { update: jest.fn() },
    }

    jest.mocked(prisma.recurringExpenseLink.findMany).mockResolvedValue([
      {
        id: 'link-1',
        groupId: 'group-1',
        currentFrameExpenseId: 'expense-1',
        // An hour ago, so exactly one daily occurrence is due.
        nextExpenseDate: new Date(Date.now() - 60 * 60 * 1000),
        nextExpenseCreatedAt: null,
        currentFrameExpense,
      },
    ] as never)
    jest
      .mocked(prisma.$transaction)
      .mockImplementation((async (callback: (tx: unknown) => unknown) =>
        callback(transaction)) as never)
    jest.mocked(prisma.expense.findMany).mockResolvedValue([])

    await getGroupExpenses('group-1')

    expect(createExpense).toHaveBeenCalledTimes(1)
    const { documents } = createExpense.mock.calls[0][0].data
    expect(documents).toEqual({
      createMany: {
        data: [
          {
            id: expect.any(String),
            url: document.url,
            width: document.width,
            height: document.height,
          },
        ],
      },
    })
    // Reusing the id would point the existing document at the new expense
    // and take it away from the expense it was uploaded for.
    expect(documents.createMany.data[0].id).not.toBe(document.id)
  })
})

describe('createRecurringExpenses', () => {
  const day = (date: Date) => date.toISOString().slice(0, 10)

  function setUp({
    recurrenceRule,
    expenseDate,
    nextExpenseDate,
    anchorDay,
  }: {
    recurrenceRule: string | null
    expenseDate: Date
    nextExpenseDate: Date
    anchorDay: number | null
  }) {
    const currentFrameExpense = {
      id: 'expense-1',
      groupId: 'group-1',
      title: 'Rent',
      amount: 1000,
      categoryId: 0,
      paidById: 'participant-1',
      recurrenceRule,
      expenseDate,
      createdAt: new Date(),
      category: null,
      paidBy: { id: 'participant-1' },
      paidFor: [],
      documents: [],
    }
    const createExpense = jest.fn(async ({ data }) => ({
      ...currentFrameExpense,
      id: data.id,
      expenseDate: data.expenseDate,
      createdAt: new Date(),
    }))
    const updateLink = jest.fn()
    const transaction = {
      expense: { create: createExpense },
      recurringExpenseLink: { update: updateLink },
    }
    jest.mocked(prisma.recurringExpenseLink.findMany).mockResolvedValue([
      {
        id: 'link-1',
        groupId: 'group-1',
        currentFrameExpenseId: 'expense-1',
        nextExpenseDate,
        nextExpenseCreatedAt: null,
        anchorDay,
        currentFrameExpense,
      },
    ] as never)
    jest
      .mocked(prisma.$transaction)
      .mockImplementation((async (callback: (tx: unknown) => unknown) =>
        callback(transaction)) as never)
    jest.mocked(prisma.expense.findMany).mockResolvedValue([])
    return { createExpense, updateLink }
  }

  beforeEach(() => jest.clearAllMocks())

  it.each([null, 'NONE'])(
    'creates nothing and returns when the rule is %p',
    async (recurrenceRule) => {
      const { createExpense } = setUp({
        recurrenceRule,
        expenseDate: new Date(Date.UTC(2025, 0, 31)),
        nextExpenseDate: new Date(Date.UTC(2025, 1, 28)),
        anchorDay: null,
      })

      await getGroupExpenses('group-1')

      expect(createExpense).not.toHaveBeenCalled()
    },
  )

  it('keeps the stored anchor day across a short month', async () => {
    const { createExpense } = setUp({
      recurrenceRule: 'MONTHLY',
      expenseDate: new Date(Date.UTC(2025, 0, 31)),
      nextExpenseDate: new Date(Date.UTC(2025, 1, 28)),
      anchorDay: 31,
    })

    await getGroupExpenses('group-1')

    const created = createExpense.mock.calls.map(([{ data }]) => data)
    expect(day(created[0].expenseDate)).toBe('2025-02-28')
    expect(day(created[1].expenseDate)).toBe('2025-03-31')
    expect(created[0].recurringExpenseLink.create.anchorDay).toBe(31)
  })

  it('derives the anchor day of a link created before the column existed', async () => {
    const { createExpense, updateLink } = setUp({
      recurrenceRule: 'MONTHLY',
      expenseDate: new Date(Date.UTC(2025, 0, 31)),
      nextExpenseDate: new Date(Date.UTC(2025, 1, 28)),
      anchorDay: null,
    })

    await getGroupExpenses('group-1')

    const created = createExpense.mock.calls.map(([{ data }]) => data)
    expect(day(created[1].expenseDate)).toBe('2025-03-31')
    expect(created[0].recurringExpenseLink.create.anchorDay).toBe(31)
    expect(updateLink.mock.calls[0][0].data.anchorDay).toBe(31)
  })

  it('repeats a yearly expense on 29 February in common years', async () => {
    const { createExpense } = setUp({
      recurrenceRule: 'YEARLY',
      expenseDate: new Date(Date.UTC(2024, 1, 29)),
      nextExpenseDate: new Date(Date.UTC(2025, 1, 28)),
      anchorDay: null,
    })

    await getGroupExpenses('group-1')

    const created = createExpense.mock.calls.map(([{ data }]) => data)
    expect(day(created[0].expenseDate)).toBe('2025-02-28')
    expect(day(created[1].expenseDate)).toBe('2026-02-28')
    expect(created[0].recurringExpenseLink.create.anchorDay).toBe(29)
  })
})

describe('updateExpense', () => {
  const existingExpense = {
    id: 'expense-1',
    groupId: 'group-1',
    title: 'Rent',
    expenseDate: new Date(Date.UTC(2025, 0, 15)),
    recurrenceRule: 'MONTHLY',
    paidFor: [{ expenseId: 'expense-1', participantId: 'participant-1' }],
    documents: [],
    recurringExpenseLink: {
      id: 'link-1',
      nextExpenseCreatedAt: null,
      nextExpenseDate: new Date(Date.UTC(2025, 1, 15)),
      anchorDay: 15,
    },
  }

  const formValues = (
    overrides: Partial<ExpenseFormValues>,
  ): ExpenseFormValues =>
    ({
      expenseDate: existingExpense.expenseDate,
      title: 'Rent',
      category: 0,
      amount: 1000,
      paidBy: 'participant-1',
      paidFor: [{ participant: 'participant-1', shares: 1 }],
      splitMode: 'EVENLY',
      isReimbursement: false,
      documents: [],
      recurrenceRule: 'MONTHLY',
      ...overrides,
    }) as ExpenseFormValues

  async function linkUpdate(values: ExpenseFormValues) {
    jest.mocked(prisma.group.findUnique).mockResolvedValue({
      id: 'group-1',
      participants: [{ id: 'participant-1' }],
    } as never)
    jest
      .mocked(prisma.expense.findUnique)
      .mockResolvedValue(existingExpense as never)
    await updateExpense('group-1', 'expense-1', values)
    return jest.mocked(prisma.expense.update).mock.calls[0][0].data
      .recurringExpenseLink
  }

  beforeEach(() => jest.clearAllMocks())

  it('reschedules the next occurrence from the new expense date', async () => {
    const link = await linkUpdate(
      formValues({ expenseDate: new Date(Date.UTC(2025, 0, 31)) }),
    )

    expect(link).toEqual({
      update: {
        nextExpenseDate: new Date(Date.UTC(2025, 1, 28)),
        anchorDay: 31,
      },
      delete: false,
    })
  })

  it('leaves the link alone when neither the date nor the rule changes', async () => {
    const link = await linkUpdate(formValues({ title: 'New rent' }))

    expect(link).toEqual({ delete: false })
  })

  it('only deletes the link when the rule is switched to NONE', async () => {
    const link = await linkUpdate(
      formValues({
        recurrenceRule: 'NONE',
        expenseDate: new Date(Date.UTC(2025, 0, 31)),
      }),
    )

    expect(link).toEqual({ delete: true })
  })

  it('schedules the next occurrence a year later when switching to yearly', async () => {
    const link = await linkUpdate(formValues({ recurrenceRule: 'YEARLY' }))

    expect(link?.update).toEqual({
      nextExpenseDate: new Date(Date.UTC(2026, 0, 15)),
      anchorDay: 15,
    })
  })

  it('clears the anchor day when switching to weekly', async () => {
    const link = await linkUpdate(formValues({ recurrenceRule: 'WEEKLY' }))

    expect(link?.update).toEqual({
      nextExpenseDate: new Date(Date.UTC(2025, 0, 22)),
      anchorDay: null,
    })
  })
})

describe('setGroupClosed', () => {
  beforeEach(() => jest.clearAllMocks())

  it.each([true, false])(
    'writes isClosed = %p and reports the group was found',
    async (isClosed) => {
      jest.mocked(prisma.group.updateMany).mockResolvedValue({ count: 1 })

      expect(await setGroupClosed('group-1', isClosed)).toBe(true)
      expect(prisma.group.updateMany).toHaveBeenCalledWith({
        where: { id: 'group-1' },
        data: { isClosed },
      })
    },
  )

  it('is idempotent: repeating a request sends the same absolute write', async () => {
    jest.mocked(prisma.group.updateMany).mockResolvedValue({ count: 1 })

    await setGroupClosed('group-1', true)
    await setGroupClosed('group-1', true)

    const calls = jest.mocked(prisma.group.updateMany).mock.calls
    expect(calls).toHaveLength(2)
    // The requested state is written, never toggled from the current one.
    expect(calls[0][0]).toEqual(calls[1][0])
    expect(calls[1][0]).toEqual({
      where: { id: 'group-1' },
      data: { isClosed: true },
    })
  })

  it('reports a missing group', async () => {
    jest.mocked(prisma.group.updateMany).mockResolvedValue({ count: 0 })

    expect(await setGroupClosed('missing', true)).toBe(false)
  })
})

describe('closed groups', () => {
  const participants = [{ id: 'participant-1' }]
  const expense = {
    id: 'expense-1',
    groupId: 'group-1',
    title: 'Dinner',
    expenseDate: new Date(Date.UTC(2025, 0, 15)),
    recurrenceRule: 'NONE',
    paidFor: [{ expenseId: 'expense-1', participantId: 'participant-1' }],
    documents: [],
    recurringExpenseLink: null,
  }
  const values = {
    expenseDate: expense.expenseDate,
    title: 'Dinner',
    category: 0,
    amount: 1000,
    paidBy: 'participant-1',
    paidFor: [{ participant: 'participant-1', shares: 1 }],
    splitMode: 'EVENLY',
    isReimbursement: false,
    documents: [],
    recurrenceRule: 'NONE',
  } as unknown as ExpenseFormValues

  function setUp(
    groups: Record<string, { isClosed: boolean; information?: string | null }>,
  ) {
    jest
      .mocked(prisma.group.findUnique)
      .mockImplementation((async ({ where }: { where: { id: string } }) =>
        groups[where.id]
          ? { id: where.id, participants, ...groups[where.id] }
          : null) as never)
    jest.mocked(prisma.expense.findUnique).mockResolvedValue(expense as never)
    jest
      .mocked(prisma.expense.create)
      .mockResolvedValue({ id: 'new-expense' } as never)
    jest.mocked(prisma.expense.update).mockResolvedValue(expense as never)
  }

  async function expectForbidden(promise: Promise<unknown>) {
    const error = (await promise.catch((e) => e)) as TRPCError
    expect(error).toBeInstanceOf(TRPCError)
    expect(error.code).toBe('FORBIDDEN')
    expect(error.message).toBe(GROUP_CLOSED_MESSAGE)
  }

  function expectNothingWritten() {
    expect(prisma.expense.create).not.toHaveBeenCalled()
    expect(prisma.expense.update).not.toHaveBeenCalled()
    expect(prisma.expense.delete).not.toHaveBeenCalled()
    expect(prisma.activity.create).not.toHaveBeenCalled()
  }

  beforeEach(() => jest.clearAllMocks())

  describe('when the group is closed', () => {
    beforeEach(() => setUp({ 'group-1': { isClosed: true } }))

    it('rejects creating an expense', async () => {
      await expectForbidden(createExpense(values, 'group-1'))
      expectNothingWritten()
    })

    it('rejects creating a recurring expense', async () => {
      await expectForbidden(
        createExpense(
          { ...values, recurrenceRule: 'MONTHLY' } as ExpenseFormValues,
          'group-1',
        ),
      )
      expectNothingWritten()
    })

    // Receipt extraction only reads the image; the expense it prefills is
    // saved through createExpense, so it gets the same check.
    it('rejects saving an expense with a receipt document', async () => {
      await expectForbidden(
        createExpense(
          {
            ...values,
            documents: [
              {
                id: 'doc-1',
                url: 'https://uploads.test/receipt.jpg',
                width: 800,
                height: 600,
              },
            ],
          } as ExpenseFormValues,
          'group-1',
        ),
      )
      expectNothingWritten()
    })

    it('rejects updating an expense', async () => {
      await expectForbidden(updateExpense('group-1', 'expense-1', values))
      expectNothingWritten()
    })

    it('rejects deleting an expense', async () => {
      await expectForbidden(deleteExpense('group-1', 'expense-1'))
      expectNothingWritten()
    })

    it('rejects removing a participant, which would cascade to their expenses', async () => {
      await expectForbidden(
        updateGroup('group-1', {
          name: 'Trip',
          currency: '$',
          currencyCode: 'USD',
          participants: [],
        } as never),
      )
      expect(prisma.group.update).not.toHaveBeenCalled()
      expect(prisma.activity.create).not.toHaveBeenCalled()
    })

    it('still allows editing the group without removing participants', async () => {
      await updateGroup('group-1', {
        name: 'Renamed trip',
        currency: '$',
        currencyCode: 'USD',
        participants: [{ id: 'participant-1', name: 'Alice' }],
      } as never)
      expect(prisma.group.update).toHaveBeenCalledTimes(1)
    })
  })

  describe('when an open group is sent with an expense of a closed group', () => {
    beforeEach(() =>
      setUp({ 'group-1': { isClosed: true }, 'group-2': { isClosed: false } }),
    )

    it('rejects the update', async () => {
      await expect(
        updateExpense('group-2', 'expense-1', values),
      ).rejects.toThrow('Invalid expense ID')
      expectNothingWritten()
    })

    it('rejects the deletion', async () => {
      await expect(deleteExpense('group-2', 'expense-1')).rejects.toThrow(
        'Invalid expense ID',
      )
      expectNothingWritten()
    })
  })

  describe('when the group is open', () => {
    beforeEach(() => setUp({ 'group-1': { isClosed: false } }))

    it('creates an expense', async () => {
      await createExpense(values, 'group-1')
      expect(prisma.expense.create).toHaveBeenCalledTimes(1)
    })

    it('updates an expense', async () => {
      await updateExpense('group-1', 'expense-1', values)
      expect(prisma.expense.update).toHaveBeenCalledTimes(1)
    })

    it('deletes an expense', async () => {
      await deleteExpense('group-1', 'expense-1')
      expect(prisma.expense.delete).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'expense-1' } }),
      )
    })
  })

  describe('group information', () => {
    const groupValues = (overrides: { name?: string; information?: string }) =>
      ({
        name: 'Trip',
        currency: '$',
        currencyCode: 'USD',
        participants: [{ id: 'participant-1', name: 'Alice' }],
        ...overrides,
      }) as never

    async function expectInformationForbidden(promise: Promise<unknown>) {
      const error = (await promise.catch((e) => e)) as TRPCError
      expect(error).toBeInstanceOf(TRPCError)
      expect(error.code).toBe('FORBIDDEN')
      expect(error.message).toBe(GROUP_CLOSED_INFORMATION_MESSAGE)
      expect(prisma.group.update).not.toHaveBeenCalled()
      expect(prisma.activity.create).not.toHaveBeenCalled()
    }

    function savedInformation() {
      return jest.mocked(prisma.group.update).mock.calls[0][0].data.information
    }

    describe('when the group is closed', () => {
      it('rejects changing the information', async () => {
        setUp({ 'group-1': { isClosed: true, information: 'Meet at noon' } })
        await expectInformationForbidden(
          updateGroup('group-1', groupValues({ information: 'Meet at one' })),
        )
      })

      it('rejects clearing the information', async () => {
        setUp({ 'group-1': { isClosed: true, information: 'Meet at noon' } })
        await expectInformationForbidden(
          updateGroup('group-1', groupValues({ information: '' })),
        )
      })

      it('rejects adding information to a group that had none', async () => {
        setUp({ 'group-1': { isClosed: true, information: null } })
        await expectInformationForbidden(
          updateGroup('group-1', groupValues({ information: 'New notes' })),
        )
      })

      it('saves other settings when the information is sent unchanged', async () => {
        setUp({ 'group-1': { isClosed: true, information: 'Meet at noon' } })
        await updateGroup(
          'group-1',
          groupValues({ name: 'Renamed trip', information: 'Meet at noon' }),
        )
        expect(prisma.group.update).toHaveBeenCalledTimes(1)
        expect(prisma.group.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              name: 'Renamed trip',
              information: 'Meet at noon',
            }),
          }),
        )
      })

      it('treats no stored information and an empty field as unchanged', async () => {
        setUp({ 'group-1': { isClosed: true, information: null } })
        await updateGroup('group-1', groupValues({ information: '' }))
        expect(prisma.group.update).toHaveBeenCalledTimes(1)
      })
    })

    describe('when the group is open', () => {
      it('saves changed information', async () => {
        setUp({ 'group-1': { isClosed: false, information: 'Meet at noon' } })
        await updateGroup(
          'group-1',
          groupValues({ information: 'Meet at one' }),
        )
        expect(savedInformation()).toBe('Meet at one')
      })
    })

    it('allows changing the information again after reopening', async () => {
      setUp({ 'group-1': { isClosed: true, information: 'Meet at noon' } })
      await expectInformationForbidden(
        updateGroup('group-1', groupValues({ information: 'Meet at one' })),
      )

      setUp({ 'group-1': { isClosed: false, information: 'Meet at noon' } })
      await updateGroup('group-1', groupValues({ information: 'Meet at one' }))
      expect(savedInformation()).toBe('Meet at one')
    })
  })

  it('only generates recurring expenses for open groups', async () => {
    jest.mocked(prisma.recurringExpenseLink.findMany).mockResolvedValue([])
    jest.mocked(prisma.expense.findMany).mockResolvedValue([])

    await getGroupExpenses('group-1')

    expect(prisma.recurringExpenseLink.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          currentFrameExpense: { group: { isClosed: false } },
        }),
      }),
    )
  })
})
