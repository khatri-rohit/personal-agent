import { promptTokenParts } from './composer-tokens';

/** Renders `/skill` and `@mention` tokens with the shared prompt highlight. */
export function PromptTokenText({ value }: { value: string }) {
  return promptTokenParts(value).map((part, index) =>
    part.token ? (
      <span key={index} className="prompt-token">
        {part.text}
      </span>
    ) : (
      <span key={index}>{part.text}</span>
    ),
  );
}
