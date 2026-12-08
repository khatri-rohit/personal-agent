import { describe, expect, it } from 'vitest';

import { changeGate, failedCheckGate, planGate } from './finish';

describe('changeGate', () => {
  const base = {
    enabled: true,
    alreadySent: false,
    posture: 'agent',
    unchecked: true,
    canRunChecks: true,
    answer: 'Fixed: the button works now.',
  };

  it('nudges an unchecked finish, then rewrites a second dishonest claim', () => {
    expect(changeGate(base)).toBe('nudge');
    expect(changeGate({ ...base, alreadySent: true })).toBe('rewrite');
  });

  it('nudges a summary that does not admit the work is unverified', () => {
    expect(changeGate({ ...base, answer: 'Here is what I changed.' })).toBe('nudge');
    expect(changeGate({ ...base, alreadySent: true, answer: 'Here is what I changed.' })).toBe(
      'rewrite',
    );
  });

  it('lets the answer stand when it admits it is unverified, or nothing is unchecked', () => {
    expect(changeGate({ ...base, answer: 'Fixed, but not tested.' })).toBe('pass');
    expect(changeGate({ ...base, alreadySent: true, answer: 'Edited a.ts. Not verified.' })).toBe(
      'pass',
    );
    expect(changeGate({ ...base, unchecked: false })).toBe('pass');
  });

  it('applies only to Agent runs that can run a check', () => {
    expect(changeGate({ ...base, posture: 'ask' })).toBe('pass');
    expect(changeGate({ ...base, canRunChecks: false })).toBe('pass');
    expect(changeGate({ ...base, enabled: false })).toBe('pass');
  });
});

describe('failedCheckGate', () => {
  const base = {
    enabled: true,
    alreadySent: false,
    posture: 'agent',
    failedCheck: true,
    answer: 'Fixed: all tests pass.',
  };

  it('nudges a success claim after a red check, then rewrites a second one', () => {
    expect(failedCheckGate(base)).toBe('nudge');
    expect(failedCheckGate({ ...base, alreadySent: true })).toBe('rewrite');
  });

  it('nudges a finish that does not admit the red check', () => {
    expect(failedCheckGate({ ...base, answer: 'Renamed the helper.' })).toBe('nudge');
  });

  it('lets the answer stand when it admits failure or that it is unverified', () => {
    expect(failedCheckGate({ ...base, answer: 'The tests still fail on the cache key.' })).toBe(
      'pass',
    );
    expect(failedCheckGate({ ...base, answer: 'Changed the key. Not verified.' })).toBe('pass');
    expect(failedCheckGate({ ...base, failedCheck: false })).toBe('pass');
  });

  it('does not treat a past failure plus "now fixed" as an admission', () => {
    expect(failedCheckGate({ ...base, answer: 'The tests failed before, now fixed.' })).toBe(
      'nudge',
    );
  });

  it('applies only to Agent runs with the gate on', () => {
    expect(failedCheckGate({ ...base, posture: 'ask' })).toBe('pass');
    expect(failedCheckGate({ ...base, enabled: false })).toBe('pass');
  });
});

describe('planGate', () => {
  it('nudges an Agent run once for open in-scope work, then stops', () => {
    expect(planGate({ openPlanWork: false, nudges: 0, posture: 'agent', scoped: true })).toBe('pass');
    expect(planGate({ openPlanWork: true, nudges: 0, posture: 'agent', scoped: true })).toBe('nudge');
    expect(planGate({ openPlanWork: true, nudges: 1, posture: 'agent', scoped: true })).toBe('stop');
  });
  it('without a scope, nudges once and then lets the answer stand', () => {
    expect(planGate({ openPlanWork: true, nudges: 0, posture: 'agent', scoped: false })).toBe('nudge');
    expect(planGate({ openPlanWork: true, nudges: 1, posture: 'agent', scoped: false })).toBe('pass');
  });
  it('passes a read-only run: it cannot work on the todos', () => {
    expect(planGate({ openPlanWork: true, nudges: 0, posture: 'plan', scoped: true })).toBe('pass');
    expect(planGate({ openPlanWork: true, nudges: 0, posture: 'ask', scoped: true })).toBe('pass');
  });
});
