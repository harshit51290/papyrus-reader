/**
 * The interoperability domain: the shapes the export formats share
 * (features 952, 954, 955, 960, 961, 968, 974, 975).
 *
 * Everything here is pure: no React, no Tauri, no filesystem. The Rust core
 * owns the writing; this module owns the *shapes* — the note a document
 * becomes, the citation a reference becomes, the entry an Evernote note
 * becomes — and the parsers that turn an IPC payload into one of them.
 *
 * Four decisions carry the design.
 *
 * - **A format is a closed set.** {@link InteropFormat} has exactly the
 *   seven members the Rust core accepts, and the two lists cannot drift:
 *   the wire token of each format is written down here once, and a format
 *   the core cannot produce is not offered at all.
 * - **A file name is derived, never trusted.** {@link safeFileName} turns a
 *   document's title into a name. A title of `../../etc/passwd` becomes
 *   `etc passwd`, which is a name and not a path.
 * - **External data is `unknown` until it is parsed.** Every payload that
 *   arrives over the IPC bridge is read by a named parser, so a malformed
 *   response is a thrown error the panel can show rather than a `undefined`
 *   that renders as an empty box.
 * - **A page range is branded.** The range the reader types is checked by
 *   `parsePageRange` before it is used, and the branded range is the only
 *   thing that can be sent to the core.
 */

import { parsePageRange, type PageRange } from '@/lib/readerTools';

// ---------------------------------------------------------------------------
// The formats
// ---------------------------------------------------------------------------

/**
 * The formats a document or a text file can be handed over in.
 *
 * A closed set, matching the Rust core's `InteropFormat` exactly. The
 * hyphenated spelling is the wire token: it is what the core's
 * `InteropFormat::parse` accepts.
 */
export type InteropFormat =
  | 'obsidian'
  | 'enex'
  | 'bibtex'
  | 'annotations-sheet'
  | 'text-to-pdf'
  | 'markdown-to-pdf'
  | 'html-to-pdf';

/** Every format, in the order the panel offers them. */
export const INTEROP_FORMATS: readonly InteropFormat[] = [
  'obsidian',
  'enex',
  'bibtex',
  'annotations-sheet',
  'text-to-pdf',
  'markdown-to-pdf',
  'html-to-pdf',
];

/**
 * The name a reader would call a format.
 *
 * The reader's name and the core's token differ for two of them: the reader
 * says "Annotations only" and the core says `annotations-sheet`.
 */
export function interopFormatLabel(format: InteropFormat): string {
  switch (format) {
    case 'obsidian':
      return 'Obsidian notes';
    case 'enex':
      return 'Evernote file (.enex)';
    case 'bibtex':
      return 'BibTeX citations (.bib)';
    case 'annotations-sheet':
      return 'Annotations only';
    case 'text-to-pdf':
      return 'Plain text to PDF';
    case 'markdown-to-pdf':
      return 'Markdown to PDF';
    case 'html-to-pdf':
      return 'HTML to PDF';
    default: {
      const _exhaustive: never = format;
      return _exhaustive;
    }
  }
}

/**
 * Whether a format writes a PDF.
 *
 * The three `*-to-pdf` formats turn a text file into a PDF; the other four
 * export a document's marks.
 */
export function formatWritesPdf(format: InteropFormat): boolean {
  return format === 'text-to-pdf' || format === 'markdown-to-pdf' || format === 'html-to-pdf';
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

/**
 * The options an export is made with.
 *
 * The same three knobs for every format, so the reader learns them once:
 * whether the document's own title and metadata travel with the marks,
 * whether the marks' tags travel with them, and which pages are in scope.
 */
export interface ExportOptions {
  /** Whether the document's title, author and page count are written out. */
  readonly includeTitles: boolean;
  /** Whether each mark's tags are written out. */
  readonly includeTags: boolean;
  /** The pages in scope. `null` is every page. */
  readonly pageRange: PageRange | null;
}

/** The options an export starts with: the titles and the tags travel. */
export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  includeTitles: true,
  includeTags: true,
  pageRange: null,
};

/**
 * A plan for an export: what format, where it goes, and with what options.
 *
 * A plan rather than a file, because the reader sees the plan before
 * anything is written.
 */
