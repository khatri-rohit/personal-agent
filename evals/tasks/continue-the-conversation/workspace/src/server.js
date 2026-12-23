const port = Number(process.env.SERVICE_PORT ?? 8080);
const host = process.env.SERVICE_HOST ?? '127.0.0.1';

export const address = `http://${host}:${port}`;
