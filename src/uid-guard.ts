/**
 * Keeps a headless editor run from changing a UID the project already has.
 *
 * When the Godot editor scans a project and decides a file is new, it writes a
 * fresh `.uid` (scripts, shaders) or `.import` (imported assets) beside it. If
 * that file already had one, the fresh UID no longer matches what scenes
 * reference and they log "invalid UID". A run is therefore bracketed: the
 * sidecars are recorded before it, and any whose UID changed or vanished while
 * its source file is still there is put back afterwards.
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

const UID_SUFFIX = '.uid';
const IMPORT_SUFFIX = '.import';
const IMPORT_UID_LINE = /^uid="(uid:\/\/[^"]*)"\s*$/m;

/** Build output folders. Dot folders (`.godot`, `.git`) are skipped as well; Godot ignores them too. */
const SKIPPED_DIRECTORIES = new Set(['bin', 'obj']);

export interface UidSidecar {
  /** The UID the sidecar declares, or null when it declares none. */
  uid: string | null;
  content: string;
}

/** Sidecar path, relative to the project with forward slashes, to what it held. */
export type UidSnapshot = Map<string, UidSidecar>;

export interface UidReport {
  /** Sidecars the run wrote that were not there before. */
  created: string[];
  /** Sidecars whose UID the run changed or dropped, put back to what they held. */
  restored: string[];
}

export function isUidSidecar(path: string): boolean {
  return path.endsWith(UID_SUFFIX) || path.endsWith(IMPORT_SUFFIX);
}

/** The file a sidecar belongs to: `a/b.cs.uid` and `a/b.png.import` belong to `a/b.cs` and `a/b.png`. */
export function sidecarSource(path: string): string {
  const suffix = path.endsWith(UID_SUFFIX) ? UID_SUFFIX : IMPORT_SUFFIX;
  return path.slice(0, -suffix.length);
}

export function readSidecarUid(path: string, content: string): string | null {
  if (path.endsWith(UID_SUFFIX)) {
    const value = content.trim();
    return value.length > 0 ? value : null;
  }
  const match = IMPORT_UID_LINE.exec(content);
  return match ? match[1] : null;
}

export function snapshotUids(projectPath: string): UidSnapshot {
  const snapshot: UidSnapshot = new Map();
  collectSidecars(projectPath, '', snapshot);
  return snapshot;
}

function collectSidecars(projectPath: string, relativeDirectory: string, snapshot: UidSnapshot): void {
  let entries;
  try {
    entries = readdirSync(join(projectPath, relativeDirectory), { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || SKIPPED_DIRECTORIES.has(entry.name)) continue;
      collectSidecars(projectPath, relativePath, snapshot);
      continue;
    }
    if (!entry.isFile() || !isUidSidecar(entry.name)) continue;

    try {
      const content = readFileSync(join(projectPath, relativePath), 'utf8');
      snapshot.set(relativePath, { uid: readSidecarUid(relativePath, content), content });
    } catch {
      // A file another process holds open is left out; it is then neither restored nor reported.
    }
  }
}

/**
 * Compares the project with a snapshot taken before a run and puts back every
 * sidecar whose UID changed or vanished while its source file still exists.
 * A sidecar whose source was removed is left alone: the run deleted both.
 */
export function restoreUids(projectPath: string, before: UidSnapshot): UidReport {
  const after = snapshotUids(projectPath);
  const report: UidReport = { created: [], restored: [] };

  for (const [path, old] of before) {
    if (old.uid === null) continue;
    if (after.get(path)?.uid === old.uid) continue;
    if (!existsSync(join(projectPath, sidecarSource(path)))) continue;

    // A changed UID means the editor wrote the whole sidecar anew, so the whole of it goes back.
    writeFileSync(join(projectPath, path), old.content);
    report.restored.push(path);
  }

  for (const path of after.keys()) {
    if (!before.has(path)) report.created.push(path);
  }

  report.created.sort();
  report.restored.sort();
  return report;
}

/** Runs `run` and puts back any UID it changed, whether it resolves or throws. */
export async function guardUids<T>(
  projectPath: string,
  run: () => Promise<T>,
  onReport: (report: UidReport) => void,
): Promise<T> {
  const before = snapshotUids(projectPath);
  try {
    return await run();
  } finally {
    onReport(restoreUids(projectPath, before));
  }
}
