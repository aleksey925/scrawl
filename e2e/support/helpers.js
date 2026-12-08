const fs = require('fs');
const path = require('path');
const {expect} = require('@playwright/test');

const {instances, password, routes, shotsDir, slot, user} = require('./env');

const MAIN = instances.main;
const READONLY = instances.readonly;
const SHARED = instances.shared;
const HISTORY = instances.history;
const MULTI = instances.multi;
const DIALOG_TITLE = {room: 4, tall: 60};
const MOVE_WAIT_MS = 300;
const PAST_DRAFT_DELAY_MS = 1000;

let shotSeq = 0;

async function shot(page, name) {
    fs.mkdirSync(shotsDir, {recursive: true});
    shotSeq += 1;
    const prefix = String(shotSeq).padStart(3, '0');
    await page.screenshot({
        path: path.join(shotsDir, `w${slot}-${prefix}-${name}.png`),
        fullPage: false,
    });
}

async function signIn(page, {baseURL = MAIN.baseURL, from = routes.home(), idle = true} = {}) {
    await page.goto(`${baseURL}/login?from=${encodeURIComponent(from)}`);
    await submitCredentials(page, {idle});
}

async function submitCredentials(page, {name = user, secret = password, idle = true} = {}) {
    await page.fill('input[name="username"]', name);
    await page.fill('input[name="password"]', secret);
    await page.click('button[type="submit"]');
    if (idle) {
        await page.waitForLoadState('networkidle');
    } else {
        await page.waitForURL((url) => url.pathname !== '/login');
    }
}

async function modifier(page) {
    const mac = await page.evaluate(
        () => /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent));
    return mac ? 'Meta' : 'Control';
}

async function pressShortcut(page, key) {
    await page.waitForLoadState('networkidle');
    await page.keyboard.press(key);
}

async function setSource(page, text) {
    const content = page.locator('[data-testid=editor-source] .cm-content');
    await content.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText(text);
}

function sourceText(page) {
    return page.locator('[data-testid=editor-source]').evaluate((root) => Array
        .from(root.querySelectorAll('.cm-line'))
        .map((line) => (line.textContent === '​' ? '' : line.textContent))
        .join('\n'));
}

function editorStatus(page) {
    return page.locator('[data-testid=editor-status]');
}

async function save(page) {
    await page.keyboard.press('ControlOrMeta+s');
    await expect(editorStatus(page)).not.toHaveAttribute('data-state', 'saving');
    await expect(editorStatus(page)).toHaveAttribute('data-dirty', 'false');
}

