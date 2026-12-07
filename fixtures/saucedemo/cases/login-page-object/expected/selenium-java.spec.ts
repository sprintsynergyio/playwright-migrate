// Migrated from: selenium-java/LoginPageObjectTest.java
import { test, expect, type Page } from '@playwright/test';

class LoginPage {
  constructor(private readonly page: Page) {}

  async login(user: string, password: string): Promise<void> {
    await this.page.locator('#user-name').fill(user);
    await this.page.locator('[data-test="password"]').fill(password);
    await this.page.locator('#login-button').click();
  }
}

test.describe('LoginPageObjectTest', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('https://www.saucedemo.com/');
  });

  test('logsInWithThePageObject', async ({ page }) => {
    const loginPage = new LoginPage(page);
    await loginPage.login('standard_user', 'secret_sauce');
    await expect(page).toHaveURL(/\/inventory\.html/);
    await expect(page.locator('[data-test="title"]')).toHaveText('Products');
  });
});
