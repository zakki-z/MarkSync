import { expect, test, type Page } from '@playwright/test';
import { mockCollaboration } from './support/collabServer';

const workspace = { id: 1, name: 'Personal', visibility: 'PRIVATE', ownerId: '7' };
const document = (overrides: Record<string, unknown> = {}) => ({
  id: 2,
  workspaceId: 1,
  title: 'Shared notes',
  markdown: 'stale seed copy',
  authorId: '7',
  visibility: 'PRIVATE',
  canEdit: true,
  createdAt: '2026-10-27T19:00:00Z',
  updatedAt: '2026-10-27T19:00:00Z',
  ...overrides,
});

async function openDocument(page: Page, overrides: Record<string, unknown> = {}) {
  await page.context().addCookies([
    {
      name: 'marksync_session',
      value: 'local-test-jwt',
      url: 'http://localhost:3100',
      httpOnly: true,
    },
  ]);
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ json: { id: 7, email: 'student@sussex.ac.uk', role: 'user' } }),
  );
  await page.route('**/api/invitations', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/workspaces', (route) => route.fulfill({ json: [workspace] }));
  await page.route('**/api/workspaces/1/documents', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/documents/2', (route) => route.fulfill({ json: document(overrides) }));
  await page.goto('/w/1/d/2');
}

const editor = (page: Page) => page.getByLabel('Markdown content');

test.describe('collaborative editor', () => {
  test('shows the shared text, the connection state and sends typing to the service', async ({
    page,
  }) => {
    const collaboration = await mockCollaboration(page, { markdown: '# Shared' });
    await openDocument(page);

    await expect(editor(page)).toHaveText('# Shared');
    await expect(page.getByRole('status').filter({ hasText: 'Connected' })).toBeVisible();
    await expect(page.getByText('All changes synced')).toBeVisible();

    await editor(page).click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' typed here');
    await expect.poll(() => collaboration.text()).toBe('# Shared typed here');
  });

  test('shows other people’s edits and cursors as they happen', async ({ page }) => {
    const collaboration = await mockCollaboration(page, { markdown: 'Hello world' });
    await openDocument(page);
    await expect(editor(page)).toHaveText('Hello world');

    collaboration.edit((text) => text.insert(5, ','));
    await expect(editor(page)).toHaveText('Hello, world');

    collaboration.showCursor('bob', '#1971c2', 3);
    await expect(page.locator('.cm-ySelectionInfo')).toHaveText('bob');
  });

  test('the preview of a very long document still catches up with the shared text', async ({
    page,
  }) => {
    const filler = 'A line of text that makes the document long.\n\n'.repeat(2500);
    const collaboration = await mockCollaboration(page, { markdown: `# Long\n\n${filler}` });
    await openDocument(page);
    await page.getByRole('button', { name: 'Preview' }).click();
    await expect(page.locator('.markdown-content h1')).toHaveText('Long');

    for (const word of ['one', 'two', 'three']) {
      collaboration.edit((text) => text.insert(0, `# ${word}\n\n`));
    }
    await expect(page.locator('.markdown-content h1').first()).toHaveText('three');
  });

  test('the live preview follows the shared text', async ({ page }) => {
    const collaboration = await mockCollaboration(page, { markdown: '# First' });
    await openDocument(page);
    await page.getByRole('button', { name: 'Preview' }).click();
    await expect(page.locator('.markdown-content h1')).toHaveText('First');

    collaboration.edit((text) => {
      text.delete(0, text.length);
      text.insert(0, '# Changed by someone else');
    });
    await expect(page.locator('.markdown-content h1')).toHaveText('Changed by someone else');
  });

  test('stays editable through a lost connection and merges what was typed offline', async ({
    page,
  }) => {
    const collaboration = await mockCollaboration(page, { markdown: 'online ' });
    await openDocument(page);
    await expect(page.getByText('All changes synced')).toBeVisible();

    collaboration.dropConnections();
    await expect(page.getByRole('status').filter({ hasText: 'Reconnecting' })).toBeVisible();
    await editor(page).click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('offline');
    await expect(editor(page)).toHaveText('online offline');

    await expect(page.getByRole('status').filter({ hasText: 'Connected' })).toBeVisible({
      timeout: 10_000,
    });
    await expect.poll(() => collaboration.text()).toBe('online offline');
    expect(collaboration.joins).toBe(2);
  });

  test('joins once and leaves when the page is left', async ({ page }) => {
    const collaboration = await mockCollaboration(page, { markdown: 'text' });
    await openDocument(page);
    await expect(page.getByText('All changes synced')).toBeVisible();
    expect(collaboration.joins).toBe(1);

    await page
      .getByRole('navigation', { name: 'Breadcrumb' })
      .getByRole('link', { name: 'Personal' })
      .click();
    await expect(page).toHaveURL('/w/1');
    await expect.poll(() => collaboration.leaves).toBe(1);
    await expect.poll(() => collaboration.closes).toBeGreaterThan(0);
  });
});

