/**
 * Harness spawn approval (not offer_choice): kinds, rules, and UI request shapes.
 */

export type ApprovalKind = 'command' | 'path' | 'network' | 'browser';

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

export type ApprovalRule =
  | { kind: 'command'; tokens: string[]; scope: ApprovalScope }
  | { kind: 'path'; pathPrefix: string; scope: ApprovalScope };

export type ApprovalRequest = {
  command: string;
  kind: ApprovalKind;
  matchedRule?: string[];
  options: ApprovalOption[];
};

export type ApprovalResult = {
  action: ApprovalAction;
};