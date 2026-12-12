/**
 * Harness-owned spawn approval — the decision table's ask tier.
 *
 * Separate from offer_choice by design: the model can call offer_choice, so
 * a permission prompt must never ride that surface — the user could not
 * tell a harness ask from a model-authored lookalike. These types cross the
 * ctx.requestApproval hook; the pure table that produces them lives in core.
 */

/**
 * Which table tier produced the ask. `network` caps at session scope.
 * `browser`: an action on a web page. It writes no rule: the sites the user
 * allowed belong to the thread's browser.
 */
export type ApprovalKind = 'command' | 'path' | 'network' | 'browser';

/** Where a graduated rule lives: host memory, or AGENT_HOME. */
export type ApprovalScope = 'session' | 'persistent';

/** The prompt's actions. Deny first: a host that auto-answers fails closed. */
export type ApprovalAction =
  | 'deny'
  | 'allow-once'
  | 'allow-session'
  | 'allow-always';

export type ApprovalOption = {
  id: ApprovalAction;
  label: string;
};

/**
 * One graduated allow rule, as the prompt writes it. Two kinds: commands as
 * token prefixes, paths as path prefixes. Network is a command
 * classification, not a rule kind; the prompt caps network asks at session
 * scope, so no prompt ever writes a persistent rule for one.
 */
export type ApprovalRule =
  | { kind: 'command'; tokens: string[]; scope: ApprovalScope }
  | { kind: 'path'; pathPrefix: string; scope: ApprovalScope };

export type ApprovalRequest = {
  /** The command line the table wants to run; for `browser`, the site and the action. */
  command: string;
  /** Which tier asked. */
  kind: ApprovalKind;
  /**
   * What triggered the ask — the prefix "always allow" graduates. Command
   * asks carry the token prefix; path asks carry the path as their one element.
   */
  matchedRule?: string[];
  /** Renderable actions, deny first. */
  options: ApprovalOption[];
};

/** Cancel and run-abort resolve to deny — fail closed. There is no skip. */
export type ApprovalResult = {
  action: ApprovalAction;
};
