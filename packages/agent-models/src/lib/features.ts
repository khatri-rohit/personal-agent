/**
 * Optional local features from GET /features; absent when the backing service is off.
 */
export type LocalFeatures = {
  dictation: 'speaches' | 'browser' | 'off';
  listen: boolean;
  system1: boolean;
  browser: boolean;
};

export const NO_LOCAL_FEATURES: LocalFeatures = { dictation: 'off', listen: false, system1: false, browser: false };
