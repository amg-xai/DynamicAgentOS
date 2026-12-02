import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  artifactURL,
  externalURL,
  navigationURL,
  requestAllowed,
  secureWindow,
  windowOptions,
} from '../src/security.mjs';

const origin = 'http://127.0.0.1:8767';

test('graphic previews use verified local PNG content without widening image origins', () => {
  const content = `${origin}/artifacts/${'a'.repeat(32)}/content`;
  assert.ok(requestAllowed(content, origin, 'GET', 'image'));
  assert.ok(artifactURL(content, origin));
  for (const url of [
    'https://example.com/thumbnail.png',
    'file:///thumbnail.png',
    'data:image/svg+xml,<svg/>',
    'data:image/png;base64,AAAA',
  ])
    assert.equal(requestAllowed(url, origin, 'GET', 'image'), false, url);
  assert.equal(artifactURL(`${content}?remote=1`, origin), false);
});
const artifact = `${origin}/artifacts/${'a'.repeat(32)}/content`;
test('exact local navigation and artifact downloads; no remote, encoded, or privileged schemes', () => {
  assert.ok(navigationURL(`${origin}/app/#section`, origin));
  assert.ok(artifactURL(artifact, origin));
  for (const url of [
    'https://example.com/app/',
    'file:///app/',
    `${origin}/docs`,
    `${origin}/app/?remote=1`,
    `${origin}/artifacts/${'a'.repeat(32)}/content?x=1`,
    'http://localhost:8767/app/',
    'http://user@127.0.0.1:8767/app/',
    `${origin}/app/%2e%2e/status`,
    'javascript:alert(1)',
  ])
    assert.equal(navigationURL(url, origin), false, url);
  assert.ok(requestAllowed(`${origin}/app/assets/index-A1.js`, origin, 'GET', 'script'));
  const mission = '12345678-1234-1234-1234-123456789abc';
  assert.ok(requestAllowed(`${origin}/missions/${mission}/tasks/quiz/actions`, origin, 'POST'));
  assert.ok(requestAllowed(`${origin}/missions?limit=100&offset=0`, origin));
  assert.ok(
    requestAllowed(
      `${origin}/missions?query=older&role_id=student&status=WAITING_APPROVAL`,
      origin,
    ),
  );
  assert.ok(requestAllowed(`${origin}/approvals/${'a'.repeat(32)}/decision`, origin, 'POST'));
  assert.ok(requestAllowed(`${origin}/workflows/student`, origin, 'POST'));
  assert.ok(requestAllowed(`${origin}/overview`, origin));
  assert.equal(requestAllowed(`${origin}/overview`, origin, 'POST'), false);
  assert.equal(requestAllowed(`${origin}/overview/extra`, origin), false);
  assert.equal(requestAllowed('https://example.com/overview', origin), false);
  for (const [url, method, type] of [
    [`${origin}/docs`, 'GET', 'mainFrame'],
    [`${origin}/status`, 'DELETE', 'xhr'],
    [`${origin}/app/`, 'GET', 'subFrame'],
    ['https://example.com/script.js', 'GET', 'script'],
    [`${origin}/workflows/unknown`, 'POST', 'xhr'],
  ])
    assert.equal(requestAllowed(url, origin, method, type), false);
});

test('Mission Control: its own page, assets and API routes, and nothing wider', () => {
  const mission = '12345678-1234-1234-1234-123456789abc';
  assert.ok(navigationURL(`${origin}/app/control/#/deck`, origin));
  assert.equal(navigationURL(`${origin}/app/control/?x=1`, origin), false);
  assert.equal(navigationURL(`${origin}/app/control/assets/x.js`, origin), false);
  assert.ok(requestAllowed(`${origin}/app/control/`, origin, 'GET', 'mainFrame'));
  assert.ok(requestAllowed(`${origin}/app/control/assets/index-A1.js`, origin, 'GET', 'script'));
  assert.ok(requestAllowed(`${origin}/app/control/assets/font-x.woff2`, origin, 'GET', 'font'));
  for (const [path, method] of [
    [`/missions/${mission}/progress`, 'GET'],
    [`/missions/${mission}/stream?after=3`, 'GET'],
    ['/actions?mission_id=x&status=PENDING', 'GET'],
    ['/integrations/health', 'GET'],
    ['/standing-missions', 'GET'],
    ['/route', 'POST'],
    ['/workflows/trip', 'POST'],
    [`/workflows/home/${mission}/stage`, 'POST'],
    ['/actions/abc-123/decision', 'POST'],
    ['/standing-missions/s1/kill', 'POST'],
    ['/standing-missions/s1', 'PATCH'],
    ['/standing-missions/s1', 'DELETE'],
    ['/sites/preferred/groceries', 'PUT'],
    ['/preferences/home/allowed_entities', 'DELETE'],
  ])
    assert.ok(requestAllowed(`${origin}${path}`, origin, method), `${method} ${path}`);
  for (const [path, method] of [
    ['/status', 'DELETE'],
    ['/missions', 'PATCH'],
    ['/workflows/unknown', 'POST'],
    ['/standing-missions/../status', 'DELETE'],
    ['/hooks/standing/s1', 'POST'], // webhooks are for other machines, never the app
    ['/docs', 'GET'],
    ['/status', 'toString'],
    ['/status', 'CONNECT'],
  ])
    assert.equal(requestAllowed(`${origin}${path}`, origin, method), false, `${method} ${path}`);
});

