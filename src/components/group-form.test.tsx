import '@testing-library/jest-dom'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { GroupForm } from './group-form'

// A closed group's information is locked: the Settings form shows it disabled
// with an explanation, while the rest of the form can still be saved. The
// server refuses a change either way (see the "group information" tests in
// src/lib/api.test.ts).

// --- Module mocks -------------------------------------------------------
// Relative paths: jest.mock() strings are not rewritten from `@/`.

// next-intl is ESM-only. Look messages up in the real English file and return
// the key when a message is missing; ICU placeholders are left as they are.
jest.mock('next-intl', () => {
  const messages = require('../../messages/en-US.json')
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

// These use tRPC; they are not under test here.
jest.mock('./close-group-button', () => ({ CloseGroupButton: () => null }))
jest.mock('./delete-group-button', () => ({ DeleteGroupButton: () => null }))

jest.mock('../lib/api', () => ({}))
jest.mock('../lib/hooks', () => ({ useMediaQuery: () => true }))
jest.mock('../lib/analytics/context', () => ({
  useAnalytics: () => jest.fn(),
}))

// --- Helpers ------------------------------------------------------------

const INFORMATION = 'Meet at the cabin at noon.'
const CLOSED_MESSAGE =
  'This group is closed. Reopen it to edit its information.'

function makeGroup({ isClosed }: { isClosed: boolean }) {
  return {
    id: 'g1',
    name: 'Cabin trip',
    information: INFORMATION,
    currency: '$',
    currencyCode: 'USD',
    participants: [
      { id: 'p-alex', name: 'Alex', groupId: 'g1' },
      { id: 'p-drew', name: 'Drew', groupId: 'g1' },
    ],
    createdAt: new Date('2026-01-01T00:00:00Z'),
    deleteAt: null,
    isClosed,
  }
}

// react-hook-form validates the form asynchronously (zodResolver) just after
// it mounts or its props change, and that validation updates React state. A
// plain render() only wraps the synchronous part in act(), so the update would
// land after it. Rendering inside an async act() waits for it to settle.
async function renderForm(isClosed: boolean, onSubmit = jest.fn()) {
  let view!: ReturnType<typeof render>
  await act(async () => {
    view = render(
      <GroupForm group={makeGroup({ isClosed })} onSubmit={onSubmit} />,
    )
  })
  return { ...view, onSubmit }
}

const informationField = () => screen.getByLabelText('Group information')

beforeEach(() => {
  localStorage.clear()
})

// --- Tests --------------------------------------------------------------

describe('GroupForm information field', () => {
  describe('when the group is closed', () => {
    it('is disabled and keeps showing the information', async () => {
      await renderForm(true)
      expect(informationField()).toBeDisabled()
      expect(informationField()).toHaveValue(INFORMATION)
    })

    it('explains why it cannot be edited', async () => {
      await renderForm(true)
      expect(screen.getByText(CLOSED_MESSAGE)).toBeInTheDocument()
    })

    it('still saves other settings, sending the information unchanged', async () => {
      const { onSubmit } = await renderForm(true)
      fireEvent.change(screen.getByLabelText('Group name'), {
        target: { value: 'Lake trip' },
      })
      fireEvent.click(screen.getByRole('button', { name: /save/i }))

      await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
      expect(onSubmit.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          name: 'Lake trip',
          information: INFORMATION,
        }),
      )
    })
  })

  describe('when the group is open', () => {
    it('is enabled, without the closed message', async () => {
      await renderForm(false)
      expect(informationField()).toBeEnabled()
      expect(screen.queryByText(CLOSED_MESSAGE)).not.toBeInTheDocument()
    })

    it('saves edited information', async () => {
      const { onSubmit } = await renderForm(false)
      fireEvent.change(informationField(), {
        target: { value: 'Meet at the lake.' },
      })
      fireEvent.click(screen.getByRole('button', { name: /save/i }))

      await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
      expect(onSubmit.mock.calls[0][0]).toEqual(
        expect.objectContaining({ information: 'Meet at the lake.' }),
      )
    })
  })

  it('becomes editable again when the group is reopened', async () => {
    const onSubmit = jest.fn()
    const { rerender } = await renderForm(true, onSubmit)
    expect(informationField()).toBeDisabled()

    await act(async () => {
      rerender(
        <GroupForm
          group={makeGroup({ isClosed: false })}
          onSubmit={onSubmit}
        />,
      )
    })
    expect(informationField()).toBeEnabled()
    expect(screen.queryByText(CLOSED_MESSAGE)).not.toBeInTheDocument()
  })
})
