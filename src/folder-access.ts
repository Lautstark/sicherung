/*
 * A folder the browser has taken access to, said on the main screen, with one
 * button that asks for every such folder at once.
 *
 * ## Why this is not only in the settings sheet
 *
 * `DatenPanel` and bildquelle's `MetacomPanel` already say it, each beside its
 * own folder, behind the gear. On 2026-12-02 that was not enough: after a
 * reload Chrome had withdrawn both permissions, the editor showed an old page
 * from the browser's copy and no pictures, and somebody reloaded several times
 * without finding a single word about why. The sentence existed. It was in the
 * one place nobody looks while something on the page is wrong.
 *
 * So a product mounts `svelte/FolderAccess` on its main screen as well. It
 * draws nothing while every folder is fine.
 *
 * ## A gate per folder, and why it is an interface
 *
 * Two packages hand a product a folder: this one the data, bildquelle the
 * licensed symbols. conventions.md §6.0 keeps provider packages from depending
 * on each other, so the notice cannot import bildquelle's provider, and
 * bildquelle cannot import this. Each package answers the same four questions
 * about its own folder instead — `ablageGate()` below for an `Ablage`,
 * bildquelle's `metacomGate()` for METACOM — and the shape is structural, so
 * the two meet in the product without either knowing the other.
 *
 * ## One press, every folder
 *
 * `requestPermission()` needs a user gesture, and a second button after the
 * first is the thing people do not find. So `askAll` *starts* every request
 * before it awaits any of them: each call reaches the browser while the click
 * is still fresh, and Chrome shows its dialogs one after another. A gate's
 * `ask` must therefore start its request synchronously, or at least before its
 * own first slow await. Answering „Bei jedem Besuch zulassen“ in the first
 * dialog often grants the second folder too, since Chrome restores every
 * handle the site held; then the second dialog never appears.
 *
 * The words are here, for `daten-panel.ts`'s reason: somebody moving between
 * two Lautstark programmes has to meet the same notice.
 */

import type { Ablage } from './ablage.js';

export type PanelLang = 'de' | 'en';

/** What is in the way of one folder right now. */
export interface Waiting {
  /** The folder's own name, as the person sees it in their file manager. */
  folder: string;
  /**
   * `permission`: the handle is stored and the browser wants a click.
   * `unreachable`: the folder could not be read. A press still asks, because
   * a withdrawn permission often shows up as a read that failed; where the
   * folder really has gone, the answer comes back the same and the notice
   * stays.
   */
  why: 'permission' | 'unreachable';
}

