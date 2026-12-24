const {expect, test} = require('../support/test');

const fs = require('fs');

const docs = require('../support/docs');
const {
    HISTORY, MAIN, READONLY, fixtureFile, jsonRequest, readFixture, removeFixture, rgb, routes, save, setSource, shot,
    signIn, watchStyle, writeFixture,
} = require('../support/helpers');
const text = require('../support/text');
const lightTheme = require('../../internal/theme/themes/light.json');

const FOLDER = 'e2e-history';
const RED_DOT = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const CLEAR_DOT = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

function freshDoc(name) {
    const stamp = Date.now();
    return {docPath: `${FOLDER}/${name}-${stamp}.md`, stamp};
}

function versionCount(page, filePath) {
    return jsonRequest(page, 'GET', HISTORY.url.api(`/history/${filePath}`))
        .then((res) => (res.status === 200 ? JSON.parse(res.body).entries.length : 0));
}

async function writeOnDisk(page, filePath, versions) {
    for (const [index, content] of versions.entries()) {
        writeFixture(filePath, content, HISTORY);
        await expect.poll(() => versionCount(page, filePath), {timeout: 15_000}).toBe(index + 1);
    }
}

function fetchBytes(page, url) {
    return page.evaluate((src) => fetch(src).then((res) => res.arrayBuffer()).then((buf) => Array.from(new Uint8Array(buf))), url);
}

async function saveInEditor(page, body) {
    await setSource(page, body);
    await save(page);
}

