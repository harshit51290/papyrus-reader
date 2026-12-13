/**
 * The `papyrus://` link scheme, on the frontend side.
 *
 * A link from a browser is the least trustworthy input this app has, so the
 * rules are the same ones the Rust core applies, and they are written down
 * here rather than left to whoever writes the next caller:
 *
 * 1. The scheme must be `papyrus`.
 * 2. The action must be `open`.
 * 3. There must be a `file`.
 * 4. The file must be an absolute path.
 * 5. The file must not contain a `..` component.
 *
 * The Rust core is still the authority. `system_resolve_uri` applies the same
 * rules *and* checks the path against the reader's library, which this
 * module cannot do — it has no idea what the reader has imported. A link
 * that passes here can still be refused there, and the refusal is the one
 * that counts.
 */

/** A parsed `papyrus://` link. */
export type PapyrusUri =
  { kind: 'open_document'; path: string } | { kind: 'unknown'; reason: string };

/** The scheme the app answers to. */
export const PAPYRUS_SCHEME = 'papyrus';

/**
 * Parses a `papyrus://` link.
 *
 * Pure: no network, no filesystem, no React. The reasons it returns are
 * written for the reader, because the reader is the one who clicked the
 * link.
 */
export function parsePapyrusUri(uri: string): PapyrusUri {
  const trimmed = uri.trim();

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { kind: 'unknown', reason: 'the link could not be read' };
  }

  if (parsed.protocol !== `${PAPYRUS_SCHEME}:`) {
    return {
      kind: 'unknown',
      reason: `"${parsed.protocol.replace(':', '')}" is not a papyrus:// link`,
    };
  }

  const action = parsed.host;
  if (!action) {
    return { kind: 'unknown', reason: 'the link does not name an action' };
  }
  if (action !== 'open') {
    return { kind: 'unknown', reason: `"${action}" is not a papyrus:// action` };
  }

  const file = parsed.searchParams.get('file');
  if (file === null) {
    return { kind: 'unknown', reason: 'the link does not name a file' };
  }

  if (hasParentComponent(file)) {
    return {
      kind: 'unknown',
      reason: `the link's path "${file}" contains "..", which would leave the library`,
    };
  }
  if (!isAbsolutePath(file)) {
    return {
      kind: 'unknown',
      reason: `the link's file "${file}" is not an absolute path`,
    };
  }

  return { kind: 'open_document', path: file };
}

/**
 * Says what a link means, in a sentence.
 *
 * The unknown arm says *why*, because "this link cannot be opened" on its
 * own leaves the reader with nothing to do about it.
 */
export function describeUri(uri: PapyrusUri): string {
  switch (uri.kind) {
    case 'open_document':
      return `Open the document at ${uri.path}`;
    case 'unknown':
      return `This link cannot be opened: ${uri.reason}`;
    default: {
      const _exhaustive: never = uri;
      throw new Error(`uri: unknown variant ${String(_exhaustive)}`);
    }
  }
}

/**
 * Whether a path has a `..` component.
 *
 * Both separators are checked, because a link may have been written on a
 * machine that uses either, and a `..` that is not a path separator on this
 * machine is still a `..` in the file name.
 */
function hasParentComponent(path: string): boolean {
  return path.split(/[\\/]/).some((part) => part === '..');
}

/**
 * Whether a path is absolute.
 *
 * A POSIX path starts with `/`, a Windows path with a drive letter and a
 * separator, and a UNC path with two separators. The check does not ask
 * which platform this is: the backend refuses anything the backend does not
 * consider absolute, so being generous here costs nothing but a refusal.
 */
function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || path.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(path);
}
