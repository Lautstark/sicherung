import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeTree } from './folder.js';

/* The store is mocked for the same reason `sicherung.test.ts` mocks it: a handle
   loses its prototype through `structuredClone`, so a fake that went through
   IndexedDB would come back without the methods under test. */
const folders = new Map<string, unknown>();
vi.mock('../src/store.js', () => ({
  readFolder: async (key: string) => folders.get(key) ?? null,
  writeFolder: async (key: string, folder: unknown) => { folders.set(key, folder); },
  forgetFolder: async (key: string) => { folders.delete(key); },
}));

const { Ablage, announceFolder, announcedFolder, stopAnnouncing } = await import('../src/ablage.js');

const KINDS = ['termine', 'karten'] as const;
const make = (tree: FakeTree | null) => {
  (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker =
    async () => { if (!tree) throw new Error('AbortError'); return tree; };
  return new Ablage({ app: 'wochenwerk', kinds: KINDS });
};
const record = (id: string, updatedAt = 1, extra: Record<string, unknown> = {}) =>
  ({ id, updatedAt, ...extra });

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

beforeEach(() => { folders.clear(); });

/* What Chrome does to a folder whose permission it withdrew: every read is
   refused with `NotAllowedError` until somebody presses. */
function refusing(tree: FakeTree): FakeTree {
  const open = tree.getDirectoryHandle.bind(tree);
  tree.getDirectoryHandle = async (name: string, options?: { create?: boolean }) => {
    if ((await tree.queryPermission()) !== 'granted') {
      throw new DOMException('The request is not allowed', 'NotAllowedError');
    }
    return open(name, options);
  };
  return tree;
}

describe('a folder waiting for permission', () => {
  it('stays needs-permission when a product reads it before the press', async () => {
    const tree = refusing(new FakeTree());
    await make(tree).choose();
    tree.decay();
    const store = make(tree);
    expect(await store.restore()).toEqual({ kind: 'needs-permission', folder: 'Haushalt' });
    expect(await store.adopted()).toBe(false);
    expect(await store.list('termine')).toEqual([]);
    expect(store.status).toEqual({ kind: 'needs-permission', folder: 'Haushalt' });
  });

  it('takes no write before the press, and the press puts it back', async () => {
    const tree = refusing(new FakeTree());
    await make(tree).choose();
    tree.decay();
    const store = make(tree);
    await store.restore();
    const writes = tree.writes;
    expect((await store.write('termine', record(A))).kind).toBe('needs-permission');
    expect(tree.writes).toBe(writes);
    expect(await store.confirm()).toEqual({ kind: 'idle', folder: 'Haushalt' });
    expect((await store.write('termine', record(A))).kind).toBe('idle');
  });

  it('is said as needs-permission when the permission goes during a visit', async () => {
    const tree = refusing(new FakeTree());
    const store = make(tree);
    await store.choose();
    tree.decay();
    await store.list('termine');
    await vi.waitFor(() => expect(store.status).toEqual({ kind: 'needs-permission', folder: 'Haushalt' }));
  });
});

describe('opening', () => {
  it('is off before a folder is chosen, and idle after', async () => {
    const store = make(new FakeTree());
    expect(store.status).toEqual({ kind: 'off' });
    expect(await store.choose()).toEqual({ kind: 'idle', folder: 'Haushalt' });
  });

  it('costs nothing when the picker is dismissed', async () => {
    const store = make(null);
    expect(await store.choose()).toEqual({ kind: 'off' });
  });

  it('re-attaches on a later visit without prompting', async () => {
    const tree = new FakeTree();
    await make(tree).choose();
    expect(await make(tree).restore()).toEqual({ kind: 'idle', folder: 'Haushalt' });
  });

  it('asks again when the browser has withdrawn permission', async () => {
    const tree = new FakeTree();
    await make(tree).choose();
    tree.decay();
    const next = make(tree);
    expect(await next.restore()).toEqual({ kind: 'needs-permission', folder: 'Haushalt' });
    expect(await next.confirm()).toEqual({ kind: 'idle', folder: 'Haushalt' });
  });

  it('keeps its folder apart from the backup"s', async () => {
    const tree = new FakeTree();
    await make(tree).choose();
    expect([...folders.keys()]).toEqual(['ablage:wochenwerk']);
  });
});

describe('records', () => {
  it('writes one file per record, under the app and the kind', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A));
    expect([...tree.at('wochenwerk/termine')!.files.keys()]).toEqual([`${A}.json`]);
  });

  it('reads back what it wrote, and nothing it did not', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A, 7, { title: 'Kita' }));
    expect(await store.read('termine', A)).toMatchObject({ id: A, updatedAt: 7, title: 'Kita' });
    expect(await store.read('termine', B)).toBeNull();
  });

  it('lists ids and stamps only', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A, 3, { secret: 'x' }));
    expect(await store.list('termine')).toEqual([{ id: A, updatedAt: 3 }]);
  });

  it('keeps the kinds apart', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A));
    await store.write('karten', record(B));
    expect((await store.all('termine')).map((r) => r.id)).toEqual([A]);
    expect((await store.all('karten')).map((r) => r.id)).toEqual([B]);
  });

  it('refuses a kind the product did not declare', async () => {
    const store = make(new FakeTree());
    await store.choose();
    await expect(store.write('unbekannt', record(A))).rejects.toThrow(/unknown kind/);
  });

  /* Every reader goes by the UUID filename, so `termin-42.json` was written,
     answered idle, and never read back — and `adopt` stayed `incomplete` for
     a reason nobody could see. */
  it('refuses an id it could never find again', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await expect(store.write('termine', record('termin-42'))).rejects.toThrow(/UUID/);
    await expect(store.writeFile('termine', 'termin-42', new Blob(['x']))).rejects.toThrow(/UUID/);
    await expect(store.write('termine', record(`${A}/../x`))).rejects.toThrow(/UUID/);
    expect(tree.at('wochenwerk/termine')?.files.size ?? 0).toBe(0);
    expect(store.status.kind).toBe('idle');
  });

  it('removes one file and leaves its neighbours', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A));
    await store.write('termine', record(B));
    await store.remove('termine', A);
    expect((await store.list('termine')).map((r) => r.id)).toEqual([B]);
  });

  /* Another device deleted it first. Removing what is already gone used to turn
     the browser's NotFoundError into `stale`, and stale refuses every write
     after it — over a record that was exactly where the product wanted it. */
  it('counts removing a record that is already gone as done', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A));
    tree.at('wochenwerk/termine')!.files.delete(`${A}.json`);

    expect((await store.remove('termine', A)).kind).toBe('idle');
    expect((await store.remove('karten', B)).kind).toBe('idle');
    expect((await store.write('termine', record(B))).kind).toBe('idle');
    expect(tree.at('wochenwerk/termine')!.files.has(`${B}.json`)).toBe(true);
  });

  it('still goes stale when a remove fails for any other reason', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A));
    tree.at('wochenwerk/termine')!.removeEntry = async () => { throw new Error('locked'); };
    expect(await store.remove('termine', A)).toMatchObject({ kind: 'stale', reason: 'locked' });
  });

  it('reads the files beside one that cannot be parsed', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A));
    tree.at('wochenwerk/termine')!.files.set(`${B}.json`, '{ half written');
    expect((await store.all('termine')).map((r) => r.id)).toEqual([A]);
  });

  it('goes stale when the folder will not take a write, and stops writing', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    // The first write makes the subtree; the disk goes away after that.
    await store.write('termine', record(A));
    tree.at('wochenwerk/termine')!.failWrites = 'disk gone';

    const after = await store.write('termine', record(B));
    expect(after.kind).toBe('stale');
    // Stale means the mirror is being served read-only: nothing else goes out.
    expect((await store.write('termine', record(A, 2))).kind).toBe('stale');
    expect((await store.remove('termine', A)).kind).toBe('stale');
  });
});

