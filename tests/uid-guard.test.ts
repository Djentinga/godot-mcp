import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import {
  guardUids,
  readSidecarUid,
  restoreUids,
  sidecarSource,
  snapshotUids,
  type UidReport,
} from '../src/uid-guard.js';

const IMPORT_TEXT = [
  '[remap]',
  '',
  'importer="texture"',
  'type="CompressedTexture2D"',
  'uid="uid://bimport000001"',
  'path="res://.godot/imported/icon.png-abc.ctex"',
  '',
  '[params]',
  '',
  'compress/mode=0',
  '',
].join('\n');

let project: string;

function write(relativePath: string, content: string): void {
  const path = join(project, relativePath);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function read(relativePath: string): string {
  return readFileSync(join(project, relativePath), 'utf8');
}

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'godot-mcp-uid-guard-'));
  write('project.godot', '');
  write('Scripts/Player.cs', 'class Player {}');
  write('Scripts/Player.cs.uid', 'uid://bplayer000001\n');
  write('Scripts/Enemy.cs', 'class Enemy {}');
  write('Scripts/Enemy.cs.uid', 'uid://benemy0000001\n');
  write('Art/icon.png', 'png');
  write('Art/icon.png.import', IMPORT_TEXT);
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

describe('readSidecarUid', () => {
  it('reads a .uid file as its trimmed content', () => {
    expect(readSidecarUid('a.cs.uid', 'uid://abc\n')).toBe('uid://abc');
  });

  it('reads the uid line of an .import file', () => {
    expect(readSidecarUid('icon.png.import', IMPORT_TEXT)).toBe('uid://bimport000001');
  });

  it('returns null when nothing is declared', () => {
    expect(readSidecarUid('a.cs.uid', '\n')).toBeNull();
    expect(readSidecarUid('icon.png.import', '[remap]\nimporter="keep"\n')).toBeNull();
  });
});

describe('sidecarSource', () => {
  it('strips the sidecar suffix', () => {
    expect(sidecarSource('a/b.cs.uid')).toBe('a/b.cs');
    expect(sidecarSource('a/b.png.import')).toBe('a/b.png');
  });
});

