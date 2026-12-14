import { describe, expect, it } from 'vitest';

import { BROWSER_LIMITS, type BrowserView } from '@agent/agent-models';

import { keepMarked, UNTRUSTED_WEB_BEGIN, UNTRUSTED_WEB_END } from '../tools/web/trust';
import { PageRun } from './page-run';

const view = (id: string): BrowserView => ({
  id,
  url: 'https://shop.test/',
  title: '',
  snapshot: '- x',
  elements: new Map(),
  focused: null,
});

type Shows = 'always' | 'last' | 'never';

/** One turn of page calls: what each result carried. */
function turn(
  run: PageRun,
  calls: Array<{ id: string; shows: Shows; view: string; failed?: boolean }>,
) {
  run.startTurn(
    calls.length,
    calls.filter((call) => call.shows !== 'never').length,
  );
  return calls.map((call) =>
    run.turnFailed()
      ? 'not run'
      : run.contextFor(call.id).place({
          shows: call.shows,
          failed: call.failed === true,
          view: view(call.view),
        }),
  );
}

/** The same call again and again; what the page is after each. */
function repeat(run: PageRun, pages: string[], waits = false) {
  return pages.map((page, index) => {
    const toolCallId = `c${index}`;
    turn(run, [{ id: toolCallId, shows: 'last', view: page }]);
    return run.settle({
      toolCallId,
      toolName: 'browser_click',
      args: { target: 'e1', element: `wording ${index}` },
      waits,
    }).verdict;
  });
}

describe('the view of a turn', () => {
  it('comes once, with the last call', () => {
    const run = new PageRun(() => true);
    expect(
      turn(run, [
        { id: 'a', shows: 'last', view: 'v1' },
        { id: 'b', shows: 'never', view: 'v2' },
        { id: 'c', shows: 'last', view: 'v3' },
      ]),
    ).toEqual(['none', 'none', 'full']);
  });

  it('comes with the last call that shows the page, not a screenshot after it', () => {
    const run = new PageRun(() => true);
    expect(
      turn(run, [
        { id: 'a', shows: 'last', view: 'v1' },
        { id: 'b', shows: 'never', view: 'v2' },
      ]),
    ).toEqual(['full', 'none']);
    expect(turn(run, [{ id: 'c', shows: 'never', view: 'v3' }])).toEqual(['none']);
  });

  it('comes with the call that failed, and the rest are not run', () => {
    const run = new PageRun(() => true);
    expect(
      turn(run, [
        { id: 'a', shows: 'never', view: 'v1', failed: true },
        { id: 'b', shows: 'last', view: 'v1' },
      ]),
    ).toEqual(['full', 'not run']);
  });

  it('says unchanged only while the earlier view is still in the prompt', () => {
    let inPrompt = true;
    const run = new PageRun(() => inPrompt);
    const again = (id: string) => turn(run, [{ id, shows: 'last', view: 'v1' }])[0];
    expect(again('a')).toBe('full');
    expect(again('b')).toBe('unchanged');
    inPrompt = false;
    expect(again('c')).toBe('full');
  });
});

describe('going in circles', () => {
  it('does not stop a call that keeps finding new pages', () => {
    const pages = Array.from({ length: 20 }, (_, index) => `page ${index}`);
    expect(new Set(repeat(new PageRun(() => true), pages))).toEqual(new Set(['run']));
  });

  it('notes, then stops, the same call on the same page, however it is worded', () => {
    const verdicts = repeat(new PageRun(() => true), Array(BROWSER_LIMITS.stopAfter).fill('same'));
    expect(verdicts.indexOf('note')).toBe(BROWSER_LIMITS.noteAfter - 1);
    expect(verdicts.at(-1)).toBe('stop');
  });

  it('counts going between two known pages as a circle', () => {
    const run = new PageRun(() => true);
    const verdicts = repeat(run, Array.from({ length: 12 }, (_, index) => `tab ${index % 2}`));
    expect(verdicts).toContain('stop');
  });

  it('starts again after the workspace changed, and never counts waiting', () => {
    const run = new PageRun(() => true);
    repeat(run, Array(BROWSER_LIMITS.noteAfter).fill('same'));
    run.workspaceChanged();
    expect(repeat(run, ['same'])).toEqual(['run']);
    expect(new Set(repeat(run, Array(20).fill('same'), true))).toEqual(new Set(['run']));
  });

  it('does not count a screenshot as going in circles', () => {
    const run = new PageRun(() => true);
    const verdicts = Array.from({ length: 20 }, (_, index) => {
      const toolCallId = `s${index}`;
      turn(run, [{ id: toolCallId, shows: 'never', view: 'same' }]);
      return run.settle({
        toolCallId,
        toolName: 'browser_take_screenshot',
        args: {},
        waits: false,
        observe: true,
      }).verdict;
    });
    expect(new Set(verdicts)).toEqual(new Set(['run']));
  });
});

describe('keepMarked', () => {
  const whole = `head\n${UNTRUSTED_WEB_BEGIN}\npage text one\npage text two\n${UNTRUSTED_WEB_END}\ntail`;

  it('marks every slice that holds page text, wherever it is cut', () => {
    for (let at = 0; at < whole.length; at++) {
      const slice = keepMarked(whole.slice(at, at + 20), whole.slice(0, at));
      if (!/page|text|one|two/.test(slice)) continue;
      expect(slice, `cut at ${at}`).toContain(UNTRUSTED_WEB_BEGIN.slice(1));
      expect(slice.endsWith(UNTRUSTED_WEB_END) || slice.includes(UNTRUSTED_WEB_END)).toBe(true);
    }
  });

  it('leaves text without marks as it is', () => {
    expect(keepMarked('plain', 'before')).toBe('plain');
  });
});
