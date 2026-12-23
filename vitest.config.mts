// For editor test runners. The packages of this repo only: a `**/` glob also
// matches the trial workspaces under `.local/evals/workdirs/`,
// and Windows will not let the eval runner delete a folder whose native
// modules an editor has loaded.
export default {
  test: {
    projects: ['apps/*/vitest.config.mts', 'packages/*/vitest.config.mts'],
  },
};
