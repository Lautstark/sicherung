/**
 * What a backup folder can be, said as a closed set so that a screen drawing
 * the state cannot forget a case. The status carries `lastWrite` in every
 * kind that has a folder at all — including the failing ones, because "it
 * broke" and "it broke and the last good copy is eleven days old" are
 * different sentences and only the second one is worth alarming somebody with.
 */
export type Status =
  /** No picker in this browser. Safari, Firefox, and every browser on Android. */
  | { kind: 'unsupported' }
  /** Supported, but nobody has chosen a folder. */
  | { kind: 'off' }
  /**
   * A folder is remembered and the browser wants it re-confirmed. This is the
   * normal state after a restart, not an error — but it is also the state in
   * which nothing is being written, which is why it is not folded into `idle`.
   */
  | { kind: 'needs-permission'; folder: string; lastWrite: number | null }
  /** Chosen, permitted, and not currently writing. */
  | { kind: 'idle'; folder: string; lastWrite: number | null }
  | { kind: 'saving'; folder: string; lastWrite: number | null }
  /** The last attempt threw. The folder is kept: a full disk is not a reason to forget it. */
  | { kind: 'failed'; folder: string; lastWrite: number | null; reason: string }
  /**
   * The export came back empty and the copy on disk is not, so nothing was
   * overwritten and the person has to say which of the two is right.
   *
   * This is the one status that is not about the folder. Everything else here
   * describes a place we cannot write to; this describes a write we chose not
   * to make. It exists because a backup cannot tell *"they deleted it"* from
   * *"this is not their data"* — both arrive as an empty export — and the two
   * want opposite answers. Seen in the wild on 2026-08-28: four sites moved to
   * new domains, browser storage is per origin, and every product opened on its
   * new address saw empty storage and faithfully saved that over the copy that
   * had the real thing in it. Nothing malfunctioned. The input was wrong.
   *
   * Held rather than failed, and it carries `lastWrite` like the rest, because
   * the sentence a person needs is "your last copy is from Tuesday and it is
   * still there" rather than "something went wrong".
   */
  | { kind: 'held'; folder: string; lastWrite: number | null };

export interface Options {
  /**
   * Which product this is — `bildhaft`, `mitreden`, `vorlaut`. Namespaces the
   * stored folder so two of them open in one browser cannot overwrite each
   * other's choice.
   */
  app: string;

  /**
   * Filename stem inside the chosen folder. Defaults to `app`.
   */
  stem?: string;

  /**
   * Produces the bytes to write, and is the **only** way data enters this
   * module — see the note at the top of index.ts. Whatever this returns is
   * JSON-stringified verbatim.
   */
  produce: () => Promise<unknown>;

  /**
   * Whether what `produce` just returned means *this product holds nothing*.
   *
   * Supplied by the product because only the product knows its own shape —
   * `collections` and `sentences` for bildhaft, `boards` for vorlaut. This
   * module deliberately holds no reference to anything a product keeps, and
   * naming those fields here would be the coupling it exists without.
   *
   * When this says yes and the copy on disk was written from something that
   * said no, the write is **held** rather than made: see `Status`'s `held`.
   * Leave it out and there is no guard, which is the honest default — a module
   * that guessed at emptiness would fail silently the day a product changed
   * shape, and an absent guard is at least visible in the call.
   *
   * It is called with the produced value, before serialising, so it sees the
   * object rather than a string.
   */
  looksEmpty?: (produced: unknown) => boolean;

  /** How many dated copies to keep beside the current one. Default 14. */
  keep?: number;

  /** How long to wait for edits to stop before writing, in ms. Default 4000. */
  settle?: number;

  /** Injectable clock, for tests. */
  now?: () => number;
}

/** What the store remembers per app, beside the folder handle itself. */
export interface Mark {
  lastWrite: number | null;
  /** The day-stamp of the newest dated copy, so one is cut per day and no more. */
  lastDated: string | null;
  /**
   * Whether what is on disk was written from an export the product called
   * empty. Remembered rather than re-derived, because the guard's question is
   * "is this a loss?" — and going from empty to empty is not one. Without it,
   * somebody who really has deleted everything would be asked again on every
   * save for the rest of the folder's life.
   *
   * Absent on marks written before this existed, which reads as `false`: the
   * copy on disk is treated as worth protecting, which is the safe way to be
   * wrong about it.
   */
  lastEmpty?: boolean;
}

/* --------------------------------------------------------------- Ablage --- */

/* A folder that is the store rather than a copy of one. The vocabulary is
   `Sicherung`'s wherever the word means the same thing, because @lautstark/design
   styles the state dot by name and a shared word is a shared dot for free. Two
   kinds are new, and they describe states a backup genuinely cannot be in.

   Not every kind is announced by `Ablage` today: it says `unsupported`, `off`,
   `needs-permission`, `idle` and `stale`, and never `saving`, `failed` or
   `conflicted`. A write that fails is `stale`, because the product's answer is
   the same — serve the mirror, take no writes. `conflicted` is found by asking
   `conflicts()` and is not yet a status: announcing it from a read would have
   any later write's `idle` paint over it, and that needs a design rather than a
   line. The three stay in the union because consumers switch over it, and
   panels already draw them. */
