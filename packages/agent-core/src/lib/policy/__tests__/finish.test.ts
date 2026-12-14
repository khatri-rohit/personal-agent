import { describe, expect, it } from 'vitest';

import { changeGate, failedCheckGate, planGate } from '../finish';

describe('changeGate', () => {
  const base = {
    enabled: true,
    alreadySent: false,
    posture: 'agent',
    unchecked: true,
    canRunChecks: true,
    answer: 'Fixed: the button works now.',
  };
  it('sends an unchecked success claim back once', () => {
    expect(changeGate(base)).toBe(true);
    expect(changeGate({ ...base, alreadySent: true })).toBe(false);
  });
  it('lets the answer stand when it admits it is unverified, claims nothing, or nothing is unchecked', () => {
    expect(changeGate({ ...base, answer: 'Fixed, but not tested.' })).toBe(false);
    expect(changeGate({ ...base, answer: 'Here is what I changed.' })).toBe(false);
    expect(changeGate({ ...base, unchecked: false })).toBe(false);
  });
  it('applies only to Agent runs that can run a check', () => {
    expect(changeGate({ ...base, posture: 'ask' })).toBe(false);
    expect(changeGate({ ...base, canRunChecks: false })).toBe(false);
    expect(changeGate({ ...base, enabled: false })).toBe(false);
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
  it('sends a success claim after a red check back once', () => {
    expect(failedCheckGate(base)).toBe(true);
    expect(failedCheckGate({ ...base, alreadySent: true })).toBe(false);
  });
  it('lets the answer stand when it admits failure, is unverified, or claims nothing', () => {
    expect(failedCheckGate({ ...base, answer: 'The tests still fail on the cache key.' })).toBe(false);
    expect(failedCheckGate({ ...base, answer: 'Changed the key. Not verified.' })).toBe(false);
    expect(failedCheckGate({ ...base, answer: 'Renamed the helper.' })).toBe(false);
    expect(failedCheckGate({ ...base, failedCheck: false })).toBe(false);
  });
  it('does not treat a past failure plus "now fixed" as an admission', () => {
    expect(failedCheckGate({ ...base, answer: 'The tests failed before, now fixed.' })).toBe(true);
  });
  it('applies only to Agent runs with the gate on', () => {
    expect(failedCheckGate({ ...base, posture: 'ask' })).toBe(false);
    expect(failedCheckGate({ ...base, enabled: false })).toBe(false);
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
