import { promptTokenParts } from './composer-tokens';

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
