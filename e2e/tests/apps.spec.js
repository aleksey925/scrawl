const {expect, test} = require('../support/test');

const {encodePath} = require('../support/env');
const {SHARED, removeFixture, shot, signIn, stays, switchCopy, writeFixture} = require('../support/helpers');
const text = require('../support/text');

const ROOT = 'e2e-apps';
const COUNTER = `${ROOT}/counter`;
const COUNTER_FILE = `${COUNTER}/index.html`;
const OTHER_FILE = `${ROOT}/other/index.html`;
const PLAIN_FOLDER = `${ROOT}/plain`;
const PLAIN_NOTE = `${PLAIN_FOLDER}/note.md`;
const OWN_WORKER = `${ROOT}/own-worker`;
const WAITING_WORKER = `${ROOT}/waiting-worker`;
const APP_HOST = /^app-[a-z2-7]{12}\.(scrawl\.)?localhost$/;
const APP_CACHE = 'scrawl-htmlapp';
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) '
    + 'Version/18.0 Safari/605.1.15';

function siteAt(base) {
    const prefix = `${base}${SHARED.routes.prefix()}`;
    return {
        base,
        prefix,
        doc: (file) => `${base}${SHARED.routes.doc(file)}`,
        run: (file) => `${prefix}/run/${encodePath(file)}`,
    };
}

const PLAIN = siteAt(SHARED.baseURL);
const SAME_SITE = siteAt(SHARED.baseURL.replace('127.0.0.1', 'scrawl.localhost'));
const LOCALHOST = siteAt(SHARED.baseURL.replace('127.0.0.1', 'localhost'));
const NETWORK_HOST = 'scrawl.lan';
const NETWORK = siteAt(SHARED.baseURL.replace('127.0.0.1', NETWORK_HOST));

function counterPage(title = 'Counter') {
    return [
        '<!doctype html>',
        '<html><head><meta charset="utf-8"><link rel="stylesheet" href="/style.css"></head><body>',
        `<h1 id="title">${title}</h1>`,
        '<p>Starts: <span id="count"></span></p>',
        '<p>Note: <span id="note">waiting</span></p>',
        '<input id="field" type="text">',
        '<a id="page2" href="/page2.html">Page 2</a>',
        '<script>',
        'const starts = Number(localStorage.getItem("starts") || 0) + 1;',
        'localStorage.setItem("starts", String(starts));',
        'document.getElementById("count").textContent = String(starts);',
        'fetch("/notes.md").then((r) => { document.getElementById("note").textContent = String(r.status); },',
        '  () => { document.getElementById("note").textContent = "failed"; });',
        '</script>',
        '</body></html>',
        '',
    ].join('\n');
}

function seedCounter() {
    removeFixture(ROOT, SHARED);
    writeFixture(COUNTER_FILE, counterPage(), SHARED);
    writeFixture(`${COUNTER}/page2.html`, '<!doctype html><h1 id="title">Page two</h1>\n', SHARED);
    writeFixture(`${COUNTER}/style.css`, 'body { font-family: sans-serif; }\n', SHARED);
    writeFixture(`${COUNTER}/notes.md`, '# A note the app must not read\n', SHARED);
}

const WORKER_PAGE = [
    '<!doctype html>',
    '<h1 id="title">Own worker</h1>',
    '<script>navigator.serviceWorker.register("/sw.js", {scope: "/"});</script>',
    '',
].join('\n');

function workerScript(skipWaiting) {
    return [
        skipWaiting ? 'self.addEventListener("install", (e) => e.waitUntil(self.skipWaiting()));' : '',
        'self.addEventListener("fetch", () => {});',
        '',
    ].join('\n');
}

function appFrame(page) {
    return page.frameLocator('[data-testid=run-frame]');
}

function frameOf(page) {
    return page.frames().find((frame) => {
        try {
            return APP_HOST.test(new URL(frame.url()).hostname);
        } catch {
            return false;
        }
    });
}

async function liveFrame(page) {
    await expect.poll(() => frameOf(page) !== undefined).toBe(true);
    return frameOf(page);
}

async function openFile(page, site, file) {
    await page.goto(site.doc(file));
    await page.waitForLoadState('networkidle');
}

async function run(page, site, file, title) {
    await openFile(page, site, file);
    await page.getByTestId('file-run').click();
    await expect(page.getByTestId('run-frame')).toBeVisible();
    await expect(appFrame(page).locator('#title')).toHaveText(title);
    return liveFrame(page);
}

async function runInTab(context, button) {
    const [tab] = await Promise.all([context.waitForEvent('page'), button.click()]);
    await expect(tab.locator('#title')).toHaveText('Counter');
    expect(new URL(tab.url()).hostname).toMatch(APP_HOST);
    return tab;
}

