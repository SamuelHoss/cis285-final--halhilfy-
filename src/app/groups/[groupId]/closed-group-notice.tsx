'use client'

import { ReopenGroupButton } from '@/components/close-group-button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Lock } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useCurrentGroup } from './current-group-context'

export const ClosedGroupNotice = () => {
  const { group, groupId } = useCurrentGroup()
  const t = useTranslations('ClosedGroupNotice')

  if (!group?.isClosed) return null

  return (
    <Card className="border-amber-600" data-testid="closed-group-notice">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-amber-700 dark:text-amber-500">
          <Lock className="w-5 h-5 shrink-0" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        <ReopenGroupButton groupId={groupId} />
      </CardContent>
    </Card>
  )
}
