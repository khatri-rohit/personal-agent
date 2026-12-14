'use client';

import {
  useState,
  useCallback,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
} from 'react';
import {
  ArrowUp,
  BookMarked,
  Cloud,
  ImagePlus,
  Pencil,
  Plus,
  Square,
  X,
} from 'lucide-react';
import type {
  MessageAttachment,
  OllamaEndpoint,
  RunPosture,
  WorkspaceFileEntry,
} from '@agent/agent-models';
import {
  MAX_FILE_MENTIONS,
  MAX_IMAGE_ATTACHMENTS,
  MAX_THREAD_MENTIONS,
  PRODUCT,
  SYSTEM1_AUTO_THINKING,
  fileMentions,
  imageAttachments,
  isFileMention,
  isImageAttachment,
  threadMentions,
} from '@agent/agent-models';
import type { ComposerOptions } from '@/api/agent-client';
import type { ChatRunState } from '@/features/conversation/chat-store';
import type { QueuedMessage } from '@/features/conversation/thread-session';
import { useLocalFeatures } from '@/lib/local-features';
import { useOllamaBalance } from '@/features/usage/use-ollama-balance';
import { useOllamaModelConfig } from '@/features/composer/use-ollama-model-config';
import { useVoiceInput } from '@/features/composer/use-voice-input';
import {
  fileToAttachment,
  filesFromDataTransfer,
  imageAttachErrorMessage,
} from '@/features/composer/image-attachments';
import { toastError } from '@/hooks/use-toast';
import {
  readStoredModel,
  writeStoredContextWindowMode,
} from '@/features/composer/composer-prefs';
import { ProviderDialog } from '@/features/models/provider-setup';
import {
  PROVIDER_NAMES,
  refreshModels,
  refreshProviders,
  useModelList,
  useProviderStatus,
} from '@/features/models/providers';
import { ModelPicker } from '@/features/composer/model-picker';
import { WorkspacePicker } from '@/features/threads/workspace-picker';
import { ContextWindowPicker } from '@/features/composer/context-window-picker';
import { ThinkingPicker } from '@/features/composer/thinking-picker';

import { UsageMeter } from '@/features/usage/usage-meter';
import { SkillsPanel } from '@/features/composer/skills-panel';
import { registerComposerFocus } from '@/features/composer/composer-focus';
import {
  clearComposerDraft,
  loadComposerDraft,
  saveComposerDraft,
} from '@/features/composer/composer-draft';
import {
  POSTURE_LABEL,
  PostureToggle,
  nextPosture,
} from '@/features/composer/posture-toggle';
import { VoiceButton } from '@/features/composer/voice-button';
import { Button } from '@/components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { Kbd } from '@/components/ui/kbd';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
} from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { useThreads } from '@/features/conversation/use-agent-run';
import { useAgentSpace } from '@/features/threads/space-store';
import {
  ThreadMentionChip,
  mentionQueryAtCaret,
  rankMentionThreads,
  threadToMention,
} from '@/features/composer/thread-mention-picker';
import {
  FileMentionChip,
  MentionPicker,
  type MentionKeyHandler,
} from '@/features/composer/mention-picker';
import { fileToMention } from '@/features/composer/file-mention';
import {
  SkillSlashPicker,
  SkillHighlightMirror,
  completeSkillToken,
  filterSkillCatalog,
  skillQueryAtCaret,
  skillTokensInText,
} from '@/features/composer/skill-slash-picker';
import { fetchSkillCatalogs, type SkillCatalogItem } from '@/api/skills-client';
import { fetchWorkspaceFiles } from '@/api/workspace-files-client';
import { getChoiceHandle } from '@/features/conversation/choice-focus';

function composerPlaceholder(opts: {
  voiceActive: boolean;
  voiceTranscribing: boolean;
  isHero: boolean;
  choicePending?: boolean;
}): string {
  if (opts.voiceActive) return 'Listening… speech appends here';
  if (opts.voiceTranscribing) return 'Transcribing…';
  if (opts.choicePending)
    return 'Answer the question above — text you send here becomes its note';
  if (opts.isHero) return 'Ask anything to start…';
  return 'Send a follow-up…';
}

