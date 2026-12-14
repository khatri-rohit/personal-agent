/**
 * Event subscriber and emitter-related types.
 */

import type { AgentEvent } from '@agent/agent-models';

export type EventSubscriber = (event: AgentEvent) => void;
