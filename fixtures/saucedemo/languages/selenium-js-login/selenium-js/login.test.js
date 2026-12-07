const { Builder, By } = require('selenium-webdriver');

describe('Login', () => {
  let driver;

  beforeEach(async () => {
    driver = await new Builder().forBrowser('chrome').build();
    await driver.get('https://www.saucedemo.com/');
  });

  afterEach(async () => {
    await driver.quit();
  });

  it('logs in with the standard user', async () => {
    await driver.findElement(By.css('[data-test="username"]')).sendKeys('standard_user');
    await driver.findElement(By.css('[data-test="password"]')).sendKeys('secret_sauce');
    await driver.findElement(By.css('[data-test="login-button"]')).click();
    expect(await driver.getCurrentUrl()).toContain('/inventory.html');
    expect(await driver.findElement(By.css('[data-test="title"]')).getText()).toBe('Products');
  });
});
