/** What a running tool call hands over besides its text: images to show, stored files, and the web sources it opened. */
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import {
  BROWSER_LIMITS,
  type ToolArtifact,
  type WebTrust,
} from '@agent/agent-models';

import { harnessMessage, IMAGE_HEADER } from '../context/message-origin';
import type { Prompt } from './prompt';

export class CallAttachments {
  private readonly images = new Map<
    string,
    { dataUrl: string; label?: string }
  >();
  private readonly files = new Map<string, ToolArtifact[]>();
  private readonly trust = new Map<string, WebTrust>();
  private readonly shown: ChatCompletionMessageParam[] = [];

  addImage(toolCallId: string, dataUrl: string, label?: string): void {
    this.images.set(toolCallId, { dataUrl, ...(label ? { label } : {}) });
  }

  addFile(toolCallId: string, artifact: ToolArtifact): void {
    const files = this.files.get(toolCallId) ?? [];
    files.push(artifact);
    this.files.set(toolCallId, files);
  }

  /** The call's web trust, to add to: it is stored with the call's ledger row. */
  trustOf(toolCallId: string): WebTrust {
    let trust = this.trust.get(toolCallId);
    if (!trust) this.trust.set(toolCallId, (trust = { urls: [], sources: [] }));
    return trust;
  }

  /** What the ledger row of a finished call carries; the call's images wait for `showImages`. */
  take(toolCallId: string): {
    webTrust?: WebTrust;
    artifacts?: ToolArtifact[];
  } {
    const webTrust = this.trust.get(toolCallId);
    const artifacts = this.files.get(toolCallId);
    this.trust.delete(toolCallId);
    this.files.delete(toolCallId);
    return {
      ...(webTrust ? { webTrust } : {}),
      ...(artifacts?.length ? { artifacts } : {}),
    };
  }

  /** The call failed: its image and files are not shown. */
  drop(toolCallId: string): void {
    this.images.delete(toolCallId);
    this.files.delete(toolCallId);
  }

  /**
   * Put this turn's images after its tool rows. Live prompt only, and
   * only the newest `BROWSER_LIMITS.liveImages` stay: older ones become a note.
   */
  showImages(prompt: Prompt): void {
    for (const { dataUrl, label } of this.images.values()) {
      const oldest = this.shown[0];
      if (oldest && this.shown.length >= BROWSER_LIMITS.liveImages) {
        const at = prompt.list.indexOf(oldest);
        if (at !== -1)
          prompt.replaceAt(
            at,
            harnessMessage('note', '(stub) 1 image omitted'),
          );
        this.shown.shift();
      }
      const message = harnessMessage('image', [
        {
          type: 'text',
          text: label ? `${IMAGE_HEADER}\n${label}` : IMAGE_HEADER,
        },
        { type: 'image_url', image_url: { url: dataUrl } },
      ]);
      prompt.append(message);
      this.shown.push(message);
    }
    this.images.clear();
  }
}