describe('what a read already knows', () => {
  /* The start of a product reads the whole folder and then arms the watch, and
     the watch's first poll used to have to read it all over again — otherwise
     it called every file in the folder newly appeared and the product pulled
     its own library back over itself (ADR 0001, wochenwerk). A read is a
     memory of what is there, so it says so. */
  it('leaves a poll after it with nothing to report', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    const here = tree.at('wochenwerk')
      ?? (await tree.getDirectoryHandle('wochenwerk', { create: true }));
    const records = await here.getDirectoryHandle('termine', { create: true });
    records.files.set(`${A}.json`, JSON.stringify(record(A, 1)));
    records.files.set(`${B}.json`, JSON.stringify(record(B, 1)));

    expect((await store.all('termine')).map((one) => one.id).sort()).toEqual([A, B].sort());
    expect(await store.poll()).toEqual([]);

    /* And it is a memory of the stamps, not just of the names: what changed
       after the read is still news. */
    records.files.set(`${A}.json`, JSON.stringify(record(A, 2)));
    expect(await store.poll()).toEqual([{ kind: 'termine', id: A, what: 'changed' }]);
  });

  it('keeps what it knew when the read could not reach the folder', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A, 1));
    await store.poll();

    const records = tree.at('wochenwerk/termine')!;
    const listing = records.keys.bind(records);
    records.keys = async function* () { throw new Error('NotReadableError'); };
    expect(await store.all('termine')).toEqual([]);
    expect(store.status.kind).toBe('stale');

    /* And what it knew before is still there. An empty memory would be
       "everything appeared" on the next look, and a product following
       ADR 0001 would pull its own library back over itself. */
    records.keys = listing;
    await store.confirm();
    expect(await store.poll()).toEqual([]);
  });
});

describe('the folders it opens', () => {
  /* Opening one is a question put to the browser process, and every read,
     write and listing used to ask it twice over — the app's folder, then the
     kind's. On a product's start against thirty-one records that was 82 of its
     308 file-system calls. */
  it('opens a kind once, however often it is read and written', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A, 1));
    const app = tree.at('wochenwerk')!;
    const openedApp = tree.opens;
    const openedKind = app.opens;

    await store.write('termine', record(B, 1));
    await store.list('termine');
    await store.all('termine');
    await store.read('termine', A);

    /* Nothing new was opened: four more passes over the same kind, through the
       two handles the first write left behind — the app's folder and the
       kind's. */
    expect(tree.opens).toBe(openedApp);
    expect(app.opens).toBe(openedKind);
  });

  it('opens it again after the folder has gone out of reach', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A, 1));

    const reach = tree.getDirectoryHandle.bind(tree);
    tree.getDirectoryHandle = async () => { throw new Error('The request is not allowed'); };
    /* Through the kept handle, which is the one that fails now. */
    tree.at('wochenwerk/termine')!.keys = async function* () { throw new Error('NotReadableError'); };
    expect(await store.all('termine')).toEqual([]);
    expect(store.status.kind).toBe('stale');

    tree.getDirectoryHandle = reach;
    const back = new FakeTree('termine');
    back.files.set(`${A}.json`, JSON.stringify(record(A, 1)));
    tree.at('wochenwerk')!.dirs.set('termine', back);
    await store.confirm();
    /* A handle that could not answer is not kept: the folder coming back is
       read through a fresh one. */
    expect((await store.all('termine')).map((one) => one.id)).toEqual([A]);
  });

  it('finds a kind that nothing had been written to yet', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    /* Asked before it exists — a `null` that must not be remembered, or the
       first record ever written to that kind would be unreadable. */
    expect(await store.all('karten')).toEqual([]);
    await store.write('karten', record(A, 1));
    expect((await store.all('karten')).map((one) => one.id)).toEqual([A]);
  });
});

