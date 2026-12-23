/**
 * Harness spawn approval (not offer_choice): kinds, rules, and UI request shapes.
 */

export type ApprovalKind = 'command' | 'browser';

export type ApprovalScope = 'session' | 'persistent';

export type ApprovalAction =
  | 'deny'
  | 'allow-once'
  | 'allow-session'
  | 'allow-always';

export type ApprovalOption = {
  id: ApprovalAction;
  label: string;
};

/** What an approval allows from then on: a command by its first words, or a folder. */
export type ApprovalGrant =
  | { kind: 'command'; tokens: string[] }
  | { kind: 'path'; pathPrefix: string };

export type ApprovalRule = ApprovalGrant & { scope: ApprovalScope };

/** One reason a request asks, and what a lasting answer to it allows. */
export type ApprovalAsk = {
  /** Completes "Asking because …". */
  reason: string;
  /** Without it, every use asks. */
  grant?: ApprovalGrant;
};

export type ApprovalRequest = {
  command: string;
  kind: ApprovalKind;
  /** Empty when `command` says it all. */
  asks: ApprovalAsk[];
  options: ApprovalOption[];
};

export type ApprovalResult = {
  action: ApprovalAction;
};