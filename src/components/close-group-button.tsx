'use client'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { useToast } from '@/components/ui/use-toast'
import { trpc } from '@/trpc/client'
import { Loader2, Lock, LockOpen } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useRef, useState } from 'react'

/**
 * Closes or reopens a group, then refreshes every group query so the closed
 * state shows everywhere at once. Ignores calls while one is in flight.
 * Resolves to whether the change was saved.
 */
export function useSetGroupClosed(groupId: string) {
  const { mutateAsync } = trpc.groups.setClosed.useMutation()
  const utils = trpc.useUtils()
  const t = useTranslations('CloseGroup')
  const { toast } = useToast()
  const [isPending, setIsPending] = useState(false)
  // State only updates on the next render: a ref also stops a double click.
  const inFlight = useRef(false)

  const setClosed = async (isClosed: boolean) => {
    if (inFlight.current) return false
    inFlight.current = true
    setIsPending(true)
    try {
      await mutateAsync({ groupId, isClosed })
      await utils.groups.invalidate()
      return true
    } catch {
      toast({
        title: t('ErrorToast.title'),
        description: t('ErrorToast.description'),
        variant: 'destructive',
      })
      return false
    } finally {
      inFlight.current = false
      setIsPending(false)
    }
  }

  return { setClosed, isPending }
}

export function ReopenGroupButton({ groupId }: { groupId: string }) {
  const t = useTranslations('CloseGroup')
  const { setClosed, isPending } = useSetGroupClosed(groupId)

  return (
    <Button
      type="button"
      variant="outline"
      onClick={() => setClosed(false)}
      disabled={isPending}
    >
      {isPending ? (
        <Loader2 className="w-4 h-4 mr-2 animate-spin" />
      ) : (
        <LockOpen className="w-4 h-4 mr-2" />
      )}
      {t('reopen')}
    </Button>
  )
}

/** Closes the group after a confirmation, or reopens it right away. */
export function CloseGroupButton({
  group,
}: {
  group: { id: string; isClosed: boolean }
}) {
  const t = useTranslations('CloseGroup')
  const { setClosed, isPending } = useSetGroupClosed(group.id)
  const [open, setOpen] = useState(false)

  if (group.isClosed) return <ReopenGroupButton groupId={group.id} />

  return (
    <Dialog open={open} onOpenChange={(value) => !isPending && setOpen(value)}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline">
          <Lock className="w-4 h-4 mr-2" />
          {t('close')}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>{t('ConfirmDialog.title')}</DialogTitle>
        <DialogDescription>{t('ConfirmDialog.description')}</DialogDescription>
        <DialogFooter className="flex flex-col gap-2">
          <Button
            type="button"
            disabled={isPending}
            onClick={async () => {
              if (await setClosed(true)) setOpen(false)
            }}
          >
            {isPending ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            ) : (
              <Lock className="w-4 h-4 mr-2" />
            )}
            {t('ConfirmDialog.confirm')}
          </Button>
          <DialogClose asChild>
            <Button type="button" variant="secondary" disabled={isPending}>
              {t('ConfirmDialog.cancel')}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
