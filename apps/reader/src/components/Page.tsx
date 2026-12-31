import clsx from 'clsx'
import { ComponentProps } from 'react'

interface PageProps extends ComponentProps<'div'> {
  headline: string
}
export const Page: React.FC<PageProps> = ({
  className,
  children,
  headline,
  ...props
}) => {
  return (
    <div
      className={clsx('scroll mx-auto h-full max-w-2xl px-6 py-8', className)}
      {...props}
    >
      <h1 className="typescale-headline-small text-on-surface mb-6 font-semibold">
        {headline}
      </h1>
      {children}
    </div>
  )
}