function atHome(inst = MAIN) {
    const home = `${inst.baseURL}${inst.routes.prefix()}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`^${home}/?$`);
}

function fixtureFile(relative, inst = MAIN) {
    return path.join(inst.root, relative);
}

function readFixture(relative, inst = MAIN) {
    return fs.readFileSync(fixtureFile(relative, inst), 'utf8');
}

function writeFixture(relative, content, inst = MAIN) {
    const full = fixtureFile(relative, inst);
    fs.mkdirSync(path.dirname(full), {recursive: true});
    fs.writeFileSync(full, content, 'utf8');
    return full;
}

function removeFixture(relative, inst = MAIN) {
    fs.rmSync(fixtureFile(relative, inst), {recursive: true, force: true});
}

async function jsonRequest(page, method, url, body) {
    return page.evaluate(async ([m, u, b]) => {
        const opts = {method: m, headers: {'Accept': 'application/json'}};
        if (b !== null) {
            opts.headers['Content-Type'] = 'application/json';
            opts.body = JSON.stringify(b);
        }
        const res = await fetch(u, opts);
        const text = await res.text();
        return {status: res.status, body: text};
    }, [method, url, body === undefined ? null : body]);
}

async function expectNoHorizontalScroll(page) {
    const overflow = await page.evaluate(() => {
        const el = document.scrollingElement || document.documentElement;
        return {scrollWidth: el.scrollWidth, clientWidth: el.clientWidth};
    });
    expect(overflow.scrollWidth, `page scrolls horizontally on ${page.url()}`)
        .toBeLessThanOrEqual(overflow.clientWidth + 1);
}

const THEME_LABELS = {auto: 'Auto', light: 'Light', dark: 'Dark'};

async function showOutline(page) {
    await page.getByTestId('mini-outline').hover();
    await expect(page.getByTestId('toc')).toBeVisible();
}

async function openSpaceMenu(page) {
    await page.getByTestId('space-menu').or(page.getByTestId('site-menu')).filter({visible: true}).click();
    await expect(page.getByTestId('space-menu-dropdown')).toBeVisible();
}

async function switchCopy(page, on) {
    await openSpaceMenu(page);
    const row = page.getByTestId('space-menu-offline');
    await expect(row).toHaveAttribute('data-on', String(!on));
    await row.click();
    await expect(row).toHaveAttribute('data-on', String(on));
}

async function chooseTheme(page, theme) {
    const picker = page.getByTestId('space-menu-theme');
    await picker.getByText(THEME_LABELS[theme], {exact: true}).click();
    await expect(picker).toHaveAttribute('data-theme', theme);
}

async function inStep(page, space) {
    await expect.poll(async () => page.evaluate(async (api) => {
        const json = {accept: 'application/json', 'content-type': 'application/json'};
        const me = await (await fetch(`${api}/me`, {headers: json})).json();
        if (me.space.diverged) {
            const check = await (await fetch(`${api}/sync/check`, {method: 'POST', headers: json})).json();
            await fetch(`${api}/sync/reset`, {
                method: 'POST',
                headers: json,
                body: JSON.stringify({head: check.head, remote: check.remote, push_backup: false}),
            });
        }
        return me.space.sync_error;
    }, space.api('')), {timeout: 30_000}).toBe('');
}

function mediumShadow(page) {
    return page.evaluate(() => {
        const probe = document.createElement('div');
        probe.style.boxShadow = 'var(--scrawl-shadow-medium)';
        document.body.append(probe);
        const shadow = getComputedStyle(probe).boxShadow;
        probe.remove();
        return shadow;
    });
}

function rgb(hex) {
    const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
    if (hex.length === 7) {
        return `rgb(${r}, ${g}, ${b})`;
    }
    const byte = Number.parseInt(hex.slice(7, 9), 16);
    const short = Math.round((byte / 255) * 100) / 100;
    const alpha = Math.round(short * 255) === byte ? short : Math.round((byte / 255) * 1000) / 1000;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function headingAnchorGeometry(heading) {
    return heading.evaluate((el) => {
        const anchor = el.querySelector('[data-testid=doc-heading-anchor]');
        const text = [...el.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).pop();
        const range = document.createRange();
        range.setStart(text, text.length - 1);
        range.setEnd(text, text.length);
        const last = range.getBoundingClientRect();
        const style = getComputedStyle(anchor);
        const mark = getComputedStyle(anchor, '::before');
        const box = anchor.getBoundingClientRect();
        return {
            font: Number.parseFloat(getComputedStyle(el).fontSize),
            fontFamily: getComputedStyle(el).fontFamily,
            lineCount: Math.round(el.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(el).lineHeight)),
            lastRight: last.right,
            lastTop: last.top,
            lastBottom: last.bottom,
            markLeft: box.left + Number.parseFloat(style.paddingLeft),
            markTop: box.top + Number.parseFloat(style.paddingTop),
            markBottom: box.bottom - Number.parseFloat(style.paddingBottom),
            markText: mark.content,
            markFont: Number.parseFloat(mark.fontSize),
            markFontFamily: mark.fontFamily,
            markWeight: mark.fontWeight,
            markDrop: Number.parseFloat(mark.top),
            tapWidth: box.width,
            tapHeight: box.height,
        };
    });
}

function nameOf(path) {
    return path.split('/').pop();
}

function recordMoves(page) {
    const sent = [];
    page.on('request', (request) => {
        if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/api/move')) {
            sent.push(request.postDataJSON());
        }
    });
    return sent;
}

function recordPrompts(page) {
    const prompts = [];
    page.on('dialog', (dialog) => {
        prompts.push(dialog.type());
        void dialog.dismiss();
    });
    return prompts;
}

async function watchStyle(page, selector, property) {
    await page.evaluate(([sel, prop]) => {
        window.styled = [];
        const note = () => {
            const value = document.querySelector(sel)?.style[prop];
            const path = location.pathname;
            if (value && !window.styled.some((seen) => seen.value === value && seen.path === path)) {
                window.styled.push({path, value});
            }
        };
        note();
        new MutationObserver(note).observe(document.body, {subtree: true, attributes: true, attributeFilter: ['style']});
    }, [selector, property]);
    return () => page.evaluate(() => window.styled);
}

async function watchTop(page, selector) {
    await page.evaluate((sel) => {
        window.tops = [];
        const tick = () => {
            const el = document.querySelector(sel);
            if (el) {
                window.tops.push(el.getBoundingClientRect().top);
            }
            requestAnimationFrame(tick);
        };
        tick();
    }, selector);
    return () => page.evaluate(() => {
        const [low, high] = [window.tops[0], window.tops.at(-1)].sort((left, right) => left - right);
        return window.tops.filter((top) => top > low && top < high).length;
    });
}

function okToast(page) {
    return page.locator('[data-testid=toast][data-kind="ok"]');
}

function storedDrafts(page) {
    return page.evaluate(() => Object.keys(localStorage)
        .filter((key) => key.startsWith('scrawl.draft:'))
        .map((key) => {
            const {content, name} = JSON.parse(localStorage.getItem(key));
            return {path: key.slice(key.lastIndexOf(':') + 1), content, name};
        }));
}

function setRefusingDrafts(page, refusing) {
    return page.evaluate((next) => {
        window.refuseDrafts = next;
    }, refusing);
}

function refuseDrafts(page, refusing = true) {
    return page.addInitScript((initial) => {
        window.refuseDrafts = initial;
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
            if (window.refuseDrafts && key.startsWith('scrawl.draft:')) {
                throw new DOMException('full', 'QuotaExceededError');
            }
            return setItem.call(this, key, value);
        };
    }, refusing);
}

async function holdRoute(page, url, matches = () => true) {
    let release = () => {};
    const held = new Promise((resolve) => {
        release = resolve;
    });
    let reach = () => {};
    const reached = new Promise((resolve) => {
        reach = resolve;
    });
    await page.route(url, async (route) => {
        if (matches(route.request())) {
            reach();
            await held;
        }
        await route.continue();
    });
    return {release, reached};
}

function dialogButtons(page, ids) {
    return page.evaluate((testIds) => {
        const found = testIds.map((id) => document.querySelector(`[data-testid="${id}"]`));
        const body = found[0].closest('.mantine-Modal-body');
        const boxes = found.map((button) => button.getBoundingClientRect());
        return {
            heights: boxes.map((box) => Math.round(box.height)),
            widths: boxes.map((box) => Math.round(box.width)),
            lefts: boxes.map((box) => Math.round(box.left)),
            rights: boxes.map((box) => Math.round(box.right)),
            tops: boxes.map((box) => Math.round(box.top)),
            end: Math.round(boxes.at(-1).right),
            bodyEnd: Math.round(body.getBoundingClientRect().right - parseFloat(getComputedStyle(body).paddingRight)),
        };
    }, ids);
}

async function rightClickPrevented(page, target, options = {}) {
    await page.evaluate(() => {
        window.e2eMenuPrevented = undefined;
        window.addEventListener('contextmenu', (event) => {
            window.e2eMenuPrevented = event.defaultPrevented;
        }, {once: true});
    });
    await target.click({...options, button: 'right'});
    return page.evaluate(() => window.e2eMenuPrevented);
}

async function noteDrawn(page) {
    await expect.poll(() => page.getByTestId('doc').evaluate((doc) => doc
        .querySelectorAll('.md-diagram:not([data-state="done"]), .math:not(.is-typeset)').length), {timeout: 20_000}).toBe(0);
}

async function stays(read, expected, ms) {
    const until = Date.now() + ms;
    do {
        expect(await read()).toEqual(expected);
        await new Promise((resolve) => setTimeout(resolve, 50));
    } while (Date.now() < until);
    expect(await read()).toEqual(expected);
}

const NEAR_PX = 6;

async function staysNear(read, expected, ms = 1000) {
    await expect.poll(read).toBeGreaterThanOrEqual(expected - NEAR_PX);
    await expect.poll(read).toBeLessThanOrEqual(expected + NEAR_PX);
    const until = Date.now() + ms;
    while (Date.now() < until) {
        const now = await read();
        expect(now).toBeGreaterThanOrEqual(expected - NEAR_PX);
        expect(now).toBeLessThanOrEqual(expected + NEAR_PX);
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

function sourceLineTop(page, text) {
    return page.evaluate((wanted) => {
        const pane = document.querySelector('[data-testid=editor-source]');
        const line = Array.from(pane?.querySelectorAll('.cm-line') ?? []).find((el) => el.textContent === wanted);
        return line === undefined ? Number.NaN : Math.round(line.getBoundingClientRect().top - pane.getBoundingClientRect().top);
    }, text);
}

function caretTop(page) {
    return page.evaluate(() => {
        const pane = document.querySelector('[data-testid=editor-source]');
        const caret = pane?.querySelector('.cm-cursor-primary');
        return caret == null ? Number.NaN : Math.round(caret.getBoundingClientRect().top - pane.getBoundingClientRect().top);
    });
}

function previewHeadingTop(page, text) {
    return page.getByTestId('editor-preview').locator('h2', {hasText: text}).evaluate((heading) =>
        Math.round(heading.getBoundingClientRect().top - heading.closest('[data-testid=editor-preview]').getBoundingClientRect().top));
}

async function scrollSourceTo(page, text) {
    await page.locator('[data-testid=editor-source] .cm-content').dispatchEvent('wheel', {deltaY: 0});
    await page.evaluate(() => {
        const pane = document.querySelector('[data-testid=editor-source]');
        pane.scrollTop = 0;
        pane.querySelector('.cm-scroller').scrollTop = 0;
    });
    await expect.poll(() => page.evaluate((wanted) => {
        const pane = document.querySelector('[data-testid=editor-source]');
        const line = Array.from(pane.querySelectorAll('.cm-line')).find((el) => el.textContent === wanted);
        if (line !== undefined) {
            line.scrollIntoView({block: 'start', behavior: 'instant'});
            return true;
        }
        const scroller = pane.scrollHeight > pane.clientHeight ? pane : pane.querySelector('.cm-scroller');
        scroller.scrollTop += scroller.clientHeight / 2;
        return false;
    }, text)).toBe(true);
    await expect.poll(() => sourceLineTop(page, text)).toBeLessThanOrEqual(2);
}

async function scrollPreviewTo(page, text, below) {
    const preview = page.getByTestId('editor-preview');
    await preview.dispatchEvent('wheel', {deltaY: 0});
    await preview.locator('h2', {hasText: text}).evaluate((heading, gap) => {
        const pane = heading.closest('[data-testid=editor-preview]');
        pane.scrollTop += heading.getBoundingClientRect().top - pane.getBoundingClientRect().top - gap;
    }, below);
    return previewHeadingTop(page, text);
}

async function titleRoom(locator) {
    return locator.evaluate((element) => {
        const content = element.closest('.mantine-Modal-content, .mantine-Drawer-content');
        const header = content.querySelector('.mantine-Modal-header, .mantine-Drawer-header').getBoundingClientRect();
        const top = element.getBoundingClientRect().top;
        return {room: Math.round(top - header.bottom), tall: Math.round(top - header.top)};
    });
}

async function mockMe(page, space, top = {}) {
    let current = {...space};
    const times = [];
    let failing = false;
    let failed = 0;
    let hanging = false;
    let hung = 0;
    let delayMs = 0;
    await page.route(/\/api\/me$/, async (route) => {
        times.push(Date.now());
        if (failing) {
            failing = false;
            failed += 1;
            await route.abort();
            return;
        }
        if (hanging) {
            hanging = false;
            hung += 1;
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        const res = await route.fetch();
        const body = await res.json();
        Object.assign(body, top);
        Object.assign(body.space, current);
        await route.fulfill({response: res, json: body});
    });
    return {
        set: (patch) => {
            current = {...current, ...patch};
        },
        hits: () => times.length,
        times: () => [...times],
        failNext: () => {
            failing = true;
        },
        failed: () => failed,
        hangNext: () => {
            hanging = true;
        },
        hung: () => hung,
        delay: (ms) => {
            delayMs = ms;
        },
    };
}

module.exports = {
    DIALOG_TITLE,
    HISTORY,
    MAIN,
    MOVE_WAIT_MS,
    MULTI,
    PAST_DRAFT_DELAY_MS,
    READONLY,
    SHARED,
    atHome,
    caretTop,
    chooseTheme,
    dialogButtons,
    editorStatus,
    expectNoHorizontalScroll,
    fixtureFile,
    headingAnchorGeometry,
    holdRoute,
    inStep,
    jsonRequest,
    mockMe,
    modifier,
    nameOf,
    noteDrawn,
    okToast,
    openSpaceMenu,
    pressShortcut,
    previewHeadingTop,
    readFixture,
    recordMoves,
    recordPrompts,
    refuseDrafts,
    removeFixture,
    mediumShadow,
    rgb,
    rightClickPrevented,
    routes,
    save,
    scrollPreviewTo,
    scrollSourceTo,
    setRefusingDrafts,
    setSource,
    shot,
    showOutline,
    signIn,
    sourceLineTop,
    sourceText,
    stays,
    staysNear,
    storedDrafts,
    submitCredentials,
    switchCopy,
    titleRoom,
    user,
    watchStyle,
    watchTop,
    writeFixture,
};
