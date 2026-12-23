import type { Message } from '@agent/agent-models';

export type MessageTurn = {
  userMessage: Message;
  replies: Message[];
};

export function groupMessageTurns(messages: Message[]): MessageTurn[] {
  const turns: MessageTurn[] = [];

  for (const message of messages) {
    if (message.role === 'user') {
      turns.push({ userMessage: message, replies: [] });
      continue;
    }

    if (turns.length === 0) continue;

    turns[turns.length - 1].replies.push(message);
  }

  return turns;
}
