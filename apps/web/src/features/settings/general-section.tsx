/** How the page looks, sounds and reads. Kept in this browser; every change applies at once. */
import { useEffect, useState } from 'react';

import type { ThemePreference } from '@/components/shell/theme-presets';
import { useTheme } from '@/components/shell/theme-provider';
import {
  enableBrowserNotifications,
  previewAlertSound,
  readNotifyPref,
  readSoundPref,
  writeNotifyPref,
  writeSoundPref,
} from '@/features/conversation/run-alerts';
import { toastError } from '@/hooks/use-toast';
import { useLocalFeatures } from '@/lib/local-features';
import { setDiagnostics, setTextSize, TEXT_SIZES, useDiagnostics, useTextSize } from '@/lib/reading-prefs';
import { setReadAloudPref, setVoiceInputPref, useReadAloudPref, useVoiceInputPref } from '@/lib/voice-prefs';
import { SelectRow, SettingGroup, SwitchRow } from './setting-parts';

const THEMES: ReadonlyArray<{ value: ThemePreference; label: string }> = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'Same as this device' },
];

export function GeneralSection() {
  const { preference, setPreference } = useTheme();
  const textSize = useTextSize();
  const diagnostics = useDiagnostics();
  const voiceInput = useVoiceInputPref();
  const readAloud = useReadAloudPref();
  const features = useLocalFeatures();
  const dictation = features.dictation !== 'off';

  return (
    <div className="flex flex-col gap-6">
      <SettingGroup title="Appearance">
        <SelectRow label="Theme" value={preference} options={THEMES} onChange={setPreference} />
        <SelectRow
          label="Text size"
          hint={TEXT_SIZES.find((size) => size.value === textSize)?.hint}
          value={textSize}
          options={TEXT_SIZES}
          onChange={setTextSize}
        />
      </SettingGroup>
      <AlertSettings />
      {dictation || features.listen ? (
        <SettingGroup title="Voice">
          {dictation ? (
            <SwitchRow label="Voice input" hint="Microphone button and Alt+A in the message box" checked={voiceInput} onChange={setVoiceInputPref} />
          ) : null}
          {features.listen ? (
            <SwitchRow label="Read replies aloud" hint="Listen button on the agent's replies" checked={readAloud} onChange={setReadAloudPref} />
          ) : null}
        </SettingGroup>
      ) : null}
      <SettingGroup title="Advanced">
        <SwitchRow label="Show run diagnostics" hint="Steps, tokens and timings in the chat" checked={diagnostics} onChange={setDiagnostics} />
      </SettingGroup>
    </div>
  );
}

function AlertSettings() {
  const [sound, setSound] = useState(readSoundPref);
  const [notify, setNotify] = useState(readNotifyPref);

  // The browser's own permission can be taken back at any time.
  useEffect(() => {
    if (!notify || (typeof Notification !== 'undefined' && Notification.permission === 'granted')) return;
    writeNotifyPref(false);
    setNotify(false);
  }, [notify]);

  const changeSound = (on: boolean) => {
    writeSoundPref(on);
    setSound(on);
    if (on) previewAlertSound();
  };
  const changeNotify = async (on: boolean) => {
    if (!on) writeNotifyPref(false);
    const granted = on && (await enableBrowserNotifications());
    setNotify(granted);
    if (on && !granted) toastError('Enable notifications for this site in the browser settings.', 'Notifications blocked');
  };

  return (
    <SettingGroup title="Alerts">
      <SwitchRow label="Sound" hint="When the agent needs you or finishes" checked={sound} onChange={changeSound} />
      <SwitchRow
        label="Browser notifications"
        hint="When this tab is in the background"
        checked={notify}
        onChange={(on) => void changeNotify(on)}
      />
    </SettingGroup>
  );
}
