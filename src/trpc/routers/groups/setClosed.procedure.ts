import { setGroupClosed } from '@/lib/api'
import { baseProcedure } from '@/trpc/init'
import { TRPCError } from '@trpc/server'
import { z } from 'zod'

export const setGroupClosedProcedure = baseProcedure
  .input(
    z.object({
      groupId: z.string().min(1),
      isClosed: z.boolean(),
    }),
  )
  .mutation(async ({ input: { groupId, isClosed } }) => {
    const found = await setGroupClosed(groupId, isClosed)
    if (!found) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: 'Group not found.',
      })
    }
    return { isClosed }
  })
