import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { EditExpenseForm } from './edit-expense-form'

// In a closed group the edit form is read-only. Native fields are disabled by
// the form's <fieldset disabled>, but Radix selects open on pointerdown, which
// browsers still fire on disabled buttons, so the selects must be disabled
// themselves. These tests render the real form with mocked data.

// --- Data ---------------------------------------------------------------

const participants = [
  { id: 'p-alex', name: 'Alex', groupId: 'g1' },
  { id: 'p-drew', name: 'Drew', groupId: 'g1' },
]

let mockGroup = makeGroup({ isClosed: true })

function makeGroup({ isClosed }: { isClosed: boolean }) {
  return {
    id: 'g1',
    name: 'Test group',
    information: null,
    currency: '$',
    currencyCode: 'USD',
    participants,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    deleteAt: null,
    isClosed,
  }
}

const mockExpense = {
  id: 'e1',
  groupId: 'g1',
  expenseDate: new Date('2026-03-01T00:00:00Z'),
  title: 'Groceries',
  categoryId: 0,
  category: { id: 0, grouping: 'Uncategorized', name: 'General' },
  amount: 2000,
  originalAmount: null,
  originalCurrency: null,
  conversionRate: null,
  paidById: 'p-drew',
  paidBy: participants[1],
  // Split by shares, so the "Split mode" select (in the advanced options,
  // open by default when the split is not even) is rendered too.
  paidFor: [
    { expenseId: 'e1', participantId: 'p-alex', shares: 100 },
    { expenseId: 'e1', participantId: 'p-drew', shares: 100 },
  ],
  isReimbursement: false,
  splitMode: 'BY_SHARES',
  createdAt: new Date('2026-03-01T00:00:00Z'),
  documents: [],
  notes: null,
  recurrenceRule: 'NONE',
  recurringExpenseLinkId: null,
  recurringExpenseLink: null,
}

const mockCategories = [{ id: 0, grouping: 'Uncategorized', name: 'General' }]

// --- Module mocks -------------------------------------------------------
// Relative paths: jest.mock() strings are not rewritten from `@/`.

jest.mock('../../../../trpc/client', () => ({
  trpc: {
    groups: {
      get: { useQuery: () => ({ data: { group: mockGroup } }) },
      expenses: {
        get: { useQuery: () => ({ data: { expense: mockExpense } }) },
        update: { useMutation: () => ({ mutateAsync: jest.fn() }) },
        delete: { useMutation: () => ({ mutateAsync: jest.fn() }) },
      },
    },
    categories: {
      list: { useQuery: () => ({ data: { categories: mockCategories } }) },
    },
    useUtils: () => ({
      groups: {
        expenses: { invalidate: jest.fn() },
        stats: { invalidate: jest.fn() },
      },
    }),
  },
}))

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

// next-intl is ESM-only. Look messages up in the real English file and return
// the key when a message is missing; ICU placeholders are left as they are.
jest.mock('next-intl', () => {
  const messages = require('../../../../../messages/en-US.json')
  const lookup = (path: string) =>
    path
      .split('.')
      .reduce<any>((node, key) => (node == null ? node : node[key]), messages)
  const useTranslations = (namespace?: string) => {
    const full = (key: string) => (namespace ? `${namespace}.${key}` : key)
    const t = (key: string) => {
      const value = lookup(full(key))
      return typeof value === 'string' ? value : full(key)
    }
    t.rich = t
    t.has = (key: string) => typeof lookup(full(key)) === 'string'
    return t
  }
  return { useTranslations, useLocale: () => 'en-US' }
})

jest.mock('../../../../lib/hooks', () => ({
  useMediaQuery: () => true,
  useActiveUser: () => null,
  useCurrencyRate: () => ({
    data: undefined,
    error: undefined,
    isLoading: false,
    refresh: jest.fn(),
  }),
}))

// nanoid is ESM-only.
jest.mock('../../../../lib/random', () => {
  let n = 0
  return { randomId: () => `id-${++n}` }
})

jest.mock('../../../../lib/analytics/context', () => ({
  useAnalytics: () => jest.fn(),
}))

jest.mock('../../../../components/expense-form-actions', () => ({
  extractCategoryFromTitle: jest.fn(),
}))

jest.mock('next-s3-upload', () => ({
  usePresignedUpload: () => ({ FileInput: () => null, uploadToS3: jest.fn() }),
  getImageData: jest.fn(),
}))

// --- jsdom gaps used by Radix Select -------------------------------------

