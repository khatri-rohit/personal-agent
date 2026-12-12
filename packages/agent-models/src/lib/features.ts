/**
 * `GET /features`: the optional features that run on services of this
 * computer. A feature whose service or model is missing is absent, never an
 * error, and comes and goes with its service while the app runs.
 */
export type LocalFeatures = {
  /** `speaches`: Whisper on this computer. `browser`: the browser's own engine, where it has one. */
  dictation: 'speaches' | 'browser' | 'off';
  /** Replies can be read aloud (Kokoro on this computer). */
  listen: boolean;
  /** System 1 can choose the thinking level ("Auto"). */
  system1: boolean;
  /** The agent can use the user's Chrome (`browser setup` was run). */
  browser: boolean;
};

export const NO_LOCAL_FEATURES: LocalFeatures = { dictation: 'off', listen: false, system1: false, browser: false };
