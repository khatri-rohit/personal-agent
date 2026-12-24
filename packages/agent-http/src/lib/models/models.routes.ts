/** Ollama and OpenCode connections, model lists, usage, settings, balance, and /api/show proxy. */
import { Router, type Request, type Response } from 'express';
import {
  errorText,
  API_ROUTES,
  parseProviderId,
  PROVIDER_IDS,
  USAGE_PERIODS,
  type ProviderId,
} from '@agent/agent-models';
import { getModelConfig, listModels } from '@agent/agent-core';
import {
  BalanceError,
  getOllamaBalance,
  listProviderModels,
  parseModelSettingsBody,
  readModelSettings,
  system1AutoFor,
  writeModelSettings,
  type AgentService,
} from '@agent/agent-service';
import { asyncRoute } from '../platform/http-errors';

const BAD_ENDPOINT = `endpoint must be one of: ${PROVIDER_IDS.join(', ')}`;

export function modelsRouter(service: AgentService): Router {
  const router = Router();

  router.get(API_ROUTES.features.path, asyncRoute(async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await service.features.check());
  }));

  router.get(API_ROUTES['ollama.status'].path, (_req: Request, res: Response) => {
    res.json(service.ollama.status());
  });

  router.put(API_ROUTES['ollama.connect'].path, asyncRoute(async (req: Request, res: Response) => {
    const key: unknown = req.body?.key;
    await service.ollama.connect(typeof key === 'string' ? key : '');
    res.json(service.ollama.status());
  }));

  router.put(API_ROUTES['ollama.setLocal'].path, asyncRoute(async (req: Request, res: Response) => {
    const url: unknown = req.body?.url;
    await service.ollama.setLocalUrl(typeof url === 'string' ? url : '', () => service.runs.busy());
    res.json(service.ollama.status());
  }));

  router.delete(API_ROUTES['ollama.disconnect'].path, asyncRoute(async (_req: Request, res: Response) => {
    await service.ollama.disconnect();
    res.json(service.ollama.status());
  }));

  router.get(API_ROUTES['opencode.status'].path, asyncRoute(async (_req: Request, res: Response) => {
    res.json(await service.openCode.status());
  }));

  router.put(API_ROUTES['opencode.connect'].path, asyncRoute(async (req: Request, res: Response) => {
    const key: unknown = req.body?.key;
    res.json(await service.openCode.connect(typeof key === 'string' ? key : ''));
  }));

  router.delete(API_ROUTES['opencode.disconnect'].path, asyncRoute(async (_req: Request, res: Response) => {
    await service.openCode.disconnect();
    res.json(await service.openCode.status());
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

  router.get(API_ROUTES['usage.summary'].path, asyncRoute(async (req: Request, res: Response) => {
    const period = USAGE_PERIODS.find((each) => each === (req.query.period ?? '30'));
    if (!period) return res.status(400).json({ error: `period must be one of: ${USAGE_PERIODS.join(', ')}` });
    res.setHeader('Cache-Control', 'no-store');
    return res.json(await service.usage.summary(period));
  }));

  function parseEndpointQuery(
    value: unknown,
    fallback: ProviderId,
  ): ProviderId | null {
    if (value === undefined || value === '') return fallback;
    return parseProviderId(value) ?? null;
  }

  router.get(API_ROUTES['models.config'].path, asyncRoute(async (req: Request, res: Response) => {
    const model =
      typeof req.query.model === 'string' ? req.query.model.trim() : '';
    if (!model) {
      return res.status(400).json({ error: 'model is required' });
    }
    const endpoint = parseEndpointQuery(req.query.endpoint, 'cloud');
    if (!endpoint) return res.status(400).json({ error: BAD_ENDPOINT });

    try {
      const config = await getModelConfig(model, endpoint);
      return res.json({
        ...config,
        system1Auto: system1AutoFor(service.config.system1, endpoint, config),
      });
    } catch (err) {
      return res.status(502).json({ error: errorText(err) });
    }
  }));

  router.get(API_ROUTES['models.getSettings'].path, asyncRoute(async (_req: Request, res: Response) => {
    return res.json({ settings: await readModelSettings(service.home()) });
  }));

  router.put(API_ROUTES['models.putSettings'].path, asyncRoute(async (req: Request, res: Response) => {
    const parsed = parseModelSettingsBody(req.body);
    if (!parsed.ok) {
      return res.status(400).json({ error: 'Invalid model settings', problems: parsed.problems });
    }
    await writeModelSettings(service.home(), parsed.settings);
    return res.json({ settings: parsed.settings });
  }));

  router.get(API_ROUTES['models.list'].path, asyncRoute(async (req: Request, res: Response) => {
    const endpoint = parseEndpointQuery(req.query.endpoint, 'local');
    if (!endpoint) return res.status(400).json({ error: BAD_ENDPOINT });
    try {
      const models =
        endpoint === 'cloud'
          ? await listProviderModels()
          : await listModels(endpoint);
      return res.json({ endpoint, models });
    } catch (err) {
      return res.status(502).json({ error: errorText(err) });
    }
  }));

  return router;
}