describe('snapshotUids', () => {
  it('records every sidecar with forward-slash relative paths', () => {
    const snapshot = snapshotUids(project);
    expect([...snapshot.keys()].sort()).toEqual([
      'Art/icon.png.import',
      'Scripts/Enemy.cs.uid',
      'Scripts/Player.cs.uid',
    ]);
    expect(snapshot.get('Scripts/Player.cs.uid')?.uid).toBe('uid://bplayer000001');
    expect(snapshot.get('Art/icon.png.import')?.uid).toBe('uid://bimport000001');
  });

  it('skips .godot, bin and obj', () => {
    write('.godot/imported/x.cs.uid', 'uid://bcache0000001\n');
    write('bin/Debug/x.cs.uid', 'uid://bbin000000001\n');
    write('obj/x.cs.uid', 'uid://bobj000000001\n');
    write('Scripts/obj/Nested.cs.uid', 'uid://bnested000001\n');

    expect([...snapshotUids(project).keys()].some(path => /(^|\/)(\.godot|bin|obj)\//.test(path))).toBe(false);
  });

  it('returns an empty snapshot for a folder that does not exist', () => {
    expect(snapshotUids(join(project, 'missing')).size).toBe(0);
  });
});

describe('restoreUids', () => {
  it('reports nothing when the run changed nothing', () => {
    const before = snapshotUids(project);
    expect(restoreUids(project, before)).toEqual({ created: [], restored: [] });
  });

  it('puts back a .uid whose value changed', () => {
    const before = snapshotUids(project);
    write('Scripts/Player.cs.uid', 'uid://brerolled0001\n');

    expect(restoreUids(project, before).restored).toEqual(['Scripts/Player.cs.uid']);
    expect(read('Scripts/Player.cs.uid')).toBe('uid://bplayer000001\n');
  });

  it('puts back a .uid that vanished while its source file stayed', () => {
    const before = snapshotUids(project);
    unlinkSync(join(project, 'Scripts/Enemy.cs.uid'));

    expect(restoreUids(project, before).restored).toEqual(['Scripts/Enemy.cs.uid']);
    expect(read('Scripts/Enemy.cs.uid')).toBe('uid://benemy0000001\n');
  });

  it('leaves a sidecar alone when its source file went too', () => {
    const before = snapshotUids(project);
    unlinkSync(join(project, 'Scripts/Enemy.cs'));
    unlinkSync(join(project, 'Scripts/Enemy.cs.uid'));

    expect(restoreUids(project, before).restored).toEqual([]);
    expect(existsSync(join(project, 'Scripts/Enemy.cs.uid'))).toBe(false);
  });

  it('puts back a whole .import whose uid changed', () => {
    const before = snapshotUids(project);
    write('Art/icon.png.import', IMPORT_TEXT.replace('bimport000001', 'brerolled0002').replace('mode=0', 'mode=2'));

    expect(restoreUids(project, before).restored).toEqual(['Art/icon.png.import']);
    expect(read('Art/icon.png.import')).toBe(IMPORT_TEXT);
  });

  it('puts back an .import that vanished while its source file stayed', () => {
    const before = snapshotUids(project);
    unlinkSync(join(project, 'Art/icon.png.import'));

    expect(restoreUids(project, before).restored).toEqual(['Art/icon.png.import']);
    expect(read('Art/icon.png.import')).toBe(IMPORT_TEXT);
  });

  it('keeps an .import edit that leaves the uid alone', () => {
    const before = snapshotUids(project);
    const edited = IMPORT_TEXT.replace('mode=0', 'mode=2');
    write('Art/icon.png.import', edited);

    expect(restoreUids(project, before).restored).toEqual([]);
    expect(read('Art/icon.png.import')).toBe(edited);
  });

  it('lists sidecars the run created', () => {
    const before = snapshotUids(project);
    write('Scripts/New.cs', 'class New {}');
    write('Scripts/New.cs.uid', 'uid://bnew000000001\n');
    write('Art/new.png', 'png');
    write('Art/new.png.import', IMPORT_TEXT);

    expect(restoreUids(project, before)).toEqual({
      created: ['Art/new.png.import', 'Scripts/New.cs.uid'],
      restored: [],
    });
  });

  it('does not write over a sidecar that declared no uid before', () => {
    write('Art/readme.txt', 'text');
    write('Art/readme.txt.import', '[remap]\nimporter="keep"\n');
    const before = snapshotUids(project);
    write('Art/readme.txt.import', '[remap]\nimporter="keep"\nuid="uid://bkeep00000001"\n');

    expect(restoreUids(project, before).restored).toEqual([]);
  });
});

describe('guardUids', () => {
  it('restores after a run that resolves and hands back its value', async () => {
    let report: UidReport | undefined;
    const value = await guardUids(project, async () => {
      write('Scripts/Player.cs.uid', 'uid://brerolled0001\n');
      return 42;
    }, r => { report = r; });

    expect(value).toBe(42);
    expect(report?.restored).toEqual(['Scripts/Player.cs.uid']);
    expect(read('Scripts/Player.cs.uid')).toBe('uid://bplayer000001\n');
  });

  it('restores after a run that throws and lets the error through', async () => {
    let report: UidReport | undefined;
    await expect(guardUids(project, async () => {
      unlinkSync(join(project, 'Scripts/Enemy.cs.uid'));
      throw new Error('build failed');
    }, r => { report = r; })).rejects.toThrow('build failed');

    expect(report?.restored).toEqual(['Scripts/Enemy.cs.uid']);
    expect(existsSync(join(project, 'Scripts/Enemy.cs.uid'))).toBe(true);
  });
});
