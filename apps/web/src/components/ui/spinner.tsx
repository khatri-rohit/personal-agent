import { Loader2 } from 'lucide-react';

/** Beside words that say what is going on: alone it tells a screen reader nothing. */
export function Spinner() {
  return <Loader2 className="size-3.5 shrink-0 animate-spin" strokeWidth={2.25} aria-hidden />;
}
