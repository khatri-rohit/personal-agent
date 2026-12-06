import express, { Router, type Request, type Response } from 'express';
import { API_ROUTES } from '@agent/agent-models';
import { buildPrompt, gatedText, type AgentService, type VerboseTranscription } from '@agent/agent-service';

import { asyncRoute } from '../platform/http-errors';

/** The web client sends sentence-sized chunks; this only stops abuse. */
const MAX_TTS_CHARS = 2_000;
const UPSTREAM_TIMEOUT_MS = 30_000;

const UNAVAILABLE = { error: 'Voice service unavailable' };

/**
 * Voice: the proxy to Speaches on this computer. The routes always exist and
 * answer 503 while the service or its model is not there (the page learns
 * which features work from GET /features). Nothing on the run path calls them.
 */
export function voiceRouter(service: AgentService): Router {
  const router = Router();
  const { voice } = service.config;

  /** Speaches' answer, or null (and a 503) when it did not give one: the feature is then gone until it answers again. */
  async function ask(res: Response, path: string, init: RequestInit): Promise<globalThis.Response | null> {
    try {
      const upstream = await fetch(`${voice.baseUrl}${path}`, {
        ...init,
        method: 'POST',
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      if (upstream.ok) return upstream;
      const detail = await upstream.text().catch(() => '');
      console.warn('[voice] speaches error', upstream.status, detail.slice(0, 500));
    } catch (error) {
      console.warn('[voice] speaches unreachable:', error instanceof Error ? error.message : error);
    }
    service.features.speachesFailed();
    res.status(503).json(UNAVAILABLE);
    return null;
  }

  /**
   * POST /api/voice/transcribe
   * Body: raw audio bytes (Content-Type: audio/webm, audio/wav, …)
   * Optional header X-Voice-Context: URI-encoded text dictated earlier this session.
   * Returns: { text: string } — empty when the clip held no speech.
   */
  router.post(
    API_ROUTES['voice.transcribe'].path,
    express.raw({
      type: (req) => {
        const ct = req.headers['content-type'] ?? '';
        return ct.startsWith('audio/') || ct === 'application/octet-stream';
      },
      limit: voice.stt.maxAudioBytes,
    }),
    asyncRoute(async (req: Request, res: Response) => {
      const body: unknown = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) return res.status(400).json({ error: 'audio body is required' });
      if ((await service.features.check()).dictation !== 'speaches') return res.status(503).json(UNAVAILABLE);

      const header = req.headers['content-type'] ?? '';
      const contentType = header.startsWith('audio/') ? (header.split(';')[0] ?? '').trim() : 'audio/webm';
      const ext = contentType.includes('wav') ? 'wav' : /mpeg|mp3/.test(contentType) ? 'mp3' : 'webm';
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(body)], { type: contentType }), `audio.${ext}`);
      form.append('model', voice.stt.model);
      // verbose_json carries per-segment no_speech_prob / avg_logprob for gating.
      form.append('response_format', 'verbose_json');
      form.append('language', voice.stt.language);
      form.append('temperature', '0');
      form.append('vad_filter', String(voice.stt.vadFilter));
      const prompt = buildPrompt(voice.stt.prompt, req.headers['x-voice-context']);
      if (prompt) form.append('prompt', prompt);

      const upstream = await ask(res, '/v1/audio/transcriptions', { body: form });
      if (!upstream) return;
      return res.json({ text: gatedText((await upstream.json()) as VerboseTranscription) });
    }),
  );

  /**
   * POST /api/voice/speak
   * Body: { text: string } — already plain speech text (markdown stripped client-side).
   * Returns: audio/mpeg bytes.
   */
  router.post(
    API_ROUTES['voice.speak'].path,
    asyncRoute(async (req: Request, res: Response) => {
      const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      if (!text) return res.status(400).json({ error: 'text is required' });
      if (text.length > MAX_TTS_CHARS) return res.status(413).json({ error: 'text too long' });
      if (!(await service.features.check()).listen) return res.status(503).json(UNAVAILABLE);

      const upstream = await ask(res, '/v1/audio/speech', {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: voice.tts.model,
          input: text,
          voice: voice.tts.voice,
          response_format: 'mp3',
          speed: voice.tts.speed,
        }),
      });
      if (!upstream) return;
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'no-store');
      return res.send(Buffer.from(await upstream.arrayBuffer()));
    }),
  );

  return router;
}