async function setCopy(page, on) {
    await switchCopy(page, on);
    if (on) {
        await expect(page.getByTestId('space-menu-offline-status')).toContainText(text.offline.updated, {timeout: 60_000});
    }
    await page.keyboard.press('Escape');
}

async function copyOn(page, site) {
    await signIn(page, {baseURL: site.base, from: SHARED.routes.doc(COUNTER_FILE)});
    await setCopy(page, true);
}

function kept(frame, key) {
    return frame.evaluate(async ([name, path]) => {
        if (!(await caches.has(name))) {
            return false;
        }
        return (await (await caches.open(name)).match(path)) !== undefined;
    }, [APP_CACHE, key]);
}

function hasAppCache(frame) {
    return frame.evaluate((name) => caches.has(name), APP_CACHE);
}

function keptText(frame, key) {
    return frame.evaluate(async ([name, path]) => {
        const stored = await caches.match(path, {cacheName: name});
        return stored === undefined ? undefined : stored.text();
    }, [APP_CACHE, key]);
}

function rootWorker(frame) {
    return frame.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration('/');
        const script = (worker) => (worker === null ? null : new URL(worker.scriptURL).pathname);
        return registration === undefined ? null : {
            active: script(registration.active),
            waiting: script(registration.waiting),
        };
    });
}

function frameFetch(frame, path) {
    return frame.evaluate(async (target) => {
        try {
            const res = await fetch(target);
            return {status: res.status, text: await res.text(), policy: res.headers.get('content-security-policy')};
        } catch {
            return {status: 0, text: '', policy: null};
        }
    }, path);
}

function scrawl401() {
    return {status: 401, headers: {'App-Name': 'scrawl', 'Content-Type': 'text/plain'}, body: 'expired'};
}

async function keptFolder(page, site) {
    const frame = await run(page, site, COUNTER_FILE, 'Counter');
    await expect.poll(() => kept(frame, '/page2.html'), {timeout: 20_000}).toBe(true);
    return frame;
}

