import { app, BrowserWindow, session, dialog, shell } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { OwnedBackend, prerequisites } from './backend.mjs';
import { secureWindow, windowOptions } from './security.mjs';
import { installShell } from './shell.mjs';

// Keep in step with ALLOWED in frontend/control/src/lib/approvalSites.ts.
const APPROVAL_SITES = [
  'github.com',
  'booking.com',
  'mail.google.com',
  'calendar.google.com',
  'studio.youtube.com',
  'docs.google.com',
  'amazon.in',
  'flipkart.com',
  'croma.com',
  'reliancedigital.in',
  'vijaysales.com',
  'tatacliq.com',
];

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        root: {
          type: 'string',
          default: fileURLToPath(new URL('../../', import.meta.url)),
        },
        port: { type: 'string', default: '8000' },
        demo: { type: 'boolean', default: false },
      },
      strict: true,
    });
    const python = await prerequisites(values.root);
    const backend = new OwnedBackend({
      root: values.root,
      python,
      port: Number(values.port),
      demo: values.demo,
    });
    // Registered hand-off sites (Blinkit, Zepto, ...) and the sites an approved result opens
    // on (Gmail, Calendar, Docs, YouTube Studio, Booking.com, the stores product search
    // reads) open in the user's default browser. Everything else stays blocked.
    let domains = [...APPROVAL_SITES];
    try {
      const registry = JSON.parse(
        await readFile(path.join(values.root, 'packages', 'sites.json'), 'utf8'),
      );
      domains = domains.concat(
        registry.sites
          .map((s) => String(s.domain ?? '').toLowerCase())
          .filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)),
      );
    } catch {
      /* No registry: links stay blocked, as before. */
    }
    installShell({
      external: { domains, openExternal: (url) => shell.openExternal(url) },
      app,
      BrowserWindow,
      session,
      dialog,
      backend,
      demo: values.demo,
      secureWindow,
      windowOptions,
      lockAcquired: true,
    });
  } catch {
    await app.whenReady();
    dialog.showErrorBox(
      'AgentOS desktop prerequisites',
      'Run from the AgentOS checkout. Install backend and desktop dependencies, build the frontend, and use a valid port. See docs/desktop.md.',
    );
    app.quit();
  }
}
