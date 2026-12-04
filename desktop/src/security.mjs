import path from 'node:path';

function localURL(value, origin) {
  try {
    const url = new URL(value);
    if (url.origin !== origin || url.username || url.password || /%|\\/.test(url.pathname))
      return null;
    return url;
  } catch {
    return null;
  }
}

export function artifactURL(value, origin) {
  const url = localURL(value, origin);
  return (
    !!url && !url.search && !url.hash && /^\/artifacts\/[0-9a-f]{32}\/content$/.test(url.pathname)
  );
}

export function navigationURL(value, origin) {
  const url = localURL(value, origin);
  return (
    !!url &&
    ((['/app/', '/app/control/'].includes(url.pathname) && !url.search) ||
      artifactURL(value, origin))
  );
}

// A hand-off link to a registered site (packages/sites.json): https, no credentials, and the
// host is a listed domain or one of its subdomains. These open in the user's own browser.
const CLIPBOARD_WRITE = 'clipboard-sanitized-write';

export function externalURL(value, domains = []) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    const host = url.hostname.toLowerCase();
    return domains.some((d) => host === d || host.endsWith(`.${d}`)) ? url.href : null;
  } catch {
    return null;
  }
}

// Every API route the app may call, per method. Anything else is cancelled before it leaves
// the renderer; the backend still enforces roles, permissions and approvals on each call.
const ID = '[0-9a-f-]{36}'; // mission
const HEX = '[0-9a-f]{32}'; // approval, artifact
const KEY = '[A-Za-z0-9_-]{1,64}'; // action, standing mission, notification, reminder, site
const AGENT = '[a-z][a-z0-9_]*';
const WORKFLOW = '(?:developer|creator|student|exam-prep|food|home|mail|scheduler|shopping|trip)';
const route = (...paths) => new RegExp(`^/(?:${paths.join('|')})$`);
const ROUTES = {
  GET: route(
    'status',
    'overview',
    'memory',
    'missions',
    'roles',
    'agents',
    `(?:roles|agents)/${AGENT}`,
    `missions/${ID}(?:/(?:events|run|approvals|artifacts|progress|stream))?`,
    `approvals/${HEX}`,
    `artifacts/${HEX}(?:/content)?`,
    'actions',
    `actions/${KEY}`,
    'integrations/(?:health|events)',
    'notifications',
    'preferences',
    'reminders',
    'sites',
    `sites/${KEY}/assisted`,
    'standing-missions',
    'workflows/food/ingredients',
    'assistant/(?:status|suggestions|avatar-model|faqs|documents|conversations|unanswered|analytics)',
    `assistant/conversations/${ID}`,
    'accounts',
    'phone',
    'cart-bot',
    `cart-bot/missions/${ID}/plan`,
    `cart-bot/jobs/${KEY}`,
    `missions/${ID}/followups`,
  ),
  POST: route(
    'memory',
    'missions',
    'route',
    `workflows/${WORKFLOW}`,
    'workflows/food/suggest',
    'workflows/shopping/watch',
    `workflows/exam-prep/${ID}/apply`,
    `workflows/scheduler/${ID}/calendar`,
    `workflows/(?:home|mail)/${ID}/stage`,
    `missions/${ID}/(?:run|cancel|recover|tasks/${AGENT}/actions)`,
    `approvals/${HEX}/decision`,
    `actions/${KEY}/decision`,
    `notifications/${KEY}/read`,
    'standing-missions',
    'standing-missions/kill-all',
    'assistant/(?:ask|speak|feedback|handoff|faqs|documents|index/rebuild)',
    `assistant/unanswered/${ID}/resolve`,
    `standing-missions/${KEY}/(?:kill|trigger)`,
    'accounts/refresh',
    'phone/(?:unlink|test)',
    `cart-bot/missions/${ID}`,
    `missions/${ID}/followups/run`,
  ),
  PATCH: route(`standing-missions/${KEY}`),
  PUT: route(`sites/preferred/${KEY}`, `assistant/faqs/${ID}`),
  DELETE: route(
    `standing-missions/${KEY}`,
    `preferences/${AGENT}/${KEY}`,
    `reminders/${KEY}`,
    `sites/preferred/${KEY}`,
    `assistant/(?:faqs|documents)/${ID}`,
  ),
};
const ASSET = /^\/app\/(?:control\/)?assets\/[A-Za-z0-9._-]+$/;

export function requestAllowed(value, origin, method = 'GET', resourceType = 'xhr') {
  const url = localURL(value, origin);
  if (!url || !Object.hasOwn(ROUTES, method)) return false;
  if (resourceType === 'subFrame') return false;
  if (resourceType === 'mainFrame') return method === 'GET' && navigationURL(value, origin);
  if (method === 'GET' && ASSET.test(url.pathname)) return true;
  return ROUTES[method].test(url.pathname);
}

export function windowOptions(session, demo) {
  return {
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 620,
    show: false,
    title: demo ? 'AgentOS — Offline demo' : 'AgentOS',
    webPreferences: {
      session,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
      devTools: false,
    },
  };
}

export function secureWindow(window, session, origin, { domains = [], openExternal } = {}) {
  const contents = window.webContents;
  // Only writing text to the clipboard (an approved script or notes, to paste on a site).
  // Reading it, and every other permission, stays refused.
  session.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(permission === CLIPBOARD_WRITE),
  );
  session.setPermissionCheckHandler((_contents, permission) => permission === CLIPBOARD_WRITE);
  session.setDevicePermissionHandler(() => false);
  session.webRequest.onBeforeRequest((details, callback) =>
    callback({
      cancel: !requestAllowed(details.url, origin, details.method, details.resourceType),
    }),
  );
  contents.setWindowOpenHandler(({ url } = {}) => {
    // Never a new app window; registered site links go to the default browser instead.
    const target = openExternal && externalURL(url, domains);
    if (target) void Promise.resolve(openExternal(target)).catch(() => {});
    return { action: 'deny' };
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame || !navigationURL(event.url, origin)) event.preventDefault();
  });
  contents.on('will-redirect', (event, url) => {
    if (!navigationURL(event.url ?? url, origin)) event.preventDefault();
  });
  session.on('will-download', (event, item, source, frame) => {
    if (
      source !== contents ||
      frame !== contents.mainFrame ||
      !item.getURLChain().length ||
      !item.getURLChain().every((url) => artifactURL(url, origin))
    ) {
      event.preventDefault();
      return;
    }
    // No setSavePath: Electron must ask the user where to save every download.
    const filename = path
      .basename(item.getFilename().replaceAll('\\', '/'))
      .replace(/[^A-Za-z0-9._ -]/g, '_')
      .slice(0, 121);
    item.setSaveDialogOptions({
      title: 'Save verified AgentOS artifact',
      defaultPath: filename || 'artifact.txt',
    });
  });
}
