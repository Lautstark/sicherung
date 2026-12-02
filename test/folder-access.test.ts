// @vitest-environment jsdom
/*
 * The folder-access notice: the gate over a real `Ablage` whose permission the
 * browser withdrew, the one press that asks every folder inside the click, and
 * the component that draws nothing until something waits.
 */
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeTree } from './folder.js';

/* The handle store is mocked for `ablage.test.ts`'s reason: a fake handle loses
   its methods through `structuredClone`. */
const folders = new Map<string, unknown>();
vi.mock('../dist/store.js', () => ({
  readFolder: async (key: string) => folders.get(key) ?? null,
  writeFolder: async (key: string, folder: unknown) => { folders.set(key, folder); },
  forgetFolder: async (key: string) => { folders.delete(key); },
  close: () => undefined,
}));

const { Ablage } = await import('../dist/ablage.js');
const { ablageGate, askAll, sayFor } = await import('../dist/folder-access.js');
type Gate = import('../dist/folder-access.js').Gate;
const { default: FolderAccess } = await import('../svelte/FolderAccess.svelte');

const make = (tree: FakeTree) => {
  (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker = async () => tree;
  return new Ablage({ app: 'vorlaut', kinds: ['layouts'] });
};

/** A folder chosen on an earlier visit, and a reload in which Chrome wants it confirmed. */
async function withdrawn(name = 'Lautstark', onRequest: PermissionState = 'granted') {
  const tree = new FakeTree(name);
  await make(tree).choose();
  tree.decay(onRequest);
  const store = make(tree);
  await store.restore();
  return { tree, store };
}

/** A gate for the pictures' folder, the shape bildquelle's `metacomGate` has. */
function pictures(answer: boolean, log: string[] = []) {
  let waiting: { folder: string; why: 'permission' } | null = { folder: 'METACOM', why: 'permission' };
  const listeners = new Set<() => void>();
  const gate: Gate = {
    holds: 'pictures',
    waiting: () => waiting,
    ask: () => {
      log.push('pictures asked');
      return Promise.resolve().then(() => {
        if (answer) { waiting = null; for (const l of listeners) l(); }
        return answer;
      });
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  return gate;
}

const settled = () => new Promise((done) => setTimeout(done, 0));

beforeEach(() => { folders.clear(); });

describe('ablageGate', () => {
  it('waits on a folder whose permission was withdrawn, and lets go once it is granted', async () => {
    const { store } = await withdrawn();
    const gate = ablageGate(store);
    expect(gate.waiting()).toEqual({ folder: 'Lautstark', why: 'permission' });
    expect(await gate.ask()).toBe(true);
    expect(gate.waiting()).toBeNull();
    expect(store.status).toEqual({ kind: 'idle', folder: 'Lautstark' });
  });

  it('keeps waiting when the browser is refused', async () => {
    const { store } = await withdrawn('Lautstark', 'denied');
    const gate = ablageGate(store);
    expect(await gate.ask()).toBe(false);
    expect(gate.waiting()).toEqual({ folder: 'Lautstark', why: 'permission' });
  });

  it('does not wait on a folder that works, or on none', async () => {
    const tree = new FakeTree();
    const store = make(tree);
    expect(ablageGate(store).waiting()).toBeNull();
    await store.choose();
    expect(ablageGate(store).waiting()).toBeNull();
  });
});

describe('askAll', () => {
  it('starts every request before it awaits any, so one click is enough', async () => {
    const log: string[] = [];
    const { store } = await withdrawn();
    const data: Gate = { ...ablageGate(store), ask: () => { log.push('data asked'); return ablageGate(store).ask(); } };
    const both = askAll([data, pictures(true, log)]);
    // Synchronously, inside the press: both are already asked.
    expect(log).toEqual(['data asked', 'pictures asked']);
    expect((await both).map((gate) => gate.holds)).toEqual(['data', 'pictures']);
  });

  it('answers only the ones granted, and asks none that do not wait', async () => {
    const working = ablageGate(make(new FakeTree()));
    const ask = vi.spyOn(working, 'ask');
    const granted = await askAll([working, pictures(false)]);
    expect(granted).toEqual([]);
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('sayFor', () => {
  it('names both folders, says what the browser did, and names its dialog choice', () => {
    const said = sayFor([
      { holds: 'data', waiting: { folder: 'Lautstark', why: 'permission' } },
      { holds: 'pictures', waiting: { folder: 'METACOM', why: 'permission' } },
    ]);
    expect(said?.lines[0]).toBe('Die Ordner „Lautstark“ und „METACOM“ sind gemerkt, aber der Browser hat den Zugriff zurückgesetzt.');
    expect(said?.hint).toContain('„Bei jedem Besuch zulassen“');
    expect(said?.button).toBe('Zugriff erlauben');
  });

  it('says a folder out of reach without blaming the browser', () => {
    const said = sayFor([{ holds: 'data', waiting: { folder: 'Lautstark', why: 'unreachable' } }], 'en');
    expect(said?.lines[0]).toBe('The folder “Lautstark” cannot be reached right now.');
    expect(said?.hint).toBeNull();
    expect(said?.button).toBe('Try again');
  });

  it('is nothing while nothing waits', () => {
    expect(sayFor([])).toBeNull();
  });
});

describe('svelte/FolderAccess', () => {
  const live: ReturnType<typeof mount>[] = [];
  afterEach(() => {
    for (const app of live.splice(0)) void unmount(app);
    document.body.replaceChildren();
  });

  function render(props: Record<string, unknown>): HTMLElement {
    const target = document.createElement('div');
    document.body.append(target);
    live.push(mount(FolderAccess as never, { target, props: props as never }));
    flushSync();
    return target;
  }

  it('draws nothing while every folder works', () => {
    const node = render({ gates: [ablageGate(make(new FakeTree()))] });
    expect(node.textContent).toBe('');
  });

  it('after a reload with both permissions withdrawn: one press, both back, and the product pulls', async () => {
    const { store } = await withdrawn();
    const restored = vi.fn(async () => undefined);
    const node = render({ gates: [ablageGate(store), pictures(true)], restored });

    const notice = node.querySelector('.notice.bad.access');
    expect(notice?.textContent).toContain('„Lautstark“ und „METACOM“');
    expect(notice?.textContent).toContain('Bei jedem Besuch zulassen');
    node.querySelector('button')!.click();
    await settled();
    flushSync();

    expect(restored).toHaveBeenCalledOnce();
    expect((restored.mock.calls[0] as unknown as [Gate[]])[0].map((gate) => gate.holds)).toEqual(['data', 'pictures']);
    expect(store.status.kind).toBe('idle');
    expect(node.textContent).toBe('');
  });

  it('stays, and says so, when the browser is refused', async () => {
    const { store } = await withdrawn('Lautstark', 'denied');
    const restored = vi.fn();
    const node = render({ gates: [ablageGate(store)], restored });
    node.querySelector('button')!.click();
    await settled();
    flushSync();
    expect(restored).not.toHaveBeenCalled();
    expect(node.querySelector('.access')?.textContent).toContain('nicht bekommen');
  });
});
