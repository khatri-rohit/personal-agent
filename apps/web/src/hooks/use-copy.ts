import { useState } from 'react';

import { toastError } from '@/hooks/use-toast';
import { copyText } from '@/lib/copy-text';

/** Copy text to the clipboard; `copied` is true for two seconds after it worked. */
export function useCopy(): { copied: boolean; copy: (text: string) => void } {
  const [copied, setCopied] = useState(false);
  const run = async (text: string) => {
    if (!text) return;
    if (!(await copyText(text))) {
      toastError(
        "Couldn't copy — your browser blocked clipboard access",
        'Copy failed',
      );
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };
  return { copied, copy: (text) => void run(text) };
}