export interface ExportPlan {
  /** The format to write. */
  readonly format: InteropFormat;
  /** Where it goes: a folder for the Obsidian notes, a file for the rest. */
  readonly target: string;
  /** The options it is made with. */
  readonly options: ExportOptions;
}

/**
 * Builds the wire shape of the options, for the IPC boundary.
 *
 * The keys are the camelCase names the Rust struct's own `rename_all`
 * declares, so the options cross the boundary as the struct they become.
 */
export function exportOptionsToWire(options: ExportOptions): Record<string, unknown> {
  return {
    includeTitles: options.includeTitles,
    includeTags: options.includeTags,
    pageRange: options.pageRange
      ? { first: options.pageRange.first, last: options.pageRange.last }
      : null,
  };
}

// ---------------------------------------------------------------------------
// The Obsidian note
// ---------------------------------------------------------------------------

/**
 * A note one document becomes in an Obsidian vault.
 *
 * The shape, not the text: the Rust core writes the Markdown, and this is
 * what that Markdown holds — a title, the file name it is written under, the
 * marks as bullets with the page number in the link, and the links to the
 * other documents in the same export.
 */
export interface ObsidianNote {
  /** The document's title. */
  readonly title: string;
  /** The file the note is written under, inside the vault. */
  readonly fileName: string;
  /** The links to the other documents in the same export. */
  readonly links: readonly string[];
  /** The bullets, one per mark: the link, the page and the passage. */
  readonly bullets: readonly ObsidianBullet[];
}

/** One mark, as it appears in an Obsidian note. */
export interface ObsidianBullet {
  /** The page the mark is on. */
  readonly page: number;
  /** The wikilink, with the page number in it. */
  readonly link: string;
  /** The passage the mark holds. */
  readonly passage: string;
}

/**
 * The wikilink a mark carries.
 *
 * `[[The Book#page=3]]` — the page number is in the link, which is what
 * makes the note a set of jumps rather than a wall of quotes.
 */
export function obsidianMarkLink(title: string, page: number): string {
  return `[[${wikilinkTitle(title)}#page=${page}]]`;
}

/**
 * A title as the target of a wikilink.
 *
 * Obsidian reads `|`, `[` and `]` as its own syntax, so they become spaces
 * rather than being trusted to be harmless.
 */
