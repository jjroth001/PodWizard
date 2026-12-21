import { setSetting } from '@/db/settings';
import { testDb } from '@/db/testing';

import {
  backupsToRemove,
  extractBackupName,
  folderName,
  isBackupDue,
  writeAutoBackup,
} from './auto-backup';

type MockEntry = {
  name: string;
  uri: string;
  content: string;
  deleted: boolean;
};

const mockStore = {
  entries: [] as MockEntry[],
  failOnWrite: false,
  failOnVerify: false,
};

jest.mock('expo-file-system', () => {
  class MockFile {
    name: string;
    uri: string;
    private entry?: MockEntry;

    constructor(name: string, uri?: string, entry?: MockEntry) {
      this.name = name;
      this.uri = uri ?? name;
      this.entry = entry;
    }

    get exists() {
      return this.entry ? !this.entry.deleted : false;
    }

    get size() {
      return this.entry ? this.entry.content.length : 0;
    }

    async text() {
      if (mockStore.failOnVerify) return 'corrupted';
      return this.entry?.content ?? '';
    }

    write(content: string) {
      if (mockStore.failOnWrite) throw new Error('disk full');
      if (this.entry) this.entry.content = content;
    }

    open() {
      if (mockStore.failOnWrite) throw new Error('disk full');
      return {
        writeBytes: (bytes: Uint8Array) => {
          if (this.entry) this.entry.content = new TextDecoder().decode(bytes);
        },
        close: () => {},
      };
    }

    delete() {
      if (this.entry) this.entry.deleted = true;
    }
  }

  class MockDirectory {
    uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    list() {
      return mockStore.entries.filter((e) => !e.deleted).map((e) => new MockFile(e.name, e.uri, e));
    }
    createFile(name: string) {
      const entry: MockEntry = { name, uri: `${this.uri}/${name}`, content: '', deleted: false };
      mockStore.entries.push(entry);
      return new MockFile(name, entry.uri, entry);
    }
  }

  return { Directory: MockDirectory, File: MockFile, FileMode: { Truncate: 'wt' } };
});

const DAY = 24 * 60 * 60 * 1000;

describe('isBackupDue', () => {
  const now = 100 * DAY;
  it('is never due when off', () => {
    expect(isBackupDue('off', null, now)).toBe(false);
  });
  it('is due straight away the first time', () => {
    expect(isBackupDue('daily', null, now)).toBe(true);
  });
  it('waits a day or a week, give or take a couple of hours', () => {
    expect(isBackupDue('daily', now - 23 * 60 * 60 * 1000, now)).toBe(true);
    expect(isBackupDue('daily', now - 12 * 60 * 60 * 1000, now)).toBe(false);
    expect(isBackupDue('weekly', now - 3 * DAY, now)).toBe(false);
    expect(isBackupDue('weekly', now - 7 * DAY, now)).toBe(true);
  });
});

describe('extractBackupName', () => {
  it('extracts backup filenames from plain names, SAF prefixes, and encoded URIs', () => {
    expect(extractBackupName('podwizard-backup-2026-12-20.json')).toBe(
      'podwizard-backup-2026-12-20.json',
    );
    expect(extractBackupName('primary:Nextcloud/Caster/podwizard-backup-2026-12-20.json')).toBe(
      'podwizard-backup-2026-12-20.json',
    );
    expect(
      extractBackupName('raw:/storage/emulated/0/Download/caster-backup-2026-12-20.json'),
    ).toBe('caster-backup-2026-12-20.json');
    expect(
      extractBackupName(
        'content://com.android.externalstorage.documents/tree/primary%3ANextcloud%2FCaster/document/primary%3ANextcloud%2FCaster%2Fpodwizard-backup-2026-12-20.json',
      ),
    ).toBe('podwizard-backup-2026-12-20.json');
    expect(extractBackupName('primary%3ACaster%2Fholiday-photo.jpg')).toBe('holiday-photo.jpg');
  });
});

describe('backupsToRemove', () => {
  it('keeps the newest automatic backups and ignores other files', () => {
    const names = [
      'caster-backup-2031-03-01.json',
      'caster-backup-2031-03-04.json',
      'caster-backup-2031-03-02.json',
      'caster-backup-2031-03-03.json',
      'holiday-photo.jpg',
    ];
    expect(backupsToRemove(names, 2)).toEqual([
      'caster-backup-2031-03-02.json',
      'caster-backup-2031-03-01.json',
    ]);
  });

  it('tidies backups from before the rename along with new ones', () => {
    expect(
      backupsToRemove(
        [
          'caster-backup-2031-03-01.json',
          'podwizard-backup-2031-03-03.json',
          'caster-backup-2031-03-02.json',
        ],
        2,
      ),
    ).toEqual(['caster-backup-2031-03-01.json']);
  });
});

describe('folderName', () => {
  it('shows the path of a picked folder', () => {
    expect(
      folderName(
        'content://com.android.externalstorage.documents/tree/primary%3ANextcloud%2FCaster',
      ),
    ).toBe('Nextcloud/Caster');
  });
});

describe('writeAutoBackup', () => {
  beforeEach(() => {
    mockStore.entries = [];
    mockStore.failOnWrite = false;
    mockStore.failOnVerify = false;
  });

  it('overwrites an existing SAF backup for today and cleans up duplicates/old files only after verification', async () => {
    const { db } = testDb();
    await setSetting(db, 'autoBackupFolder', 'content://tree/primary%3ABackups');
    const today = `podwizard-backup-${new Date().toISOString().slice(0, 10)}.json`;
    mockStore.entries = [
      {
        name: `primary%3ABackups%2F${today}`,
        uri: `content://tree/primary%3ABackups/document/primary%3ABackups%2F${today}`,
        content: '{"stale":true,"extra":"padding"}',
        deleted: false,
      },
      {
        name: `primary%3ABackups%2F${today}`,
        uri: `content://tree/primary%3ABackups/document/primary%3ABackups%2F${today}_dup`,
        content: '{"dup":true}',
        deleted: false,
      },
      ...Array.from({ length: 7 }, (_, i) => {
        const d = `podwizard-backup-2020-01-0${i + 1}.json`;
        return {
          name: `primary:Backups/${d}`,
          uri: `content://tree/primary%3ABackups/document/primary%3ABackups%2F${d}`,
          content: '{}',
          deleted: false,
        };
      }),
    ];

    const ok = await writeAutoBackup(db);
    expect(ok).toBe(true);
    const active = mockStore.entries.filter((e) => !e.deleted);
    expect(active).toHaveLength(7);
    expect(JSON.parse(active[0].content).app).toBe('Pod Wizard');
    expect(active.some((e) => e.name.includes('2020-01-01'))).toBe(false);
  });

  it('does not delete old backups if writing or verifying the new backup fails', async () => {
    const { db } = testDb();
    await setSetting(db, 'autoBackupFolder', 'content://tree/primary%3ABackups');
    mockStore.failOnVerify = true;
    mockStore.entries = Array.from({ length: 8 }, (_, i) => {
      const d = `podwizard-backup-2020-01-0${i + 1}.json`;
      return { name: d, uri: d, content: '{}', deleted: false };
    });

    const ok = await writeAutoBackup(db);
    expect(ok).toBe(false);
    expect(
      mockStore.entries.filter((e) => !e.deleted && e.name.startsWith('podwizard-backup-2020')),
    ).toHaveLength(8);
  });
});