describe('noticing a change', () => {
  it('reports what appeared, changed and went', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A, 1));
    await store.poll();

    tree.at('wochenwerk/termine')!.files.set(`${A}.json`, JSON.stringify(record(A, 2)));
    tree.at('wochenwerk/termine')!.files.set(`${B}.json`, JSON.stringify(record(B, 1)));
    expect(await store.poll()).toEqual(
      expect.arrayContaining([
        { kind: 'termine', id: A, what: 'changed' },
        { kind: 'termine', id: B, what: 'appeared' },
      ]),
    );

    tree.at('wochenwerk/termine')!.files.delete(`${A}.json`);
    expect(await store.poll()).toEqual([{ kind: 'termine', id: A, what: 'went' }]);
  });

  /* The listing used to answer an unreachable folder with no records, and poll
     turned no records into every record having gone — with the status still
     idle. A product following adr/0001 then empties its mirror to match a
     folder that is whole. */
  it('reports nothing, and says stale, when the folder cannot be reached', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A));
    await store.write('termine', record(B));
    await store.poll();

    const reach = tree.getDirectoryHandle.bind(tree);
    tree.getDirectoryHandle = async () => { throw new Error('The request is not allowed'); };
    expect(await store.poll()).toEqual([]);
    expect(store.status).toMatchObject({ kind: 'stale', reason: 'The request is not allowed' });
    expect(await store.list('termine')).toEqual([]);
    expect(await store.all('termine')).toEqual([]);
    expect(store.status.kind).toBe('stale');

    /* What was seen is kept, so the folder coming back is not news either. */
    tree.getDirectoryHandle = reach;
    expect(await store.poll()).toEqual([]);
  });

  it('says stale rather than throwing when a listing breaks off', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A));
    await store.poll();
    tree.at('wochenwerk/termine')!.keys = async function* () { throw new Error('NotReadableError'); };
    expect(await store.poll()).toEqual([]);
    expect(store.status).toMatchObject({ kind: 'stale', reason: 'NotReadableError' });
  });

  /* "Not there" is still told apart from "cannot get there": a kind nobody has
     written to is empty, honestly, and the chosen folder having gone is not. */
  it('reads a kind never written to as empty, and a vanished folder as stale', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    expect(await store.list('karten')).toEqual([]);
    expect(store.status.kind).toBe('idle');

    tree.keys = async function* () { throw Object.assign(new Error('gone'), { name: 'NotFoundError' }); };
    expect(await store.list('karten')).toEqual([]);
    expect(store.status.kind).toBe('stale');
  });

  it('keeps a watch from rejecting into nowhere', async () => {
    vi.useFakeTimers();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const tree = new FakeTree();
      const store = make(tree);
      await store.choose();
      await store.write('termine', record(A));
      const spy = vi.spyOn(store, 'poll').mockRejectedValue(new Error('broke'));
      const onChange = vi.fn();
      store.watch(10, onChange);
      await vi.advanceTimersByTimeAsync(25);
      store.unwatch();
      spy.mockRestore();
      vi.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).not.toHaveBeenCalled();
      expect(onChange).not.toHaveBeenCalled();
      expect(store.status).toMatchObject({ kind: 'stale', reason: 'broke' });
    } finally {
      vi.useRealTimers();
      process.off('unhandledRejection', unhandled);
    }
  });

  it('says nothing when nothing moved', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A));
    await store.poll();
    expect(await store.poll()).toEqual([]);
  });
});

