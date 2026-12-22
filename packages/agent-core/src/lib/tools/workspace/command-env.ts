/**
 * The environment a workspace command runs with: the host's, minus what the
 * model must never see or inherit. Commands print into the transcript, and
 * the transcript goes to the model provider, so a key in the environment is
 * one `set` away from leaving the machine.
 *
 * A deny rule, not an allowlist: toolchains need many variables (nx, Python
 * venvs, JAVA_HOME, nvm, Windows system paths), and a fixed list breaks them.
 */

const SECRET_PART = /(^|_)(API_?KEY|KEY|KEYS|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|AUTH)(_|$)/i;

const HOST_PREFIXES = ['OLLAMA_', 'SYSTEMONE_', 'SPEACHES_', 'VOICE_', 'AGENT_'];
const HOST_NAMES = new Set(['CORS_ORIGIN', 'HOST', 'PORT']);

/** Variables of the task runner that started the host: they would steer the project's own runs. */
const TASK_RUNNER_PREFIXES = ['NX_', 'TURBO_'];

const URL_WITH_CREDENTIALS = /^[a-z][a-z0-9+.-]*:\/\/[^/@\s]+@/i;

export function droppedEnvReason(name: string, value: string | undefined): string | null {
  const upper = name.toUpperCase();
  if (SECRET_PART.test(upper)) return 'secret name';
  if (HOST_NAMES.has(upper) || HOST_PREFIXES.some((prefix) => upper.startsWith(prefix))) return 'host setting';
  if (TASK_RUNNER_PREFIXES.some((prefix) => upper.startsWith(prefix))) return 'host task runner';
  if (value && URL_WITH_CREDENTIALS.test(value.trim())) return 'URL with credentials';
  return null;
}

export function commandEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined || droppedEnvReason(name, value) !== null) continue;
    env[name] = value;
  }
  return env;
}
