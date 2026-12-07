// Migrated from: selenium-python/test_login_page_object.py
import { test, expect, type Page } from '@playwright/test';

class LoginPage {
  constructor(private readonly page: Page) {}

  async login(user: string, password: string): Promise<void> {
    await this.page.locator('#user-name').fill(user);
    await this.page.locator('[data-test="password"]').fill(password);
    await this.page.locator('#login-button').click();
  }
}

test.describe('TestLoginPageObject', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('https://www.saucedemo.com/');
  });

  test('test_logs_in_with_the_page_object', async ({ page }) => {
    const login_page = new LoginPage(page);
    await login_page.login('standard_user', 'secret_sauce');
    await expect(page).toHaveURL(/\/inventory\.html/);
    await expect(page.locator('[data-test="title"]')).toHaveText('Products');
  });
});