describe('conflicts', () => {
  const decorated = `${A} (in Konflikt stehende Kopie 2026-09-01).json`;

  it('finds the second file a sync client left, with both stamps', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A, 1, { title: 'hier' }));
    tree.conflictOn('wochenwerk/termine', decorated, JSON.stringify(record(A, 9, { title: 'dort' })));

    const [conflict] = await store.conflicts();
    expect(conflict.id).toBe(A);
    expect(conflict.candidates.map((c) => c.updatedAt).sort()).toEqual([1, 9]);
  });

  it('never picks: the stamps are reported, not compared', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A, 1, { title: 'hier' }));
    tree.conflictOn('wochenwerk/termine', decorated, JSON.stringify(record(A, 9, { title: 'dort' })));
    // The older one wins if that is what the person chose.
    await store.resolve('termine', A, `${A}.json`);
    expect(await store.read('termine', A)).toMatchObject({ title: 'hier' });
    expect(await store.conflicts()).toEqual([]);
  });

  it('keeps the one that was chosen and drops the rest', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A, 1, { title: 'hier' }));
    tree.conflictOn('wochenwerk/termine', decorated, JSON.stringify(record(A, 9, { title: 'dort' })));
    await store.resolve('termine', A, decorated);
    expect(await store.read('termine', A)).toMatchObject({ title: 'dort' });
    expect([...tree.at('wochenwerk/termine')!.files.keys()]).toEqual([`${A}.json`]);
  });

  /* `resolve` used to ignore what its own write answered. A store already
     stale wrote nothing, a write the sync client refused landed nothing, and
     both went on to delete every other candidate — the chosen one included —
     and announce `idle`. The person picked a side and lost both. */
  it('keeps every candidate when the chosen side could not be written', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A, 1, { title: 'hier' }));
    tree.conflictOn('wochenwerk/termine', decorated, JSON.stringify(record(A, 9, { title: 'dort' })));
    tree.at('wochenwerk/termine')!.failWrites = 'locked by the sync client';

    const after = await store.resolve('termine', A, decorated);
    expect(after.kind).toBe('stale');
    const files = tree.at('wochenwerk/termine')!.files;
    expect([...files.keys()].sort()).toEqual([decorated, `${A}.json`].sort());
    expect(files.get(decorated)).toContain('dort');
    expect(files.get(`${A}.json`)).toContain('hier');
  });

  it('keeps every candidate when the store was already stale', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A, 1, { title: 'hier' }));
    tree.conflictOn('wochenwerk/termine', decorated, JSON.stringify(record(A, 9, { title: 'dort' })));
    tree.at('wochenwerk/termine')!.failWrites = 'disk full';
    await store.write('termine', record(B));
    expect(store.status.kind).toBe('stale');
    tree.at('wochenwerk/termine')!.failWrites = null;

    expect((await store.resolve('termine', A, decorated)).kind).toBe('stale');
    const files = tree.at('wochenwerk/termine')!.files;
    expect(files.get(decorated)).toContain('dort');
    expect(files.get(`${A}.json`)).toContain('hier');
  });

  it('leaves an ordinary folder alone', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A));
    await store.write('termine', record(B));
    expect(await store.conflicts()).toEqual([]);
  });
});

describe('forgetting', () => {
  it('puts the folder down and leaves the files', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A));
    expect(await store.forget()).toEqual({ kind: 'off' });
    expect(tree.at('wochenwerk/termine')!.files.size).toBe(1);
    expect(folders.size).toBe(0);
  });
});

/* The two lessons of the first real migration, both written down as the day they
   were learned: a folder that is halfway through becoming a store must never be
   read back, and a batch of writes must say when it stopped. */
describe('becoming the store', () => {
  it('is not a store until it is marked, however much is in it', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A));
    expect(await store.adopted()).toBe(false);
    expect(await store.adopt({ termine: [record(A)], karten: [] })).toEqual({ adopted: true, written: 1 });
    expect(await store.adopted()).toBe(true);
  });

  it('leaves the folder unmarked where not everything landed', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    /* The write of the second record is where the folder goes out of reach. */
    await store.write('termine', record(A));
    (tree.dirs.get('wochenwerk')!.dirs.get('termine') as FakeTree).failWrites = 'the disk went away';
    const went = await store.adopt({ termine: [record(A), record(B)] });
    expect(went.adopted).toBe(false);
    expect(went.reason).toBe('incomplete');
    expect(await store.adopted()).toBe(false);
  });

  it('refuses a folder that is already a store, rather than pushing over it', async () => {
    const tree = new FakeTree();
    const first = make(tree);
    await first.choose();
    await first.adopt({ termine: [record(A)] });
    /* A second machine connecting the same shared folder. */
    const second = make(tree);
    await second.choose();
    expect(await second.adopt({ termine: [record(B)] })).toEqual({ adopted: false, reason: 'already', written: 0 });
    expect((await second.list('termine')).map(item => item.id)).toEqual([A]);
  });

  /* The mark is how a second machine knows not to push. A mark it cannot read
     - a sync client's lock, a permission gone - used to read as no mark, and
     the second machine pushed its copy over the household's. */
  it('pushes nothing over a folder whose mark it cannot read', async () => {
    const tree = new FakeTree();
    const first = make(tree);
    await first.choose();
    await first.adopt({ termine: [record(A)] });

    const second = make(tree);
    await second.choose();
    const app = tree.at('wochenwerk')!;
    const read = app.getFileHandle.bind(app);
    app.getFileHandle = async (name: string, options?: { create?: boolean }) => {
      if (name === 'adopted.json') throw new Error('locked');
      return read(name, options);
    };

    expect(await second.adopted()).toBe(false);
    expect(second.status).toMatchObject({ kind: 'stale', reason: 'locked' });
    expect(await second.adopt({ termine: [record(B)] })).toEqual({ adopted: false, reason: 'unreachable', written: 0 });
    expect([...tree.at('wochenwerk/termine')!.files.keys()]).toEqual([`${A}.json`]);
  });

  it('still reads a folder with no mark as not a store, and stays idle', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    expect(await store.adopted()).toBe(false);
    expect(store.status.kind).toBe('idle');
  });
});