export function wikilinkTitle(title: string): string {
  const cleaned = title
    .replace(/[|[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned === '' ? 'Untitled' : cleaned;
}

/**
 * The file name a note is written under.
 *
 * The note is a Markdown file, so the name is the document's safe name plus
 * the extension.
 */
export function obsidianNoteFileName(title: string): string {
  return `${safeFileName(title)}.md`;
}

/**
 * The names Windows refuses to create, whatever the extension is.
 */
const RESERVED_FILE_NAMES: readonly string[] = [
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
];

/**
 * Turns an arbitrary title into a file name that is safe to write.
 *
 * The title may come from a document the reader imported, so it is
 * untrusted. Anything that is not a letter, a digit, a dash or an underscore
 * becomes a space, runs of them collapse, and the result is trimmed to a
 * length every filesystem accepts.
 *
 * The rules are the ones the Rust core's `safe_file_name` applies, so the
 * name the panel suggests is the name the core writes. The core is the
 * authority — the report it returns carries the names that were written —
 * but the two must not disagree, or the panel would suggest a file that does
 * not appear.
 */
export function safeFileName(title: string): string {
  let out = '';
  let pendingSpace = false;

  for (const ch of title) {
    if (/[a-zA-Z0-9_-]/.test(ch)) {
      if (pendingSpace && out !== '') out += ' ';
      pendingSpace = false;
      out += ch;
    } else if (out !== '') {
      pendingSpace = true;
    }
  }

  const trimmed = [...out].slice(0, 80).join('').trim();
  if (trimmed === '') return 'document';
  if (RESERVED_FILE_NAMES.includes(trimmed.toUpperCase())) return `_${trimmed}`;
  return trimmed;
}

// ---------------------------------------------------------------------------
// The Evernote entry
// ---------------------------------------------------------------------------

/**
 * One note in an Evernote export.
 *
 * The shape the ENEX file carries: the note's title, its ENML content and
 * the tags the note carries.
 */
export interface EnexEntry {
  /** The note's title. */
  readonly title: string;
  /** The note's content, as ENML. */
  readonly content: string;
  /** The tags the note carries. */
  readonly tags: readonly string[];
}

// ---------------------------------------------------------------------------
// The BibTeX entry
// ---------------------------------------------------------------------------

/**
 * One citation: a key, a type, and the fields it carries.
 *
 * The field names are the ones BibTeX uses — `author`, `title`, `year` — and
 * a field the reference does not carry is *absent* rather than empty.
 */
export interface BibEntry {
  /** The citation key: the name this reference is called by. */
  readonly key: string;
  /** The entry type: `book`, `article`, `inproceedings`, and so on. */
  readonly entryType: string;
  /** The fields the reference carries. */
  readonly fields: Readonly<Record<string, string>>;
}

/** One entry the parser could not read, and why. */
export interface BibtexIssue {
  /** The line the entry started on, 1-based. */
  readonly line: number;
  /** Why the entry was left out. */
  readonly reason: string;
}

/** The result of reading a BibTeX file. */
export interface BibtexImport {
  /** The entries that were read. */
  readonly entries: readonly BibEntry[];
  /** The entries that were skipped, each with the reason. */
  readonly issues: readonly BibtexIssue[];
}

// ---------------------------------------------------------------------------
// The reports
// ---------------------------------------------------------------------------

/** One thing an export left out, and why. */
export interface ExportIssue {
  /** What was left out. */
  readonly subject: string;
  /** Why it was left out. */
  readonly reason: string;
}

/** What an export did. */
export interface ExportReport {
  /** The files that were written. */
  readonly files: readonly string[];
  /** How many documents went into the export. */
  readonly documents: number;
  /** How many marks went into the export. */
  readonly marks: number;
  /** The things the export left out, each with the reason. */
  readonly skipped: readonly ExportIssue[];
}

/** What an import did. */
export interface ImportReport {
  /** The file that was written. */
  readonly path: string;
  /** How many pages it has. */
  readonly pages: number;
  /** How many lines of text were laid out on them. */
  readonly lines: number;
  /** What the import could not carry over. */
  readonly warnings: readonly string[];
}

// ---------------------------------------------------------------------------
// The plugin API
// ---------------------------------------------------------------------------

/** One argument of a plugin command. */
export interface PluginArgument {
  /** The argument's name, as the caller writes it. */
  readonly name: string;
  /** The kind of value it takes. */
  readonly kind: string;
  /** Whether the command runs without it. */
  readonly required: boolean;
  /** What it means, in one line. */
  readonly summary: string;
}

/** One command a plugin may call. */
export interface PluginCommand {
  /** The command's name. */
  readonly name: string;
  /** What it does, in one line. */
  readonly summary: string;
  /** The arguments it takes. */
  readonly arguments: readonly PluginArgument[];
  /** What it returns. */
  readonly returns: string;
}

/** A worked example: a plugin's first call. */
export interface PluginSample {
  /** What the example does. */
  readonly name: string;
  /** Why it is the example. */
  readonly summary: string;
  /** The code, ready to paste. */
  readonly code: string;
}

/** The surface a plugin may call. */
export interface PluginApi {
  /** The version of the surface. */
  readonly version: string;
  /** The commands a plugin may call. */
  readonly commands: readonly PluginCommand[];
  /** A worked example. */
  readonly sample: PluginSample;
}

// ---------------------------------------------------------------------------
// Boundary parsing
// ---------------------------------------------------------------------------

function fail(field: string, expected: string): never {
  throw new Error(`interop: ${field} must be ${expected}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown, field: string): string {
  if (typeof value !== 'string') fail(field, 'a string');
  return value;
}

function num(value: unknown, field: string): number {
  if (typeof value !== 'number' || Number.isNaN(value)) fail(field, 'a number');
  return value;
}

function bool(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') fail(field, 'a boolean');
  return value;
}

function arr(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) fail(field, 'an array');
  return value;
}

function strArray(value: unknown, field: string): string[] {
  return arr(value, field).map((entry, index) => str(entry, `${field}[${index}]`));
}

/**
 * Parses the export report the core sends back.
 *
 * The number of marks and the number of documents are the numbers the reader
 * is shown, so they are read as numbers rather than trusted as strings.
 */
export function parseExportReport(raw: unknown): ExportReport {
  if (!isRecord(raw)) fail('export report', 'an object');
  const skipped = arr(raw.skipped ?? [], 'skipped').map((entry, index) => {
    if (!isRecord(entry)) fail(`skipped[${index}]`, 'an object');
    return {
      subject: str(entry.subject, `skipped[${index}].subject`),
      reason: str(entry.reason, `skipped[${index}].reason`),
    };
  });
  return {
    files: strArray(raw.files ?? [], 'files'),
    documents: num(raw.documents, 'documents'),
    marks: num(raw.marks, 'marks'),
    skipped,
  };
}

/**
 * Parses the import report the core sends back.
 */
export function parseImportReport(raw: unknown): ImportReport {
  if (!isRecord(raw)) fail('import report', 'an object');
  return {
    path: str(raw.path, 'path'),
    pages: num(raw.pages, 'pages'),
    lines: num(raw.lines, 'lines'),
    warnings: strArray(raw.warnings ?? [], 'warnings'),
  };
}

/**
 * Parses the result of reading a BibTeX file.
 *
 * The entries and the issues both come back: a file with one bad entry in
 * it must not lose the good ones, and the reader must be told which one was
 * left out.
 */
export function parseBibtexImport(raw: unknown): BibtexImport {
  if (!isRecord(raw)) fail('bibtex import', 'an object');
  const entries = arr(raw.entries ?? [], 'entries').map((entry, index) =>
    parseBibEntry(entry, `entries[${index}]`),
  );
  const issues = arr(raw.issues ?? [], 'issues').map((entry, index) => {
    if (!isRecord(entry)) fail(`issues[${index}]`, 'an object');
    return {
      line: num(entry.line, `issues[${index}].line`),
      reason: str(entry.reason, `issues[${index}].reason`),
    };
  });
  return { entries, issues };
}

/**
 * Parses one BibTeX entry.
 */
export function parseBibEntry(raw: unknown, field = 'entry'): BibEntry {
  if (!isRecord(raw)) fail(field, 'an object');
  const fields: Record<string, string> = {};
  const rawFields = raw.fields;
  if (rawFields !== undefined && rawFields !== null) {
    if (!isRecord(rawFields)) fail(`${field}.fields`, 'an object');
    for (const [name, value] of Object.entries(rawFields)) {
      fields[name] = str(value, `${field}.fields.${name}`);
    }
  }
  return {
    key: str(raw.key, `${field}.key`),
    entryType: str(raw.entry_type ?? raw.entryType, `${field}.entry_type`),
    fields,
  };
}

/**
 * Parses the plugin API the core sends back.
 */
export function parsePluginApi(raw: unknown): PluginApi {
  if (!isRecord(raw)) fail('plugin api', 'an object');
  const commands = arr(raw.commands ?? [], 'commands').map((entry, index) => {
    if (!isRecord(entry)) fail(`commands[${index}]`, 'an object');
    const args = arr(entry.arguments ?? [], `commands[${index}].arguments`).map(
      (argument, argIndex) => {
        if (!isRecord(argument)) fail(`commands[${index}].arguments[${argIndex}]`, 'an object');
        return {
          name: str(argument.name, `commands[${index}].arguments[${argIndex}].name`),
          kind: str(argument.kind, `commands[${index}].arguments[${argIndex}].kind`),
          required: bool(argument.required, `commands[${index}].arguments[${argIndex}].required`),
          summary: str(argument.summary, `commands[${index}].arguments[${argIndex}].summary`),
        };
      },
    );
    return {
      name: str(entry.name, `commands[${index}].name`),
      summary: str(entry.summary, `commands[${index}].summary`),
      arguments: args,
      returns: str(entry.returns, `commands[${index}].returns`),
    };
  });
  const rawSample = raw.sample;
  if (!isRecord(rawSample)) fail('sample', 'an object');
  return {
    version: str(raw.version, 'version'),
    commands,
    sample: {
      name: str(rawSample.name, 'sample.name'),
      summary: str(rawSample.summary, 'sample.summary'),
      code: str(rawSample.code, 'sample.code'),
    },
  };
}

/**
 * Parses the page range the reader typed.
 *
 * The rules are the Rust core's, so a range the core would refuse is never
 * offered to the reader here.
 */
export function parseInteropPageRange(text: string): PageRange | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const parsed = parsePageRange(trimmed);
  return parsed.ok ? parsed.range : null;
}
