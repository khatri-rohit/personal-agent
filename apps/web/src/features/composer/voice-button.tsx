'use client';

import { Loader2, Mic } from 'lucide-react';
import { ThinkingOrb } from 'thinking-orbs';

import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import type { VoiceInputController } from './use-voice-input';

/** Mic toggle: idle mic, listening orb while voice is active, spinner while transcribing. */
export function VoiceButton({ voice }: { voice: VoiceInputController }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-sm"
          variant={voice.active || voice.transcribing ? 'secondary' : 'ghost'}
          onClick={() => voice.toggle()}
          aria-label={
            voice.transcribing
              ? 'Transcribing voice'
              : voice.active
                ? 'Stop voice mode'
                : 'Start voice mode'
          }
          aria-pressed={voice.active}
          aria-busy={voice.transcribing}
          className={cn(
            'shrink-0 rounded-full',
            (voice.active || voice.transcribing) && 'text-foreground',
          )}
        >
          {voice.active ? (
            <ThinkingOrb
              state="listening"
              size={20}
              theme="auto"
              className="block shrink-0"
            />
          ) : voice.transcribing ? (
            <Loader2 className="size-4 animate-spin" strokeWidth={2.25} />
          ) : (
            <Mic className="size-4" strokeWidth={2.25} />
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{voice.transcribing ? 'Transcribing…' : 'Voice mode'}</TooltipContent>
    </Tooltip>
  );
}
