/**
 * An in-memory stand-in for a chosen folder.
 *
 * It implements the parts of `FileSystemDirectoryHandle` this package touches
 * and nothing else, and it records how the writes were made — `committed` only
 * gains a file at `close()`, so a test can tell a truncating write from an
 * atomic one, which is the property `#put` exists to preserve.
 */

export class FakeWritable {
  #buffer = '';
  /** Bytes arrive whole, where a record arrives as text to be appended. */
  #blob: unknown = null;
  #closed = false;
  constructor(private readonly commit: (written: unknown) => void | Promise<void>, private readonly fail?: string) {}

  async write(data: unknown): Promise<void> {
    if (this.fail) throw new Error(this.fail);
    if (typeof data === 'string') this.#buffer += data;
    else this.#blob = data;
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.commit(this.#blob ?? this.#buffer);
  }

  async abort(): Promise<void> {
    // Deliberately does not commit: that is the behaviour under test.
    this.#closed = true;
  }

  get closed(): boolean {
    return this.#closed;
  }
}

export class FakeFolder {
  readonly files = new Map<string, string>();
  /** Set to a message to make every write throw. */
  failWrites: string | null = null;
  /** Counts calls, so a test can prove a debounce coalesced. */
  writes = 0;
  #permission: PermissionState = 'granted';
  #granting: PermissionState = 'granted';

  /* Which folder on disk this handle is a handle to. A browser hands back a new
     handle object for the same folder — every restore, every pick — so object
     identity is not folder identity, and `isSameEntry` is how one is asked. */
  #entry: object = {};

  constructor(readonly name = 'Sicherungen') {}

  /** Another handle to this same folder, as a second pick of it hands back. */
  again(): FakeFolder {
    const twin = new FakeFolder(this.name);
    twin.#entry = this.#entry;
    for (const [name, text] of this.files) twin.files.set(name, text);
    return twin;
  }

  async isSameEntry(other: unknown): Promise<boolean> {
    return other instanceof FakeFolder && other.#entry === this.#entry;
  }

  /** Simulates the browser wanting the folder re-confirmed after a restart. */
  decay(onRequest: PermissionState = 'granted'): void {
    this.#permission = 'prompt';
    this.#granting = onRequest;
  }

  async queryPermission(): Promise<PermissionState> {
    return this.#permission;
  }

  async requestPermission(): Promise<PermissionState> {
    this.#permission = this.#granting;
    return this.#granting;
  }

  async getFileHandle(name: string, options?: { create?: boolean }): Promise<{
    createWritable(): Promise<FakeWritable>;
  }> {
    if (!this.files.has(name) && !options?.create) throw new Error(`no such file: ${name}`);
    return {
      createWritable: async () => {
        this.writes++;
        return new FakeWritable((written) => { this.files.set(name, String(written)); },
          this.failWrites ?? undefined);
      },
    };
  }

  async *keys(): AsyncGenerator<string> {
    for (const name of [...this.files.keys()]) yield name;
  }
  async removeEntry(name: string): Promise<void> {
    this.files.delete(name);
  }
}

/** The picker, answering with this folder. */
export function pickerFor(folder: FakeFolder | null): () => Promise<unknown> {
  return async () => {
    if (!folder) throw new Error('AbortError');
    return folder;
  };
}

/* What a browser throws for a name that is not there. The name is what the
   package goes by — `NotFoundError` is "not there", anything else is "cannot
   get there" — so a fake that threw a plain Error would be testing a browser
   nobody has. */
const notFound = (what: string): Error =>
  Object.assign(new Error(`A requested file or directory could not be found: ${what}`), { name: 'NotFoundError' });

/* A folder with folders in it, and files you can read back.
 *
 * `FakeFolder` above is flat and write-only, which is exactly what `Sicherung`
 * needs and exactly what `Ablage` cannot be tested against. Kept separate rather
 * than grown, so the tests that pin the backup's behaviour keep the fake they
 * were written for. */
export class FakeTree {
  readonly files = new Map<string, string>();
  readonly dirs = new Map<string, FakeTree>();
  /** The type a file was written with, which is what its ending came from. */
  readonly types = new Map<string, string>();
  failWrites: string | null = null;
  /** Run while a write's swap file is open - after its bytes, before its close -
   *  which is where another programme's write lands when a tab stops running
   *  between the two. Handed the file's name. */
  meanwhile: ((name: string) => void) | null = null;
  /** Counts attempts, so a test can prove a batch stopped rather than ran on. */
  writes = 0;
  /** Counts listings, which on a share are the expensive thing. */
  lists = 0;
  /** Counts directory openings, which on a share are the other one. */
  opens = 0;
  /** Counts file contents read, which a journal exists to spare. */
  reads = 0;
  /** When each file last changed, as a browser's `File.lastModified` says. */
  readonly modified = new Map<string, number>();
  static #clock = 0;
  #permission: PermissionState = 'granted';
  #granting: PermissionState = 'granted';

  constructor(readonly name = 'Haushalt') {}

  decay(onRequest: PermissionState = 'granted'): void {
    this.#permission = 'prompt';
    this.#granting = onRequest;
  }
  async queryPermission(): Promise<PermissionState> { return this.#permission; }
  async requestPermission(): Promise<PermissionState> {
    this.#permission = this.#granting;
    return this.#granting;
  }

  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FakeTree> {
    this.opens++;
    const there = this.dirs.get(name);
    if (there) return there;
    if (!options?.create) throw notFound(name);
    const made = new FakeTree(name);
    this.dirs.set(name, made);
    return made;
  }

  async getFileHandle(name: string, options?: { create?: boolean }) {
    if (!this.files.has(name) && !options?.create) throw notFound(name);
    return {
      getFile: async () => ({
        text: async () => { this.reads++; return this.files.get(name) ?? ''; },
        lastModified: this.modified.get(name) ?? 0,
        type: this.types.get(name) ?? '',
        size: (this.files.get(name) ?? '').length,
      }),
      createWritable: async () => {
        this.writes++;
        const writable = new FakeWritable(async (written: unknown) => {
          /* A Blob arrives here where a record would arrive as a string. */
          this.modified.set(name, ++FakeTree.#clock);
          if (typeof written === 'string') { this.files.set(name, written); return; }
          const blob = written as Blob;
          this.types.set(name, blob.type);
          this.files.set(name, await blob.text());
        }, this.failWrites ?? undefined);
        const write = writable.write.bind(writable);
        writable.write = async (data: unknown) => { await write(data); this.meanwhile?.(name); };
        return writable;
      },
    };
  }

  async *keys(): AsyncGenerator<string> {
    this.lists++;
    for (const name of [...this.files.keys()]) yield name;
  }
  /** What a file manager shows: the directories as well as the files. */
  async *values(): AsyncGenerator<{ kind: string; name: string }> {
    for (const name of [...this.dirs.keys()]) yield { kind: 'directory', name };
    for (const name of [...this.files.keys()]) yield { kind: 'file', name };
  }
  async removeEntry(name: string): Promise<void> {
    if (!this.files.delete(name)) throw notFound(name);
  }

  /** What a sync client does when it cannot merge: a second file beside the first. */
  conflictOn(path: string, name: string, text: string): void {
    const [app, kind] = path.split('/');
    this.dirs.get(app)?.dirs.get(kind)?.files.set(name, text);
  }
  at(path: string): FakeTree | undefined {
    return path.split('/').reduce<FakeTree | undefined>((dir, part) => dir?.dirs.get(part), this);
  }
}