export type AblageStatus =
  | { kind: 'unsupported' }
  | { kind: 'off' }
  | { kind: 'needs-permission'; folder: string }
  | { kind: 'idle'; folder: string }
  | { kind: 'saving'; folder: string }
  | { kind: 'failed'; folder: string; reason: string }
  /** The folder is unreachable and the product is serving its mirror read-only. */
  | { kind: 'stale'; folder: string; reason: string }
  /** A sync client left two of something and a person has to say which. */
  | { kind: 'conflicted'; folder: string; ids: string[] };

export interface AblageOptions {
  /** Namespaces the subtree in the chosen folder, and the remembered handle. */
  app: string;
  /**
   * Use the folder another Ablage on this origin remembered, instead of one of
   * this one's own.
   *
   * What it is for: a compartment several products share. Four products keep
   * their own records under their own names — `bildhaft/`, `wochenwerk/` — and
   * a vocabulary belongs to the household rather than to any of them, so it
   * wants a subtree of its own beside them and *the same folder underneath*.
   * Without this, asking for that second subtree means asking the household to
   * pick the same folder a second time, under a name that looks like the first
   * — which is exactly what `handle()`'s note says this package exists to spare
   * people.
   *
   * So a follower borrows the leader's remembered handle and keeps its own
   * `app` for the subtree: `{ app: 'wortschatz', follows: 'bildhaft' }` writes
   * to `<folder>/wortschatz/` and prompts for nothing, because `bildhaft`
   * already asked.
   *
   * A follower cannot `choose()`, `forget()` or `nest()`. All three are answers
   * about *which folder*, and that question belongs to whoever asked it; a
   * follower doing any of them would move or drop the leader's store as a side
   * effect of tidying a compartment. It restores, reads, writes and watches
   * like any other.
   */
  follows?: string;
  /** One folder per kind of record. A product declares what it keeps. */
  kinds: readonly string[];
  /**
   * The kinds that can hold a file beside a record — a card's picture, a
   * button's recording. Absent means every kind can, which is how this behaved
   * before it could be said.
   *
   * What it buys is the delete. A file is found by listing its kind's folder,
   * because nothing writes its name down, and `remove` looked for one on every
   * record of every kind. A calendar has no files at all and paid for the
   * listing anyway, once per appointment: on a share across the house that was
   * seconds per press, and a series with its edited days was that many times
   * over. A kind left out of this is one `remove` does not list, and one
   * `writeFile` refuses, so a product that forgets to declare a kind finds out
   * on its first picture rather than by a folder filling up with orphans.
   */
  files?: readonly string[];
  /**
   * The shape this build writes, stamped on every record as `v`.
   *
   * The Ablage is the one interface in this family that crosses a machine
   * boundary: a calendar on a laptop writes, a board on a wall reads, and the
   * two are separate deployments that can be weeks apart. Every other interface
   * here carries a version — a Sicherung has one in its envelope, an .obz is a
   * documented format — and this one did not, because it reads as "our database,
   * only on disk" rather than as a wire format. It is a wire format.
   *
   * Absent means 1, and a record written before this existed has no `v` and is
   * read as 1. Raise it when the shape of a record changes in a way an older
   * build would misread — not when a field is added that an older build can
   * ignore, which is most of them.
   */
  version?: number;
  /**
   * Keep a journal of what this browser writes, so that `look()` can tell
   * another browser what changed without it reading every record. See
   * adr/0002. Absent means no journal and `look()` is not available; `poll()`
   * works either way.
   */
  journal?: boolean;
  now?: () => number;
}

/** What `adopt` did, and where it stopped if it stopped. */
export interface Adoption {
  adopted: boolean;
  /** `already`: the folder is a store — read it rather than pushing over it.
      `incomplete`: not everything landed, so the folder was left unmarked.
      `unreachable`: everything landed but the mark could not be written - or
      the folder could not be read to see whether it is a store, so nothing
      was written at all (`written: 0`, status `stale`). */
  reason?: 'already' | 'incomplete' | 'unreachable';
  written: number;
}

/** What a batch of writes achieved, and what it did not. */
export interface Written {
  written: number;
  /** The records from the first failure onward, none of which were written. */
  missed: Stored[];
  /** Records refused because their file no longer held the stamp `over` named;
   *  none of them were written. Always empty without `over`. */
  moved: Stored[];
}

/* The two fields this package learns. `Sicherung` knows nothing at all about what
   it writes; a filename has to come from somewhere, and a conflict cannot be
   reported without something to report about the two sides. conventions.md §1.1
   already makes identity a UUID and §1.4 already gives `updatedAt` a reader, so
   this is a filename convention rather than a new obligation. */
export interface Stored {
  id: string;
  updatedAt: number;
  /** Stamped by `write`. Absent on anything written before versions existed. */
  v?: number;
  [field: string]: unknown;
}
export interface Listed {
  id: string;
  updatedAt: number;
}
export interface Change {
  kind: string;
  id: string;
  what: 'appeared' | 'changed' | 'went';
}
/** How far a product has read each writer's journal: the last `seq` seen, by writer. */
export type Cursor = Record<string, number>;
/**
 * What `look()` found. `full` means the journals cannot say what changed —
 * there was no cursor, or a writer's journal no longer reaches back to it —
 * and the product should read every record once, as it did before adr/0002.
 */
export interface Looked {
  changes: Change[];
  cursor: Cursor;
  full: boolean;
}
export interface Conflict {
  kind: string;
  id: string;
  candidates: { filename: string; updatedAt: number }[];
}
