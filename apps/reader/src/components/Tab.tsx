import clsx from 'clsx'
import { ComponentProps } from 'react'
import { IconType } from 'react-icons'
import { MdClose } from 'react-icons/md'

import { useBackground, useTranslation } from '../hooks'

import { IconButton } from './Button'

interface TabProps extends ComponentProps<'div'> {
  onDelete?: () => void
  selected?: boolean
  focused?: boolean
  Icon: IconType
  children?: string
}
export function Tab({
  selected,
  focused,
  Icon,
  className,
  children,
  onDelete,
  ...props
}: TabProps) {
  const [bg] = useBackground()
  const t = useTranslation()

  if (!children) return null
  return (
    <div
      role="tab"
      className={clsx(
        'typescale-body-small group relative flex cursor-pointer items-center gap-1.5 rounded-t-lg border-x border-t px-3 py-1.5 pr-1.5 transition-colors',
        selected
          ? `border-outline-variant/60 text-on-surface ${bg}`
          : 'text-outline/75 hover:bg-on-surface/5 hover:text-on-surface-variant border-transparent',
        focused && 'font-medium',
        className,
      )}
      title={children}
      {...props}
    >
      {focused && (
        <div className="bg-primary absolute inset-x-2 top-0 h-[2px] rounded-b-full" />
      )}
      <Icon
        size={15}
        className={clsx(
          'shrink-0',
          focused ? 'text-primary' : 'text-outline/80',
        )}
      />
      <span className="max-w-[180px] truncate">{children}</span>
      <IconButton
        title={t('action.close')}
        Icon={MdClose}
        size={14}
        className={clsx(
          'text-outline/70 hover:text-on-surface transition-opacity',
          selected
            ? 'opacity-70 hover:opacity-100'
            : 'opacity-0 group-hover:opacity-100',
        )}
        onClick={(e) => {
          e.stopPropagation()
          onDelete?.()
        }}
      />
    </div>
  )
}

interface ListProps extends ComponentProps<'ul'> {
  onDelete?: () => void
}
const List: React.FC<ListProps> = ({ className, onDelete, ...props }) => {
  const t = useTranslation()

  return (
    <div
      className={clsx(
        'bg-surface1 border-outline-variant/50 flex items-end justify-between border-b px-1.5 pt-1',
        className,
      )}
    >
      <ul className="scroll-h flex items-end gap-0.5" {...props} />
      <IconButton
        className="text-outline/70 hover:text-on-surface mx-1 mb-1"
        title={t('action.close')}
        Icon={MdClose}
        size={16}
        onClick={(e) => {
          e.stopPropagation()
          onDelete?.()
        }}
      />
    </div>
  )
}

Tab.List = List