describe('a batch of writes', () => {
  it('says how many landed and hands back what did not', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A));
    (tree.dirs.get('wochenwerk')!.dirs.get('termine') as FakeTree).failWrites = 'gone';
    const done = await store.writeAll('termine', [record(A), record(B), record('33333333-3333-4333-8333-333333333333')]);
    expect(done.written).toBe(0);
    expect(done.missed).toHaveLength(3);
  });

  it('stops at the first failure rather than running silently to the end', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A));
    const dir = tree.dirs.get('wochenwerk')!.dirs.get('termine') as FakeTree;
    const before = dir.writes;
    dir.failWrites = 'gone';
    await store.writeAll('termine', Array.from({ length: 50 }, (_, index) =>
      record(`${index}`.padStart(8, '0') + '-0000-4000-8000-000000000000')));
    expect(dir.writes - before).toBe(1);
  });
});

/* What happened to a household on 2026-12-02: an editor's write opened its swap
   file at 23:47 and did not close it until the tab was reloaded minutes later.
   Another programme wrote the same record in between, and the close put the
   23:47 copy over it. `meanwhile` is that other programme. */
describe('a write the folder moved on from', () => {
  const C = '33333333-3333-4333-8333-333333333333';
  const kindOf = (tree: FakeTree) => tree.dirs.get('wochenwerk')!.dirs.get('termine') as FakeTree;
  const stampIn = (tree: FakeTree, id: string) =>
    JSON.parse(kindOf(tree).files.get(`${id}.json`)!).updatedAt as number;

  it('is aborted, handed back, and leaves the newer file whole', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A, 10));
    const over = new Map((await store.list('termine')).map(one => [one.id, one.updatedAt]));
    kindOf(tree).meanwhile = (name) => {
      kindOf(tree).meanwhile = null;
      kindOf(tree).files.set(name, JSON.stringify(record(A, 30, { from: 'elsewhere' })));
    };
    const done = await store.writeAll('termine', [record(A, 20)], { over });
    expect(done).toEqual({ written: 0, missed: [], moved: [record(A, 20)] });
    expect(stampIn(tree, A)).toBe(30);
    expect(store.status.kind).toBe('idle');
  });

  it('refuses a record that appeared since the listing, and writes the rest', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A, 10));
    const over = new Map((await store.list('termine')).map(one => [one.id, one.updatedAt]));
    kindOf(tree).meanwhile = (name) => {
      if (name === `${B}.json`) kindOf(tree).files.set(name, JSON.stringify(record(B, 5)));
    };
    const done = await store.writeAll('termine', [record(B, 20), record(C, 20)], { over });
    expect(done.written).toBe(1);
    expect(done.moved.map(one => one.id)).toEqual([B]);
    expect(stampIn(tree, B)).toBe(5);
    expect(stampIn(tree, C)).toBe(20);
  });

  it('writes where the file still holds what the caller saw', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A, 10));
    const over = new Map((await store.list('termine')).map(one => [one.id, one.updatedAt]));
    const done = await store.writeAll('termine', [record(A, 20), record(B, 20)], { over });
    expect(done).toEqual({ written: 2, missed: [], moved: [] });
    expect(stampIn(tree, A)).toBe(20);
  });

  it('still replaces whatever is there when no stamps are given', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A, 10));
    kindOf(tree).meanwhile = (name) => {
      kindOf(tree).meanwhile = null;
      kindOf(tree).files.set(name, JSON.stringify(record(A, 30)));
    };
    expect((await store.writeAll('termine', [record(A, 20)])).moved).toEqual([]);
    expect(stampIn(tree, A)).toBe(20);
  });
});

/* Somebody who has not made a folder yet cannot pick one, because a picker only
   offers what exists. They pick where it should live instead. */
describe('making the folder they did not make', () => {
  it('says what is in the chosen folder, so a product can tell a fresh one from a Lautstark one', async () => {
    const tree = new FakeTree('Dropbox');
    const store = make(tree);
    await store.choose();
    expect(await store.folders()).toEqual([]);
    await store.write('termine', record(A));
    expect(await store.folders()).toEqual(['wochenwerk']);
  });

  it('steps into a folder it makes, and keeps that one', async () => {
    const tree = new FakeTree('Dropbox');
    const store = make(tree);
    await store.choose();
    expect(await store.nest('Lautstark')).toEqual({ kind: 'idle', folder: 'Lautstark' });
    await store.write('termine', record(A));
    /* Under Lautstark, not scattered through the Dropbox root. */
    expect([...tree.dirs.keys()]).toEqual(['Lautstark']);
    expect([...(tree.dirs.get('Lautstark') as FakeTree).dirs.keys()]).toEqual(['wochenwerk']);
  });

  /* Seen in a household on 2026-09-14: the panel's button was pressed twice
     while the first press was still running, and the second nest made a
     `Lautstark` inside the `Lautstark` the first had just made. The panel is
     shut against that now, but the guard belongs here too — every other caller
     can make the same call twice, and none of them wants the second level. */
  it('is already there, and does not make a second level of the same name', async () => {
    const tree = new FakeTree('Dropbox');
    const store = make(tree);
    await store.choose();
    await store.nest('Lautstark');
    const home = tree.dirs.get('Lautstark') as FakeTree;
    expect(await store.nest('Lautstark')).toEqual({ kind: 'idle', folder: 'Lautstark' });
    expect([...home.dirs.keys()]).toEqual([]);
    expect(store.handle()).toBe(home);
    await store.write('termine', record(A));
    expect([...home.dirs.keys()]).toEqual(['wochenwerk']);
  });

  /* Generous about spelling for the same reason `folderHolding` is: macOS and
     Windows hand back a folder called `lautstark` for a `Lautstark` that was
     asked for, and a second level is the one answer nobody wants. */
  it('counts a folder of that name as that folder, however it is spelled', async () => {
    const tree = new FakeTree('lautstark');
    const store = make(tree);
    await store.choose();
    expect(await store.nest('Lautstark')).toEqual({ kind: 'idle', folder: 'lautstark' });
    expect([...tree.dirs.keys()]).toEqual([]);
  });

  it('comes back to the folder it made, not to the one above it', async () => {
    const tree = new FakeTree('Dropbox');
    const first = make(tree);
    await first.choose();
    await first.nest('Lautstark');
    await first.write('termine', record(A));
    const later = make(tree);
    expect(await later.restore()).toEqual({ kind: 'idle', folder: 'Lautstark' });
    expect((await later.list('termine')).map(item => item.id)).toEqual([A]);
  });
});

