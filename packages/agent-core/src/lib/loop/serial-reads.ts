/** Counts turns in a row that made one read call each, and says when the model should be told to batch. */
import { CARD_MARKS } from '@agent/agent-models';

export class SerialReads {
  private count = 0;
  private due = false;

  /** Turns in a row, this one included, that made a single read call. */
  get turns(): number {
    return this.count;
  }

  startTurn(singleRead: boolean): void {
    this.count = singleRead ? this.count + 1 : 0;
    this.due =
      singleRead && this.count % CARD_MARKS.serialReadAdviceAfter === 0;
  }

  /** True once per turn that is due a note. */
  takeNote(): boolean {
    const due = this.due;
    this.due = false;
    return due;
  }
}
