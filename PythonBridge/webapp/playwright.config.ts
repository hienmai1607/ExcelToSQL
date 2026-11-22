import {defineConfig} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const port = process.env.WORKBENCH_TEST_PORT || '5183';
// CI skips the known pre-existing failures listed in tests/quarantine.txt (QUARANTINE=1);
// local runs execute every test.
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const quarantined =
  process.env.QUARANTINE === '1'
    ? readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'tests', 'quarantine.txt'), 'utf8')
        .replace(/^﻿/, '')
        .split(/\r?\n/)
        .filter(line => line.trim() && !line.startsWith('#'))
        .map(line => line.split(' | ').slice(1).join(' | ').trim())
        // An empty title would match every test; such lines are ignored.
        .filter(title => title.length > 0)
        .map(title => escape(title) + '$')
    : [];

export default defineConfig({
  testDir: './tests',
  workers: 1,
  grepInvert: quarantined.length ? new RegExp(quarantined.join('|')) : undefined,
  use: {
    baseURL: 'http://127.0.0.1:' + port + '/workbench/',
    channel: 'chrome',
    headless: true,
    viewport: {width: 1920, height: 1080}
  },
  webServer: {
    command: 'npm.cmd run dev -- --port ' + port + ' --strictPort',
    url: 'http://127.0.0.1:' + port + '/workbench/',
    reuseExistingServer: false
  },
  reporter: 'list'
});
