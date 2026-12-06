/**
 * Speaches: speech to text (Whisper) and text to speech (Kokoro) on this
 * computer. Every value has a default that works with no settings; an
 * environment variable changes one, or turns a feature off
 * (VOICE_STT_PROVIDER=off, VOICE_TTS_PROVIDER=off).
 */
export type VoiceSettings = Readonly<{
  /** SPEACHES_BASE_URL. Used only when it is on this computer. */
  baseUrl: string;
  stt: Readonly<{ off: boolean; model: string; language: string; prompt: string; vadFilter: boolean; maxAudioBytes: number }>;
  tts: Readonly<{ off: boolean; model: string; voice: string; speed: number }>;
}>;

function positive(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function voiceSettingsFrom(env: Record<string, string | undefined>): VoiceSettings {
  const isOff = (raw: string | undefined) => raw?.trim().toLowerCase() === 'off';
  return Object.freeze({
    baseUrl: (env.SPEACHES_BASE_URL?.trim() || 'http://127.0.0.1:8000').replace(/\/$/, ''),
    stt: Object.freeze({
      off: isOff(env.VOICE_STT_PROVIDER),
      model: env.SPEACHES_STT_MODEL?.trim() || 'Systran/faster-distil-whisper-large-v3',
      language: env.VOICE_STT_LANGUAGE?.trim() || 'en',
      prompt: env.VOICE_STT_PROMPT?.trim() ?? '',
      vadFilter: env.VOICE_STT_VAD_FILTER?.trim().toLowerCase() !== 'false',
      maxAudioBytes: positive(env.VOICE_MAX_AUDIO_BYTES, 10_485_760),
    }),
    tts: Object.freeze({
      off: isOff(env.VOICE_TTS_PROVIDER),
      model: env.SPEACHES_TTS_MODEL?.trim() || 'speaches-ai/Kokoro-82M-v1.0-ONNX-fp16',
      voice: env.VOICE_TTS_VOICE?.trim() || 'af_heart',
      speed: Math.min(2, Math.max(0.5, positive(env.VOICE_TTS_SPEED, 1))),
    }),
  });
}
