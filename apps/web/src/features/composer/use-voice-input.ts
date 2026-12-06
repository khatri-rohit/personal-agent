'use client';

import type { LocalFeatures } from '@agent/agent-models';

import { useBrowserSpeechDictation } from '@/features/composer/use-browser-speech-dictation';
import { useVoiceDictation } from '@/features/composer/use-voice-dictation';
import { useLocalFeatures } from '@/lib/local-features';
import { useVoiceInputEnabled } from '@/lib/voice-prefs';

type VoiceProvider = LocalFeatures['dictation'];

export type VoiceInputController = {
  enabled: boolean;
  provider: VoiceProvider;
  active: boolean;
  level: number;
  transcribing: boolean;
  error: string | null;
  toggle: () => void;
  stop: () => void;
};

const idleToggle = () => undefined;
const idleStop = () => undefined;

type Options = {
  onTranscript: (text: string) => void;
};

/**
 * Composer voice entrypoint. Live only when there is an engine (Speaches on
 * this computer, else the browser's) AND the reader turned
 * "Voice input" on in Settings. Otherwise both hooks stay idle: no mic,
 * no Alt+A listener, no VAD download.
 */
export function useVoiceInput({ onTranscript }: Options): VoiceInputController {
  const provider = useLocalFeatures().dictation;
  const on = useVoiceInputEnabled();

  const speaches = useVoiceDictation({
    onTranscript,
    enabled: on && provider === 'speaches',
  });

  const browser = useBrowserSpeechDictation({
    onTranscript,
    enabled: on && provider === 'browser',
  });

  if (!on || provider === 'off') {
    return {
      enabled: false,
      provider,
      active: false,
      level: 0,
      transcribing: false,
      error: null,
      toggle: idleToggle,
      stop: idleStop,
    };
  }

  const live = provider === 'browser' ? browser : speaches;
  return {
    enabled: true,
    provider,
    active: live.active,
    level: live.level,
    transcribing: live.transcribing,
    error: live.error,
    toggle: live.toggle,
    stop: live.stop,
  };
}