/* Finding a folder somebody dropped beside their work, so they do not have to
   pick it again on every device. Generosity is the point: strictness here would
   only be convenience for us. */
describe('finding a folder beside the work', () => {
  const withMetacom = (where: FakeTree) => {
    const set = where.dirs.get('METACOM_9_Desktop') ?? new FakeTree('METACOM_9_Desktop');
    where.dirs.set('METACOM_9_Desktop', set);
    set.dirs.set('METACOM_Symbole', new FakeTree('METACOM_Symbole'));
    return set;
  };

  it('finds the folder that holds it, which is the one a picture source wants', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    withMetacom(tree);
    const found = await store.folderHolding('METACOM_Symbole');
    expect(found?.name).toBe('METACOM_9_Desktop');
  });

  it('does not care what the folder above it is called', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    const odd = new FakeTree('symbole von der DVD');
    odd.dirs.set('METACOM_Symbole', new FakeTree('METACOM_Symbole'));
    tree.dirs.set('symbole von der DVD', odd);
    expect((await store.folderHolding('METACOM_Symbole'))?.name).toBe('symbole von der DVD');
  });

  it('reaches a level deeper, for somebody who dropped the whole download in', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    const outer = new FakeTree('Downloads');
    tree.dirs.set('Downloads', outer);
    withMetacom(outer);
    expect((await store.folderHolding('METACOM_Symbole'))?.name).toBe('METACOM_9_Desktop');
  });

  it('takes the chosen folder itself where the inner one was dropped in directly', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    tree.dirs.set('METACOM_Symbole', new FakeTree('METACOM_Symbole'));
    expect((await store.folderHolding('METACOM_Symbole'))?.name).toBe('Haushalt');
  });

  it('reads any spelling, because nobody types a folder name to match ours', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    const set = new FakeTree('metacom');
    set.dirs.set('metacom_symbole', new FakeTree('metacom_symbole'));
    tree.dirs.set('metacom', set);
    expect((await store.folderHolding('METACOM_Symbole'))?.name).toBe('metacom');
  });

  it('says nothing rather than guessing where there is nothing to find', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A));
    expect(await store.folderHolding('METACOM_Symbole')).toBeNull();
  });
});

/* Only ever switched on by somebody. The tests hold the shape of what travels,
   because that is what was disclosed to the person who agreed to it. */
describe('telling the other programmes which folder', () => {
  /* The tests run without a document, so here is the smallest jar that behaves
     like one: setting replaces the entry by name, reading gives them all back,
     and max-age=0 removes. */
  beforeEach(() => {
    const jar = new Map<string, string>();
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        get cookie() { return [...jar].map(([name, value]) => `${name}=${value}`).join('; '); },
        set cookie(written: string) {
          const [pair, ...rest] = written.split('; ');
          const at = pair.indexOf('=');
          const name = pair.slice(0, at);
          if (rest.some(part => part === 'max-age=0')) jar.delete(name);
          else jar.set(name, pair.slice(at + 1));
        },
      },
    });
  });

  it('says nothing until somebody turns it on', () => {
    expect(announcedFolder()).toBeNull();
  });

  it('carries the folder and the programme, and nothing else', () => {
    announceFolder('wochenwerk', 'Lautstark');
    expect(announcedFolder()).toEqual({ app: 'wochenwerk', folder: 'Lautstark' });
    expect(document.cookie).not.toContain('=;');
  });

  it('survives a folder named with the separator in it', () => {
    announceFolder('wochenwerk', 'Familie | Ablage');
    expect(announcedFolder()?.folder).toBe('Familie | Ablage');
  });

  it('is taken back where it is switched off', () => {
    announceFolder('wochenwerk', 'Lautstark');
    stopAnnouncing();
    expect(announcedFolder()).toBeNull();
  });
});

