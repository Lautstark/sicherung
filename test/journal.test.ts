import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeTree } from './folder.js';

/* A journal says what changed, so a look reads the journals and not every
   record. adr/0002. Two Ablagen on one tree are two browsers on one share;
   `me` is which of them the store says this one is. */
const folders = new Map<string, unknown>();
let me = 'laptop';
vi.mock('../src/store.js', () => ({
  readFolder: async (key: string) => folders.get(key) ?? null,
  writeFolder: async (key: string, folder: unknown) => { folders.set(key, folder); },
  forgetFolder: async (key: string) => { folders.delete(key); },
  writerId: async () => me,
}));

const { Ablage } = await import('../src/ablage.js');
type Store = InstanceType<typeof Ablage>;

const KINDS = ['termine', 'karten'] as const;
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const record = (id: string, updatedAt = 1, extra: Record<string, unknown> = {}) => ({ id, updatedAt, ...extra });

/* One browser on the shared tree, its writer named before it writes anything. */
async function browser(tree: FakeTree, writer: string): Promise<Store> {
  (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker = async () => tree;
  me = writer;
  const store = new Ablage({ app: 'wochenwerk', kinds: KINDS, journal: true });
  await store.choose();
  await store.look(null);
  return store;
}

beforeEach(() => { folders.clear(); });

describe('writing into the journal', () => {
  it('notes a write and a removal, each under the next number', async () => {
    const tree = new FakeTree();
    const laptop = await browser(tree, 'laptop');
    await laptop.write('termine', record(A, 5));
    await laptop.remove('termine', A);
    const journal = JSON.parse(tree.at('wochenwerk/_journal')!.files.get('laptop.json')!);
    expect(journal.entries).toEqual([
      { seq: 1, kind: 'termine', id: A, updatedAt: 5 },
      { seq: 2, kind: 'termine', id: A, gone: true },
    ]);
  });

  it('notes a whole batch in one write', async () => {
    const tree = new FakeTree();
    const laptop = await browser(tree, 'laptop');
    await laptop.write('karten', record(A));
    const journals = tree.at('wochenwerk/_journal')!;
    const before = journals.writes;
    await laptop.writeAll('termine', [record(A), record(B), record(C)]);
    expect([tree.at('wochenwerk/termine')!.writes, journals.writes - before]).toEqual([3, 1]);
    const journal = JSON.parse(tree.at('wochenwerk/_journal')!.files.get('laptop.json')!);
    expect(journal.entries.map((entry: { id: string }) => entry.id)).toEqual([A, A, B, C]);
  });

  it('keeps the last five hundred and says where it starts', async () => {
    const tree = new FakeTree();
    const laptop = await browser(tree, 'laptop');
    for (let at = 1; at <= 503; at++) await laptop.write('termine', record(A, at));
    const journal = JSON.parse(tree.at('wochenwerk/_journal')!.files.get('laptop.json')!);
    expect([journal.entries.length, journal.since, journal.seq]).toEqual([500, 4, 503]);
  });

  it('calls a write whose journal could not be written a write that did not land', async () => {
    const tree = new FakeTree();
    const laptop = await browser(tree, 'laptop');
    await laptop.write('termine', record(A));
    tree.at('wochenwerk/_journal')!.failWrites = 'disk full';
    expect((await laptop.write('termine', record(B))).kind).toBe('stale');
  });
});

describe('looking', () => {
  it('tells one browser what another wrote, and nothing it wrote itself', async () => {
    const tree = new FakeTree();
    const laptop = await browser(tree, 'laptop');
    const wall = await browser(tree, 'wall');
    const { cursor } = await wall.look(null);
    await laptop.write('termine', record(A));
    await laptop.write('karten', record(B));
    await wall.write('termine', record(C));
    const seen = await wall.look(cursor);
    expect(seen.full).toBe(false);
    expect(seen.changes).toEqual([
      { kind: 'termine', id: A, what: 'changed' },
      { kind: 'karten', id: B, what: 'changed' },
    ]);
    expect(seen.cursor).toEqual({ laptop: 2, wall: 1 });
  });

  it('says a deletion as one, and the last of several changes to one record once', async () => {
    const tree = new FakeTree();
    const laptop = await browser(tree, 'laptop');
    const wall = await browser(tree, 'wall');
    const { cursor } = await wall.look(null);
    await laptop.write('termine', record(A, 1));
    await laptop.write('termine', record(A, 2));
    await laptop.remove('termine', A);
    expect((await wall.look(cursor)).changes).toEqual([{ kind: 'termine', id: A, what: 'went' }]);
  });

  it('reads no record at all, and no journal that has not moved', async () => {
    const tree = new FakeTree();
    const laptop = await browser(tree, 'laptop');
    for (const id of [A, B, C]) await laptop.write('termine', record(id));
    const wall = await browser(tree, 'wall');
    let { cursor } = await wall.look(null);
    const journals = tree.at('wochenwerk/_journal')!, records = tree.at('wochenwerk/termine')!;
    journals.reads = 0;
    ({ cursor } = await wall.look(cursor));
    expect(journals.reads + records.reads).toBe(0);
    await laptop.write('termine', record(A, 2));
    await wall.look(cursor);
    expect([journals.reads, records.reads]).toEqual([1, 0]);
  });

  it('asks for a full read without a cursor, and where a journal no longer reaches back', async () => {
    const tree = new FakeTree();
    const laptop = await browser(tree, 'laptop');
    const wall = await browser(tree, 'wall');
    expect((await wall.look(null)).full).toBe(true);
    const { cursor } = await wall.look(null);
    for (let at = 1; at <= 502; at++) await laptop.write('termine', record(A, at));
    const seen = await wall.look(cursor);
    expect([seen.full, seen.changes]).toEqual([true, []]);
    expect(seen.cursor.laptop).toBe(502);
  });

  it('keeps the cursor where it was when the folder cannot be read', async () => {
    const tree = new FakeTree();
    const laptop = await browser(tree, 'laptop');
    const wall = await browser(tree, 'wall');
    const { cursor } = await wall.look(null);
    await laptop.write('termine', record(A));
    tree.getDirectoryHandle = async () => { throw new DOMException('gone', 'NotReadableError'); };
    const seen = await wall.look(cursor);
    expect([seen.changes, seen.cursor, wall.status.kind]).toEqual([[], cursor, 'stale']);
  });

  it('is refused by an Ablage that keeps no journal', async () => {
    const store = new Ablage({ app: 'wochenwerk', kinds: KINDS });
    await expect(store.look(null)).rejects.toThrow(/journal/);
  });
});