beforeAll(() => {
  if (!window.PointerEvent) {
    class PointerEvent extends MouseEvent {
      pointerId: number
      pointerType: string
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init)
        this.pointerId = init.pointerId ?? 1
        this.pointerType = init.pointerType ?? 'mouse'
      }
    }
    window.PointerEvent = PointerEvent as typeof window.PointerEvent
  }
  window.HTMLElement.prototype.hasPointerCapture = () => false
  window.HTMLElement.prototype.releasePointerCapture = () => {}
  window.HTMLElement.prototype.scrollIntoView = () => {}
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})

beforeEach(() => {
  localStorage.clear()
})

// --- Helpers ------------------------------------------------------------

const flags = {
  enableExpenseDocuments: false,
  enableReceiptExtract: false,
  enableCategoryExtract: false,
  enableGroupDeletion: false,
}

function renderForm() {
  return render(
    <EditExpenseForm groupId="g1" expenseId="e1" runtimeFeatureFlags={flags} />,
  )
}

/** The select trigger in the form item labelled `label`. */
function selectTrigger(label: string) {
  const item = screen.getByText(label).parentElement!
  return within(item).getByRole('combobox')
}

const SELECTS = [
  { label: 'Paid by', value: 'Drew' },
  { label: 'Expense Recurrence', value: 'None' },
  { label: 'Split mode', value: 'Unevenly – By shares' },
]

function mouseDown(element: Element) {
  fireEvent.pointerDown(element, {
    button: 0,
    ctrlKey: false,
    pointerType: 'mouse',
  })
}

// --- Tests --------------------------------------------------------------

describe('EditExpenseForm selects', () => {
  describe('when the group is closed', () => {
    beforeEach(() => {
      mockGroup = makeGroup({ isClosed: true })
    })

    it.each(SELECTS)('disables "$label"', ({ label, value }) => {
      renderForm()
      const trigger = selectTrigger(label)
      expect(trigger).toBeDisabled()
      expect(trigger).toHaveAttribute('data-disabled')
      expect(trigger).toHaveTextContent(value)
    })

    it.each(SELECTS)(
      'does not open "$label" with the mouse',
      ({ label, value }) => {
        renderForm()
        const trigger = selectTrigger(label)
        mouseDown(trigger)
        expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
        expect(trigger).toHaveAttribute('aria-expanded', 'false')
        expect(trigger).toHaveTextContent(value)
      },
    )

    it.each(SELECTS)(
      'does not open or change "$label" from the keyboard',
      ({ label, value }) => {
        renderForm()
        const trigger = selectTrigger(label)
        trigger.focus()
        expect(trigger).not.toHaveFocus()
        for (const key of ['Enter', ' ', 'ArrowDown', 'A', 'M']) {
          fireEvent.keyDown(trigger, { key })
        }
        expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
        expect(trigger).toHaveTextContent(value)
      },
    )

    it('shows the read-only message instead of Save and Delete', () => {
      renderForm()
      expect(
        screen.getByText(
          'This group is closed, so this expense can’t be edited or deleted. Reopen the group to make changes.',
        ),
      ).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /save/i })).toBeNull()
      expect(screen.queryByRole('button', { name: /delete/i })).toBeNull()
    })
  })

  describe('when the group is open', () => {
    beforeEach(() => {
      mockGroup = makeGroup({ isClosed: false })
    })

    it.each(SELECTS)('enables "$label"', ({ label }) => {
      renderForm()
      expect(selectTrigger(label)).toBeEnabled()
    })

    it('lets "Paid by" be opened and changed', () => {
      renderForm()
      const trigger = selectTrigger('Paid by')
      mouseDown(trigger)
      const listbox = screen.getByRole('listbox')
      fireEvent.keyDown(within(listbox).getByRole('option', { name: 'Alex' }), {
        key: 'Enter',
      })
      expect(trigger).toHaveTextContent('Alex')
    })

    it('lets "Expense Recurrence" be opened and changed', () => {
      renderForm()
      const trigger = selectTrigger('Expense Recurrence')
      mouseDown(trigger)
      const listbox = screen.getByRole('listbox')
      fireEvent.keyDown(
        within(listbox).getByRole('option', { name: 'Monthly' }),
        { key: 'Enter' },
      )
      expect(trigger).toHaveTextContent('Monthly')
    })
  })

  it('re-enables the selects when the group is reopened', () => {
    mockGroup = makeGroup({ isClosed: true })
    const { rerender } = renderForm()
    for (const { label } of SELECTS) {
      expect(selectTrigger(label)).toBeDisabled()
    }

    mockGroup = makeGroup({ isClosed: false })
    rerender(
      <EditExpenseForm
        groupId="g1"
        expenseId="e1"
        runtimeFeatureFlags={flags}
      />,
    )
    for (const { label } of SELECTS) {
      expect(selectTrigger(label)).toBeEnabled()
    }
    const trigger = selectTrigger('Paid by')
    mouseDown(trigger)
    expect(screen.getByRole('listbox')).toBeInTheDocument()
  })
})