/* Pictures and recordings: bytes a record points at but cannot hold. */
describe('a file beside a record', () => {
  const picture = (type = 'image/png') => new Blob(['not really a png'], { type });

  it('lies beside the record under the same id, named after what it is', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('karten', record(A));
    await store.writeFile('karten', A, picture());
    const dir = tree.dirs.get('wochenwerk')!.dirs.get('karten') as FakeTree;
    expect([...dir.files.keys()].sort()).toEqual([`${A}.json`, `${A}.png`]);
  });

  it('comes back without anything having written the name down', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.writeFile('karten', A, picture('image/jpeg'));
    expect(await (await store.readFile('karten', A))?.text()).toBe('not really a png');
  });

  it('keeps `bin` for bytes it cannot name, rather than guessing', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.writeFile('karten', A, picture('application/x-thing'));
    const dir = tree.dirs.get('wochenwerk')!.dirs.get('karten') as FakeTree;
    expect([...dir.files.keys()]).toEqual([`${A}.bin`]);
  });

  it('replaces rather than leaves two, where the type changed', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.writeFile('karten', A, picture('image/png'));
    await store.writeFile('karten', A, picture('image/webp'));
    const dir = tree.dirs.get('wochenwerk')!.dirs.get('karten') as FakeTree;
    expect([...dir.files.keys()]).toEqual([`${A}.webp`]);
  });

  it('goes when the record goes, so no picture is left that nothing points at', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('karten', record(A));
    await store.writeFile('karten', A, picture());
    await store.remove('karten', A);
    const dir = tree.dirs.get('wochenwerk')!.dirs.get('karten') as FakeTree;
    expect([...dir.files.keys()]).toEqual([]);
  });

  it('is not looked for in a kind that holds none, so a delete is one call', async () => {
    const tree = new FakeTree();
    (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker = async () => tree;
    const store = new Ablage({ app: 'wochenwerk', kinds: KINDS, files: ['karten'] });
    await store.choose();
    await store.write('termine', record(A));
    const dir = tree.dirs.get('wochenwerk')!.dirs.get('termine') as FakeTree;
    const before = dir.lists;
    await store.remove('termine', A);
    expect(dir.lists).toBe(before);
    expect([...dir.files.keys()]).toEqual([]);
  });

  it('still goes with its record in a kind declared to hold files', async () => {
    const tree = new FakeTree();
    (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker = async () => tree;
    const store = new Ablage({ app: 'wochenwerk', kinds: KINDS, files: ['karten'] });
    await store.choose();
    await store.write('karten', record(A));
    await store.writeFile('karten', A, picture());
    await store.remove('karten', A);
    const dir = tree.dirs.get('wochenwerk')!.dirs.get('karten') as FakeTree;
    expect([...dir.files.keys()]).toEqual([]);
  });

  it('is refused in a kind not declared to hold files, rather than orphaned later', async () => {
    const tree = new FakeTree();
    (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker = async () => tree;
    const store = new Ablage({ app: 'wochenwerk', kinds: KINDS, files: ['karten'] });
    await store.choose();
    await expect(store.writeFile('termine', A, picture())).rejects.toThrow('no files declared');
  });

  it('stays out of the records, so a listing is still about ids', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('karten', record(A));
    await store.writeFile('karten', A, picture());
    expect((await store.list('karten')).map(item => item.id)).toEqual([A]);
    expect(await store.conflicts()).toEqual([]);
    expect(await store.withFiles('karten')).toEqual([A]);
  });
});

describe('handing the folder to something else', () => {
  it('gives out the folder somebody chose, and nothing before they chose one', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    expect(store.handle()).toBeNull();
    await store.choose();
    expect(store.handle()).toBe(tree);
  });

  it('gives out the one it made, not the one above it', async () => {
    const tree = new FakeTree('Dropbox');
    const store = make(tree);
    await store.choose();
    await store.nest('Lautstark');
    expect(store.handle()).toBe(tree.dirs.get('Lautstark'));
  });
});

/*
 * The shape number, and why this interface of all of them needs one.
 *
 * The Ablage is the only thing in this family that crosses a machine boundary
 * without a format: a calendar on a laptop writes, a board on a wall reads, and
 * the wall does not reload for weeks. A Sicherung has a version in its envelope;
 * an .obz is a documented format. This read as "our database, only on disk" and
 * so nobody gave it one. It is a wire format.
 */
