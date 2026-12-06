# ADR 0002 — A journal says what changed, so a look at the folder reads one file and not all of them

**Status:** built, 2026-12-05 · **Date:** 2026-12-05 · **Applies to:**
`@lautstark/sicherung/ablage` — `src/ablage.ts`, `src/types.ts` — and the four
products that follow a folder: wochenwerk, bildhaft, mitreden, vorlaut-editor

## Context

A product that keeps its work in a folder (ADR 0001) learns of somebody else's
change by looking: `watch()` runs `poll()` every half minute, and `poll()`
lists every kind and **opens and reads every record file** to get its
`updatedAt`. A product that hears of a change then reads every file again
(`all()`) to replace its mirror. The cost of one look is the number of records,
not the number of changes — and on most looks nothing has changed.

On a local disk that is invisible. Over SMB it is the whole of the waiting.
Measured on 2026-12-05 on wochenwerk's household share (a Wyse on the wall,
reached over Wi‑Fi at −77 dBm): one record file read from the Mac in about
0.1 s, all 114 of them in **14 s**. Round trips on that link ran from 5 ms to
1.2 s within the same hour. So every half minute the calendar spent at least
14 s looking, and whenever something had changed, as long again pulling — the
sync indicator stood nearly all the time, and before wochenwerk's ADR 004 was
amended the calendar could not be planned in at all.

A better link helps by a factor; it does not change what the cost is a
multiple of. 114 records is a small household. bildhaft's sentences and
vorlaut's vocabulary are larger.

What the browser offers does not help on its own. The File System Access API
lists a directory as names and handles, with no times: `lastModified` needs a
`getFile()` per file, which is still a round trip each. Directories have no
modification time at all. There is no change notification for a folder that
another machine writes into.

## Decision

**Every writer keeps a journal of its own, and a look reads the journals.**

### 1. One journal per writer, never shared

Each browser that writes into the folder — one product, in one browser
profile, at one origin — keeps one file, `<app>/_journal/<writer>.json`, and
no other writer ever touches it. `<writer>` is a random id the package mints
the first time and keeps in its own database (`store.ts`, beside the handle).

One file per writer is the whole point. A single shared index would be written
by two machines, and a share has no lock: the second write would drop the
first's entries, and a sync client would leave two copies of it. A file only
one writer writes cannot meet itself.

```json
{ "writer": "…", "seq": 1843, "since": 1344, "entries": [
  { "seq": 1842, "kind": "termine", "id": "…", "updatedAt": 1796460776003 },
  { "seq": 1843, "kind": "serien",  "id": "…", "gone": true } ] }
```

`seq` counts this writer's changes and only goes up. The file keeps the last
500 entries; `since` is the oldest one still in it.

### 2. A write is landed when the record *and* the journal are

`write`, `remove` and `writeAll` write the record file first and then the
journal, and report the write as landed only when both went in. A product that
owes the folder a change (wochenwerk's `waiting`) therefore keeps owing it until
the journal says so too, and delivers it again — record and journal — if the
tab was closed in between. A record the journal never heard of is the case the
safety net below exists for, not one the ordinary path can leave behind.

### 3. A look lists the journals, and reads only the ones that moved

`look(cursor)` lists `_journal/` (one round trip), reads `lastModified` of
each journal (one each — two or three writers in a household), and reads only a
journal whose time differs from the last look. From the entries past the
cursor it answers the same `Change[]` it answers today — `appeared`,
`changed`, `went` — plus the cursor to pass next time. Its own entries are
skipped: a writer does not need to be told what it wrote.

A product then reads **only the records that changed** (`read(kind, id)`) and
applies them to its mirror, instead of `all()` and replacing it.

On wochenwerk's share that turns a look from 114 file reads into three or four
round trips, and a change from the other machine into one more.

### 4. The cursor belongs to the product's mirror

The cursor — the last `seq` seen per writer — is returned to the product, which
keeps it next to its mirror and hands it back. Not kept by the package: the
products delete their databases (a reset, „alle Daten löschen"), and a cursor
that outlived the mirror it described would skip changes the new mirror never
had. A product with no cursor, or a cursor older than a journal's `since`, gets
`{ full: true }` and reads everything once, as today.

### 5. A full read stays, as the net under the journal

Some changes never reach a journal: a build from before this one, a file
restored or edited by hand, a sync client bringing a folder up to date from
elsewhere. So the full read is kept and runs **rarely and in the background**:
when the product starts with no usable cursor, and otherwise every fifteen
minutes. It never stands between anybody and the page — wochenwerk draws its
mirror first and plans on it (its ADR 004, amended) — so the 14 s it costs on
the share are spent where nobody waits for them.

### 6. Opt-in per product, in order

`new Ablage({ …, journal: true })`. A product without it behaves exactly as
today. wochenwerk goes first: it is the product on the slow share, and it is
the one that polls every half minute. The others follow once wochenwerk has run
on the share for a week; nothing in their folders changes until they do.

## What changes in wochenwerk

- `watchFolder` is a plain half-minute tick; `pull` passes the stored cursor
  to `look` and gets back the changes and the new cursor.
- `pull()` stops being clear-and-replace on every look. It applies the changed
  records one by one, through the same rule it has now — a record the folder is
  still owed keeps its local copy — and stores the cursor in the same
  transaction as the records, so the two cannot disagree.
- The full replace stays for `{ full: true }` and the fifteen-minute net.
- The sync indicator now stands for the seconds a look takes, not the minutes.

## Consequences

- **Two writes per change instead of one.** The journal is small and rewritten
  whole; on the share that is one more round trip per save, in the background
  since wochenwerk's ADR 005.
- **A folder gains a `_journal/` directory.** Kinds are named folders, so
  nothing reads it as records; `veto files` on the Wyse's Samba does not touch
  it. A writer that is gone for good leaves a journal nobody updates; it costs
  one `lastModified` per look and can be removed by hand.
- **Clocks still do not matter.** `seq` orders one writer's changes; nothing
  compares two machines' times, any more than ADR 006 in wochenwerk does.

## Not decided here

- Whether the full read's fifteen minutes should be longer once every device
  runs a journaling build. It can be measured then.
- Whether to keep `poll()` and `watch()`, which read every record, for products that do not opt in, or
  give them the journal unasked once all four have moved.
