import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../config';
import { FeatureChecks } from './local-features';

const WHISPER = 'Systran/faster-distil-whisper-large-v3';
const KOKORO = 'speaches-ai/Kokoro-82M-v1.0-ONNX-fp16';

/** Answers `GET` by URL; anything else refuses the connection. */
function services(answers: Record<string, unknown>) {
  const fetch = vi.fn(async (url: string | URL) => {
    const body = answers[String(url)];
    if (body === undefined) throw new TypeError('fetch failed');
    return new Response(JSON.stringify(body));
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const checks = (env: Record<string, string> = {}) =>
  new FeatureChecks(loadConfig(env, '/home/me'));

describe('FeatureChecks', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('without any service: browser dictation, the rest absent', async () => {
    services({});
    expect(await checks().check()).toEqual({
      dictation: 'browser',
      listen: false,
      system1: false,
      browser: false,
    });
  });

  it('follows each Speaches model on its own', async () => {
    services({ 'http://127.0.0.1:8000/v1/models': { data: [{ id: KOKORO }] } });
    expect(await checks().check()).toMatchObject({
      dictation: 'browser',
      listen: true,
    });
    services({
      'http://127.0.0.1:8000/v1/models': { data: [{ id: WHISPER }] },
    });
    expect(await checks().check()).toMatchObject({
      dictation: 'speaches',
      listen: false,
    });
  });

  it('sends nothing to a program that is not Speaches, or not on this computer', async () => {
    services({ 'http://127.0.0.1:8000/v1/models': '<html>' });
    expect(await checks().check()).toMatchObject({
      dictation: 'browser',
      listen: false,
    });
    const fetch = services({
      'http://example.com/v1/models': { data: [{ id: KOKORO }] },
    });
    expect(
      await checks({
        SPEACHES_BASE_URL: 'http://example.com',
        SYSTEMONE_MODE: 'off',
      }).check(),
    ).toMatchObject({ listen: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('can be turned off', async () => {
    services({
      'http://127.0.0.1:8000/v1/models': {
        data: [{ id: KOKORO }, { id: WHISPER }],
      },
    });
    expect(
      await checks({
        VOICE_STT_PROVIDER: 'off',
        VOICE_TTS_PROVIDER: 'off',
      }).check(),
    ).toMatchObject({ dictation: 'off', listen: false });
  });

  it('a failed call hides it at once; a later check brings it back', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    services({ 'http://127.0.0.1:8000/v1/models': { data: [{ id: KOKORO }] } });
    const features = checks();
    expect((await features.check()).listen).toBe(true);
    features.speachesFailed();
    expect((await features.check()).listen).toBe(false);
    vi.setSystemTime(Date.now() + 11_000);
    expect((await features.check()).listen).toBe(true);
  });
});
