import { setGroupClosed } from '@/lib/api'
import { createTRPCRouter } from '@/trpc/init'
import { setGroupClosedProcedure } from './setClosed.procedure'

jest.mock('../../../lib/api', () => ({ setGroupClosed: jest.fn() }))
// superjson is ESM-only, which Jest cannot load here. A server-side caller
// never serializes its input or output, so init.ts only needs these to exist.
jest.mock('superjson', () => ({
  __esModule: true,
  default: {
    registerCustom: jest.fn(),
    serialize: jest.fn(),
    deserialize: jest.fn(),
  },
}))

const caller = createTRPCRouter({
  setClosed: setGroupClosedProcedure,
}).createCaller({})

describe('groups.setClosed', () => {
  beforeEach(() => jest.clearAllMocks())

  it.each([true, false])('sets isClosed to %p', async (isClosed) => {
    jest.mocked(setGroupClosed).mockResolvedValue(true)

    await expect(
      caller.setClosed({ groupId: 'group-1', isClosed }),
    ).resolves.toEqual({ isClosed })
    expect(setGroupClosed).toHaveBeenCalledWith('group-1', isClosed)
  })

  it('succeeds again when the group is already in the requested state', async () => {
    jest.mocked(setGroupClosed).mockResolvedValue(true)

    await caller.setClosed({ groupId: 'group-1', isClosed: true })
    await expect(
      caller.setClosed({ groupId: 'group-1', isClosed: true }),
    ).resolves.toEqual({ isClosed: true })
  })

  it('returns NOT_FOUND for a missing group', async () => {
    jest.mocked(setGroupClosed).mockResolvedValue(false)

    await expect(
      caller.setClosed({ groupId: 'missing', isClosed: true }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it.each([
    ['an empty group id', { groupId: '', isClosed: true }],
    ['a missing state', { groupId: 'group-1' }],
    ['a state that is not a boolean', { groupId: 'group-1', isClosed: 'yes' }],
  ])('rejects %s', async (_name, input) => {
    await expect(caller.setClosed(input as never)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
    expect(setGroupClosed).not.toHaveBeenCalled()
  })
})
