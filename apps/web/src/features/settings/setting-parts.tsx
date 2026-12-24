/** The pieces every settings section is made of. */
import { useId, type ReactNode } from 'react';

import { Switch } from '@/components/ui/switch';

export const SELECT_CLASS =
  'h-8 max-w-full rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50';

/** Rows under a heading, a line between them. */
export function SettingGroup({
  title,
  description,
  aside,
  children,
}: {
  title?: string;
  description?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1">
      {title ? (
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="type-caption font-medium text-muted-foreground">{title}</h3>
          {aside}
        </div>
      ) : null}
      {description ? <p className="type-caption text-muted-foreground">{description}</p> : null}
      <div className="flex flex-col divide-y divide-border">{children}</div>
    </section>
  );
}

/** One setting: what it is on the left, its control on the right. */
export function SettingRow({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <label htmlFor={id} className="flex min-w-0 flex-col gap-0.5">
        <span className="type-ui text-foreground">{label}</span>
        {hint ? <span className="type-caption text-muted-foreground">{hint}</span> : null}
      </label>
      {children(id)}
    </div>
  );
}

export function SwitchRow({
  checked,
  onChange,
  ...row
}: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return <SettingRow {...row}>{(id) => <Switch id={id} checked={checked} onCheckedChange={onChange} />}</SettingRow>;
}

export function SelectRow<Value extends string>({
  value,
  options,
  onChange,
  ...row
}: {
  label: string;
  hint?: ReactNode;
  value: Value;
  options: ReadonlyArray<{ value: Value; label: string }>;
  onChange: (value: Value) => void;
}) {
  return (
    <SettingRow {...row}>
      {(id) => (
        <select id={id} className={SELECT_CLASS} value={value} onChange={(event) => onChange(event.target.value as Value)}>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </SettingRow>
  );
}

/** Said when there is nothing to show, or while it loads. */
export function SettingNote({ children }: { children: ReactNode }) {
  return <p className="rounded-md border border-dashed border-border bg-muted/40 px-3 py-3 text-xs text-muted-foreground">{children}</p>;
}
