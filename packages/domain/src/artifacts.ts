/**
 * An Artifact: a small app the agent writes for the Account, as one HTML
 * page, with documents of its own to keep what the app records.
 *
 * The page is one file, kept revision by revision, so an earlier one can be
 * brought back. Its documents are JSON objects in collections the page names
 * as it likes; each Artifact reads and writes only its own. The page runs in
 * a sandboxed frame that reaches no network, and asks for its documents
 * through the screen that shows it.
 */

/** An Artifact's name: lowercase letters, digits, and hyphens, as a Skill's is. */
export const ARTIFACT_NAME_LIMIT = 64;
export const ARTIFACT_TITLE_LIMIT = 100;
/** The most bytes one page holds. */
export const ARTIFACT_PAGE_BYTES = 512 * 1024;
/** How many of a page's revisions are kept, the newest. */
export const ARTIFACT_REVISIONS_KEPT = 20;
/** The most bytes one document holds, as JSON text. */
export const ARTIFACT_DOCUMENT_BYTES = 256 * 1024;
/** The most bytes all of one Artifact's documents hold together. */
export const ARTIFACT_DATA_BYTES = 50 * 1024 * 1024;
/** The most documents one write changes. */
export const ARTIFACT_WRITE_OPERATIONS = 50;
export const ARTIFACT_LIST_DEFAULT = 100;
export const ARTIFACT_LIST_MOST = 200;
/** The most fields one listing may filter by. */
export const ARTIFACT_CONDITIONS = 5;
export const ARTIFACT_DOCUMENT_ID_LIMIT = 128;

export const isArtifactName = (value: string): boolean =>
  value.length <= ARTIFACT_NAME_LIMIT && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(value);

/** A collection's name: a lowercase letter, then lowercase letters, digits, hyphens, and underscores. */
export const isArtifactCollection = (value: string): boolean => /^[a-z][a-z0-9_-]{0,63}$/u.test(value);

/** A field of a document, by its path: `status`, or `owner.name` for a field of an object in it. */
export const isArtifactField = (value: string): boolean =>
  value.length <= 128 && /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/u.test(value);

/** A document's id: any text of up to 128 characters with no control character in it. */
export const isArtifactDocumentId = (value: string): boolean =>
  // oxlint-disable-next-line no-control-regex -- an id is refused for holding a control character
  value.length > 0 && value.length <= ARTIFACT_DOCUMENT_ID_LIMIT && value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);

/** An Artifact as a list names it. */
export interface Artifact {
  id: string;
  name: string;
  title: string;
  /** Which revision of its page is shown. */
  revision: number;
  /** The bytes its documents hold together. */
  dataBytes: number;
  createdAt: string;
  updatedAt: string;
}

/** One kept revision of an Artifact's page. */
export interface ArtifactRevision {
  revision: number;
  title: string;
  /** The page's size in bytes. */
  size: number;
  createdAt: string;
}

export interface ArtifactCollection {
  collection: string;
  documents: number;
}

/** An Artifact with the revisions kept of its page and the collections its documents are in. */
export interface ArtifactDetail extends Artifact {
  revisions: ArtifactRevision[];
  collections: ArtifactCollection[];
}

export interface ArtifactDocument {
  id: string;
  data: Record<string, unknown>;
  /** Counts the document's writes from 1; a write that names it changes the document only while it still has it. */
  version: number;
  createdAt: string;
  updatedAt: string;
}

export const ARTIFACT_COMPARISONS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'] as const;
export type ArtifactComparison = typeof ARTIFACT_COMPARISONS[number];
export type ArtifactValue = string | number | boolean | null;
/** What a field must be: a value it equals, or comparisons it meets, such as `{ gte: 10, lt: 20 }`. */
export type ArtifactCondition = ArtifactValue | Partial<Record<ArtifactComparison, ArtifactValue>>;

export interface ArtifactGet {
  op: 'get';
  collection: string;
  id: string;
}

export interface ArtifactList {
  op: 'list';
  collection: string;
  where?: Record<string, ArtifactCondition>;
  /** The field to order by; left out, documents come oldest first. */
  orderBy?: string;
  descending?: boolean;
  limit?: number;
  offset?: number;
}

/** One change to one document: `set` writes it whole (and names it when no id is given), `update` merges fields into it, `delete` removes it. */
export type ArtifactChange =
  | { op: 'set'; collection: string; id?: string; data: Record<string, unknown>; version?: number }
  | { op: 'update'; collection: string; id: string; data: Record<string, unknown>; version?: number }
  | { op: 'delete'; collection: string; id: string; version?: number };

/** Changes applied together: all of them, or, when one is refused, none. */
export interface ArtifactWrite {
  op: 'write';
  changes: ArtifactChange[];
}

export type ArtifactDataRequest = ArtifactGet | ArtifactList | ArtifactWrite;

export interface ArtifactListing {
  documents: ArtifactDocument[];
  /** Whether more documents follow these. */
  more: boolean;
}

