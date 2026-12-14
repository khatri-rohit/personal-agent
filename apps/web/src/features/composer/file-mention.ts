import type {
  FileMentionAttachment,
  WorkspaceFileEntry,
} from '@agent/agent-models';

export const FILE_HIT_LIMIT = 8;

export function parentPath(rel: string): string {
  const slash = rel.lastIndexOf('/');
  return slash < 0 ? '' : rel.slice(0, slash);
}

export function fileToMention(
  entry: WorkspaceFileEntry,
): FileMentionAttachment {
  return {
    type: entry.kind,
    id: crypto.randomUUID(),
    path: entry.path,
    name: entry.name,
  };
}

export function normalizeMentionNeedle(query: string): string {
  return query.normalize('NFKC').toLowerCase();
}

function scoreEntry(entry: WorkspaceFileEntry, needle: string): number {
  const name = normalizeMentionNeedle(entry.name);
  const path = normalizeMentionNeedle(entry.path);
  if (name === needle) return 400;
  if (name.startsWith(needle)) return 300;
  if (name.includes(needle)) return 200;
  if (path.includes(needle)) return 100;
  return 0;
}

/** Best name/path matches for the live @ query. Empty query yields no hits. */
export function rankFileHits(
  files: WorkspaceFileEntry[],
  query: string,
): WorkspaceFileEntry[] {
  const needle = normalizeMentionNeedle(query).trim();
  if (!needle) return [];
  return files
    .map((entry) => ({ entry, score: scoreEntry(entry, needle) }))
    .filter((row) => row.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.entry.kind === 'file') - Number(a.entry.kind === 'file') ||
        a.entry.name.length - b.entry.name.length ||
        a.entry.path.localeCompare(b.entry.path),
    )
    .slice(0, FILE_HIT_LIMIT)
    .map((row) => row.entry);
}

export type FileTreeNode = {
  path: string;
  name: string;
  kind: 'file' | 'folder';
  children: FileTreeNode[];
};

export function buildFileTree(entries: WorkspaceFileEntry[]): FileTreeNode[] {
  const folders = new Map<string, FileTreeNode>();
  const roots: FileTreeNode[] = [];

  const ensureFolder = (rel: string): FileTreeNode => {
    const existing = folders.get(rel);
    if (existing) return existing;
    const node: FileTreeNode = {
      path: rel,
      name: rel.includes('/') ? rel.slice(rel.lastIndexOf('/') + 1) : rel,
      kind: 'folder',
      children: [],
    };
    folders.set(rel, node);
    const parent = parentPath(rel);
    if (parent) ensureFolder(parent).children.push(node);
    else roots.push(node);
    return node;
  };

  for (const entry of entries) {
    if (entry.kind === 'folder') {
      ensureFolder(entry.path);
      continue;
    }
    const node: FileTreeNode = {
      path: entry.path,
      name: entry.name,
      kind: 'file',
      children: [],
    };
    const parent = parentPath(entry.path);
    if (parent) ensureFolder(parent).children.push(node);
    else roots.push(node);
  }

  const sortNodes = (nodes: FileTreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const node of nodes) sortNodes(node.children);
  };
  sortNodes(roots);
  return roots;
}

export function flattenVisibleTree(
  roots: FileTreeNode[],
  expanded: ReadonlySet<string>,
): { node: FileTreeNode; depth: number }[] {
  const out: { node: FileTreeNode; depth: number }[] = [];
  const walk = (nodes: FileTreeNode[], depth: number) => {
    for (const node of nodes) {
      out.push({ node, depth });
      if (node.kind === 'folder' && expanded.has(node.path)) {
        walk(node.children, depth + 1);
      }
    }
  };
  walk(roots, 0);
  return out;
}

export function expandToPaths(
  entries: WorkspaceFileEntry[],
  query: string,
): Set<string> {
  const hits = rankFileHits(entries, query);
  const expanded = new Set<string>();
  for (const hit of hits) {
    let current = parentPath(hit.path);
    while (current) {
      expanded.add(current);
      current = parentPath(current);
    }
  }
  return expanded;
}