test.describe('html apps', () => {
    test.describe.configure({timeout: 120_000});

    test.beforeEach(() => {
        seedCounter();
    });

    test.afterAll(() => {
        removeFixture(ROOT, SHARED);
    });

    test('runs an html file in a frame of its own origin', async ({page, context}) => {
        // arrange
        await signIn(page, {baseURL: PLAIN.base, from: SHARED.routes.doc(COUNTER_FILE)});

        // act & assert
        await run(page, PLAIN, COUNTER_FILE, 'Counter');
        await expect(page).toHaveURL(PLAIN.run(COUNTER_FILE));
        await expect(page.getByTestId('run-bar')).toBeVisible();
        await expect(page.getByTestId('run-name')).toHaveText(COUNTER.split('/').pop());
        const src = await page.getByTestId('run-frame').getAttribute('src');
        expect(new URL(src).hostname).toMatch(/^app-[a-z2-7]{12}\.localhost$/);
        const first = Number(await appFrame(page).locator('#count').textContent());
        await expect(appFrame(page).locator('#note')).toHaveText('404');
        await shot(page, 'apps-running');

        await page.reload();
        await expect(appFrame(page).locator('#count')).toHaveText(String(first + 1));

        await appFrame(page).locator('#page2').click();
        await expect(appFrame(page).locator('#title')).toHaveText('Page two');

        await page.getByTestId('run-back').click();
        await expect(page).toHaveURL(PLAIN.doc(COUNTER_FILE));

        await run(page, PLAIN, COUNTER_FILE, 'Counter');
        const [tab] = await Promise.all([
            context.waitForEvent('page'),
            page.getByTestId('run-open-outside').click(),
        ]);
        await tab.waitForLoadState();
        await expect.poll(() => new URL(tab.url()).hostname).toMatch(APP_HOST);
        await expect(tab.locator('#title')).toHaveText('Counter');
        await tab.close();
    });

    test('the frame lets an app write the clipboard but not read it', async ({page}) => {
        // arrange
        await signIn(page, {baseURL: PLAIN.base, from: SHARED.routes.doc(COUNTER_FILE)});
        const frame = await run(page, PLAIN, COUNTER_FILE, 'Counter');

        // act
        const allowed = await frame.evaluate(() => ({
            read: document.featurePolicy.allowsFeature('clipboard-read'),
            write: document.featurePolicy.allowsFeature('clipboard-write'),
            fullscreen: document.featurePolicy.allowsFeature('fullscreen'),
        }));

        // assert
        expect(allowed).toEqual({read: false, write: true, fullscreen: true});
    });

    test('the icons of the run bar sit as far from the two edges of the screen under a mouse', async ({page}) => {
        // arrange
        await signIn(page, {baseURL: PLAIN.base, from: SHARED.routes.doc(COUNTER_FILE)});

        // act
        await run(page, PLAIN, COUNTER_FILE, 'Counter');

        // assert
        const edge = (testId) => page.getByTestId(testId).evaluate((el) => {
            const icon = el.querySelector('svg').getBoundingClientRect();
            return [Math.round(icon.left), Math.round(window.innerWidth - icon.right)];
        });
        const [backLeft] = await edge('run-back');
        const [, openRight] = await edge('run-open-outside');
        expect(openRight).toBe(backLeft);
    });

    test('the way back of the run bar keeps its color under a mouse, as the reader\'s way up', async ({page}) => {
        // arrange
        await signIn(page, {baseURL: PLAIN.base, from: SHARED.routes.doc(COUNTER_FILE)});
        await run(page, PLAIN, COUNTER_FILE, 'Counter');
        const back = page.getByTestId('run-back');
        const color = await back.evaluate((el) => getComputedStyle(el).color);

        // act
        await back.hover();

        // assert
        await stays(() => back.evaluate((el) => getComputedStyle(el).color), color, 300);
    });

    test('a folder list runs an html file from its Run button and its menu', async ({page}) => {
        // arrange
        await signIn(page, {baseURL: PLAIN.base, from: SHARED.routes.dir(COUNTER)});
        const appRow = page.locator(`[data-testid=dir-row][data-path="${COUNTER_FILE}"]`);
        const styleRow = page.locator(`[data-testid=dir-row][data-path="${COUNTER}/style.css"]`);

        // act & assert
        await expect(appRow.getByTestId('dir-row-run')).toHaveText('Run');
        await expect(appRow.getByTestId('dir-row-run')).toHaveCSS('text-transform', 'uppercase');
        await expect(styleRow.getByTestId('dir-row-run')).toHaveCount(0);
        await shot(page, 'apps-run-button');
        await appRow.getByTestId('dir-row-run').click();
        await expect(page).toHaveURL(PLAIN.run(COUNTER_FILE));
        await expect(appFrame(page).locator('#title')).toHaveText('Counter');

        await page.getByTestId('run-back').click();
        await expect(page).toHaveURL(`${PLAIN.prefix}/doc/${encodePath(COUNTER)}/`);
        await appRow.click({button: 'right'});
        await page.getByTestId('tree-row-menu-run').click();
        await expect(page).toHaveURL(PLAIN.run(COUNTER_FILE));
        await expect(appFrame(page).locator('#title')).toHaveText('Counter');

        await page.getByTestId('run-back').click();
        await expect(page).toHaveURL(`${PLAIN.prefix}/doc/${encodePath(COUNTER)}/`);
        await styleRow.click({button: 'right'});
        await expect(page.getByTestId('tree-row-menu-open')).toBeVisible();
        await expect(page.getByTestId('tree-row-menu-run')).toHaveCount(0);
    });

    test('a folder with an index.html runs it from its Run button and its menu', async ({page}) => {
        // arrange
        writeFixture(PLAIN_NOTE, '# Plain\n', SHARED);
        await signIn(page, {baseURL: PLAIN.base, from: SHARED.routes.dir(ROOT)});
        const appRow = page.locator(`[data-testid=dir-row][data-path="${COUNTER}"]`);
        const plainRow = page.locator(`[data-testid=dir-row][data-path="${PLAIN_FOLDER}"]`);
        const list = `${PLAIN.prefix}/doc/${encodePath(ROOT)}/`;

        // act & assert
        await expect(appRow.getByTestId('dir-row-run')).toHaveText('Run');
        await expect(plainRow).toBeVisible();
        await expect(plainRow.getByTestId('dir-row-run')).toHaveCount(0);
        await shot(page, 'apps-folder-run-button');
        await appRow.getByTestId('dir-row-run').click();
        await expect(page).toHaveURL(PLAIN.run(COUNTER_FILE));
        await expect(appFrame(page).locator('#title')).toHaveText('Counter');
        await expect(page.getByTestId('run-name')).toHaveText(COUNTER.split('/').pop());

        await page.getByTestId('run-back').click();
        await expect(page).toHaveURL(list);
        await appRow.click({button: 'right'});
        await expect(page.getByTestId('tree-row-menu-dropdown').getByRole('menuitem'))
            .toHaveText(['Open', 'Run', 'Rename', 'Move to', 'Copy link', 'Delete']);
        await page.getByTestId('tree-row-menu-run').click();
        await expect(page).toHaveURL(PLAIN.run(COUNTER_FILE));
        await expect(appFrame(page).locator('#title')).toHaveText('Counter');

        await page.getByTestId('run-back').click();
        await expect(page).toHaveURL(list);
        await plainRow.click({button: 'right'});
        await expect(page.getByTestId('tree-row-menu-open')).toBeVisible();
        await expect(page.getByTestId('tree-row-menu-run')).toHaveCount(0);
        await page.keyboard.press('Escape');

        await appRow.getByTestId('dir-row-name').click();
        await expect(page).toHaveURL(`${PLAIN.prefix}/doc/${encodePath(COUNTER)}/`);
        const treeMenu = (name) => page.getByRole('menu', {name: `Actions for ${name}`});
        await page.locator(`[data-testid=tree-row][data-path="${COUNTER}"] [data-testid=tree-link]`).click({button: 'right'});
        await expect(treeMenu('counter').getByTestId('tree-row-menu-open')).toBeVisible();
        await expect(treeMenu('counter').getByTestId('tree-row-menu-run')).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(treeMenu('counter')).toHaveCount(0);

        await page.locator(`[data-testid=dir-row][data-path="${COUNTER}/page2.html"]`).getByTestId('dir-row-run').click();
        await expect(page.getByTestId('run-name')).toHaveText('page2.html');
    });

    test.describe('in Safari', () => {
        test.use({userAgent: SAFARI});

        test('runs an html file in a tab of its own from every Run', async ({page, context}) => {
            // arrange
            await signIn(page, {baseURL: PLAIN.base, from: SHARED.routes.doc(COUNTER_FILE)});
            const appRow = page.locator(`[data-testid=dir-row][data-path="${COUNTER_FILE}"]`);

            // act & assert
            await openFile(page, PLAIN, COUNTER_FILE);
            const fromFile = await runInTab(context, page.getByTestId('file-run'));
            await expect(page).toHaveURL(PLAIN.doc(COUNTER_FILE));
            const first = Number(await fromFile.locator('#count').textContent());
            await fromFile.close();

            await page.goto(`${PLAIN.base}${SHARED.routes.dir(COUNTER)}`);
            await page.waitForLoadState('networkidle');
            const fromRow = await runInTab(context, appRow.getByTestId('dir-row-run'));
            await expect(page).toHaveURL(`${PLAIN.prefix}/doc/${encodePath(COUNTER)}/`);
            await expect(fromRow.locator('#count')).toHaveText(String(first + 1));
            await fromRow.close();

            await appRow.click({button: 'right'});
            const fromMenu = await runInTab(context, page.getByTestId('tree-row-menu-run'));
            await expect(fromMenu.locator('#count')).toHaveText(String(first + 2));
            await fromMenu.close();
            await expect(page.getByTestId('run-frame')).toHaveCount(0);

            await page.goto(`${PLAIN.base}${SHARED.routes.dir(ROOT)}`);
            await page.waitForLoadState('networkidle');
            await page.locator(`[data-testid=dir-row][data-path="${COUNTER}"]`).click({button: 'right'});
            const fromFolder = await runInTab(context, page.getByTestId('tree-row-menu-run'));
            await expect(page).toHaveURL(`${PLAIN.prefix}/doc/${encodePath(ROOT)}/`);
            await expect(fromFolder.locator('#count')).toHaveText(String(first + 3));
            await fromFolder.close();
        });

        test('runs the kept app in a tab with no network', async ({page, context}) => {
            // arrange
            await copyOn(page, PLAIN);
            await openFile(page, PLAIN, COUNTER_FILE);
            const online = await runInTab(context, page.getByTestId('file-run'));
            await expect.poll(() => kept(online.mainFrame(), '/page2.html'), {timeout: 20_000}).toBe(true);
            const before = Number(await online.locator('#count').textContent());
            await online.close();

            // act
            await context.setOffline(true);
            await page.reload();
            const offline = await runInTab(context, page.getByTestId('file-run'));

            // assert
            await expect(offline.locator('#count')).toHaveText(String(before + 1));
            await offline.close();
            await context.setOffline(false);
        });

        test('a Run with no network of an app never run closes its tab and says why', async ({page, context}) => {
            // arrange
            await copyOn(page, PLAIN);
            await openFile(page, PLAIN, COUNTER_FILE);
            await context.setOffline(true);
            await page.reload();

            // act
            const [tab] = await Promise.all([context.waitForEvent('page'), page.getByTestId('file-run').click()]);

            // assert
            await expect.poll(() => tab.isClosed()).toBe(true);
            await expect(page.locator('[data-testid=toast][data-kind="warn"]')).toContainText(text.apps.noRecord);
            await context.setOffline(false);
        });
    });

    test('a Run at a network address over http opens a tab of its own, which closes on the 409 with a toast', async ({playwright}) => {
        // arrange
        const browser = await playwright.chromium.launch({channel: 'chromium', args: [`--host-resolver-rules=MAP ${NETWORK_HOST} 127.0.0.1`]});
        try {
            const context = await browser.newContext({viewport: {width: 1440, height: 900}});
            const page = await context.newPage();
            await signIn(page, {baseURL: NETWORK.base, from: SHARED.routes.doc(COUNTER_FILE)});
            await openFile(page, NETWORK, COUNTER_FILE);

            // act
            const [tab] = await Promise.all([context.waitForEvent('page'), page.getByTestId('file-run').click()]);

            // assert
            await expect.poll(() => tab.isClosed()).toBe(true);
            await expect(page.locator('[data-testid=toast][data-kind="error"]')).toContainText(text.apps.notHere);
            await expect(page).toHaveURL(NETWORK.doc(COUNTER_FILE));
            await expect(page.getByTestId('run-frame')).toHaveCount(0);
        } finally {
            await browser.close();
        }
    });

    test('runs an html file in the frame at localhost over http', async ({page}) => {
        // arrange
        await signIn(page, {baseURL: LOCALHOST.base, from: SHARED.routes.doc(COUNTER_FILE)});

        // act
        await run(page, LOCALHOST, COUNTER_FILE, 'Counter');

        // assert
        await expect(page).toHaveURL(LOCALHOST.run(COUNTER_FILE));
    });

    test('keeps the frame and its input through a lost network', async ({page, context}) => {
        // arrange
        await signIn(page, {baseURL: PLAIN.base, from: SHARED.routes.doc(COUNTER_FILE)});
        const frame = await run(page, PLAIN, COUNTER_FILE, 'Counter');
        await frame.evaluate(() => {
            window.scrawlMark = 'kept';
        });
        const field = appFrame(page).locator('#field');
        await field.fill('unsaved text');

        // act
        await context.setOffline(true);
        await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
        await context.setOffline(false);
        await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);

        // assert
        await stays(() => field.inputValue(), 'unsaved text', 1500);
        expect(await frame.evaluate(() => window.scrawlMark)).toBe('kept');
    });

    test('a cross-site frame is not kept offline, a tab of its own is', async ({page, context}) => {
        // arrange
        await copyOn(page, PLAIN);

        // act & assert
        const frame = await run(page, PLAIN, COUNTER_FILE, 'Counter');
        await expect(appFrame(page).locator('#note')).toHaveText('404');
        expect(await rootWorker(frame)).toBeNull();

        const [tab] = await Promise.all([
            context.waitForEvent('page'),
            page.getByTestId('run-open-outside').click(),
        ]);
        await expect(tab.locator('#title')).toHaveText('Counter');
        await expect.poll(async () => (await rootWorker(tab.mainFrame()))?.active).toBe('/__scrawl/sw.js');
        await expect.poll(() => kept(tab.mainFrame(), '/page2.html'), {timeout: 20_000}).toBe(true);
        await tab.close();

        await context.setOffline(true);
        await expect(page.getByTestId('run-open-outside')).toBeDisabled();
        await page.reload();
        await expect(page.getByTestId('run-needs-network')).toContainText(text.apps.notKept);
        await expect(page.getByTestId('run-open-outside')).toBeDisabled();
        await context.setOffline(false);
    });

    test('works offline with the copy on', async ({page, context}) => {
        // arrange
        writeFixture(OTHER_FILE, '<!doctype html><h1 id="title">Other</h1>\n', SHARED);
        await copyOn(page, SAME_SITE);
        await keptFolder(page, SAME_SITE);
        const before = Number(await appFrame(page).locator('#count').textContent());

        // act & assert
        await context.setOffline(true);
        await page.reload();
        await expect(appFrame(page).locator('#title')).toHaveText('Counter');
        await expect(appFrame(page).locator('#count')).toHaveText(String(before + 1));
        await appFrame(page).locator('#page2').click();
        await expect(appFrame(page).locator('#title')).toHaveText('Page two');
        await shot(page, 'apps-offline');
        const [tab] = await Promise.all([
            context.waitForEvent('page'),
            page.getByTestId('run-open-outside').click(),
        ]);
        await expect(tab.locator('#title')).toHaveText('Counter');
        await tab.close();

        await page.getByTestId('run-back').click();
        await expect(page).toHaveURL(SAME_SITE.doc(COUNTER_FILE));
        await page.getByTestId('file-run').click();
        await expect(appFrame(page).locator('#count')).toHaveText(String(before + 3));

        await page.goto(SAME_SITE.run(OTHER_FILE));
        await expect(page.getByTestId('run-needs-network')).toContainText(text.apps.noRecord);

        await context.setOffline(false);
        writeFixture(COUNTER_FILE, counterPage('Counter changed'), SHARED);
        await run(page, SAME_SITE, COUNTER_FILE, 'Counter changed');
        await context.setOffline(true);
        await page.reload();
        await expect(appFrame(page).locator('#title')).toHaveText('Counter changed');

        await context.setOffline(false);
        removeFixture(`${COUNTER}/page2.html`, SHARED);
        const frame = await run(page, SAME_SITE, COUNTER_FILE, 'Counter changed');
        expect((await frameFetch(frame, '/page2.html')).status).toBe(404);
        await expect.poll(() => kept(frame, '/page2.html')).toBe(false);
        await context.setOffline(true);
        expect(await frameFetch(frame, '/page2.html?x=1')).toMatchObject({status: 504, text: text.apps.missing});
        await context.setOffline(false);

        await openFile(page, SAME_SITE, COUNTER_FILE);
        await setCopy(page, false);
        const after = await run(page, SAME_SITE, COUNTER_FILE, 'Counter changed');
        await expect.poll(() => hasAppCache(after)).toBe(false);
        await expect.poll(() => rootWorker(after)).toBeNull();
    });

    test('a folder runs the app its file kept with no network', async ({page, context}) => {
        // arrange
        await copyOn(page, SAME_SITE);
        await keptFolder(page, SAME_SITE);
        const before = Number(await appFrame(page).locator('#count').textContent());
        await page.goto(`${SAME_SITE.base}${SHARED.routes.dir(ROOT)}`);
        await page.waitForLoadState('networkidle');

        // act
        await context.setOffline(true);
        await page.reload();
        await page.locator(`[data-testid=dir-row][data-path="${COUNTER}"]`).getByTestId('dir-row-run').click();

        // assert
        await expect(page).toHaveURL(SAME_SITE.run(COUNTER_FILE));
        await expect(appFrame(page).locator('#count')).toHaveText(String(before + 1));
        await context.setOffline(false);
    });

    test('keeps one copy of a file whatever its url', async ({page, context}) => {
        // arrange
        writeFixture(`${COUNTER}/a .html`, '<!doctype html><h1 id="title">space</h1>\n', SHARED);
        writeFixture(`${COUNTER}/a%20.html`, '<!doctype html><h1 id="title">percent</h1>\n', SHARED);
        writeFixture(`${COUNTER}/sub/index.html`, '<!doctype html><h1 id="title">sub</h1>\n', SHARED);
        await copyOn(page, SAME_SITE);

        // act & assert
        const frame = await keptFolder(page, SAME_SITE);
        await expect.poll(() => kept(frame, '/sub/index.html')).toBe(true);
        await expect.poll(() => kept(frame, '/a%2520.html')).toBe(true);
        await expect.poll(() => kept(frame, '/a%20.html')).toBe(true);
        expect(await keptText(frame, '/index.html')).toContain('Counter');
        expect(await kept(frame, '/')).toBe(false);

        await context.setOffline(true);
        for (const target of ['/', '/index.html', '/index.html?v=2']) {
            expect((await frameFetch(frame, target)).text, target).toContain('Counter');
        }
        expect((await frameFetch(frame, '/page2.html?x=1')).text).toContain('Page two');
        expect((await frameFetch(frame, '/a%20.html')).text).toContain('space');
        expect((await frameFetch(frame, '/a%2520.html')).text).toContain('percent');
        for (const target of ['/sub', '/sub?v=2', '/sub/']) {
            expect((await frameFetch(frame, target)).text, target).toContain('sub');
        }
        expect((await frameFetch(frame, '/gone')).status).toBe(504);
        expect(await frame.evaluate(async () => {
            const res = await fetch('/page2.html', {headers: {Range: 'bytes=0-8'}});
            return {status: res.status, text: await res.text()};
        })).toEqual({status: 206, text: '<!doctype'});
        await context.setOffline(false);
    });

    test('a refresh cut short leaves nothing of another list', async ({page, context}) => {
        // arrange
        await copyOn(page, SAME_SITE);
        await keptFolder(page, SAME_SITE);
        writeFixture(`${COUNTER}/b1.txt`, 'one\n', SHARED);
        writeFixture(`${COUNTER}/b2.txt`, 'two\n', SHARED);
        await context.route(/app-.*\/b2\.txt$/, (route) => route.abort());

        // act & assert
        let frame = await run(page, SAME_SITE, COUNTER_FILE, 'Counter');
        await expect.poll(() => kept(frame, '/b1.txt'), {timeout: 20_000}).toBe(true);
        expect(await kept(frame, '/b2.txt')).toBe(false);
        await context.unroute(/app-.*\/b2\.txt$/);

        removeFixture(`${COUNTER}/b1.txt`, SHARED);
        removeFixture(`${COUNTER}/b2.txt`, SHARED);
        frame = await run(page, SAME_SITE, COUNTER_FILE, 'Counter');
        await expect.poll(() => kept(frame, '/b1.txt'), {timeout: 20_000}).toBe(false);
    });

    test('a late 401 of scrawl purges the files', async ({page, context}) => {
        // arrange
        await copyOn(page, SAME_SITE);
        let frame = await keptFolder(page, SAME_SITE);
        const before = Number(await appFrame(page).locator('#count').textContent());
        const held = {answered: false};
        await context.route(/app-.*\/style\.css$/, async (route) => {
            await new Promise((resolve) => setTimeout(resolve, 6000));
            held.answered = true;
            await route.fulfill(scrawl401());
        });

        // act
        await frame.evaluate(() => location.reload());

        // assert
        await expect(appFrame(page).locator('#count')).toHaveText(String(before + 1), {timeout: 10_000});
        expect(held.answered).toBe(false);
        frame = await liveFrame(page);
        await expect.poll(() => hasAppCache(frame), {timeout: 10_000}).toBe(false);
        await context.unroute(/app-.*\/style\.css$/);
    });

    test('a purge wins over a refresh in flight', async ({page, context}) => {
        // arrange
        await copyOn(page, SAME_SITE);
        await keptFolder(page, SAME_SITE);
        writeFixture(`${COUNTER}/page2.html`, '<!doctype html><h1 id="title">Page two changed</h1>\n', SHARED);
        writeFixture(`${COUNTER}/style.css`, 'body { color: inherit; }\n', SHARED);
        const held = {started: 0, answered: 0};
        await context.route(/app-.*\/page2\.html$/, async (route) => {
            held.started += 1;
            await new Promise((resolve) => setTimeout(resolve, 2000));
            await route.continue().catch(() => undefined);
            held.answered += 1;
        });
        await context.route(/app-.*\/style\.css$/, async (route) => {
            for (let waited = 0; held.started === 0 && waited < 10_000; waited += 20) {
                await new Promise((resolve) => setTimeout(resolve, 20));
            }
            await route.fulfill(scrawl401());
        });
        await openFile(page, SAME_SITE, COUNTER_FILE);

        // act
        await page.getByTestId('file-run').click();

        // assert
        const frame = await liveFrame(page);
        await expect.poll(() => held.started).toBeGreaterThan(0);
        await expect.poll(() => held.started - held.answered).toBe(0);
        await stays(() => hasAppCache(frame), false, 1000);
        await context.unroute(/app-.*\/page2\.html$/);
        await context.unroute(/app-.*\/style\.css$/);
    });

    test('off reaches a tab the old worker still answers', async ({page, context}) => {
        // arrange
        await copyOn(page, SAME_SITE);
        await keptFolder(page, SAME_SITE);
        const second = await context.newPage();
        const secondFrame = await run(second, SAME_SITE, COUNTER_FILE, 'Counter');
        await expect.poll(() => secondFrame.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? null))
            .toMatch(/\/__scrawl\/sw\.js$/);

        // act
        await openFile(page, SAME_SITE, COUNTER_FILE);
        await setCopy(page, false);
        await run(page, SAME_SITE, COUNTER_FILE, 'Counter');

        // assert
        expect((await frameFetch(secondFrame, '/page2.html')).status).toBe(200);
        await stays(() => hasAppCache(secondFrame), false, 1000);
        await second.close();
    });

    test('off wins over refreshes in the queue', async ({page, context}) => {
        // arrange
        await copyOn(page, SAME_SITE);
        await keptFolder(page, SAME_SITE);
        const held = {started: 0, answered: 0};
        await context.route(/\/__scrawl\/files$/, async (route) => {
            held.started += 1;
            await new Promise((resolve) => setTimeout(resolve, 2000));
            await route.continue().catch(() => undefined);
            held.answered += 1;
        });
        const second = await context.newPage();
        await openFile(page, SAME_SITE, COUNTER_FILE);
        await page.getByTestId('file-run').click();
        await openFile(second, SAME_SITE, COUNTER_FILE);
        await second.getByTestId('file-run').click();
        await expect(appFrame(second).locator('#title')).toHaveText('Counter', {timeout: 20_000});
        await expect.poll(() => held.started).toBeGreaterThan(0);

        // act
        const third = await context.newPage();
        await openFile(third, SAME_SITE, COUNTER_FILE);
        await setCopy(third, false);
        const frame = await run(third, SAME_SITE, COUNTER_FILE, 'Counter');

        // assert
        await expect.poll(() => held.answered, {timeout: 10_000}).toBe(held.started);
        await stays(() => hasAppCache(frame), false, 1000);
        await context.unroute(/\/__scrawl\/files$/);
        await second.close();
        await third.close();
    });

    test('a stored page frames in the scrawl of the last run', async ({page, context}) => {
        // arrange
        await copyOn(page, SAME_SITE);
        const frame = await keptFolder(page, SAME_SITE);
        await frame.evaluate(async (name) => {
            const cache = await caches.open(name);
            const stored = await cache.match('/index.html');
            const headers = new Headers(stored.headers);
            headers.set('Content-Security-Policy', 'frame-ancestors http://other.test');
            await cache.put('/index.html', new Response(await stored.blob(), {headers}));
        }, APP_CACHE);

        // act
        await context.setOffline(true);
        await page.reload();

        // assert
        await expect(appFrame(page).locator('#title')).toHaveText('Counter');
        const offline = await liveFrame(page);
        expect((await frameFetch(offline, '/index.html')).policy).toBe(`frame-ancestors ${SAME_SITE.base}`);
        await context.setOffline(false);
    });

    test('leaves an app its own worker', async ({page, context}) => {
        // arrange
        writeFixture(`${OWN_WORKER}/index.html`, WORKER_PAGE, SHARED);
        writeFixture(`${OWN_WORKER}/sw.js`, workerScript(true), SHARED);
        writeFixture(`${WAITING_WORKER}/index.html`, WORKER_PAGE, SHARED);
        writeFixture(`${WAITING_WORKER}/sw.js`, workerScript(false), SHARED);
        await copyOn(page, SAME_SITE);

        // act & assert
        let frame = await run(page, SAME_SITE, `${OWN_WORKER}/index.html`, 'Own worker');
        await expect.poll(async () => (await rootWorker(frame))?.active).toBe('/sw.js');
        frame = await run(page, SAME_SITE, `${OWN_WORKER}/index.html`, 'Own worker');
        await expect.poll(async () => (await rootWorker(frame))?.active).toBe('/sw.js');

        frame = await run(page, SAME_SITE, `${WAITING_WORKER}/index.html`, 'Own worker');
        await expect.poll(() => rootWorker(frame)).toEqual({active: '/__scrawl/sw.js', waiting: '/sw.js'});
        const second = await context.newPage();
        frame = await run(second, SAME_SITE, `${WAITING_WORKER}/index.html`, 'Own worker');
        await expect.poll(() => rootWorker(frame)).toEqual({active: '/__scrawl/sw.js', waiting: '/sw.js'});
        await second.close();

        await page.getByTestId('run-back').click();
        await expect(page).toHaveURL(SAME_SITE.doc(`${WAITING_WORKER}/index.html`));
        await expect.poll(() => frameOf(page)).toBeUndefined();
        await page.getByTestId('file-run').click();
        await expect(appFrame(page).locator('#title')).toHaveText('Own worker');
        frame = await liveFrame(page);
        await expect.poll(async () => (await rootWorker(frame))?.active).toBe('/sw.js');
    });

    test('a proxy error gets the stored file', async ({page, context}) => {
        // arrange
        await copyOn(page, SAME_SITE);
        const frame = await keptFolder(page, SAME_SITE);
        await context.route(/app-.*\/page2\.html$/, (route) => route.fulfill({status: 502, body: 'bad gateway'}));

        // act
        const res = await frameFetch(frame, '/page2.html');

        // assert
        expect(res).toMatchObject({status: 200});
        expect(res.text).toContain('Page two');
        await context.unroute(/app-.*\/page2\.html$/);
    });

    test('a refresh with a parent of another shape is ignored', async ({page}) => {
        // arrange
        await copyOn(page, SAME_SITE);
        const frame = await keptFolder(page, SAME_SITE);
        const parentOf = async () => JSON.parse(await keptText(frame, '/__scrawl/kept')).parent;
        expect(await parentOf()).toBe(SAME_SITE.base);

        // act
        await frame.evaluate(() => {
            navigator.serviceWorker.controller.postMessage({type: 'refresh', parent: 'javascript:alert(1)'});
        });

        // assert
        await stays(parentOf, SAME_SITE.base, 1000);
    });

    test('a run that fails shows why', async ({page}) => {
        // arrange
        await signIn(page, {baseURL: PLAIN.base, from: SHARED.routes.doc(COUNTER_FILE)});

        // act
        await page.goto(PLAIN.run(`${ROOT}/missing.html`));

        // assert
        await expect(page.getByTestId('run-error')).toContainText('not found');
        await expect(page.getByTestId('run-frame')).toHaveCount(0);
    });
});
