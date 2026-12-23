import { MAX_ATTEMPTS } from './limits.js';

export async function send(request, attempt = 0) {
  try {
    return await request();
  } catch (error) {
    if (attempt >= MAX_ATTEMPTS) throw error;
    return send(request, attempt + 1);
  }
}
