import clsx from 'clsx'
import { ComponentProps } from 'react'

import { range } from '@flow/internal'
import {
  useBackground,
  useColorScheme,
  useEink,
  useSourceColor,
  useTranslation,
} from '@flow/reader/hooks'

import { Checkbox, ColorPicker, Label } from '../Form'
import { PaneViewProps, PaneView, Pane } from '../base'

interface ThemePreset {
  id: string
  scheme: 'light' | 'dark'
  source: string
  bgIndex: number
  swatchBg: string
  swatchText: string
  swatchAccent: string
}

const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'paper',
    scheme: 'light',
    source: '#3b82f6',
    bgIndex: -1,
    swatchBg: '#ffffff',
    swatchText: '#1f2937',
    swatchAccent: '#3b82f6',
  },
  {
    id: 'warm',
    scheme: 'light',
    source: '#b45309',
    bgIndex: 3,
    swatchBg: '#f8f2e4',
    swatchText: '#433422',
    swatchAccent: '#b45309',
  },
  {
    id: 'sage',
    scheme: 'light',
    source: '#2f6f4e',
    bgIndex: 3,
    swatchBg: '#eef4ef',
    swatchText: '#22382c',
    swatchAccent: '#2f6f4e',
  },
  {
    id: 'slate',
    scheme: 'light',
    source: '#475569',
    bgIndex: 1,
    swatchBg: '#f1f5f9',
    swatchText: '#1e293b',
    swatchAccent: '#475569',
  },
  {
    id: 'dark',
    scheme: 'dark',
    source: '#60a5fa',
    bgIndex: -1,
    swatchBg: '#181a1f',
    swatchText: '#d1d5db',
    swatchAccent: '#60a5fa',
  },
]

export const ThemeView: React.FC<PaneViewProps> = (props) => {
  const { dark, setScheme } = useColorScheme()
  const { eink, setEink } = useEink()
  const { sourceColor, setSourceColor } = useSourceColor()
  const [bgClass, setBackground] = useBackground()
  const t = useTranslation('theme')

  return (
    <PaneView {...props}>
      <Pane headline={t('title')} className="space-y-4 px-4 pt-2 pb-4">
        {/* E-Ink Dedicated Switch Card */}
        <div className="bg-surface1 border-outline-variant/60 space-y-1.5 rounded-xl border p-3">
          <Checkbox
            name={t('eink_mode')}
            checked={eink}
            onChange={(e) => {
              setEink(e.target.checked)
            }}
          />
          <div className="typescale-body-small text-outline leading-snug">
            {t('eink_hint')}
          </div>
        </div>

        <div>
          <Label name={t('presets')} />
          <div className="grid grid-cols-2 gap-2">
            {/* E-Ink Preset Card */}
            <button
              type="button"
              onClick={() => {
                setEink(true)
              }}
              className={clsx(
                'flex items-center gap-2 rounded-xl border p-2 text-left transition-all',
                eink
                  ? 'border-primary ring-primary/30 ring-2'
                  : 'border-outline-variant/60 hover:border-outline',
              )}
              style={{
                backgroundColor: '#f1eee8',
                color: '#1c1b19',
              }}
            >
              <span
                className="h-4 w-4 shrink-0 rounded-full border border-black/20"
                style={{ backgroundColor: '#1c1b19' }}
              />
              <span className="typescale-label-medium truncate">
                {t('preset.eink')}
              </span>
            </button>

            {THEME_PRESETS.map((preset) => {
              const isActive =
                !eink &&
                (preset.scheme === 'dark' ? Boolean(dark) : !dark) &&
                sourceColor?.toLowerCase() === preset.source.toLowerCase()
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setEink(false)
                    setScheme(preset.scheme)
                    setSourceColor(preset.source)
                    if (preset.scheme === 'light') {
                      setBackground(preset.bgIndex)
                    }
                  }}
                  className={clsx(
                    'flex items-center gap-2 rounded-xl border p-2 text-left transition-all',
                    isActive
                      ? 'border-primary ring-primary/30 ring-2'
                      : 'border-outline-variant/60 hover:border-outline',
                  )}
                  style={{
                    backgroundColor: preset.swatchBg,
                    color: preset.swatchText,
                  }}
                >
                  <span
                    className="h-4 w-4 shrink-0 rounded-full border border-black/10"
                    style={{ backgroundColor: preset.swatchAccent }}
                  />
                  <span className="typescale-label-medium truncate">
                    {t(`preset.${preset.id}`)}
                  </span>
                </button>
              )
            })}
          </div>
        </div>

        <div>
          <ColorPicker
            name={t('source_color')}
            value={sourceColor || '#3b82f6'}
            onChange={(e) => {
              setEink(false)
              setSourceColor(e.target.value)
            }}
          />
        </div>

        <div>
          <Label name={t('background_color')} />
          <div className="flex flex-wrap gap-2">
            {range(7)
              .filter((i) => !(i % 2))
              .map((i) => i - 1)
              .map((i) => {
                const targetClass = i > 0 ? `bg-surface${i}` : 'bg-white'
                const active =
                  !dark &&
                  (i > 0
                    ? bgClass === `bg-surface${i}`
                    : bgClass === 'bg-surface')
                return (
                  <Background
                    key={i}
                    active={!eink && active}
                    className={targetClass}
                    onClick={() => {
                      setEink(false)
                      setScheme('light')
                      setBackground(i)
                    }}
                  />
                )
              })}
            <Background
              active={!eink && Boolean(dark)}
              className="bg-neutral-900"
              onClick={() => {
                setEink(false)
                setScheme('dark')
              }}
            />
          </div>
        </div>
      </Pane>
    </PaneView>
  )
}

interface BackgroundProps extends ComponentProps<'button'> {
  active?: boolean
}
const Background: React.FC<BackgroundProps> = ({
  className,
  active,
  ...props
}) => {
  return (
    <button
      type="button"
      className={clsx(
        'light h-8 w-8 rounded-full border transition-transform hover:scale-105',
        active
          ? 'border-primary ring-primary/30 ring-2'
          : 'border-outline-variant',
        className,
      )}
      {...props}
    />
  )
}

export default ThemeView
