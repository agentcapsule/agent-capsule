import {expect, test} from 'bun:test';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {scripts} from '../package.json';
import {portable, posixGroups, testFiles, units, windowsGroups, windowsIdentity, windowsOffline} from '../scripts/test-suites.ts';

test('each PR group has a local command and check:pr runs all five after static checks', () => {
  const commands = Object.keys(posixGroups).map(mode => {
    const name = mode === '--quality' ? 'check:quality' : 'test:' + mode.slice(2);
    expect(scripts[name as keyof typeof scripts]).toEndWith('bun scripts/test.ts ' + mode);
    return 'bun run ' + name;
  });
  expect(scripts['check:quality']).toStartWith('bun run check:static && ');
  expect(scripts['check:pr']).toBe(commands.join(' && '));
});

test('PR tests exist and run once per host, including filtered Windows suites', () => {
  for (const groups of [Object.values(posixGroups), [...Object.values(windowsGroups), windowsIdentity.cases, windowsOffline.cases]]) {
    const files = testFiles(groups.flat());
    expect(new Set(files).size).toBe(files.length);
    for (const file of files) expect(existsSync(join(import.meta.dir, file)), file).toBe(true);
  }
  expect(windowsIdentity.cases).toEqual(['stream-files', 'session-stream', 'stat-cache']);
  expect(windowsIdentity.pattern).toContain('source file identity checks');
  expect(windowsOffline.cases).toEqual(['t3code-receiver', 'regression-corpus']);
  const offline = new RegExp(windowsOffline.pattern);
  expect('T3 offline pi publishes a resumable codex log').toMatch(offline);
  expect('RC-003 Codex JS shell and chunk frames appear only in the pi native tool lane').toMatch(offline);
  expect('RC-003 Codex JS shell and chunk frames appear only in the pi-roam native tool lane').toMatch(offline);
  expect('RC-001/007 codex in-place move leaves unreadable workspace and unavailable Git untouched').toMatch(offline);
  expect('RC-003 Codex JS shell and chunk frames appear only in the claude native tool lane').not.toMatch(offline);
});

test('the portable corpus, storage integrity checks and History regressions stay in regular PRs', () => {
  expect(posixGroups['--quality']).toContain('harness-adapters');
  expect(windowsGroups['--quality']).toEqual(units);
  for (const groups of [posixGroups, windowsGroups]) {
    expect(groups['--quality']).toContain('pi-roam-durable');
    expect(groups['--history']).toEqual(expect.arrayContaining(['pi-history', 'pi-roam-history']));
    expect(groups['--core']).toEqual(expect.arrayContaining(['graph-seal', 'store-maintenance', 'sharing-store']));
    expect(groups['--migration']).toEqual(expect.arrayContaining(['indexed-migration', 'migration-paths', 'chat-surface-matrix']));
    expect(groups['--platform']).toEqual(expect.arrayContaining(['windows-sessions', 'windows-rebuild']));
  }
  expect(portable).toContain('chat-surface-matrix');
  expect(posixGroups['--migration']).toEqual(expect.arrayContaining(portable));
  expect(posixGroups['--history']).toEqual(expect.arrayContaining([
    'history-collect', 'history-search', 'history-read', 'history-transfer', 'history-office',
  ]));
});