export interface Gate {
  /** What lives in the folder. Only decides which sentence says what is missing. */
  readonly holds: 'data' | 'pictures';
  /** `null` while the folder works. */
  waiting(): Waiting | null;
  /** Ask the browser again. Must start its request before its first slow await. */
  ask(): Promise<boolean>;
  /** Called whenever `waiting()` may have changed. Returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
}

type Asked = Pick<Ablage, 'status' | 'confirm' | 'subscribe'>;

/**
 * The data folder's gate.
 *
 * `needs-permission`, `stale` and `failed` — the three `ablage-ui`'s
 * `actionsFor` answers with `confirm`. Not `conflicted`, which is a question
 * about two records and has its own place beside them.
 */
export function ablageGate(store: Asked): Gate {
  return {
    holds: 'data',
    waiting() {
      const status = store.status;
      switch (status.kind) {
        case 'needs-permission': return { folder: status.folder, why: 'permission' };
        case 'stale':
        case 'failed': return { folder: status.folder, why: 'unreachable' };
        default: return null;
      }
    },
    async ask() {
      return (await store.confirm()).kind === 'idle';
    },
    subscribe(listener) {
      return store.subscribe(() => listener());
    },
  };
}

/**
 * Ask every waiting gate, all inside the one press.
 *
 * Answers in gate order: which ones were granted. A gate that throws counts as
 * refused — the notice stays, and the person can press again.
 */
export function askAll(gates: readonly Gate[]): Promise<Gate[]> {
  const asking = gates.filter((gate) => gate.waiting() !== null);
  const answers = asking.map((gate) => gate.ask().catch(() => false));
  return Promise.all(answers).then((granted) => asking.filter((_, i) => granted[i]));
}

const quoted = {
  de: (name: string) => `„${name}“`,
  en: (name: string) => `“${name}”`,
};

function list(names: string[], lang: PanelLang): string {
  const and = lang === 'de' ? 'und' : 'and';
  const q = names.map(quoted[lang]);
  return q.length < 2 ? q.join('') : `${q.slice(0, -1).join(', ')} ${and} ${q.at(-1)}`;
}

export const WORDS = {
  de: {
    allow: 'Zugriff erlauben',
    retry: 'Nochmal versuchen',
    asking: 'Der Browser fragt …',
    refused: 'Der Browser hat den Zugriff nicht bekommen. Du kannst es nochmal versuchen.',
    hint: 'Wähl im Fenster des Browsers „Bei jedem Besuch zulassen“, dann fragt er nicht wieder.',
    reset: (names: string[]) => names.length > 1
      ? `Die Ordner ${list(names, 'de')} sind gemerkt, aber der Browser hat den Zugriff zurückgesetzt.`
      : `Der Ordner ${list(names, 'de')} ist gemerkt, aber der Browser hat den Zugriff zurückgesetzt.`,
    resetWhy: 'Das macht er manchmal zwischen zwei Besuchen. Es ist nichts verloren.',
    gone: (names: string[]) => names.length > 1
      ? `Die Ordner ${list(names, 'de')} sind gerade nicht erreichbar.`
      : `Der Ordner ${list(names, 'de')} ist gerade nicht erreichbar.`,
    data: 'Bis dahin siehst du den letzten Stand, und Änderungen kommen nicht im Ordner an.',
    pictures: 'Bis dahin fehlen die Bilder aus dem Ordner.',
    both: 'Bis dahin siehst du den letzten Stand ohne die Bilder, und Änderungen kommen nicht im Ordner an.',
  },
  en: {
    allow: 'Allow access',
    retry: 'Try again',
    asking: 'The browser is asking …',
    refused: 'The browser did not get access. You can try again.',
    hint: 'In the browser’s window, choose “Allow on every visit”, then it will not ask again.',
    reset: (names: string[]) => names.length > 1
      ? `The folders ${list(names, 'en')} are remembered, but the browser has reset access.`
      : `The folder ${list(names, 'en')} is remembered, but the browser has reset access.`,
    resetWhy: 'Browsers do that between visits now and then. Nothing is lost.',
    gone: (names: string[]) => names.length > 1
      ? `The folders ${list(names, 'en')} cannot be reached right now.`
      : `The folder ${list(names, 'en')} cannot be reached right now.`,
    data: 'Until then you see the last state, and changes do not reach the folder.',
    pictures: 'Until then the pictures from the folder are missing.',
    both: 'Until then you see the last state without the pictures, and changes do not reach the folder.',
  },
} as const;

/** What the notice says, in conventions.md §3.7's order: what is true, what
 *  the browser did, what is missing meanwhile, and what to choose in its
 *  dialog. Empty while nothing waits. */
export interface Said {
  lines: string[];
  hint: string | null;
  button: string;
}

export function sayFor(waiting: { holds: Gate['holds']; waiting: Waiting }[], lang: PanelLang = 'de'): Said | null {
  if (!waiting.length) return null;
  const words = WORDS[lang];
  const names = (why: Waiting['why']) =>
    [...new Set(waiting.filter((w) => w.waiting.why === why).map((w) => w.waiting.folder))];
  const reset = names('permission');
  const gone = names('unreachable');
  const lines: string[] = [];
  if (reset.length) lines.push(words.reset(reset), words.resetWhy);
  if (gone.length) lines.push(words.gone(gone));
  const data = waiting.some((w) => w.holds === 'data');
  const pictures = waiting.some((w) => w.holds === 'pictures');
  lines.push(data && pictures ? words.both : data ? words.data : words.pictures);
  return {
    lines,
    hint: reset.length ? words.hint : null,
    button: reset.length ? words.allow : words.retry,
  };
}