/** What each change of a write left: the document as it now is, or null for one removed. */
export interface ArtifactWritten {
  documents: Array<ArtifactDocument | null>;
}

/** The type an Artifact is shown in a conversation under, as a card that opens it. */
export const ARTIFACT_CARD_TYPE = 'application/vnd.orangeagent.artifact';

/** The messages a page and the screen showing it pass each other. */
export const ARTIFACT_REQUEST = 'orangeagent:data';
export const ARTIFACT_RESPONSE = 'orangeagent:result';

/** What a page asks the screen for. */
export interface ArtifactFrameRequest {
  type: typeof ARTIFACT_REQUEST;
  id: number;
  request: ArtifactDataRequest;
}

/** What the screen answers: the result, or why there is none. */
export type ArtifactFrameResponse =
  | { type: typeof ARTIFACT_RESPONSE; id: number; ok: true; data: unknown }
  | { type: typeof ARTIFACT_RESPONSE; id: number; ok: false; error: string };

/**
 * What a page is served under. It is sandboxed into an origin of its own, so
 * it holds none of the Account's session, and it reaches no network: scripts,
 * styles, and fonts come from the page itself or from cdnjs, pictures and
 * media only from the page, and nothing is fetched, posted, or framed. A page
 * that tried to carry what it reads away by going to another address is
 * stopped too, since the frame it runs in may load nothing.
 */
export const ARTIFACT_FRAME_POLICY = [
  'sandbox allow-scripts allow-forms allow-modals',
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' https://cdnjs.cloudflare.com",
  "style-src 'unsafe-inline' https://cdnjs.cloudflare.com",
  'img-src data: blob:',
  'font-src data: https://cdnjs.cloudflare.com',
  'media-src data: blob:',
  "connect-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join('; ');

/**
 * What a page finds as `orangeagent.db`: its documents, asked of the screen
 * that shows it, which answers for this Artifact and no other.
 */
const PAGE_LIBRARY = `(() => {
  let next = 0;
  const waiting = new Map();
  addEventListener('message', (event) => {
    if (event.source !== parent) return;
    const message = event.data;
    if (!message || message.type !== '${ARTIFACT_RESPONSE}') return;
    const asked = waiting.get(message.id);
    if (!asked) return;
    waiting.delete(message.id);
    if (message.ok) asked.resolve(message.data);
    else asked.reject(new Error(message.error));
  });
  const ask = (request) => new Promise((resolve, reject) => {
    const id = ++next;
    waiting.set(id, { resolve, reject });
    parent.postMessage({ type: '${ARTIFACT_REQUEST}', id, request }, '*');
  });
  const write = (changes) => ask({ op: 'write', changes }).then((written) => written.documents);
  const db = {
    get: (collection, id) => ask({ op: 'get', collection, id }),
    list: (collection, options) => ask({ ...options, op: 'list', collection }),
    add: (collection, data) => write([{ op: 'set', collection, data }]).then((documents) => documents[0]),
    set: (collection, id, data, options) => write([{ ...options, op: 'set', collection, id, data }]).then((documents) => documents[0]),
    update: (collection, id, data, options) => write([{ ...options, op: 'update', collection, id, data }]).then((documents) => documents[0]),
    remove: (collection, id, options) => write([{ ...options, op: 'delete', collection, id }]).then(() => true),
    write,
  };
  Object.defineProperty(window, 'orangeagent', { value: Object.freeze({ db: Object.freeze(db) }) });
})();`;

/** Passes a page's requests up to the screen and the screen's answers down, and nothing from anyone else. */
const FRAME_RELAY = `(() => {
  const page = document.getElementById('page');
  addEventListener('message', (event) => {
    if (event.source === page.contentWindow) parent.postMessage(event.data, '*');
    else if (event.source === parent) page.contentWindow.postMessage(event.data, '*');
  });
})();`;

/** A page with `orangeagent.db` defined before any of its own scripts run. */
const withLibrary = (html: string): string => {
  const library = `<script>${PAGE_LIBRARY}</script>`;
  const opening = /<head(?:\s[^>]*)?>/iu.exec(html) ?? /<html(?:\s[^>]*)?>/iu.exec(html) ?? /<!doctype[^>]*>/iu.exec(html);
  if (!opening) return `${library}${html}`;
  const at = opening.index + opening[0].length;
  return `${html.slice(0, at)}${library}${html.slice(at)}`;
};

const attribute = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

/**
 * The document an Artifact's page is served as: a frame of OrangeAgent's own
 * that holds the page in a second frame. The page is written by the agent,
 * so it is kept where it can do nothing but draw and ask for its documents;
 * the outer frame is what `ARTIFACT_FRAME_POLICY` binds, and the page
 * inherits it.
 */
export const artifactFrame = (html: string): string => [
  '<!doctype html>',
  '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
  '<style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style></head>',
  `<body><iframe id="page" title="" sandbox="allow-scripts allow-forms allow-modals" srcdoc="${attribute(withLibrary(html))}"></iframe>`,
  `<script>${FRAME_RELAY}</script></body></html>`,
].join('\n');
