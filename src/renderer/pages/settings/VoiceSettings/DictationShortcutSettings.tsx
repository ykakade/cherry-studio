import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button, HelpTooltip, InputNumber, Switch } from '@cherrystudio/ui'
import { usePreference } from '@data/hooks/usePreference'
import { SettingDivider, SettingRow, SettingRowTitle } from '@renderer/components/SettingsPrimitives'
import { useCommandContextSnapshot, useCommandShortcutPreferences } from '@renderer/hooks/command'
import { settingsControlClasses, settingsFlatDividerClassName } from '@renderer/pages/settings/settingsStyles'
import {
  dictationShortcutsConflict,
  formatDictationShortcut,
  getDictationShortcutBinding,
  hasDictationCommandConflict,
  parseDictationShortcut
} from '@renderer/utils/dictationShortcut'
import {
  clampDictationSilenceSeconds,
  DICTATION_SILENCE_MAX_SECONDS,
  DICTATION_SILENCE_MIN_SECONDS
} from '@renderer/utils/dictationSilence'
import { isMac, isWin } from '@renderer/utils/platform'
import { cn } from '@renderer/utils/style'
import { getShortcutBindingFromKeyboardEvent, isShortcutModifier } from '@shared/utils/shortcut'

function ShortcutRow({ mode, disabled }: { mode: 'hold' | 'toggle'; disabled: boolean }) {
  const { t } = useTranslation()
  const platform = isMac ? 'darwin' : isWin ? 'win32' : 'linux'
  const [value, setValue] = usePreference(`feature.voice.dictation.${mode}_shortcut`)
  const [other] = usePreference(`feature.voice.dictation.${mode === 'hold' ? 'toggle' : 'hold'}_shortcut`)
  const [recording, setRecording] = useState(false)
  const [pending, setPending] = useState('')
  const [error, setError] = useState<'conflict' | 'invalid' | 'save_failed'>()
  const preferences = useCommandShortcutPreferences()
  const commandContext = new Map(useCommandContextSnapshot())
    .set('chat.active', true)
    .set('topic.exists', true)
    .set('input.composing', false)
    .set('webview.focused', false)
  const pressed = useRef(new Map<string, string>())
  useEffect(() => {
    if (disabled) {
      pressed.current.clear()
      setPending('')
      setRecording(false)
      setError(undefined)
    }
  }, [disabled])
  useEffect(() => {
    if (disabled || !recording) return
    const cancel = () => {
      pressed.current.clear()
      setRecording(false)
    }
    const visibility = () => {
      if (document.hidden) cancel()
    }
    window.addEventListener('blur', cancel)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('blur', cancel)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [disabled, recording])
  const label = t(mode === 'hold' ? 'settings.voice.shortcuts.hold.label' : 'settings.voice.shortcuts.toggle.label')
  const description = t(
    mode === 'hold' ? 'settings.voice.shortcuts.hold.description' : 'settings.voice.shortcuts.toggle.description'
  )
  const display = (binding: string) =>
    formatDictationShortcut(binding, isMac, t('settings.voice.shortcuts.left'), t('settings.voice.shortcuts.right'))
  return (
    <SettingRow id={`setting-voice-dictation-${mode}`} className="scroll-mt-6">
      <div className="flex flex-col gap-1">
        <SettingRowTitle className={cn('gap-1.5', disabled && 'text-muted-foreground')}>
          <span>{label}</span>
          <HelpTooltip
            ariaLabel={description}
            content={
              <div className="space-y-2">
                <p>{description}</p>
                <p>{t('settings.voice.shortcuts.rules')}</p>
              </div>
            }
            placement="right"
          />
        </SettingRowTitle>
        {error && (
          <span role="alert" className="text-error">
            {t(
              error === 'conflict'
                ? 'settings.voice.shortcuts.conflict'
                : error === 'invalid'
                  ? 'settings.voice.shortcuts.rules'
                  : 'settings.voice.shortcuts.save_failed'
            )}
          </span>
        )}
      </div>
      <div className={cn('ml-auto flex items-center gap-1.5', settingsControlClasses.model)}>
        <Button
          disabled={disabled}
          variant="outline"
          size="sm"
          className="h-8 min-w-0 flex-1 justify-start px-3"
          aria-label={label}
          aria-pressed={recording}
          onClick={() => {
            pressed.current.clear()
            setPending('')
            setError(undefined)
            setRecording(true)
          }}
          onBlur={() => {
            pressed.current.clear()
            setRecording(false)
          }}
          onKeyDown={(event) => {
            if (disabled || !recording) return
            event.preventDefault()
            event.stopPropagation()
            if (event.key === 'Escape') {
              setRecording(false)
              return
            }
            if (event.repeat) return
            pressed.current.set(event.code, event.key)
            setPending([...pressed.current.keys()].sort().join('+'))
          }}
          onKeyUp={(event) => {
            if (disabled || !recording || !pressed.current.has(event.code)) return
            event.preventDefault()
            event.stopPropagation()
            const candidate = parseDictationShortcut([...pressed.current.keys()].join('+')).join('+')
            const commandConflict = hasDictationCommandConflict(
              candidate,
              { preferences, context: commandContext, platform },
              pressed.current
            )
            pressed.current.delete(event.code)
            const eventBinding = getShortcutBindingFromKeyboardEvent(event, platform)
            const lostModifier = getDictationShortcutBinding([...pressed.current.keys()].join('+'), platform)
              .filter(isShortcutModifier)
              .some((modifier) => !eventBinding.includes(modifier))
            if (!candidate || lostModifier) {
              setError('invalid')
              setRecording(false)
              return
            }
            const pairConflict =
              mode === 'hold'
                ? dictationShortcutsConflict(candidate, other)
                : dictationShortcutsConflict(other, candidate)
            if (pairConflict || commandConflict) {
              setError('conflict')
              setRecording(false)
              return
            }
            void setValue(candidate).catch(() => setError('save_failed'))
            setRecording(false)
          }}>
          <span className="truncate">
            {recording
              ? display(pending) || t('settings.voice.shortcuts.record')
              : display(value) || t('settings.voice.shortcuts.unset')}
          </span>
        </Button>
        <Button
          disabled={disabled || !value}
          variant="outline"
          size="sm"
          className="h-8"
          aria-label={t('settings.voice.shortcuts.clear', { name: label })}
          onClick={() => void setValue('').catch(() => setError('save_failed'))}>
          {t('common.clear')}
        </Button>
      </div>
    </SettingRow>
  )
}

function HandsFreeRows({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation()
  const [silenceStop, setSilenceStop] = usePreference('feature.voice.dictation.silence_stop_enabled')
  const [silenceSeconds, setSilenceSeconds] = usePreference('feature.voice.dictation.silence_stop_seconds')
  const [autoSend, setAutoSend] = usePreference('feature.voice.dictation.auto_send_enabled')
  const [saveFailed, setSaveFailed] = useState(false)
  const save = (write: Promise<void>) => {
    setSaveFailed(false)
    return write.catch(() => setSaveFailed(true))
  }
  return (
    <>
      <SettingRow id="setting-voice-dictation-silence-stop" className="scroll-mt-6">
        <SettingRowTitle className={cn('gap-1', disabled && 'text-muted-foreground')}>
          <span>{t('settings.voice.silence_stop.label')}</span>
          <HelpTooltip content={t('settings.voice.silence_stop.description')} placement="right" />
        </SettingRowTitle>
        <Switch
          disabled={disabled}
          aria-label={t('settings.voice.silence_stop.label')}
          checked={silenceStop}
          onCheckedChange={(value) => void save(setSilenceStop(value))}
        />
      </SettingRow>
      <SettingDivider className={settingsFlatDividerClassName} />
      <SettingRow id="setting-voice-dictation-silence-seconds" className="scroll-mt-6">
        <SettingRowTitle className={cn((disabled || !silenceStop) && 'text-muted-foreground')}>
          {t('settings.voice.silence_stop.seconds')}
        </SettingRowTitle>
        <InputNumber
          className={cn(settingsControlClasses.compact, 'ml-auto h-8 text-right')}
          disabled={disabled || !silenceStop}
          aria-label={t('settings.voice.silence_stop.seconds')}
          min={DICTATION_SILENCE_MIN_SECONDS}
          max={DICTATION_SILENCE_MAX_SECONDS}
          step={0.5}
          value={silenceSeconds}
          onBlur={(value) => save(setSilenceSeconds(clampDictationSilenceSeconds(value)))}
        />
      </SettingRow>
      <SettingDivider className={settingsFlatDividerClassName} />
      <SettingRow id="setting-voice-dictation-auto-send" className="scroll-mt-6">
        <SettingRowTitle className={cn('gap-1', disabled && 'text-muted-foreground')}>
          <span>{t('settings.voice.auto_send.label')}</span>
          <HelpTooltip content={t('settings.voice.auto_send.description')} placement="right" />
        </SettingRowTitle>
        <Switch
          disabled={disabled}
          aria-label={t('settings.voice.auto_send.label')}
          checked={autoSend}
          onCheckedChange={(value) => void save(setAutoSend(value))}
        />
      </SettingRow>
      {saveFailed && (
        <p role="alert" className="text-sm text-error">
          {t('settings.voice.status.operation_failed')}
        </p>
      )}
    </>
  )
}

export function DictationShortcutSettings({ disabled = false }: { disabled?: boolean }) {
  const { t } = useTranslation()
  const [mouseHold, setMouseHold] = usePreference('feature.voice.dictation.mouse_hold_enabled')
  const [saveFailed, setSaveFailed] = useState(false)
  return (
    <>
      <SettingRow id="setting-voice-dictation-mouse-hold" className="scroll-mt-6">
        <div>
          <SettingRowTitle className={cn('gap-1', disabled && 'text-muted-foreground')}>
            <span>{t('settings.voice.mouse_hold.label')}</span>
            <HelpTooltip content={t('settings.voice.mouse_hold.description')} placement="right" />
          </SettingRowTitle>
          {saveFailed && (
            <span role="alert" className="text-error">
              {t('settings.voice.shortcuts.save_failed')}
            </span>
          )}
        </div>
        <Switch
          disabled={disabled}
          aria-label={t('settings.voice.mouse_hold.label')}
          checked={mouseHold}
          onCheckedChange={(value) => {
            setSaveFailed(false)
            void setMouseHold(value).catch(() => setSaveFailed(true))
          }}
        />
      </SettingRow>
      <SettingDivider className={settingsFlatDividerClassName} />
      <ShortcutRow mode="hold" disabled={disabled} />
      <SettingDivider className={settingsFlatDividerClassName} />
      <ShortcutRow mode="toggle" disabled={disabled} />
      <SettingDivider className={settingsFlatDividerClassName} />
      <HandsFreeRows disabled={disabled} />
    </>
  )
}
