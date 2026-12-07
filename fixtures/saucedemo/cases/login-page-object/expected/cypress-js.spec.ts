// Migrated from: cypress-js/login-page-object.cy.js
import { test as base, expect, type Page } from '@playwright/test';

async function login(page: Page, user: string, password: string): Promise<void> {
  await page.locator('[data-test="username"]').fill(user);
  await page.locator('[data-test="password"]').fill(password);
  await page.locator('[data-test="login-button"]').click();
}

type MigratedFixtures = {
  login: (user: string, password: string) => Promise<void>;
};

const test = base.extend<MigratedFixtures>({
  login: async ({ page }, use) => {
    await use(async (user: string, password: string) => login(page, user, password));
  },
});

test.describe('Login', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('https://www.saucedemo.com/');
  });

  test('logs in with the page object', async ({ page, login }) => {
    await login('standard_user', 'secret_sauce');
    await expect(page).toHaveURL(/\/inventory\.html/);
    await expect(page.locator('[data-test="title"]')).toHaveText('Products');
  });
});
