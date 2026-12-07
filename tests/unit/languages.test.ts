import { describe, expect, it } from 'vitest';
import { convertSource } from '../../src/core/convert.js';
import { toGoldenReport } from '../../src/core/report.js';

describe('selenium-js extractor', () => {
  it('blocks executeScript and keeps the test from passing', async () => {
    const text = [
      "const { Builder } = require('selenium-webdriver');",
      "describe('Login', () => {",
      '  let driver;',
      '  it("runs script", async () => {',
      '    driver = await new Builder().forBrowser("chrome").build();',
      '    await driver.executeScript("return 1");',
      '  });',
      '});',
      '',
    ].join('\n');
    const result = await convertSource('selenium-js', 'script.test.js', text, null);
    const golden = toGoldenReport(result.report);
    expect(golden.status).toBe('blocked');
    expect(result.spec).toContain('test.fixme');
    expect(result.spec).toContain('CORE_JS_EXECUTOR');
  });
});