export function ChatInput({
  onSend,
  isRunning,
  queuedMessage,
  onSendQueuedNow,
  onEditQueued,
  composerOptions,
  onComposerOptionsChange,
  onStop,
  variant = 'dock',
  threadId,
  activeRun,
  /** localStorage draft scope — thread id or home key; remount via `key` when it changes. */
  draftScope,
  hideWebSearch = false,
  showWorkspacePicker = false,
  showPostureChips = false,
  choicePending = false,
}: {
  onSend: (
    content: string,
    options: ComposerOptions,
    attachments?: MessageAttachment[],
  ) => void;
  isRunning: boolean;
  queuedMessage: QueuedMessage | null;
  onSendQueuedNow: () => void;
  onEditQueued: () => {
    content: string;
    attachments?: MessageAttachment[];
    skills?: ComposerOptions['skills'];
  } | null;
  composerOptions: ComposerOptions;
  onComposerOptionsChange: (options: ComposerOptions) => void;
  /** Stops the active agent run; queue is preserved and runs after stop completes. */
  onStop?: () => void;
  variant?: 'dock' | 'hero';
  threadId?: string;
  /** The thread's live run: its usage drives the context meter. */
  activeRun?: ChatRunState | null;
  draftScope: string;
  hideWebSearch?: boolean;
  showWorkspacePicker?: boolean;
  /** Workspace-only Ask | Agent. Home stays chip-less. */
  showPostureChips?: boolean;
  /**
   * The agent is paused on a question. Sending then routes the text into
   * the question's note instead of queuing a message the paused run would
   * only see after the question is settled.
   */
  choicePending?: boolean;
}) {
  const [input, setInput] = useState(
    () => loadComposerDraft(draftScope)?.content ?? '',
  );
  const [pendingAttachments, setPendingAttachments] = useState<
    MessageAttachment[]
  >(() => loadComposerDraft(draftScope)?.attachments ?? []);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [selectedMentionId, setSelectedMentionId] = useState<string | null>(
    null,
  );
  const [workspaceFiles, setWorkspaceFiles] = useState<WorkspaceFileEntry[]>(
    [],
  );
  const mentionKeyRef = useRef<MentionKeyHandler | null>(null);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [thinkingPickerOpen, setThinkingPickerOpen] = useState(false);
  const [skillSlashOpen, setSkillSlashOpen] = useState(false);
  const [skillSlashQuery, setSkillSlashQuery] = useState('');
  const [skillSlashActive, setSkillSlashActive] = useState(0);
  const [skillCatalog, setSkillCatalog] = useState<SkillCatalogItem[]>([]);
  const mirrorRef = useRef<HTMLDivElement | null>(null);
  const knownSkillNames = useMemo(
    () => new Set(skillCatalog.map((skill) => skill.name.toLowerCase())),
    [skillCatalog],
  );
  const catalog = useThreads() ?? [];
  const { workspaceRoot } = useAgentSpace();
  const mentionCandidates = rankMentionThreads(
    catalog,
    threadId,
    workspaceRoot,
  );
  const workspaceBound = Boolean(workspaceRoot);
  const [dragOver, setDragOver] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerOptionsRef = useRef(composerOptions);
  const onComposerOptionsChangeRef = useRef(onComposerOptionsChange);
  composerOptionsRef.current = composerOptions;
  onComposerOptionsChangeRef.current = onComposerOptionsChange;

  const { provider } = composerOptions;
  const providerStatus = useProviderStatus();
  const modelList = useModelList(provider);
  const [providerOpen, setProviderOpen] = useState(false);

  const chooseProvider = (next: OllamaEndpoint) => {
    if (next === provider) return;
    onComposerOptionsChange({
      ...composerOptions,
      provider: next,
      model: readStoredModel(next),
      thinking: undefined,
    });
  };

  // From the menu: what is not ready yet opens its setup.
  const chooseProviderInMenu = (next: OllamaEndpoint) => {
    chooseProvider(next);
    if (next === 'cloud') {
      if (providerStatus?.cloud.connected === false) setProviderOpen(true);
      return;
    }
    void refreshModels(next).then((list) => {
      if (list.error) setProviderOpen(true);
    });
  };

  const voice = useVoiceInput({
    onTranscript: (text) => {
      const piece = text.trim();
      if (!piece) return;
      setInput((prev) => {
        const base = prev.trimEnd();
        return base ? `${base} ${piece}` : piece;
      });
    },
  });
  const voiceLocked = voice.enabled && (voice.active || voice.transcribing);
  const voiceLockedRef = useRef(voiceLocked);
  voiceLockedRef.current = voiceLocked;

  // Register so ChatShell type-to-focus can route printable keys here.
  useEffect(() => {
    registerComposerFocus({
      focus: () => textareaRef.current?.focus(),
      insertText: (text) => {
        if (voiceLockedRef.current) return;
        setInput((prev) => prev + text);
        const ta = textareaRef.current;
        if (!ta) return;
        ta.focus();
        // Place caret at end after React applies the new value.
        requestAnimationFrame(() => {
          const el = textareaRef.current;
          if (!el) return;
          const end = el.value.length;
          el.setSelectionRange(end, end);
        });
      },
      isLocked: () => voiceLockedRef.current,
    });
    return () => registerComposerFocus(null);
  }, []);

  // Size the textarea to its content, before paint. The composer is always in
  // the two-row layout, so there is no expand decision to oscillate.
  useLayoutEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    const maxHeight = variant === 'hero' ? 200 : 160;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, maxHeight)}px`;
  }, [input, variant]);

  // Persist draft per thread / home; cleared on send.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      saveComposerDraft(draftScope, {
        content: input,
        attachments: pendingAttachments,
      });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [draftScope, input, pendingAttachments]);

  const modelConfig = useOllamaModelConfig(composerOptions.model, provider);
  // Auto, while System 1 runs. Without it a saved Auto means the model's default.
  const localFeatures = useLocalFeatures();
  const autoAvailable = localFeatures.system1 && modelConfig?.system1Auto === true;
  const listedModel = modelList.models.find((model) => model.id === composerOptions.model);
  const visionOk =
    modelConfig?.supportsVision ?? listedModel?.capabilities?.includes('vision') ?? false;

  const ollamaBalance = useOllamaBalance({ local: provider === 'local' });

  // Catalog must be ready before the user types so inline `/name` tokens
  // highlight immediately; not keyed on picker open.
  useEffect(() => {
    let cancelled = false;
    void fetchSkillCatalogs(threadId)
      .then((catalogs) => {
        if (cancelled) return;
        setSkillCatalog(
          [...catalogs.builtin, ...catalogs.user, ...catalogs.workspace].filter(
            (skill) => !skill.issue,
          ),
        );
      })
      .catch(() => {
        if (!cancelled) setSkillCatalog([]);
      });
    return () => {
      cancelled = true;
    };
  }, [threadId]);

  useEffect(() => {
    if (!workspaceRoot) {
      setWorkspaceFiles([]);
      return;
    }
    let cancelled = false;
    void fetchWorkspaceFiles({ threadId, workspaceRoot })
      .then((listed) => {
        if (!cancelled) setWorkspaceFiles(listed);
      })
      .catch(() => {
        if (!cancelled) setWorkspaceFiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [threadId, workspaceRoot]);

  useEffect(() => {
    if (!showWorkspacePicker || workspaceRoot) return;
    setPendingAttachments((prev) => prev.filter((item) => !isFileMention(item)));
  }, [showWorkspacePicker, workspaceRoot]);

  const addFiles = useCallback(
    async (files: File[]) => {
      if (voiceLocked || files.length === 0) return;
      let count = imageAttachments(pendingAttachments).length;
      const next: MessageAttachment[] = [];
      for (const file of files) {
        if (count >= MAX_IMAGE_ATTACHMENTS) {
          toastError(
            imageAttachErrorMessage('too_many'),
            'Cannot attach image',
          );
          break;
        }
        const result = await fileToAttachment(file, count);
        if (!result.ok) {
          toastError(
            imageAttachErrorMessage(result.error),
            'Cannot attach image',
          );
          continue;
        }
        next.push(result.attachment);
        count += 1;
      }
      if (next.length > 0) {
        setPendingAttachments((prev) => {
          const rest = prev.filter((item) => !isImageAttachment(item));
          const images = [...imageAttachments(prev), ...next].slice(
            0,
            MAX_IMAGE_ATTACHMENTS,
          );
          return [...rest, ...images];
        });
      }
    },
    [pendingAttachments.length, voiceLocked],
  );

  const removeAttachment = useCallback(
    (id: string) => {
      if (voiceLocked) return;
      setPendingAttachments((prev) => prev.filter((a) => a.id !== id));
      setSelectedMentionId((current) => (current === id ? null : current));
    },
    [voiceLocked],
  );

  const handleSend = useCallback(() => {
    const content = input.trim();
    if (!content && pendingAttachments.length === 0) return;

    if (choicePending && content && pendingAttachments.length === 0) {
      const handle = getChoiceHandle();
      if (handle) {
        handle.addNote(content);
        setInput('');
        clearComposerDraft(draftScope);
        return;
      }
    }

    // Not set up yet: ask for it. The message stays in the box.
    if (provider === 'cloud' && providerStatus?.cloud.connected === false) {
      setProviderOpen(true);
      return;
    }
    if (provider === 'local' && !listedModel) {
      if (!modelList.loaded && modelList.loading) {
        toastError('Wait until the installed models are listed.', 'Looking for models');
      } else if (modelList.models.length > 0) {
        setModelPickerOpen(true);
      } else {
        setProviderOpen(true);
      }
      return;
    }

    if (imageAttachments(pendingAttachments).length > 0 && !visionOk) {
      toastError(
        'This model does not support images. Pick a vision model.',
        'Vision not supported',
      );
      return;
    }

    // Enter/send while listening: drop the mic and ship what's already in the box.
    if (voice.active || voice.transcribing) {
      voice.stop();
    }

    const attachments =
      pendingAttachments.length > 0 ? pendingAttachments : undefined;
    setInput('');
    setPendingAttachments([]);
    setMentionOpen(false);
    setSkillSlashOpen(false);
    setSelectedMentionId(null);
    const requested = skillTokensInText(content);
    clearComposerDraft(draftScope);
    onSend(
      content,
      {
        ...composerOptions,
        ...(requested.length > 0 ? { skills: { requested } } : {}),
      },
      attachments,
    );
  }, [
    input,
    pendingAttachments,
    provider,
    providerStatus,
    modelList,
    listedModel,
    visionOk,
    voice.active,
    voice.transcribing,
    voice.stop,
    onSend,
    composerOptions,
    draftScope,
    choicePending,
  ]);

  const stripMentionQuery = useCallback(() => {
    const ta = textareaRef.current;
    const caret = ta?.selectionStart ?? input.length;
    const found = mentionQueryAtCaret(input, caret);
    const nextText = found
      ? `${input.slice(0, found.start)}${input.slice(caret)}`
      : input;
    setInput(nextText);
    setMentionOpen(false);
    setMentionQuery('');
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const pos = found ? found.start : nextText.length;
      el.setSelectionRange(pos, pos);
    });
    return found;
  }, [input]);

  const pickMention = useCallback(
    (threadIdToAdd: string) => {
      const thread = mentionCandidates.find(
        (item) => item.id === threadIdToAdd,
      );
      if (!thread) return;
      const existing = threadMentions(pendingAttachments);
      if (existing.some((item) => item.threadId === thread.id)) {
        setMentionOpen(false);
        return;
      }
      if (existing.length >= MAX_THREAD_MENTIONS) {
        toastError(
          `You can attach up to ${MAX_THREAD_MENTIONS} threads.`,
          'Thread limit',
        );
        return;
      }
      const mention = threadToMention(thread);
      stripMentionQuery();
      setPendingAttachments((prev) => [...prev, mention]);
      setSelectedMentionId(mention.id);
    },
    [mentionCandidates, pendingAttachments, stripMentionQuery],
  );

  const pickFile = useCallback(
    (entry: WorkspaceFileEntry) => {
      const existing = fileMentions(pendingAttachments);
      if (existing.some((item) => item.path === entry.path)) {
        setMentionOpen(false);
        return;
      }
      if (existing.length >= MAX_FILE_MENTIONS) {
        toastError(
          `You can attach up to ${MAX_FILE_MENTIONS} files or folders.`,
          'File limit',
        );
        return;
      }
      const mention = fileToMention(entry);
      stripMentionQuery();
      setPendingAttachments((prev) => [...prev, mention]);
      setSelectedMentionId(mention.id);
    },
    [pendingAttachments, stripMentionQuery],
  );

  const visibleSkills = useMemo(
    () => filterSkillCatalog(skillCatalog, skillSlashQuery),
    [skillCatalog, skillSlashQuery],
  );

  const pickSkill = useCallback(
    (skill: SkillCatalogItem) => {
      const ta = textareaRef.current;
      const caret = ta?.selectionStart ?? input.length;
      const next = completeSkillToken(input, caret, skill.name);
      setInput(next.text);
      setSkillSlashOpen(false);
      setSkillSlashQuery('');
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(next.caret, next.caret);
      });
    },
    [input],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (mentionOpen && mentionKeyRef.current?.(e)) {
        return;
      }
      if (mentionOpen && e.key === 'Escape') {
        e.preventDefault();
        setMentionOpen(false);
        return;
      }

      if (skillSlashOpen && visibleSkills.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSkillSlashActive((index) =>
            Math.min(index + 1, visibleSkills.length - 1),
          );
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSkillSlashActive((index) => Math.max(index - 1, 0));
          return;
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          const skill = visibleSkills[skillSlashActive];
          if (skill) pickSkill(skill);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          setSkillSlashOpen(false);
          return;
        }
      }

      // A picker that is open but empty: Escape still closes it; other keys
      // (Enter, arrows) fall through to normal input handling.
      if ((mentionOpen || skillSlashOpen) && e.key === 'Escape') {
        e.preventDefault();
        setMentionOpen(false);
        setSkillSlashOpen(false);
        return;
      }

      if (e.key === 'Backspace') {
        const caret = e.currentTarget.selectionStart ?? 0;
        const end = e.currentTarget.selectionEnd ?? 0;
        if (selectedMentionId) {
          e.preventDefault();
          setPendingAttachments((prev) =>
            prev.filter((item) => item.id !== selectedMentionId),
          );
          setSelectedMentionId(null);
          return;
        }
        if (caret === 0 && end === 0 && !input) {
          const chips = pendingAttachments.filter(
            (item) => isFileMention(item) || item.type === 'thread',
          );
          const last = chips.at(-1);
          if (last) {
            e.preventDefault();
            setPendingAttachments((prev) =>
              prev.filter((item) => item.id !== last.id),
            );
            return;
          }
        }
      }

      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSend();
        return;
      }
      if (voiceLocked) {
        e.preventDefault();
      }
    },
    [
      mentionOpen,
      skillSlashOpen,
      visibleSkills,
      skillSlashActive,
      pickSkill,
      selectedMentionId,
      input,
      pendingAttachments,
      voiceLocked,
      handleSend,
    ],
  );

  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      if (voiceLocked) return;
      const files = filesFromDataTransfer(e.clipboardData);
      if (files.length === 0) return;
      e.preventDefault();
      void addFiles(files);
    },
    [voiceLocked, addFiles],
  );

  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      if (voiceLocked) return;
      if (![...e.dataTransfer.types].includes('Files')) return;
      e.preventDefault();
      setDragOver(true);
    },
    [voiceLocked],
  );

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setDragOver(false);
    }
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      setDragOver(false);
      if (voiceLocked) return;
      e.preventDefault();
      const files = filesFromDataTransfer(e.dataTransfer);
      void addFiles(files);
    },
    [voiceLocked, addFiles],
  );

  const handleEditQueued = useCallback(() => {
    const queued = onEditQueued();
    if (!queued) return;
    // Skill tokens live in the content itself; nothing to reconstruct.
    setInput(queued.content);
    setPendingAttachments(queued.attachments ?? []);
    textareaRef.current?.focus();
  }, [onEditQueued]);

  // When model config loads, pick a valid thinking value for that model.
  useEffect(() => {
    if (!modelConfig) return;
    const options = composerOptionsRef.current;
    const onChange = onComposerOptionsChangeRef.current;

    if (!modelConfig.thinking.supported) {
      if (options.thinking !== undefined) {
        onChange({ ...options, thinking: undefined });
      }
      return;
    }

    const allowed = modelConfig.thinking.values;
    if (
      options.thinking !== undefined &&
      (allowed.some((v) => Object.is(v, options.thinking)) ||
        (modelConfig.system1Auto === true &&
          options.thinking === SYSTEM1_AUTO_THINKING))
    ) {
      return;
    }
    onChange({
      ...options,
      thinking: modelConfig.thinking.default ?? allowed[0],
    });
  }, [modelConfig]);

  // Ctrl+, (Cmd+, on macOS) toggles Ask ↔ Agent posture.
  // Ctrl+. (Cmd+. on macOS) opens the thinking/effort picker.
  // Ctrl+/ (Cmd+/ on macOS) opens the model picker dropdown.
  const showPostureChipsRef = useRef(showPostureChips);
  showPostureChipsRef.current = showPostureChips;
  const thinkingSupportedRef = useRef(false);
  thinkingSupportedRef.current = modelConfig?.thinking.supported === true;
  // The thinking chip unmounts when the model lacks thinking support; drop the
  // stale open state so the menu doesn't pop open on the next remount.
  useEffect(() => {
    if (!thinkingSupportedRef.current) setThinkingPickerOpen(false);
  }, [modelConfig]);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      if (e.key === ',') {
        if (!showPostureChipsRef.current) return;
        e.preventDefault();
        const current = composerOptionsRef.current.posture ?? 'agent';
        onComposerOptionsChangeRef.current({
          ...composerOptionsRef.current,
          posture: nextPosture(current),
        });
      } else if (e.key === '.') {
        if (!thinkingSupportedRef.current) return;
        e.preventDefault();
        setThinkingPickerOpen(true);
      } else if (e.key === '/') {
        e.preventDefault();
        setModelPickerOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const isHero = variant === 'hero';
  const hasText = Boolean(input.trim());
  const canSend = hasText || pendingAttachments.length > 0;
  const showStopButton =
    isRunning && !hasText && pendingAttachments.length === 0 && Boolean(onStop);

  const handlePrimaryAction = useCallback(() => {
    if (showStopButton) {
      onStop?.();
      return;
    }
    handleSend();
  }, [showStopButton, onStop, handleSend]);

  const attachMenu = (
    <>
      <DropdownMenu onOpenChange={(open) => open && refreshProviders()}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="shrink-0 rounded-full text-muted-foreground hover:text-foreground"
                aria-label="Composer options"
              >
                <Plus className="size-4" strokeWidth={2.25} />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>Attach &amp; options</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="center" className="w-52 bg-card shadow-lg">
          <DropdownMenuLabel>Composer</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={voiceLocked}
            onSelect={() => {
              fileInputRef.current?.click();
            }}
          >
            <ImagePlus className="size-4" />
            Attach image
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              setSkillsOpen(true);
            }}
          >
            <BookMarked className="size-4" />
            Skills
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Cloud className="size-4" />
              Provider
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-64 bg-card shadow-lg">
              <DropdownMenuRadioGroup
                value={provider}
                onValueChange={(next) => chooseProviderInMenu(next === 'local' ? 'local' : 'cloud')}
              >
                <DropdownMenuRadioItem value="cloud">
                  <span className="flex min-w-0 flex-col">
                    {PROVIDER_NAMES.cloud}
                    <span className="type-caption text-muted-foreground">
                      {providerStatus?.cloud.connected === false ? 'Add API key' : 'Connected'}
                    </span>
                  </span>
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="local">
                  <span className="flex min-w-0 flex-col">
                    {PROVIDER_NAMES.local}
                    <span className="type-caption truncate text-muted-foreground">
                      {providerStatus?.local.url ?? ''}
                    </span>
                  </span>
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setProviderOpen(true)}>Set up…</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {hideWebSearch ? null : (
            <DropdownMenuCheckboxItem
              checked={composerOptions.webSearch}
              onCheckedChange={(checked) =>
                onComposerOptionsChange({
                  ...composerOptions,
                  webSearch: checked === true,
                })
              }
            >
              Web search tool
            </DropdownMenuCheckboxItem>
          )}
          <DropdownMenuCheckboxItem
            checked={composerOptions.browser && localFeatures.browser}
            disabled={!localFeatures.browser}
            onCheckedChange={(checked) =>
              onComposerOptionsChange({
                ...composerOptions,
                browser: checked === true,
              })
            }
          >
            {localFeatures.browser
              ? 'Browser tool'
              : `Browser tool (run "${PRODUCT.command} browser setup" first)`}
          </DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        className="hidden"
        onChange={(e) => {
          const list = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          void addFiles(list);
        }}
      />
    </>
  );

  const posture: RunPosture = composerOptions.posture ?? 'agent';
  // Chip is always editable: next/queued send uses the live selection.
  // Host run posture is shown separately via run.started.

  const postureChips = showPostureChips ? (
    <PostureToggle
      posture={posture}
      onChange={(next) =>
        onComposerOptionsChange({ ...composerOptions, posture: next })
      }
    />
  ) : null;

  const modelControls = (
    <>
      {postureChips}
      <ModelPicker
        value={composerOptions.model}
        onChange={(model) =>
          onComposerOptionsChange({
            ...composerOptions,
            model,
            thinking: undefined,
          })
        }
        disabled={isRunning}
        provider={provider}
        open={modelPickerOpen}
        onOpenChange={setModelPickerOpen}
      />
      <span className="ml-0.5 flex items-center gap-0.5 border-l border-border pl-1.5">
        {modelConfig?.thinking.supported ? (
          <ThinkingPicker
            thinking={modelConfig.thinking}
            value={
              composerOptions.thinking === SYSTEM1_AUTO_THINKING && modelConfig.system1Auto && !autoAvailable
                ? (modelConfig.thinking.default ?? undefined)
                : composerOptions.thinking
            }
            onChange={(thinking) =>
              onComposerOptionsChange({ ...composerOptions, thinking })
            }
            disabled={isRunning}
            autoAvailable={autoAvailable}
            open={thinkingPickerOpen}
            onOpenChange={setThinkingPickerOpen}
          />
        ) : null}
        <ContextWindowPicker
          modelMax={modelConfig?.contextLength}
          value={composerOptions.contextWindowMode}
          onChange={(contextWindowMode) => {
            writeStoredContextWindowMode(contextWindowMode);
            onComposerOptionsChange({ ...composerOptions, contextWindowMode });
          }}
          disabled={isRunning}
        />
      </span>
    </>
  );

  const actionControls = (
    <>
      <UsageMeter
        balance={ollamaBalance.balance}
        loading={ollamaBalance.loading}
      />
      {voice.enabled ? <VoiceButton voice={voice} /> : null}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="icon-sm"
            variant={showStopButton ? 'secondary' : 'default'}
            onClick={handlePrimaryAction}
            disabled={!showStopButton && !canSend}
            // Empty composer: a neutral chip, not a washed-out accent that
            // reads as broken. The accent appears once there is something
            // to send.
            className="shrink-0 rounded-full disabled:bg-muted disabled:text-subtle-foreground disabled:opacity-100"
            aria-label={showStopButton ? 'Stop generating' : 'Send message'}
          >
            {showStopButton ? (
              <Square className="size-3.5 fill-current" strokeWidth={0} />
            ) : (
              <ArrowUp className="size-4" strokeWidth={2.25} />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          <span className="flex items-center gap-1.5">
            {showStopButton ? 'Stop' : 'Send'}
            <Kbd>⏎</Kbd>
          </span>
        </TooltipContent>
      </Tooltip>
    </>
  );

  const composerTextarea = (
    <div className="relative min-w-0">
      <SkillHighlightMirror
        value={input}
        knownNames={knownSkillNames}
        mirrorRef={mirrorRef}
      />
      <Textarea
        ref={textareaRef}
        value={input}
        onChange={(e) => {
          if (voiceLocked) return;
          const value = e.target.value;
          setInput(value);
          const caret = e.target.selectionStart ?? value.length;
          const found = mentionQueryAtCaret(value, caret);
          if (found) {
            setMentionOpen(true);
            setMentionQuery(found.query);
            setSkillSlashOpen(false);
            setSkillSlashQuery('');
            return;
          }
          setMentionOpen(false);
          setMentionQuery('');
          const skillFound = skillQueryAtCaret(value, caret);
          if (skillFound) {
            setSkillSlashOpen(true);
            setSkillSlashQuery(skillFound.query);
            setSkillSlashActive(0);
          } else {
            setSkillSlashOpen(false);
            setSkillSlashQuery('');
          }
        }}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        onScroll={(e) => {
          if (mirrorRef.current) {
            mirrorRef.current.scrollTop = e.currentTarget.scrollTop;
          }
        }}
        readOnly={voiceLocked}
        aria-readonly={voiceLocked}
        placeholder={composerPlaceholder({
          voiceActive: voice.active,
          voiceTranscribing: voice.transcribing,
          isHero,
          choicePending,
        })}
        rows={1}
        className={cn(
          // Gutter must match SkillHighlightMirror: once text overflows,
          // a scrollbar would narrow only the textarea, rewrap its lines and
          // put the caret away from the visible (mirror) text.
          'type-composer max-h-40 min-h-9 w-full min-w-0 resize-none overflow-y-auto rounded-none border-0 bg-transparent px-1 py-2 text-transparent caret-foreground shadow-none [scrollbar-gutter:stable] placeholder:text-subtle-foreground focus-visible:ring-0',
          isHero && 'min-h-10',
          voiceLocked && 'caret-transparent',
        )}
      />
    </div>
  );

  return (
    <div
      className={cn(
        'min-w-0 shrink-0',
        isHero ? 'w-full px-0 py-0' : 'bg-background px-4 pb-4 pt-2 sm:px-6',
      )}
    >
      <div
        className={cn(
          'mx-auto w-full min-w-0 space-y-2',
          isHero ? 'max-w-none' : 'reading-text-width',
        )}
      >
        {queuedMessage && (
          <Card
            size="sm"
            className="ring-border/60"
            role="status"
            aria-live="polite"
          >
            <CardHeader className="border-b border-border/40 pb-2">
              <Badge variant="secondary" className="font-normal">
                1 queued as {POSTURE_LABEL[posture ?? 'agent']}
              </Badge>
              <CardAction className="flex gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 px-2 text-xs"
                  onClick={handleEditQueued}
                >
                  <Pencil className="size-3" aria-hidden />
                  Edit
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => void onSendQueuedNow()}
                >
                  Send immediately
                </Button>
              </CardAction>
            </CardHeader>
            <CardContent className="space-y-2">
              {queuedMessage.attachments &&
              queuedMessage.attachments.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {fileMentions(queuedMessage.attachments).map((mention) => (
                    <FileMentionChip key={mention.id} mention={mention} />
                  ))}
                  {threadMentions(queuedMessage.attachments).map((mention) => (
                    <ThreadMentionChip key={mention.id} mention={mention} />
                  ))}
                  {imageAttachments(queuedMessage.attachments).map(
                    (attachment) => (
                      <img
                        key={attachment.id}
                        src={attachment.dataUrl}
                        alt={attachment.name ?? 'Queued attachment'}
                        className="size-10 rounded-md object-cover ring-1 ring-border/50"
                      />
                    ),
                  )}
                </div>
              ) : null}
              {queuedMessage.content ? (
                <p className="line-clamp-2 text-sm text-muted-foreground">
                  {queuedMessage.content}
                </p>
              ) : queuedMessage.attachments?.length ? (
                <p className="text-sm text-muted-foreground">
                  {queuedMessage.attachments.length === 1
                    ? '1 attachment'
                    : `${queuedMessage.attachments.length} attachments`}
                </p>
              ) : null}
            </CardContent>
          </Card>
        )}

        <div className="relative min-w-0">
          {/* Detached popover: anchored above the composer with a gap so
              opening/closing never shifts the composer layout. */}
          {mentionOpen ? (
            <MentionPicker
              workspaceBound={workspaceBound}
              files={workspaceFiles}
              threads={mentionCandidates}
              query={mentionQuery}
              selectedFilePaths={
                new Set(
                  fileMentions(pendingAttachments).map((mention) => mention.path),
                )
              }
              selectedThreadIds={
                new Set(
                  threadMentions(pendingAttachments).map(
                    (mention) => mention.threadId,
                  ),
                )
              }
              onPickFile={pickFile}
              onPickThread={(thread) => pickMention(thread.id)}
              keyHandlerRef={mentionKeyRef}
            />
          ) : skillSlashOpen ? (
            <SkillSlashPicker
              skills={skillCatalog}
              query={skillSlashQuery}
              activeIndex={skillSlashActive}
              onActiveIndexChange={setSkillSlashActive}
              selectedNames={
                new Set(skillTokensInText(input).map((n) => n.toLowerCase()))
              }
              onPick={pickSkill}
            />
          ) : null}
          <Card
            className={cn(
              'min-w-0 gap-0 overflow-hidden border-0 bg-card py-0 ring-1 ring-border/40 transition-[box-shadow,ring-color] focus-within:ring-border/65',
              'rounded-lg',
              dragOver && 'ring-2 ring-ring/25',
            )}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            <CardContent className="relative min-w-0 px-2 py-1.5 sm:px-2.5 sm:py-2">
              {pendingAttachments.length > 0 ? (
                <div className="mb-1.5 flex flex-wrap items-center gap-2 px-1 pt-0.5">
                  {fileMentions(pendingAttachments).map((mention) => (
                    <FileMentionChip
                      key={mention.id}
                      mention={mention}
                      selected={selectedMentionId === mention.id}
                      onSelect={() =>
                        setSelectedMentionId((current) =>
                          current === mention.id ? null : mention.id,
                        )
                      }
                      onRemove={
                        voiceLocked
                          ? undefined
                          : () => removeAttachment(mention.id)
                      }
                    />
                  ))}
                  {threadMentions(pendingAttachments).map((mention) => (
                    <ThreadMentionChip
                      key={mention.id}
                      mention={mention}
                      selected={selectedMentionId === mention.id}
                      onSelect={() =>
                        setSelectedMentionId((current) =>
                          current === mention.id ? null : mention.id,
                        )
                      }
                      onRemove={
                        voiceLocked
                          ? undefined
                          : () => removeAttachment(mention.id)
                      }
                    />
                  ))}
                  {imageAttachments(pendingAttachments).map((attachment) => (
                    <div
                      key={attachment.id}
                      className="group relative size-16 overflow-hidden rounded-md ring-1 ring-border/50"
                    >
                      <img
                        src={attachment.dataUrl}
                        alt={attachment.name ?? 'Attachment'}
                        className="size-full object-cover"
                      />
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="secondary"
                        disabled={voiceLocked}
                        className="absolute top-0.5 right-0.5 size-5 rounded-full opacity-90 shadow-sm"
                        aria-label="Remove image"
                        onClick={() => removeAttachment(attachment.id)}
                      >
                        <X className="size-3" />
                      </Button>
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="grid min-w-0 gap-1 [grid-template-areas:'text_text'_'left_right'] grid-cols-[minmax(0,1fr)_auto]">
                <div className="flex min-w-0 flex-wrap items-center gap-1 [grid-area:left]">
                  {attachMenu}
                  {showWorkspacePicker ? (
                    <WorkspacePicker disabled={isRunning} />
                  ) : null}
                  {modelControls}
                </div>
                <div className="min-w-0 [grid-area:text]">
                  {composerTextarea}
                </div>
                <div className="flex shrink-0 items-center gap-0.5 self-end [grid-area:right]">
                  {actionControls}
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {voice.enabled && voice.error ? (
          <p className="type-caption text-destructive" role="alert">
            {voice.error}
          </p>
        ) : null}
      </div>
      <SkillsPanel
        open={skillsOpen}
        onOpenChange={setSkillsOpen}
        threadId={threadId}
      />
      <ProviderDialog
        open={providerOpen}
        onOpenChange={setProviderOpen}
        provider={provider}
        onProviderChange={chooseProvider}
      />
    </div>
  );
}