test.describe.serial('history', () => {
    test.beforeEach(async ({page}) => {
        await signIn(page, {baseURL: HISTORY.baseURL, from: routes.home()});
    });

    test.afterAll(() => {
        fs.rmSync(fixtureFile(FOLDER, HISTORY), {recursive: true, force: true});
    });

    test('two edits become two versions and the older one can be restored', async ({page}) => {
        const {docPath, stamp} = freshDoc('restored');
        const first = `# Первая версия ${stamp}\n`;
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, first);
        await saveInEditor(page, `# Вторая версия ${stamp}\n`);

        await page.goto(HISTORY.url.history(docPath));
        await expect(page.getByTestId('history-title')).toHaveText(text.history.title);
        const versions = page.getByTestId('version');
        await expect(versions).toHaveCount(2);
        await expect(versions.first().getByTestId('version-actor')).toHaveText('e2e');
        await expect(versions.first().getByTestId('version-kind')).toHaveText('Edit');
        await expect(versions.nth(1).getByTestId('version-kind')).toHaveText('Create');
        await expect(versions.nth(1).getByTestId('version-kind'))
            .toHaveCSS('background-color', rgb(lightTheme.blocks.gray.bg));
        await expect(versions.first()).toHaveAttribute('data-selected', 'true');
        await expect(page.getByTestId('version-restore')).toHaveCount(0);
        await expect(page.getByTestId('history-actions-hint')).toHaveCount(0);
        await shot(page, 'history-versions');

        await versions.nth(1).click();
        await expect(versions.nth(1)).toHaveAttribute('data-selected', 'true');
        await expect(page.getByTestId('rendered-diff')).toContainText('Первая версия');
        await page.getByTestId('history-diff-view').getByText('Source').click();
        await expect(page.getByTestId('history-diff')).toContainText('Первая версия');
        await shot(page, 'history-diff');
        await page.getByTestId('history-diff-view').getByText('Rendered').click();

        await page.getByTestId('version-restore').click();
        await expect(page.locator('.mantine-Modal-title')).toHaveText(text.modal.restore);
        await shot(page, 'history-restore-confirm');
        await page.getByTestId('modal-confirm').click();

        await expect(page.locator('[data-testid=toast][data-kind="ok"]')).toContainText(text.toast.restored);
        await expect.poll(() => readFixture(docPath, HISTORY)).toBe(first);
        await expect(page.getByTestId('version')).toHaveCount(3);
        await shot(page, 'history-after-restore');

        await page.goto(HISTORY.url.doc(docPath));
        await expect(page.getByTestId('doc').locator('h1').first()).toContainText('Первая версия');
    });

    test('Undo on the last version gives back the text before its change', async ({page}) => {
        // arrange
        const {docPath, stamp} = freshDoc('undo-last');
        const before = `# Список ${stamp}\n\nКупить дома хлеб.\n`;
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, before);
        await saveInEditor(page, `# Список ${stamp}\n\nКупить хлеб.\n`);
        await page.goto(HISTORY.url.history(docPath));
        await expect(page.getByTestId('version')).toHaveCount(2);
        await expect(page.getByTestId('version-undo')).toHaveText(text.history.undo);
        await expect(page.getByTestId('version-restore')).toHaveCount(0);
        await expect(page.getByTestId('history-actions-hint')).toHaveCount(0);

        // act
        await page.getByTestId('version-undo').click();
        await expect(page.locator('.mantine-Modal-title')).toHaveText(text.modal.undo);
        await shot(page, 'history-undo-confirm');
        await page.getByTestId('modal-confirm').click();

        // assert
        await expect(page.locator('[data-testid=toast][data-kind="ok"]')).toContainText(text.toast.undone);
        await expect.poll(() => readFixture(docPath, HISTORY)).toBe(before);
        await expect(page.getByTestId('version')).toHaveCount(3);
    });

    test('Undo on an older version takes out its change and keeps the later ones', async ({page}) => {
        // arrange
        const {docPath, stamp} = freshDoc('undo-older');
        const lines = (first, last) => `# Undo ${stamp}\n\n${first}\n\nMiddle one.\n\nMiddle two.\n\n${last}\n`;
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, lines('First line.', 'Last line.'));
        await saveInEditor(page, lines('First line, edited.', 'Last line.'));
        await saveInEditor(page, lines('First line, edited.', 'Last line, edited.'));
        await page.goto(HISTORY.url.history(docPath));
        const versions = page.getByTestId('version');
        await expect(versions).toHaveCount(3);

        // act
        await versions.nth(1).click();
        await page.getByTestId('version-undo').click();
        await page.getByTestId('modal-confirm').click();

        // assert
        await expect(page.locator('[data-testid=toast][data-kind="ok"]')).toContainText(text.toast.undone);
        await expect.poll(() => readFixture(docPath, HISTORY)).toBe(lines('First line.', 'Last line, edited.'));
    });

    test('Undo is refused when later changes touched the same or nearby lines', async ({page}) => {
        // arrange
        const {docPath, stamp} = freshDoc('undo-refused');
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, `# Refused ${stamp}\n\nOne.\n`);
        await saveInEditor(page, `# Refused ${stamp}\n\nTwo.\n`);
        const last = `# Refused ${stamp}\n\nThree.\n`;
        await saveInEditor(page, last);
        await page.goto(HISTORY.url.history(docPath));
        const versions = page.getByTestId('version');
        await expect(versions).toHaveCount(3);

        // act
        await versions.nth(1).click();
        await page.getByTestId('version-undo').click();
        await page.getByTestId('modal-confirm').click();

        // assert
        const toast = page.locator('[data-testid=toast][data-kind="error"]');
        await expect(toast).toContainText(text.toast.undoFailed);
        await expect(toast).toContainText(text.toast.undoConflict);
        expect(readFixture(docPath, HISTORY)).toBe(last);
        await expect(versions).toHaveCount(3);
    });

    test('the first version of a note has nothing to undo', async ({page}) => {
        // arrange
        const {docPath, stamp} = freshDoc('undo-first');
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, `first ${stamp}\n`);
        await saveInEditor(page, `second ${stamp}\n`);
        await page.goto(HISTORY.url.history(docPath));
        const versions = page.getByTestId('version');
        await expect(versions).toHaveCount(2);

        // act
        await versions.nth(1).click();

        // assert
        await expect(page.getByTestId('version-undo')).toHaveCount(0);
        await expect(page.getByTestId('version-restore')).toHaveText(text.history.restore);
        await expect(page.getByTestId('history-actions-hint').locator(':scope > span')).toHaveText(['This version created the note.']);
    });

    test.describe('in a 12-hour locale', () => {
        test.use({locale: 'en-US'});

        test('a version shows its time in 24 hours, with no AM or PM', async ({page}) => {
            // arrange
            const {docPath, stamp} = freshDoc('clock');
            await page.goto(HISTORY.url.edit(docPath));
            await saveInEditor(page, `clock ${stamp}\n`);
            await saveInEditor(page, `clock again ${stamp}\n`);

            // act
            await page.goto(HISTORY.url.history(docPath));

            // assert
            const when = page.getByTestId('version').nth(1).getByTestId('version-when');
            await expect(when).toHaveText(/^(Today|Yesterday), \d{2}:\d{2}$/);
            await expect(when).toHaveAttribute('title', /^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{2}:\d{2}$/);
        });
    });

    test('a deletion has nothing to undo, and a deleted note nothing to undo in', async ({page}) => {
        // arrange
        const {docPath, stamp} = freshDoc('undo-deletion');
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, `kept ${stamp}\n`);
        await page.goto(HISTORY.url.history(docPath));
        await expect(page.getByTestId('version')).toHaveCount(1);
        removeFixture(docPath, HISTORY);
        const versions = page.getByTestId('version');
        await expect.poll(async () => {
            await page.reload();
            await page.getByTestId('history-list').waitFor();
            return versions.count();
        }).toBe(2);
        await expect(page.getByTestId('version-undo')).toHaveCount(0);
        await expect(page.getByTestId('version-restore')).toHaveCount(0);
        const reasons = page.getByTestId('history-actions-hint').locator(':scope > span');
        await expect(reasons).toHaveText(['The note is deleted now.', 'This version was a deletion.']);
        const [first, second] = await reasons.evaluateAll((items) => items.map((el) => el.getBoundingClientRect()));
        expect(second.top, 'each reason starts a line of its own').toBeGreaterThanOrEqual(first.bottom - 1);
        writeFixture(docPath, `back ${stamp}\n`, HISTORY);
        await expect.poll(async () => {
            await page.reload();
            await page.getByTestId('history-list').waitFor();
            return versions.count();
        }).toBe(3);

        // act
        await versions.nth(1).click();

        // assert
        await expect(versions.nth(1).getByTestId('version-kind')).toHaveText('On disk');
        await expect(page.getByTestId('version-undo')).toHaveCount(0);
        await expect(page.getByTestId('version-restore')).toHaveCount(0);
        await expect(page.getByTestId('history-actions-hint').locator(':scope > span')).toHaveText(['This version was a deletion.']);
    });

    test('a rename alone has nothing to undo', async ({page}) => {
        // arrange
        const {docPath, stamp} = freshDoc('undo-rename');
        const moved = `${FOLDER}/undo-renamed-${stamp}.md`;
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, `# Renamed ${stamp}\n`);
        const move = await jsonRequest(page, 'POST', HISTORY.url.api('/move'), {from: docPath, to: moved});
        expect(move.status, move.body).toBe(200);

        // act
        await page.goto(HISTORY.url.history(moved));

        // assert
        const versions = page.getByTestId('version');
        await expect(versions).toHaveCount(2);
        await expect(versions.first().getByTestId('version-kind')).toHaveText('Rename');
        await expect(page.getByTestId('version-undo')).toHaveCount(0);
        await expect(page.getByTestId('version-restore')).toHaveCount(0);
        await expect(page.getByTestId('history-actions-hint').locator(':scope > span')).toHaveText(['This version changed no text.']);
    });

    test('a page left open while the document changed is refused its undo', async ({page}) => {
        // arrange
        const {docPath, stamp} = freshDoc('undo-conflict');
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, `first ${stamp}\n`);
        await saveInEditor(page, `second ${stamp}\n`);
        await page.goto(HISTORY.url.history(docPath));
        await expect(page.getByTestId('version')).toHaveCount(2);
        const elsewhere = `written by someone else ${stamp}\n`;
        writeFixture(docPath, elsewhere, HISTORY);

        // act
        await page.getByTestId('version-undo').click();
        await page.getByTestId('modal-confirm').click();

        // assert
        const conflict = page.locator('[data-testid=modal][data-variant="conflict"]');
        await expect(conflict.locator('.mantine-Modal-title')).toContainText(text.modal.historyConflict);
        await expect(page.getByTestId('history-conflict-current')).toHaveText(elsewhere);
        expect(readFixture(docPath, HISTORY)).toBe(elsewhere);
    });

    test('a version is compared as a reader sees it, markup apart from words', async ({page}) => {
        const {docPath, stamp} = freshDoc('compared');
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, `# Заметка ${stamp}\n\nОдна строка с **важным** словом.\n\nБыстрая лиса.\n`);
        await saveInEditor(page, `# Заметка ${stamp}\n\nОдна строка с важным словом.\n\nМедленная лиса.\n`);

        await page.goto(HISTORY.url.history(docPath));
        const diff = page.getByTestId('rendered-diff');
        const rows = diff.getByTestId('diff-row');
        await expect(diff).toHaveAttribute('data-layout', 'split');
        await expect(diff.getByTestId('diff-fold')).toHaveCount(1);
        await expect(rows).toHaveCount(2);
        await expect(rows.nth(0)).toHaveAttribute('data-kind', 'format');
        await expect(rows.nth(1)).toHaveAttribute('data-kind', 'changed');
        await expect(rows.nth(1).locator('.diff-old del.diff-del')).toHaveText('Быстрая');
        await expect(rows.nth(1).locator('.diff-new ins.diff-ins')).toHaveText('Медленная');
        await shot(page, 'history-rendered-diff');

        await page.getByTestId('history-diff-layout').getByText('Unified').click();
        await expect(diff).toHaveAttribute('data-layout', 'unified');
        await expect(rows.nth(1).locator('.diff-cell')).toHaveCount(1);
        await expect(rows.nth(1).locator('del.diff-del')).toHaveText('Быстрая');
        await expect(rows.nth(1).locator('ins.diff-ins')).toHaveText('Медленная');
        await shot(page, 'history-rendered-diff-unified');
        await page.reload();
        await expect(page.getByTestId('rendered-diff')).toHaveAttribute('data-layout', 'unified');
        await page.getByTestId('history-diff-layout').getByText('Split').click();

        await page.getByTestId('history-diff-view').getByText('Source').click();
        await page.reload();
        await expect(page.getByTestId('history-diff')).toContainText('+Медленная лиса.');
        await page.getByTestId('history-diff-view').getByText('Rendered').click();
        await expect(page.getByTestId('rendered-diff')).toBeVisible();
    });

    test('formulas and diagrams stay drawn when the layout changes', async ({page}) => {
        // arrange
        const {docPath, stamp} = freshDoc('typeset');
        const diagram = (to) => `\`\`\`mermaid\nflowchart TD\n  A --> ${to}\n\`\`\`\n`;
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, `# Формулы ${stamp}\n\nБыстрая лиса $x^2$.\n\n${diagram('B')}`);
        await saveInEditor(page, `# Формулы ${stamp}\n\nМедленная лиса $x^2$.\n\n${diagram('C')}`);
        await page.goto(HISTORY.url.history(docPath));
        const diff = page.getByTestId('rendered-diff');
        const math = diff.locator('.math.is-typeset .katex');
        const diagrams = diff.locator('.md-diagram[data-state="done"] svg');
        await expect(math.first()).toBeVisible();
        await expect(diagrams.first()).toBeVisible();

        // act
        await page.getByTestId('history-diff-layout').getByText('Unified').click();

        // assert
        await expect(diff).toHaveAttribute('data-layout', 'unified');
        await expect(math.first()).toBeVisible();
        await expect(diagrams.first()).toBeVisible();
        await expect(diff.locator('.math:not(.is-typeset)')).toHaveCount(0);
    });

    test('a row in an open fold lines up with the rows around it', async ({page}) => {
        // arrange
        const {docPath, stamp} = freshDoc('folded');
        const paragraphs = (last) => ['Один.', 'Два.', 'Три.', 'Четыре.', last].join('\n\n');
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, `# Свёрнутое ${stamp}\n\n${paragraphs('Пять.')}\n`);
        await saveInEditor(page, `# Свёрнутое ${stamp}\n\n${paragraphs('Шесть.')}\n`);
        await page.goto(HISTORY.url.history(docPath));
        await page.getByTestId('history-diff-layout').getByText('Unified').click();
        const diff = page.getByTestId('rendered-diff');
        const fold = diff.getByTestId('diff-fold').first();

        // act
        await fold.locator('summary').click();

        // assert
        const inside = await fold.getByTestId('diff-row').first().boundingBox();
        const outside = await diff.locator(':scope > [data-testid=diff-row]').first().boundingBox();
        expect(Math.round(inside.x)).toBe(Math.round(outside.x));
    });

    test('an unchanged stretch draws its rows and diagrams only once it is opened', async ({page}) => {
        // arrange
        const {docPath, stamp} = freshDoc('folded-diagram');
        const diagram = '```mermaid\nflowchart TD\n  A --> B\n```';
        const body = (last) => [`# Схема ${stamp}`, diagram, 'Один.', 'Два.', 'Три.', last].join('\n\n');
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, `${body('Четыре.')}\n`);
        await saveInEditor(page, `${body('Пять.')}\n`);
        await page.goto(HISTORY.url.history(docPath));
        const diff = page.getByTestId('rendered-diff');
        const fold = diff.getByTestId('diff-fold').first();
        await expect(fold).toBeVisible();
        await expect(fold.getByTestId('diff-row')).toHaveCount(0);
        await expect(diff.locator('.md-diagram')).toHaveCount(0);

        // act
        await fold.locator('summary').click();

        // assert
        const drawn = fold.locator('.md-diagram[data-state="done"] > .md-diagram-view svg');
        await expect(drawn).toHaveCount(2);
        const ids = await drawn.evaluateAll((svgs) => svgs.map((svg) => svg.id));
        expect(new Set(ids).size, 'the two sides draw under ids of their own').toBe(2);
        await expect(fold.getByTestId('diff-row')).not.toHaveCount(0);
    });

    test('a deleted note is brought back from a version before the deletion', async ({page}) => {
        // arrange
        const {docPath, stamp} = freshDoc('deleted');
        const body = `kept ${stamp}\n`;
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, body);
        await page.goto(HISTORY.url.history(docPath));
        await expect(page.getByTestId('version')).toHaveCount(1);
        removeFixture(docPath, HISTORY);
        const versions = page.getByTestId('version');
        await expect.poll(async () => {
            await page.reload();
            await page.getByTestId('history-list').waitFor();
            return versions.count();
        }).toBe(2);

        // act
        await versions.nth(1).click();
        await page.getByTestId('version-restore').click();
        await page.getByTestId('modal-confirm').click();

        // assert
        await expect(page.locator('[data-testid=toast][data-kind="ok"]')).toContainText(text.toast.restored);
        await expect.poll(() => fs.existsSync(fixtureFile(docPath, HISTORY)) && readFixture(docPath, HISTORY)).toBe(body);
    });

    test('a page left open while the document changed is refused its restore', async ({page}) => {
        const {docPath, stamp} = freshDoc('conflict');
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, `first ${stamp}\n`);
        await saveInEditor(page, `second ${stamp}\n`);

        await page.goto(HISTORY.url.history(docPath));
        await expect(page.getByTestId('version')).toHaveCount(2);
        writeFixture(docPath, 'written by someone else\n', HISTORY);

        await page.getByTestId('version').nth(1).click();
        await page.getByTestId('version-restore').click();
        await page.getByTestId('modal-confirm').click();

        const conflict = page.locator('[data-testid=modal][data-variant="conflict"]');
        await expect(page.getByTestId('history-conflict-current')).toBeVisible();
        await expect(conflict.locator('.mantine-Modal-title')).toContainText(text.modal.historyConflict);
        await expect(page.getByTestId('history-conflict-current')).toHaveText('written by someone else\n');
        expect(readFixture(docPath, HISTORY)).toBe('written by someone else\n');
        await shot(page, 'history-restore-conflict');

        await page.getByTestId('history-conflict-cancel').click();
        await expect(page.getByTestId('history-conflict-current')).toHaveCount(0);
    });

    test('a picked version waits for its own change, and Restore for the list read again after one', async ({page}) => {
        // arrange
        const {docPath, stamp} = freshDoc('waits');
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, `# Waits first ${stamp}\n`);
        await saveInEditor(page, `# Waits second ${stamp}\n`);
        await saveInEditor(page, `# Waits third ${stamp}\n`);
        await page.goto(HISTORY.url.history(docPath));
        const versions = page.getByTestId('version');
        await expect(versions).toHaveCount(3);
        await expect(page.getByTestId('rendered-diff')).toContainText('Waits third');
        const historyRead = (url, rev) => url.pathname.includes('/api/history/') && url.searchParams.has('rev') === rev;
        const versionRead = (url) => historyRead(url, true);
        const listRead = (url) => historyRead(url, false);
        const held = async (route) => {
            await new Promise((resolve) => setTimeout(resolve, 1500));
            await route.continue().catch(() => undefined);
        };
        await page.route(versionRead, held);

        // act & assert
        await versions.nth(2).click();
        await expect(page.getByTestId('history-detail-loading')).toBeVisible();
        await expect(page.getByTestId('rendered-diff')).toHaveCount(0);
        await expect(page.getByTestId('rendered-diff')).toContainText('Waits first');
        await page.unroute(versionRead, held);

        await versions.nth(1).click();
        await expect(page.getByTestId('rendered-diff')).toContainText('Waits second');
        for (const id of ['version-undo', 'version-restore']) {
            expect(await page.getByTestId(id).evaluate((el) => el.scrollWidth <= el.clientWidth), `${id} fits its text`).toBe(true);
        }
        await expect(page.locator('[data-testid=version-undo], [data-testid=version-restore]'))
            .toHaveText([text.history.undo, text.history.restore]);
        await page.getByTestId('version-undo').hover();
        await expect(page.getByRole('tooltip')).toHaveText(['Keeps every later change']);
        await page.getByTestId('version-restore').hover();
        await expect(page.getByRole('tooltip')).toHaveText(['Returns the whole note to this version']);
        await page.mouse.move(0, 0);
        const top = await page.getByTestId('version-undo').boundingBox();
        const below = await page.getByTestId('version-restore').boundingBox();
        expect(below.y, 'Restore is under Undo, 8px apart').toBeCloseTo(top.y + top.height + 8, 0);
        expect(below.width, 'the two are as wide').toBeCloseTo(top.width, 0);
        const group = versions.nth(1).locator('..');
        await expect(group).toHaveCSS('background-color', rgb(lightTheme.palette.selected));
        await expect(group).toHaveCSS('border-top-color', rgb(lightTheme.palette.border));
        await page.route(listRead, held);
        await page.getByTestId('version-restore').click();
        await page.getByTestId('modal-confirm').click();
        await expect(page.locator('[data-testid=toast][data-kind="ok"]')).toContainText(text.toast.restored);
        await expect(page.getByTestId('version-restore')).toBeDisabled();
        await expect(page.getByTestId('version-undo')).toBeDisabled();
        await shot(page, 'history-both-actions');
        await expect(versions).toHaveCount(4);
    });

    test('Restore reached with Tab shows its focus ring around it, and nothing around it clips the ring', async ({page}) => {
        // arrange
        const {docPath, stamp} = freshDoc('ring');
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, `# Ring first ${stamp}\n`);
        await saveInEditor(page, `# Ring second ${stamp}\n`);
        await saveInEditor(page, `# Ring third ${stamp}\n`);
        await page.goto(HISTORY.url.history(docPath));
        await page.getByTestId('version').nth(1).click();
        const restore = page.getByTestId('version-restore');
        await expect(restore).toBeEnabled();

        // act
        for (let step = 0; step < 20; step += 1) {
            if (await restore.evaluate((el) => el === document.activeElement)) {
                break;
            }
            await page.keyboard.press('Tab');
        }

        // assert
        await expect(restore).toBeFocused();
        await expect(restore).toHaveCSS('outline-style', 'solid');
        await expect(restore).toHaveCSS('outline-width', '2px');
        await expect(restore).toHaveCSS('outline-offset', '2px');
        const clippedBy = await restore.evaluate((el) => {
            const ring = el.getBoundingClientRect();
            const reach = 4;
            for (let box = el.parentElement; box !== null; box = box.parentElement) {
                const style = getComputedStyle(box);
                if (style.overflowX === 'visible' && style.overflowY === 'visible') {
                    continue;
                }
                const edge = box.getBoundingClientRect();
                if (ring.left - reach < edge.left || ring.right + reach > edge.right
                    || ring.top - reach < edge.top || ring.bottom + reach > edge.bottom) {
                    return box.className;
                }
            }
            return '';
        });
        expect(clippedBy).toBe('');
    });

    test('Undo comes first as the main action and Restore second, and Restore alone is the main action', async ({page}) => {
        // arrange
        const {docPath, stamp} = freshDoc('variants');
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, `# Variants first ${stamp}\n`);
        await saveInEditor(page, `# Variants second ${stamp}\n`);
        await saveInEditor(page, `# Variants third ${stamp}\n`);
        await page.goto(HISTORY.url.history(docPath));
        const versions = page.getByTestId('version');
        await expect(versions).toHaveCount(3);
        const actions = page.locator('[data-testid=version-undo], [data-testid=version-restore]');
        const variants = () => actions.evaluateAll((buttons) => buttons.map((button) => button.dataset.variant));

        // act
        await versions.nth(1).click();
        await page.mouse.move(0, 0);

        // assert
        await expect(actions).toHaveText([text.history.undo, text.history.restore]);
        expect(await variants()).toEqual(['primary', 'secondary']);
        await expect(page.getByTestId('version-undo')).toHaveCSS('background-color', rgb(lightTheme.palette.accent));
        await expect(page.getByTestId('version-undo')).toHaveCSS('color', rgb(lightTheme.palette.onAccent));
        await expect(page.getByTestId('version-restore')).toHaveCSS('background-color', rgb(lightTheme.palette.popover));
        await expect(page.getByTestId('version-restore')).toHaveCSS('color', rgb(lightTheme.palette.text));
        await expect(page.getByTestId('version-restore')).toHaveCSS('box-shadow', `${rgb(lightTheme.palette.border)} 0px 0px 0px 1px inset`);

        // act
        await versions.nth(2).click();
        await page.mouse.move(0, 0);

        // assert
        await expect(actions).toHaveText([text.history.restore]);
        expect(await variants()).toEqual(['primary']);
        await expect(page.getByTestId('version-restore')).toHaveCSS('background-color', rgb(lightTheme.palette.accent));
    });

    test('the actions sit inside the picked version, right under its row', async ({page}) => {
        // arrange
        const {docPath, stamp} = freshDoc('inside');
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, `# Inside first ${stamp}\n`);
        await saveInEditor(page, `# Inside second ${stamp}\n`);
        await saveInEditor(page, `# Inside third ${stamp}\n`);
        await page.goto(HISTORY.url.history(docPath));
        const versions = page.getByTestId('version');
        await expect(versions).toHaveCount(3);

        // act
        await versions.nth(1).click();

        // assert
        await expect(versions.nth(1)).toHaveAttribute('data-selected', 'true');
        await expect(page.getByTestId('version-undo')).toHaveCount(1);
        await expect(versions.nth(1).locator('..').getByTestId('version-undo')).toHaveCount(1);
        const row = await versions.nth(1).boundingBox();
        const undo = await page.getByTestId('version-undo').boundingBox();
        const next = await versions.nth(2).boundingBox();
        expect(undo.y, 'Undo is under the picked row').toBeGreaterThanOrEqual(row.y + row.height);
        expect(undo.y + undo.height, 'Undo is above the next row').toBeLessThanOrEqual(next.y);
        expect(undo.x, 'Undo is inside the picked version').toBeGreaterThanOrEqual(row.x);
        expect(undo.x + undo.width, 'Undo is inside the picked version').toBeLessThanOrEqual(row.x + row.width);
    });

    test('Enter on a version row picks it and keeps the focus there, and Tab goes on to Undo', async ({page}) => {
        // arrange
        const {docPath, stamp} = freshDoc('keys');
        await page.goto(HISTORY.url.edit(docPath));
        await saveInEditor(page, `# Keys first ${stamp}\n`);
        await saveInEditor(page, `# Keys second ${stamp}\n`);
        await saveInEditor(page, `# Keys third ${stamp}\n`);
        await page.goto(HISTORY.url.history(docPath));
        const versions = page.getByTestId('version');
        await expect(versions).toHaveCount(3);
        await versions.nth(1).focus();

        // act
        await page.keyboard.press('Enter');

        // assert
        await expect(versions.nth(1)).toHaveAttribute('data-selected', 'true');
        await expect(page.getByTestId('version-undo')).toBeEnabled();
        expect(await versions.nth(1).evaluate((el) => el === document.activeElement)).toBe(true);

        // act
        await page.keyboard.press('Tab');

        // assert
        await expect(page.getByTestId('version-undo')).toBeFocused();
    });

    test('the history is a dialog over the note, and Esc goes back to the note', async ({page}) => {
        // arrange
        await page.goto(HISTORY.url.doc(docs.doc.path));
        await page.getByTestId('doc-history').click();
        await expect(page.getByTestId('history-list')).toBeVisible();

        // act
        await page.keyboard.press('Escape');

        // assert
        await expect(page.getByTestId('history-list')).toHaveCount(0);
        await expect(page).toHaveURL(HISTORY.url.doc(docs.doc.path));
        await expect(page.getByTestId('doc')).toBeVisible();
    });

    test('the ✕ of the history lets the dialog fade out, then goes to the note', async ({page}) => {
        // arrange
        await page.goto(HISTORY.url.doc(docs.doc.path));
        await page.getByTestId('doc-history').click();
        const content = page.getByTestId('history-dialog').locator('.mantine-Modal-content');
        await expect.poll(() => content.evaluate((el) => el.style.opacity)).toBe('1');
        const faded = await watchStyle(page, '[data-testid=history-dialog] .mantine-Modal-content', 'opacity');

        // act
        await page.getByTestId('history-close').click();

        // assert
        await expect(page).toHaveURL(HISTORY.url.doc(docs.doc.path));
        await expect(page.getByTestId('history-list')).toHaveCount(0);
        const dialogAt = new URL(HISTORY.url.history(docs.doc.path)).pathname;
        expect(await faded()).toEqual([{path: dialogAt, value: '1'}, {path: dialogAt, value: '0'}]);
    });

    test('the ✕ of the history goes back to the note it was opened from, so Back from the note leaves it', async ({page}) => {
        // arrange
        await page.goto(HISTORY.url.dir(docs.doc.folder));
        await page.locator(`[data-testid=dir-row][data-path="${docs.doc.path}"]`).click();
        await expect(page.getByTestId('doc')).toBeVisible();
        await page.getByTestId('doc-history').click();
        await expect(page.getByTestId('history-list')).toBeVisible();

        // act
        await page.getByTestId('history-close').click();
        await expect(page).toHaveURL(HISTORY.url.doc(docs.doc.path));
        await page.goBack();

        // assert
        await expect(page).toHaveURL(HISTORY.url.dir(docs.doc.folder));
    });

    test('the history opened at its own address leaves no entry of its own once closed', async ({page}) => {
        // arrange
        await page.goto(HISTORY.url.dir(docs.doc.folder));
        await page.goto(HISTORY.url.history(docs.doc.path));
        await expect(page.getByTestId('history-list')).toBeVisible();

        // act
        await page.getByTestId('history-close').click();
        await expect(page).toHaveURL(HISTORY.url.doc(docs.doc.path));
        await page.goBack();

        // assert
        await expect(page).toHaveURL(HISTORY.url.dir(docs.doc.folder));
    });

    test('the history expands to nearly the whole window, and stays so', async ({page}) => {
        // arrange
        await page.goto(HISTORY.url.history(docs.doc.path));
        const dialog = page.getByTestId('history-dialog');
        const content = dialog.locator('.mantine-Modal-content');
        await expect(dialog).toHaveAttribute('data-expanded', 'false');
        const before = await content.boundingBox();

        // act
        await page.getByTestId('history-expand').click();

        // assert
        await expect(dialog).toHaveAttribute('data-expanded', 'true');
        await expect.poll(async () => (await content.boundingBox())?.width).toBe(page.viewportSize().width - 32);
        expect((await content.boundingBox()).width).toBeGreaterThan(before.width);
        await page.reload();
        await expect(page.getByTestId('history-dialog')).toHaveAttribute('data-expanded', 'true');
        await page.getByTestId('history-expand').click();
        await expect(page.getByTestId('history-dialog')).toHaveAttribute('data-expanded', 'false');
    });

    test('read-only mode lists the versions and offers no restore', async ({page}) => {
        await signIn(page, {baseURL: READONLY.baseURL, from: routes.history(docs.doc.path)});

        await expect(page.getByTestId('version').first()).toBeVisible();
        await expect(page.getByTestId('version-restore')).toHaveCount(0);
        await expect(page.getByTestId('version-undo')).toHaveCount(0);
        await shot(page, 'history-readonly');
    });

    test('read-only mode offers a version of a file as a download, and nothing to write', async ({page}) => {
        // act
        await signIn(page, {baseURL: READONLY.baseURL, from: routes.history('logo.png')});

        // assert
        await expect(page.getByTestId('version-download')).toHaveText(text.history.download);
        await expect(page.getByTestId('version-restore')).toHaveCount(0);
        await expect(page.getByTestId('version-undo')).toHaveCount(0);
        const href = await page.getByTestId('version-download').getAttribute('href');
        expect(await fetchBytes(page, href)).toEqual(Array.from(fs.readFileSync(fixtureFile('logo.png', READONLY))));
    });

    test('a text file has its versions, its patch, and Undo and Restore, as a note does', async ({page}) => {
        // arrange
        const stamp = Date.now();
        const filePath = `${FOLDER}/list-${stamp}.txt`;
        const first = `milk ${stamp}\nbread\n`;
        const created = await jsonRequest(page, 'PUT', HISTORY.url.api(`/file/${filePath}`), {content: first, rev: ''});
        const edited = await jsonRequest(page, 'PUT', HISTORY.url.api(`/file/${filePath}`),
            {content: `${first}eggs\n`, rev: JSON.parse(created.body).rev});
        expect(edited.status).toBe(200);
        await page.goto(HISTORY.url.doc(filePath));

        // act
        await page.getByTestId('file-history').click();

        // assert
        await expect(page).toHaveURL(HISTORY.url.history(filePath));
        await expect(page.getByTestId('file')).toBeVisible();
        await expect(page.getByTestId('version')).toHaveCount(2);
        await expect(page.getByTestId('history-diff')).toContainText('eggs');
        await expect(page.getByTestId('history-diff-view')).toHaveCount(0);
        await expect(page.getByTestId('history-actions-hint')).toHaveCount(0);
        await shot(page, 'history-text-file');

        // act
        await page.getByTestId('version-undo').click();
        await page.getByTestId('modal-confirm').click();

        // assert
        await expect(page.locator('[data-testid=toast][data-kind="ok"]')).toContainText(text.toast.undone);
        await expect.poll(() => readFixture(filePath, HISTORY)).toBe(first);
        await expect(page.getByTestId('version')).toHaveCount(3);
        await expect(page.getByTestId('file-code')).not.toContainText('eggs');

        // act
        await page.getByTestId('version').nth(1).click();
        await page.getByTestId('version-restore').click();
        await page.getByTestId('modal-confirm').click();

        // assert
        await expect(page.locator('[data-testid=toast][data-kind="ok"]').last()).toContainText(text.toast.restored);
        await expect.poll(() => readFixture(filePath, HISTORY)).toBe(`${first}eggs\n`);
        await expect(page.getByTestId('version')).toHaveCount(4);
        await expect(page.getByTestId('file-code')).toContainText('eggs');
    });

    test('a picture shows each version before and after its change, and is restored', async ({page}) => {
        // arrange
        const filePath = `${FOLDER}/dot-${Date.now()}.png`;
        await writeOnDisk(page, filePath, [RED_DOT, CLEAR_DOT]);
        const picture = (side) => page.getByTestId(`version-file-${side}`).locator('img');
        const loaded = (side) => picture(side).evaluate((img) => img.complete && img.naturalWidth);

        // act
        await page.goto(HISTORY.url.history(filePath));

        // assert
        await expect(page.getByTestId('version')).toHaveCount(2);
        await expect.poll(() => loaded('before')).toBe(1);
        await expect.poll(() => loaded('after')).toBe(1);
        await expect(picture('before')).toHaveAttribute('src', /[?&]raw=before(&|$)/);
        await expect(picture('after')).toHaveAttribute('src', /[?&]raw=after(&|$)/);
        await expect(page.getByTestId('version-file-note')).toHaveCount(0);
        await expect(page.getByTestId('version-undo')).toHaveCount(0);
        await expect(page.getByTestId('version-restore')).toHaveCount(0);
        const download = page.getByTestId('version-download');
        await expect(download).toHaveText(text.history.download);
        await expect(download).toHaveAttribute('href', /[?&]raw=after(&|$)/);
        await expect(page.getByTestId('version-file').locator('a, button')).toHaveCount(0);
        await expect(download).toHaveAttribute('data-variant', 'secondary');
        await expect(download).toHaveCSS('color', rgb(lightTheme.palette.text));
        await expect(download).toHaveCSS('background-color', rgb(lightTheme.palette.popover));
        await expect(download).toHaveCSS('box-shadow', `${rgb(lightTheme.palette.border)} 0px 0px 0px 1px inset`);
        await shot(page, 'history-picture');

        // act
        await page.getByTestId('version').nth(1).click();

        // assert
        await expect(page.getByTestId('version-file-before')).toHaveCount(0);
        await expect.poll(() => loaded('after')).toBe(1);
        await expect(page.getByTestId('version-undo')).toHaveCount(0);
        await expect(page.getByTestId('version-restore')).toHaveText(text.history.restore);
        await expect(page.getByTestId('history-actions-hint')).toHaveCount(0);
        const picked = page.locator('[data-testid=version][data-selected=true]').locator('..');
        expect(await picked.locator('a[data-testid^=version-], button[data-testid^=version-]').evaluateAll((els) => els.map((el) => el.dataset.testid)))
            .toEqual(['version-restore', 'version-download']);
        const restoreBox = await page.getByTestId('version-restore').boundingBox();
        const downloadBox = await page.getByTestId('version-download').boundingBox();
        expect(downloadBox.y).toBe(restoreBox.y + restoreBox.height + 8);
        expect([downloadBox.x, downloadBox.width]).toEqual([restoreBox.x, restoreBox.width]);
        await page.getByTestId('version-restore').hover();
        await expect(page.getByRole('tooltip')).toHaveText(['Returns the whole file to this version']);

        // act
        await page.getByTestId('version-restore').click();

        // assert
        await expect(page.locator('[data-testid=modal][data-variant="confirm"]')).toContainText('The file is overwritten with the version from');

        // act
        await page.getByTestId('modal-confirm').click();

        // assert
        await expect(page.locator('[data-testid=toast][data-kind="ok"]')).toContainText(text.toast.restored);
        await expect.poll(() => fs.readFileSync(fixtureFile(filePath, HISTORY)).equals(RED_DOT)).toBe(true);
        await expect(page.getByTestId('version')).toHaveCount(3);

        // act
        await page.goto(HISTORY.url.doc(filePath));

        // assert
        const shown = await page.getByTestId('file-preview').locator('img').getAttribute('src');
        expect(await fetchBytes(page, shown)).toEqual(Array.from(RED_DOT));
    });

    test('a file that is neither text nor a picture shows the size of each side and offers the version as a download', async ({page}) => {
        // arrange
        const filePath = `${FOLDER}/data-${Date.now()}.bin`;
        await writeOnDisk(page, filePath, [Buffer.from([0, 1, 2]), Buffer.from([0, 1, 2, 3])]);

        // act
        await page.goto(HISTORY.url.history(filePath));

        // assert
        await expect(page.getByTestId('version-file-note')).toHaveText('This file cannot be shown here. Download a version to open it.');
        await expect(page.getByTestId('version-file-before').getByTestId('version-file-size')).toHaveText('3 B');
        await expect(page.getByTestId('version-file-after').getByTestId('version-file-size')).toHaveText('4 B');
        await expect(page.getByTestId('version-file').locator('a, button')).toHaveCount(0);
        await expect(page.getByTestId('version-download')).toHaveText(text.history.download);
        expect(await fetchBytes(page, await page.getByTestId('version-download').getAttribute('href'))).toEqual([0, 1, 2, 3]);
        await expect(page.getByTestId('version-undo')).toHaveCount(0);
        await shot(page, 'history-other-file');
    });

    test('a side above the size the server reads is not shown, and a version above it is not offered as a download', async ({page}) => {
        // arrange
        const stamp = Date.now();
        const filePath = `${FOLDER}/dot-large-${stamp}.png`;
        const small = Buffer.concat([RED_DOT, Buffer.from(String(stamp))]);
        await writeOnDisk(page, filePath, [small, Buffer.concat([small, small])]);
        const versionRead = (url) => url.pathname.includes('/api/history/') && url.searchParams.has('rev') && !url.searchParams.has('raw');
        await page.route(versionRead, async (route) => {
            const res = await route.fetch();
            await route.fulfill({response: res, json: {...await res.json(), max_size: small.length}});
        });

        // act
        await page.goto(HISTORY.url.history(filePath));

        // assert
        await expect(page.getByTestId('version-file-before').locator('img')).toHaveCount(1);
        await expect(page.getByTestId('version-file-after').getByTestId('version-file-too-large')).toHaveText('Too large to show or download.');
        await expect(page.getByTestId('version-file-after').locator('img')).toHaveCount(0);
        await expect(page.getByTestId('version-download')).toHaveCount(0);
    });

    test('a version that deleted a file offers no download, and the version before it does', async ({page}) => {
        // arrange
        const filePath = `${FOLDER}/gone-${Date.now()}.bin`;
        await writeOnDisk(page, filePath, [Buffer.from([7, 8])]);
        removeFixture(filePath, HISTORY);
        await expect.poll(() => versionCount(page, filePath), {timeout: 15_000}).toBe(2);

        // act
        await page.goto(HISTORY.url.history(filePath));

        // assert
        await expect(page.getByTestId('version-file-before').getByTestId('version-file-size')).toHaveText('2 B');
        await expect(page.getByTestId('version-file-note')).toHaveText('This file cannot be shown here.');
        await expect(page.getByTestId('version-download')).toHaveCount(0);

        // act
        await page.getByTestId('version').nth(1).click();

        // assert
        await expect(page.getByTestId('version-download')).toHaveText(text.history.download);
        expect(await fetchBytes(page, await page.getByTestId('version-download').getAttribute('href'))).toEqual([7, 8]);
    });

    test('a file leads to its history from the topbar without a menu duplicate, and hides it where history is off', async ({page}) => {
        // arrange
        const filePath = `${FOLDER}/menu-${Date.now()}.txt`;
        const saved = await jsonRequest(page, 'PUT', HISTORY.url.api(`/file/${filePath}`), {content: 'menu\n', rev: ''});
        expect(saved.status).toBe(200);
        await page.goto(HISTORY.url.doc(filePath));
        await expect(page.getByTestId('file-history')).toBeVisible();

        // act
        await page.getByTestId('file-menu').click();
        await expect(page.getByTestId('file-menu-copy-link')).toBeVisible();
        await expect(page.getByTestId('file-menu-history')).toHaveCount(0);
        await page.keyboard.press('Escape');
        await page.getByTestId('file-history').click();

        // assert
        await expect(page).toHaveURL(HISTORY.url.history(filePath));
        await expect(page.getByTestId('version')).toHaveCount(1);

        // act
        await signIn(page, {baseURL: MAIN.baseURL, from: routes.doc('scripts/slugify.py')});
        await page.getByTestId('file-menu').click();

        // assert
        await expect(page.getByTestId('file-menu-copy-link')).toBeVisible();
        await expect(page.getByTestId('file-menu-history')).toHaveCount(0);
        await expect(page.getByTestId('file-history')).toHaveCount(0);
    });

    test('the History action leads to the page, and is gone where history is off', async ({page}) => {
        await page.goto(HISTORY.url.doc(docs.doc.path));
        await page.getByTestId('note-menu').click();
        await expect(page.getByTestId('note-menu-copy-link')).toBeVisible();
        await expect(page.getByTestId('note-menu-history')).toHaveCount(0);
        await page.keyboard.press('Escape');
        await page.getByTestId('doc-history').click();
        await expect(page).toHaveURL(HISTORY.url.history(docs.doc.path));
        await expect(page.getByTestId('doc')).toBeVisible();
        await expect(page.getByTestId('history-title')).toHaveText(text.history.title);
        await expect(page.getByTestId('version').first()).toBeVisible();

        await signIn(page, {baseURL: MAIN.baseURL, from: routes.doc(docs.doc.path)});
        await expect(page.getByTestId('note-menu')).toBeVisible();
        await expect(page.getByTestId('doc-history')).toHaveCount(0);
        await page.goto(MAIN.url.history(docs.doc.path));

        await expect(page.getByTestId('history-error')).toContainText('history is disabled');
        await expect(page.getByTestId('version')).toHaveCount(0);
        await shot(page, 'history-disabled');
    });
});