describe('the shape a record was written in', () => {
  const shaped = (tree: FakeTree, version?: number) => {
    (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker = async () => tree;
    return new Ablage({ app: 'wochenwerk', kinds: KINDS, version });
  };

  it('stamps what this build writes', async () => {
    const store = shaped(new FakeTree(), 3);
    await store.choose();
    await store.write('termine', record(A));
    expect((await store.read('termine', A))?.v).toBe(3);
  });

  it('is 1 when a product does not say', async () => {
    const store = shaped(new FakeTree());
    await store.choose();
    await store.write('termine', record(A));
    expect((await store.read('termine', A))?.v).toBe(1);
    expect(store.shape.writes).toBe(1);
  });

  /* Records written before this existed carry no `v` at all, and there are
     folders in the field full of them. They must stay readable — a household
     whose calendar emptied because of a missing field would be the worst
     possible outcome of adding one.

     Note what this does *not* assert: that a missing `v` counts as 1 rather than
     as 0. Both leave `#newest` at its floor, so the two are indistinguishable
     from outside, and a test claiming to hold that rule would be measuring
     nothing. What is asserted is the part that has consequences — the record
     comes back, and nothing is flagged as newer. */
  it('still reads a record that predates versions', async () => {
    const tree = new FakeTree();
    const store = shaped(tree, 1);
    await store.choose();
    await store.write('termine', record(A));
    // Strip the stamp the way an older build would have left it.
    const dir = await tree.getDirectoryHandle('wochenwerk');
    const kind = await dir.getDirectoryHandle('termine');
    const file = await kind.getFileHandle(`${A}.json`);
    const writable = await file.createWritable();
    await writable.write(JSON.stringify({ id: A, updatedAt: 1 }));
    await writable.close();

    const back = await store.read('termine', A);
    expect(back?.id).toBe(A);
    expect(store.shape.sawNewer).toBe(false);
  });

  /* The case the whole thing is for: the board is an old build and the calendar
     has moved on. Read it anyway — refusing would empty a household's week over
     a field nobody needed — but remember, so the product can say so. */
  it('notices a record written by a newer build, and still reads it', async () => {
    const tree = new FakeTree();
    const newer = shaped(tree, 5);
    await newer.choose();
    await newer.write('termine', record(A, 1, { title: 'Kindergarten' }));

    const older = shaped(tree, 2);
    await older.choose();
    const back = await older.all('termine');
    expect(back).toHaveLength(1);
    expect(back[0]!.title).toBe('Kindergarten');
    expect(older.shape).toEqual({ writes: 2, sawNewer: true });
  });

  it('says nothing before anything has been read', async () => {
    const store = shaped(new FakeTree(), 2);
    await store.choose();
    expect(store.shape.sawNewer).toBe(false);
  });
});

/**
 * One folder, a subtree each.
 *
 * A vocabulary belongs to the household rather than to any one product, so it
 * wants a compartment beside the products' own — and the same folder underneath.
 * Asking for that second compartment used to mean asking the household to pick
 * the same folder twice, under two names that look alike, which is the thing
 * `handle()`'s note says this package exists to spare people.
 */
describe('following another Ablage’s folder', () => {
  const shared = () => new Ablage({ app: 'wortschatz', kinds: ['woerterbuch'], follows: 'wochenwerk' });

  it('restores what the leader chose, without ever prompting', async () => {
    const leader = make(new FakeTree());
    await leader.choose();

    const follower = shared();
    expect(await follower.restore()).toEqual({ kind: 'idle', folder: 'Haushalt' });
  });

  it('is off while the leader has chosen nothing', async () => {
    expect(await shared().restore()).toEqual({ kind: 'off' });
  });

  it('writes beside the leader rather than inside it', async () => {
    const tree = new FakeTree();
    const leader = make(tree);
    await leader.choose();
    await leader.write('termine', record(A));

    const follower = shared();
    await follower.restore();
    await follower.write('woerterbuch', record(B));

    // Two compartments under one folder, neither nested in the other.
    expect([...tree.dirs.keys()].sort()).toEqual(['wochenwerk', 'wortschatz']);
    expect(tree.dirs.get('wochenwerk')?.dirs.get('termine')?.files.has(`${A}.json`)).toBe(true);
    expect(tree.dirs.get('wortschatz')?.dirs.get('woerterbuch')?.files.has(`${B}.json`)).toBe(true);
  });

  it('refuses to choose or forget, because the folder is not its answer to give', async () => {
    const leader = make(new FakeTree());
    await leader.choose();
    const follower = shared();
    await follower.restore();

    // Loud rather than quiet: a follower choosing would move the leader's
    // store, and a follower forgetting would drop it. Neither is recoverable
    // by reading a status afterwards.
    await expect(follower.choose()).rejects.toThrow(/cannot choose/);
    await expect(follower.forget()).rejects.toThrow(/cannot forget/);
    expect(leader.handle()).not.toBeNull();
  });

  /* `nest` writes the shared key, so a follower nesting stepped the leader's
     remembered folder one level down: on the next start the leader and every
     other follower would open an empty `Lautstark/` inside the real store. */
  it('refuses to nest, because that would move the leader too', async () => {
    const tree = new FakeTree();
    const leader = make(tree);
    await leader.choose();
    const follower = shared();
    await follower.restore();

    expect(follower.follows).toBe('wochenwerk');
    expect(leader.follows).toBeUndefined();
    await expect(follower.nest('Lautstark')).rejects.toThrow(/cannot nest/);
    expect(folders.get('ablage:wochenwerk')).toBe(tree);
    expect([...tree.dirs.keys()]).toEqual([]);
  });
});

describe('reading a whole kind', () => {
  /* A record the browser could not read used to be left out, with the status
     still idle, and the product replaced its mirror with the part it got. */
  it('says stale rather than handing over part of a kind', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A));
    await store.write('termine', record(B));
    const kind = tree.at('wochenwerk/termine')!;
    const read = kind.getFileHandle.bind(kind);
    kind.getFileHandle = async (name: string, options?: { create?: boolean }) => {
      if (name === `${B}.json`) throw new Error('locked');
      return read(name, options);
    };
    expect(await store.all('termine')).toEqual([]);
    expect(store.status).toMatchObject({ kind: 'stale', reason: 'locked' });
  });

  it('leaves out a record deleted between the listing and the read', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    await store.choose();
    await store.write('termine', record(A));
    await store.write('termine', record(B));
    const kind = tree.at('wochenwerk/termine')!;
    const read = kind.getFileHandle.bind(kind);
    kind.getFileHandle = async (name: string, options?: { create?: boolean }) => {
      if (name === `${B}.json`) throw Object.assign(new Error('gone'), { name: 'NotFoundError' });
      return read(name, options);
    };
    expect((await store.all('termine')).map(item => item.id)).toEqual([A]);
    expect(store.status.kind).toBe('idle');
  });
});
