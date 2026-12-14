/** Mid-turn choice picker (checkboxes + text); separate from harness spawn approval. */

export const MAX_CHOICE_OPTIONS = 8;
export const MAX_CHOICE_TEXT_CHARS = 2_000;

export type ChoiceOption = {
  id: string;
  label: string;
};

export type ChoiceRequest = {
  question: string;
  options: ChoiceOption[];
};

export type ChoiceResult = {
  optionIds: string[];
  text?: string;
};

/** User skipped to decide later: the run ends with a summary, never a picked path. */
export class ChoiceSkipped extends Error {
  override readonly name = 'ChoiceSkipped';
  constructor(message = 'User skipped this choice') {
    super(message);
  }
}