test('window has no renderer privilege bridge and preserves sandbox/web security', () => {
  const options = windowOptions({}, true);
  assert.equal(options.webPreferences.nodeIntegration, false);
  assert.equal(options.webPreferences.contextIsolation, true);
  assert.equal(options.webPreferences.sandbox, true);
  assert.equal(options.webPreferences.webSecurity, true);
  assert.equal(options.webPreferences.webviewTag, false);
  assert.equal(options.webPreferences.preload, undefined);
  assert.equal(options.webPreferences.allowRunningInsecureContent, false);
  assert.match(options.title, /Offline demo/);
});

test('session refuses permissions, popups, subframes, remote requests, and unsafe downloads', () => {
  const session = new EventEmitter();
  const contents = new EventEmitter();
  contents.mainFrame = {};
  session.setPermissionRequestHandler = (fn) => (session.request = fn);
  session.setPermissionCheckHandler = (fn) => (session.check = fn);
  session.setDevicePermissionHandler = (fn) => (session.device = fn);
  session.webRequest = {
    onBeforeRequest(fn) {
      this.check = fn;
    },
  };
  contents.setWindowOpenHandler = (fn) => (contents.popup = fn);
  secureWindow({ webContents: contents }, session, origin);
  let permission;
  session.request(null, 'camera', (value) => (permission = value));
  assert.equal(permission, false);
  session.request(null, 'clipboard-read', (value) => (permission = value));
  assert.equal(permission, false);
  // The one exception: writing text to the clipboard (approved text to paste on a site).
  session.request(null, 'clipboard-sanitized-write', (value) => (permission = value));
  assert.equal(permission, true);
  assert.equal(session.check(null, 'clipboard-sanitized-write'), true);
  assert.equal(session.check(null, 'clipboard-read'), false);
  assert.equal(session.check(), false);
  assert.equal(session.device(), false);
  assert.deepEqual(contents.popup(), { action: 'deny' });
  let cancelled = false;
  const event = {
    preventDefault() {
      cancelled = true;
    },
    url: 'https://example.com',
    isMainFrame: true,
  };
  contents.emit('will-frame-navigate', event);
  assert.ok(cancelled);
  cancelled = false;
  contents.emit('will-redirect', event, 'https://example.com');
  assert.ok(cancelled);
  cancelled = false;
  contents.emit('will-attach-webview', event);
  assert.ok(cancelled);
  session.webRequest.check(
    { url: 'https://example.com', method: 'GET', resourceType: 'script' },
    (value) => assert.ok(value.cancel),
  );
  let dialogOptions;
  const item = {
    getURLChain: () => [artifact],
    getFilename: () => '../review.md',
    setSaveDialogOptions: (options) => (dialogOptions = options),
  };
  session.emit('will-download', event, item, contents, contents.mainFrame);
  assert.equal(dialogOptions.defaultPath, 'review.md');
  assert.equal(item.setSavePath, undefined); // Handler never silently chooses a full path.
  for (const [source, frame, chain] of [
    [{}, contents.mainFrame, [artifact]],
    [contents, {}, [artifact]],
    [contents, contents.mainFrame, ['https://example.com', artifact]],
  ]) {
    cancelled = false;
    dialogOptions = undefined;
    session.emit('will-download', event, { ...item, getURLChain: () => chain }, source, frame);
    assert.ok(cancelled);
    assert.equal(dialogOptions, undefined);
  }
});

test('registered site links open in the default browser; nothing else does', () => {
  const domains = ['blinkit.com', 'zepto.com'];
  assert.equal(
    externalURL('https://blinkit.com/s/?q=tomato', domains),
    'https://blinkit.com/s/?q=tomato',
  );
  assert.ok(externalURL('https://www.zepto.com/search?query=milk', domains));
  for (const url of [
    'http://blinkit.com/s/?q=x',
    'https://evilblinkit.com/',
    'https://blinkit.com.evil.com/',
    'https://user:pw@blinkit.com/',
    'https://blinkit.com:8443/',
    'javascript:alert(1)',
    'not a url',
  ])
    assert.equal(externalURL(url, domains), null, url);

  const session = new EventEmitter();
  const contents = new EventEmitter();
  session.setPermissionRequestHandler = () => {};
  session.setPermissionCheckHandler = () => {};
  session.setDevicePermissionHandler = () => {};
  session.webRequest = { onBeforeRequest() {} };
  contents.setWindowOpenHandler = (fn) => (contents.popup = fn);
  const opened = [];
  secureWindow({ webContents: contents }, session, origin, {
    domains,
    openExternal: (url) => opened.push(url),
  });
  assert.deepEqual(contents.popup({ url: 'https://blinkit.com/s/?q=paneer' }), { action: 'deny' });
  assert.deepEqual(contents.popup({ url: 'https://example.com/' }), { action: 'deny' });
  assert.deepEqual(opened, ['https://blinkit.com/s/?q=paneer']);
});

test('the FAQ assistant routes are allowed, and only those', () => {
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
  for (const [method, path] of [
    ['GET', '/assistant/status'],
    ['GET', '/assistant/avatar-model'],
    ['POST', '/assistant/ask'],
    ['POST', '/assistant/feedback'],
    ['POST', '/assistant/speak'],
    ['POST', '/assistant/index/rebuild'],
    ['GET', `/assistant/conversations/${id}`],
    ['PUT', `/assistant/faqs/${id}`],
    ['DELETE', `/assistant/documents/${id}`],
    ['POST', `/assistant/unanswered/${id}/resolve`],
  ])
    assert.ok(requestAllowed(`${origin}${path}`, origin, method), `${method} ${path}`);
  for (const [method, path] of [
    ['DELETE', '/assistant/status'],
    ['POST', '/assistant/anything'],
    ['GET', '/assistant/faqs/../../etc'],
  ])
    assert.equal(requestAllowed(`${origin}${path}`, origin, method), false, `${method} ${path}`);
});
