import { describe, expect, it } from 'vitest';
import { liveMode, liveModeLabel } from './live-mode';

describe('liveMode', () => {
  it('is null when nothing is running', () => {
    expect(
      liveMode({ isRunning: false, waiting: false, acting: false }),
    ).toBeNull();
  });

  it('is thinking while the model is in the loop and not acting', () => {
    expect(
      liveMode({ isRunning: true, waiting: false, acting: false }),
    ).toBe('thinking');
  });

  it('is doing while a tool, delegate, or compaction is in flight', () => {
    expect(
      liveMode({ isRunning: true, waiting: false, acting: true }),
    ).toBe('doing');
  });

  it('is waiting when the run is paused for the user, even if work is open', () => {
    expect(
      liveMode({ isRunning: true, waiting: true, acting: true }),
    ).toBe('waiting');
  });
});

describe('liveModeLabel', () => {
  it('names the two agent modes and the pause', () => {
    expect(liveModeLabel('thinking')).toBe('Thinking');
    expect(liveModeLabel('doing')).toBe('Working');
    expect(liveModeLabel('waiting')).toBe('Waiting for your answer');
  });
});
