import { MAX_RETRY } from './limits.js';

export async function send(request, attempt = 0) {
  try {
    return await request();
  } catch (error) {
    if (attempt >= MAX_RETRY) throw error;
    return send(request, attempt + 1);
  }
}
