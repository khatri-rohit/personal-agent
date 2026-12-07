import { Router, type Request, type Response } from 'express';
import { API_ROUTES } from '@agent/agent-models';
import type { AgentService } from '@agent/agent-service';
import type { OllamaEndpoint } from '@agent/agent-models';
import { getOllamaModelConfig, listOllamaModels } from '@agent/agent-core';
import {
  BalanceError,
  getOllamaBalance,
  listProviderModels,
  parseModelSettingsBody,
  readModelSettings,
  system1AutoFor,
  writeModelSettings,
} from '@agent/agent-service';
import { asyncRoute } from '../platform/http-errors';

export function modelsRouter(service: AgentService): Router {
  const router = Router();

  router.get(API_ROUTES.features.path, asyncRoute(async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await service.features.check());
  }));

  router.get(API_ROUTES['ollama.status'].path, (_req: Request, res: Response) => {
    res.json(service.ollama.status());
  });

  /** Body `{ key }`: checked with Ollama, saved, in use from the next call. */
  router.put(API_ROUTES['ollama.connect'].path, asyncRoute(async (req: Request, res: Response) => {
    const key: unknown = req.body?.key;
    await service.ollama.connect(typeof key === 'string' ? key : '');
    res.json(service.ollama.status());
  }));

  /** Body `{ url }`: used once Ollama answers there. */
  router.put(API_ROUTES['ollama.setLocal'].path, asyncRoute(async (req: Request, res: Response) => {
    const url: unknown = req.body?.url;
    await service.ollama.setLocalUrl(typeof url === 'string' ? url : '', () => service.runs.busy());
    res.json(service.ollama.status());
  }));

  router.delete(API_ROUTES['ollama.disconnect'].path, asyncRoute(async (_req: Request, res: Response) => {
    await service.ollama.disconnect();
    res.json(service.ollama.status());
  }));

  router.get(API_ROUTES['usage.balance'].path, asyncRoute(async (_req: Request, res: Response) => {
    const key = service.ollama.key();
    if (!key) {
      res.status(404).json({ error: 'Ollama is not connected' });
      return;
    }

    try {
      res.json(await getOllamaBalance(key));
    } catch (error) {
      if (error instanceof BalanceError) {
        res.status(error.status).json({ error: error.message });
        return;
      }
      res.status(502).json({
        error: error instanceof Error ? error.message : 'Balance fetch failed',
      });
    }
  }));

  /** Returns null when the query is present but not a known endpoint. */
  function parseEndpointQuery(
    value: unknown,
    fallback: OllamaEndpoint,
  ): OllamaEndpoint | null {
    if (value === undefined || value === '') return fallback;
    if (value === 'cloud' || value === 'local') return value;
    return null;
  }

  /**
   * GET /api/agent/models/config?model=&endpoint=local|cloud
   * Proxy for Ollama /api/show (context length, thinking values).
   * Registered before /models so a future /models/:id never shadows this path.
   */
  router.get(API_ROUTES['models.config'].path, asyncRoute(async (req: Request, res: Response) => {
    const model =
      typeof req.query.model === 'string' ? req.query.model.trim() : '';
    if (!model) {
      return res.status(400).json({ error: 'model is required' });
    }
    // Default cloud when omitted (backward compatible with existing clients).
    const endpoint = parseEndpointQuery(req.query.endpoint, 'cloud');
    if (!endpoint) {
      return res
        .status(400)
        .json({ error: 'endpoint must be "local" or "cloud"' });
    }

    try {
      const config = await getOllamaModelConfig(model, endpoint);
      return res.json({
        ...config,
        system1Auto: system1AutoFor(service.config.system1, endpoint, config),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return res.status(502).json({ error: msg });
    }
  }));

  /**
   * GET /api/agent/models/settings
   * What Settings → Models edits.
   */
  router.get(API_ROUTES['models.getSettings'].path, asyncRoute(async (_req: Request, res: Response) => {
    return res.json({ settings: await readModelSettings(service.home()) });
  }));

  /**
   * PUT /api/agent/models/settings
   * Validate and persist. Unknown fields and bad enums are a 400 with the
   * problem list; a valid body replaces the whole settings object.
   */
  router.put(API_ROUTES['models.putSettings'].path, asyncRoute(async (req: Request, res: Response) => {
    const parsed = parseModelSettingsBody(req.body);
    if (!parsed.ok) {
      return res.status(400).json({ error: 'Invalid model settings', problems: parsed.problems });
    }
    await writeModelSettings(service.home(), parsed.settings);
    return res.json({ settings: parsed.settings });
  }));

  /**
   * GET /api/agent/models?endpoint=local|cloud
   * The chat models that provider offers now. Defaults to local.
   */
  router.get(API_ROUTES['models.list'].path, asyncRoute(async (req: Request, res: Response) => {
    const endpoint = parseEndpointQuery(req.query.endpoint, 'local');
    if (!endpoint) {
      return res
        .status(400)
        .json({ error: 'endpoint must be "local" or "cloud"' });
    }
    try {
      const models =
        endpoint === 'local'
          ? await listOllamaModels(endpoint)
          : await listProviderModels();
      return res.json({ endpoint, models });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return res.status(502).json({ error: msg });
    }
  }));

  return router;
}
