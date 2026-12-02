/**
 * One file, replaced — the one way anything in this package writes a file.
 *
 * `createWritable()` is already atomic and nothing here needs to help it: the
 * browser writes to a swap file and swaps it in at `close()`, so a tab killed
 * mid-write leaves the previous copy whole rather than a half file. Writing
 * into the real file by hand — or building a temp-and-rename dance on top —
 * would be strictly worse, and `FileSystemDirectoryHandle` has no rename to
 * build it with anyway.
 *
 * What the atomicity does not cover is a write that *throws*: the swap file is
 * still open, and closing it — which is what the obvious `finally` does —
 * commits whatever did get written. That is the truncation the swap file exists
 * to prevent, so a failure aborts instead. This sequence had been written out
 * four times, once in `Sicherung` and three times in `Ablage`, and only the
 * first copy aborted; a record or a picture that failed half-way was closed
 * over the good one. One function is the only arrangement in which a fifth
 * caller cannot forget.
 *
 * **And what was decided before the swap file opened can be out of date by the
 * time it closes.** `close()` commits whenever it runs, and that is not always
 * a moment after `createWritable()`: on 2026-12-02 vorlaut-editor's swap file
 * sat in a household's folder from 23:47:33 until the tab was reloaded minutes
 * later, another programme wrote the same record at 23:50:33, and the close
 * that finally ran put the 23:47 copy over it. Nothing in this function waits
 * on anything but the browser - the page itself had stopped running. So a
 * caller that knows what it expects to replace hands `still`, which is asked
 * after the bytes are in the swap file and before they are committed, of the
 * file as it stands on disk; a no aborts, and nothing was written. The read is
 * of the real file: the swap file is the browser's, and `getFile()` never sees
 * it.
 *
 * Internal. Not an export of the package, and `Sicherung`'s allow-list is not
 * touched by it: a module-level function is not a name on the prototype, and it
 * writes what it is handed and reads nothing it was not asked to.
 *
 * True where the file was replaced, false where `still` said no.
 */
export async function put(
  folder: FileSystemDirectoryHandle,
  name: string,
  data: string | Blob,
  still?: (file: FileSystemFileHandle) => Promise<boolean>,
): Promise<boolean> {
  const file = await folder.getFileHandle(name, { create: true });
  const writable = await file.createWritable();
  try {
    await writable.write(data);
    if (still && !(await still(file))) {
      await writable.abort?.().catch(() => undefined);
      return false;
    }
  } catch (error) {
    // Abort rather than close: closing would commit whatever did get
    // written, which is the truncation this whole function exists to avoid.
    await writable.abort?.().catch(() => undefined);
    throw error;
  }
  await writable.close();
  return true;
}