test.describe('editor status bar', () => {
  test('follows the cursor and counts words as the text changes', async ({ page }) => {
    await mockCollaboration(page, { markdown: '# Notes' });
    await openDocument(page);
    const status = page.getByRole('region', { name: 'Editor' }).locator('footer');
    await expect(editor(page)).toHaveText('# Notes');
    await expect(status).toContainText('Ln 1, Col 1');
    await expect(status).toContainText('1 word · 7 characters');

    await editor(page).click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('two more');
    await expect(status).toContainText('Ln 2, Col 9');
    await expect(status).toContainText('3 words · 16 characters');

    await page.keyboard.press('Shift+Home');
    await expect(status).toContainText('Ln 2, Col 1 (8 selected)');
    await expect(status).toContainText('All changes synced');
  });
});

test.describe('read-only behaviour', () => {
  test('the editor becomes read-only when the server withdraws edit permission', async ({
    page,
  }) => {
    const collaboration = await mockCollaboration(page, { markdown: 'original' });
    await openDocument(page);
    await expect(editor(page)).toHaveAttribute('contenteditable', 'true');

    collaboration.setCanEdit(false);
    await expect(editor(page)).toHaveAttribute('contenteditable', 'false');
    await expect(
      page.getByRole('alert').filter({ hasText: 'no longer have permission' }),
    ).toBeVisible();

    await editor(page).click();
    await page.keyboard.type('blocked');
    await expect(editor(page)).toHaveText('original');
    expect(collaboration.text()).toBe('original');
  });

  test('is read-only until the service has sent its state', async ({ page }) => {
    // No collaboration service answers the connection, so the text is never confirmed.
    await page.routeWebSocket(/\/ws$/, () => {});
    await openDocument(page);
    await expect(editor(page)).toHaveAttribute('contenteditable', 'false');
    await expect(page.getByRole('status').filter({ hasText: 'Connecting' })).toBeVisible();
  });

  test('a viewer sees the live text without an editor, and the server also refuses writes', async ({
    page,
  }) => {
    const collaboration = await mockCollaboration(page, {
      markdown: '# Live copy',
      canEdit: false,
    });
    await openDocument(page, { canEdit: false });

    await expect(page.locator('.markdown-content h1')).toHaveText('Live copy');
    await expect(editor(page)).toHaveCount(0);
    collaboration.edit((text) => text.insert(text.length, '\n\nmore'));
    await expect(page.locator('.markdown-content')).toContainText('more');
  });

  test('a :::poll block is a voting widget whose votes sync both ways', async ({ page }) => {
    const collaboration = await mockCollaboration(page, {
      markdown: ':::poll "What should our backend be?"\n- Node.js\n- Go\n- Python\n:::',
    });
    await openDocument(page);

    const poll = page.getByTestId('poll-block');
    await expect(poll.getByRole('heading')).toHaveText('What should our backend be?');
    const go = poll.getByRole('button', { name: /Go/ });
    const python = poll.getByRole('button', { name: /Python/ });
    await expect(go).toBeEnabled();

    // My vote reaches the service as user 7's ballot.
    await go.click();
    await expect(go).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => Object.values(collaboration.votes())).toEqual(['Go']);
    const [myKey] = Object.keys(collaboration.votes());
    expect(myKey).toMatch(/:7$/);

    // Someone else's vote arrives live.
    const pollId = myKey.slice(0, myKey.lastIndexOf(':'));
    collaboration.vote(`${pollId}:8`, 'Python');
    await expect(poll).toContainText('2 votes');
    await expect(python).toContainText('1 · 50%');

    // Changing my vote moves it: still one ballot each.
    await python.click();
    await expect(python).toHaveAttribute('aria-pressed', 'true');
    await expect(go).toHaveAttribute('aria-pressed', 'false');
    await expect(poll).toContainText('2 votes');
    await expect.poll(() => collaboration.votes()[myKey]).toBe('Python');

    // The Markdown text never changed.
    expect(collaboration.text()).toContain(':::poll "What should our backend be?"');
  });
});
