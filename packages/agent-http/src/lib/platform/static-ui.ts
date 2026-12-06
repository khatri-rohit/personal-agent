import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import express, { type NextFunction, type Request, type Response, type Router } from 'express';

/**
 * Serves the built chat UI (apps/web `dist`) on the API's own origin.
 * Hashed files under `assets/` never change, so they are
 * cached for good; the shell is revalidated on every load so a new build is
 * picked up. Any other GET outside `/api` gets the shell: the SPA router owns
 * those paths (`/`, `/chat/<id>`).
 */
export function staticUi(dir: string): Router {
  const shell = path.join(dir, 'index.html');
  const router = express.Router();
  const policy = contentSecurityPolicy(readFileSync(shell, 'utf8'));

  router.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Content-Security-Policy', policy);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  router.use(
    express.static(dir, {
      index: false,
      setHeaders: (res, file) => {
        const hashed = path.relative(dir, file).split(path.sep)[0] === 'assets';
        res.setHeader('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    }),
  );

  router.get(/^(?!\/api(\/|$)).*/, (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(shell, (err) => {
      if (err) next(err);
    });
  });

  return router;
}

/**
 * The page renders model output and can run commands: it runs only its own
 * scripts and talks only to this server. The shell's inline scripts (theme
 * and text size before first paint) are allowed by their hash; `wasm` is the
 * voice recorder; images may come from the web, as answers show them.
 */
function contentSecurityPolicy(shell: string): string {
  const inline = [...shell.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    ([, code = '']) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`,
  );
  return [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval' ${inline.join(' ')}`.trim(),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self' data: blob:",
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** The UI folder to serve, or `null` (headless) when there is no built UI there. */
export function resolveUiDir(candidate: string | undefined): string | null {
  if (!candidate) return null;
  const dir = path.resolve(candidate);
  return existsSync(path.join(dir, 'index.html')) ? dir : null;
}
