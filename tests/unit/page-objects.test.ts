import { describe, expect, it } from 'vitest';
import { convertSource } from '../../src/core/convert.js';
import { toGoldenReport } from '../../src/core/report.js';

async function convert(
  framework: 'cypress-js' | 'selenium-java' | 'selenium-python',
  text: string,
) {
  const result = await convertSource(framework, 'sample', text, null);
  const golden = toGoldenReport(result.report);
  return { spec: result.spec, status: golden.status, flags: golden.flags.map((f) => f.ruleId) };
}

describe('page objects and helpers', () => {
  it('converts a Java helper method on the test class into a fixture', async () => {
    const text = [
      'class T {',
      '    private WebDriver driver;',
      '    @BeforeEach',
      '    void setUp() {',
      '        driver = new ChromeDriver();',
      '        driver.get("https://www.saucedemo.com/");',
      '    }',
      '    void login(String user, String password) {',
      '        driver.findElement(By.id("user-name")).sendKeys(user);',
      '        driver.findElement(By.id("password")).sendKeys(password);',
      '        driver.findElement(By.id("login-button")).click();',
      '    }',
      '    @Test',
      '    void logsIn() {',
      '        login("standard_user", "secret_sauce");',
      '        assertTrue(driver.getCurrentUrl().contains("/inventory.html"));',
      '    }',
      '}',
      '',
    ].join('\n');
    const r = await convert('selenium-java', text);
    expect(r.status).toBe('converted');
    expect(r.spec).toContain('async function login(page: Page, user: string, password: string)');
    expect(r.spec).toContain("await login('standard_user', 'secret_sauce');");
    expect(r.spec).not.toContain('test.fixme');
    expect(r.flags).toContain('CORE_HELPER');
  });

  it('leaves a Java page object blocked when a method uses the JavaScript executor', async () => {
    const text = [
      'class LoginPage {',
      '    private WebDriver driver;',
      '    LoginPage(WebDriver driver) { this.driver = driver; }',
      '    void login(String user) {',
      '        ((JavascriptExecutor) driver).executeScript("return 1");',
      '    }',
      '}',
      'class T {',
      '    private WebDriver driver;',
      '    @Test',
      '    void t() {',
      '        driver.get("https://www.saucedemo.com/");',
      '    }',
      '}',
      '',
    ].join('\n');
    const r = await convert('selenium-java', text);
    expect(r.status).toBe('blocked');
    expect(r.spec).toContain('test.fixme');
    expect(r.spec).not.toContain('constructor(private readonly page: Page)');
    expect(r.flags).toContain('CORE_UNKNOWN_STATEMENT');
  });

  it('leaves a Cypress command blocked when its body uses cy.intercept', async () => {
    const text = [
      "Cypress.Commands.add('login', (user) => {",
      "  cy.intercept('POST', '/api');",
      "  cy.get('#user-name').type(user);",
      '});',
      "describe('Login', () => {",
      "  it('logs in', () => {",
      "    cy.login('standard_user');",
      '  });',
      '});',
      '',
    ].join('\n');
    const r = await convert('cypress-js', text);
    expect(r.status).toBe('blocked');
    expect(r.spec).toContain('test.fixme');
    expect(r.spec).not.toContain('async function login');
    expect(r.flags).toContain('CY_CUSTOM_COMMAND');
  });

  it('still blocks a page object that lives in another file', async () => {
    const text = [
      'class T {',
      '    private WebDriver driver;',
      '    @Test',
      '    void t() {',
      '        driver = new ChromeDriver();',
      '        LoginPage loginPage = new LoginPage(driver);',
      '        loginPage.login("standard_user", "secret_sauce");',
      '    }',
      '}',
      '',
    ].join('\n');
    const r = await convert('selenium-java', text);
    expect(r.status).toBe('blocked');
    expect(r.spec).toContain('test.fixme');
    expect(r.spec).not.toContain('new LoginPage(page)');
  });

  it('still blocks a custom command that is not defined in the file', async () => {
    const text = [
      "describe('Login', () => {",
      "  it('logs in', () => {",
      "    cy.login('standard_user', 'secret_sauce');",
      '  });',
      '});',
      '',
    ].join('\n');
    const r = await convert('cypress-js', text);
    expect(r.status).toBe('blocked');
    expect(r.flags).toContain('CY_CUSTOM_COMMAND');
    expect(r.spec).not.toContain('MigratedFixtures');
  });
});
