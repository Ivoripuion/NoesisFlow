import { StateLayer } from '@literal-ui/core'
import clsx from 'clsx'
import { ComponentProps } from 'react'
import { IconType } from 'react-icons'

interface IconButtonProps extends ComponentProps<'button'> {
  Icon: IconType
  size?: number
}
export function IconButton({
  className,
  Icon,
  size = 16,
  ...props
}: IconButtonProps) {
  return (
    <button
      className={clsx(
        'relative flex items-center justify-center overflow-hidden rounded-md p-1 transition-colors disabled:pointer-events-none disabled:opacity-40',
        className,
      )}
      {...props}
    >
      <StateLayer />
      <Icon size={size} />
    </button>
  )
}

const variantMap = {
  primary:
    'bg-primary text-on-primary shadow-sm hover:opacity-90 active:opacity-80',
  secondary:
    'bg-surface-variant/80 text-on-surface-variant hover:bg-surface-variant',
  ghost: 'bg-transparent text-on-surface-variant hover:bg-on-surface/5',
}

export interface ButtonProps extends ComponentProps<'button'> {
  variant?: keyof typeof variantMap
  compact?: boolean
}
export const Button: React.FC<ButtonProps> = ({
  variant = 'primary',
  compact = false,
  className,
  ...props
}) => {
  return (
    <button
      className={clsx(
        'typescale-label-large disabled:bg-disabled disabled:text-on-disabled inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-all disabled:shadow-none',
        variantMap[variant],
        compact ? 'px-2.5 py-1 text-xs' : 'px-3.5 py-1.5',
        className,
      )}
      {...props}
    />
  )
}
