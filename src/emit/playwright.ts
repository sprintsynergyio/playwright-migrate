// Turns the IR into a Playwright Test file. Pure: no file system access.
import { format } from 'prettier';
import type {
  AssertStep,
  CallArg,
  Flag,
  Hook,
  LibraryFunction,
  Locator,
  LocatorBase,
  LocatorChainItem,
  MigrationFile,
  OutputText,
  PageObject,
  SourceSpan,
  Step,
  SuiteItem,
  Test,
} from '../core/ir.js';
import {
  collectTests,
  deriveTestStatus,
  hasBlockedSetup,
  isLibraryModule,
  librarySteps,
} from '../core/status.js';

export const PRETTIER_OPTIONS = {
  parser: 'typescript',
  singleQuote: true,
  printWidth: 100,
  trailingComma: 'all',
} as const;

// A JavaScript string literal. Prettier later picks the quote style.
export function str(value: string): string {
  return JSON.stringify(value);
}

// A literal is quoted. A helper parameter is emitted as an identifier.
export function textExpr(value: OutputText): string {
  if (typeof value === 'string') return str(value);
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value.param)) {
    throw new Error(`Invalid parameter name: ${value.param}`);
  }
  return value.param;
}

function argExpr(value: CallArg): string {
  return typeof value === 'number' ? String(value) : textExpr(value);
}

// A regex literal that matches the text anywhere (used for "URL or title contains").
export function containsRegex(text: string): string {
  return `/${text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}/`;
}

function locatorCall(base: LocatorBase): string {
  switch (base.strategy) {
    case 'css':
      return `locator(${textExpr(base.value)})`;
    case 'xpath':
      return `locator(${textExpr(typeof base.value === 'string' ? `xpath=${base.value}` : base.value)})`;
    case 'text':
      return base.options?.exact
        ? `getByText(${textExpr(base.value)}, { exact: true })`
        : `getByText(${textExpr(base.value)})`;
    case 'role': {
      const opts: string[] = [];
      if (base.options?.name !== undefined) opts.push(`name: ${textExpr(base.options.name)}`);
      if (base.options?.exact) opts.push('exact: true');
      const role = typeof base.value === 'string' ? base.value : textExpr(base.value);
      return opts.length > 0
        ? `getByRole(${typeof base.value === 'string' ? str(base.value) : role}, { ${opts.join(', ')} })`
        : `getByRole(${typeof base.value === 'string' ? str(base.value) : role})`;
    }
  }
}

function chainCall(item: LocatorChainItem): string {
  switch (item.kind) {
    case 'locator':
      return locatorCall(item);
    case 'nth':
      return `nth(${item.index})`;
    case 'first':
      return 'first()';
    case 'last':
      return 'last()';
    case 'hasText':
      return `filter({ hasText: ${str(item.text)} })`;
  }
}

export function locatorExpr(loc: Locator, pageRef = 'page'): string {
  return [pageRef, locatorCall(loc), ...loc.chain.map(chainCall)].join('.');
}

const MATCHERS: Record<AssertStep['assertion'], string> = {
  visible: 'toBeVisible',
  hidden: 'toBeHidden',
  attached: 'toBeAttached',
  text: 'toHaveText',
  containText: 'toContainText',
  value: 'toHaveValue',
  attribute: 'toHaveAttribute',
  containClass: 'toContainClass',
  enabled: 'toBeEnabled',
  disabled: 'toBeDisabled',
  checked: 'toBeChecked',
  count: 'toHaveCount',
  url: 'toHaveURL',
  urlContains: 'toHaveURL',
  title: 'toHaveTitle',
  titleContains: 'toHaveTitle',
};

function literal(value: OutputText | number): string {
  return typeof value === 'number' ? String(value) : textExpr(value);
}

function assertArgs(step: AssertStep): string {
  const { assertion, expected, attribute } = step;
  if (assertion === 'urlContains' || assertion === 'titleContains') {
    if (typeof expected === 'object') return `new RegExp(${textExpr(expected)})`;
    return containsRegex(expected === undefined ? '' : String(expected));
  }
  if (assertion === 'attribute') {
    const name = str(attribute ?? '');
    return expected === undefined ? name : `${name}, ${literal(expected)}`;
  }
  return expected === undefined ? '' : literal(expected);
}

function assertLine(step: AssertStep, pageRef: string): string {
  const subject = step.target === 'page' ? pageRef : locatorExpr(step.target, pageRef);
  const not = step.negated ? '.not' : '';
  return `await expect(${subject})${not}.${MATCHERS[step.assertion]}(${assertArgs(step)});`;
}

function flagComment(flag: Flag): string {
  return `// playwright-migrate ${flag.level} ${flag.ruleId}: ${flag.message}`;
}

// The source of a blocked step as comments, dedented by the column where the statement starts.
export function sourceComment(item: { span: SourceSpan }): string[] {
  const { startLine, endLine, startColumn, text } = item.span;
  const lines = text.split('\n');
  if (startLine === endLine && lines.length === 1) return [`// Source line ${startLine}: ${text}`];
  const dedent = (line: string, i: number): string => {
    if (i === 0) return line;
    const lead = line.length - line.trimStart().length;
    return line.slice(Math.min(lead, startColumn));
  };
  return [
    `// Source lines ${startLine}-${endLine}:`,
    ...lines.map((l, i) => `//   ${dedent(l, i)}`),
  ];
}

// Code lines for one step. Comments come first. Removed steps give no lines.
export function stepLines(step: Step, pageRef = 'page'): { comments: string[]; code: string[] } {
  const comments = step.flags.filter((f) => f.level !== 'INFO').map(flagComment);
  switch (step.kind) {
    case 'navigate': {
      const call = {
        goto: `goto(${step.url === undefined ? str('') : textExpr(step.url)})`,
        reload: 'reload()',
        back: 'goBack()',
        forward: 'goForward()',
      }[step.action];
      return { comments, code: [`await ${pageRef}.${call};`] };
    }
    case 'action': {
      let args = '';
      if (step.action === 'selectOption' && step.select) {
        const s = step.select;
        args =
          s.by === 'valueOrLabel'
            ? str(s.value)
            : s.by === 'index'
              ? `{ index: ${s.index} }`
              : `{ ${s.by}: ${str(s.value)} }`;
      } else if (step.value !== undefined) {
        args = textExpr(step.value);
      }
      return {
        comments,
        code: [`await ${locatorExpr(step.target, pageRef)}.${step.action}(${args});`],
      };
    }
    case 'assert':
      return { comments, code: [assertLine(step, pageRef)] };
    case 'wait':
      return { comments, code: [`await ${pageRef}.waitForTimeout(${step.ms});`] };
    case 'bind':
      return {
        comments,
        code: [`const ${step.variable} = new ${step.className}(${pageRef});`],
      };
    case 'call': {
      const args = step.args.map(argExpr);
      if (step.passPage) args.unshift(pageRef);
      const target = step.receiver ? `${step.receiver}.${step.name}` : step.name;
      return { comments, code: [`await ${target}(${args.join(', ')});`] };
    }
    case 'removed':
      return { comments, code: [] };
    case 'unknown':
      return { comments: [...comments, ...sourceComment(step)], code: [] };
  }
}

type Body = { lines: string[]; usesPage: boolean; usesExpect: boolean; fixtures: string[] };

function body(steps: Step[], pageRef = 'page'): Body {
  const lines: string[] = [];
  let usesPage = false;
  let usesExpect = false;
  const fixtures: string[] = [];
  for (const step of steps) {
    const { comments, code } = stepLines(step, pageRef);
    lines.push(...comments, ...code);
    if (code.length > 0 && step.kind !== 'call') usesPage = true;
    if (step.kind === 'call' && !step.receiver && !step.passPage && !fixtures.includes(step.name)) {
      fixtures.push(step.name);
    }
    if (step.kind === 'assert') usesExpect = true;
  }
  return { lines, usesPage, usesExpect, fixtures };
}

function fixtureArg(b: Body): string {
  const names = [...(b.usesPage ? ['page'] : []), ...b.fixtures];
  return names.length > 0 ? `async ({ ${names.join(', ')} }) =>` : 'async () =>';
}

const PARAM_TYPE = { string: 'string', number: 'number' } as const;

function paramList(params: LibraryFunction['params']): string {
  return params.map((p) => `${p.name}: ${PARAM_TYPE[p.type]}`).join(', ');
}

function paramNames(params: LibraryFunction['params']): string {
  return params.map((p) => p.name).join(', ');
}

function emitFunction(fn: LibraryFunction, pageRef: string): string[] {
  const params = paramList(fn.params);
  const head = params.length > 0 ? `page: Page, ${params}` : 'page: Page';
  const b = body(fn.steps, pageRef);
  return [`async function ${fn.name}(${head}): Promise<void> {`, ...b.lines, '}'];
}

function emitPageClass(page: PageObject, exported: boolean): string[] {
  const keyword = exported ? 'export class' : 'class';
  const methods = page.methods.flatMap((method, index) => {
    const params = paramList(method.params);
    const b = body(method.steps, 'this.page');
    const chunk = [`async ${method.name}(${params}): Promise<void> {`, ...b.lines, '}'];
    return index === 0 ? chunk : ['', ...chunk];
  });
  return [
    `${keyword} ${page.name} {`,
    'constructor(private readonly page: Page) {}',
    '',
    ...methods,
    '}',
  ];
}

function emitFixtures(helpers: LibraryFunction[]): string[] {
  const fields = helpers.map((h) => `${h.name}: (${paramList(h.params)}) => Promise<void>;`);
  const bodies = helpers.map((h) => {
    const names = paramNames(h.params);
    const typed = paramList(h.params);
    const passed = names.length > 0 ? `page, ${names}` : 'page';
    return [
      `${h.name}: async ({ page }, use) => {`,
      `await use(async (${typed}) => ${h.name}(${passed}));`,
      '},',
    ];
  });
  return [
    'type MigratedFixtures = {',
    ...fields,
    '};',
    '',
    'const test = base.extend<MigratedFixtures>({',
    ...bodies.flat(),
    '});',
  ];
}

function importLine(file: MigrationFile, expectUsed: boolean, pageUsed: boolean): string {
  const names: string[] = [];
  if ((file.helpers ?? []).length > 0) names.push('test as base');
  else if (!isLibraryModule(file) || file.fixtureFrom) names.push('test');
  if (expectUsed) names.push('expect');
  if (pageUsed) names.push('type Page');
  if (file.fixtureFrom && (file.helpers ?? []).length === 0 && !pageUsed) {
    return `import { test, expect } from ${str(file.fixtureFrom)};`.replace(
      expectUsed ? '' : ', expect',
      '',
    );
  }
  const from = file.fixtureFrom ?? '@playwright/test';
  if (names.length === 0) return `import { type Page } from ${str(from)};`;
  return `import { ${names.join(', ')} } from ${str(from)};`;
}

function libraryChunks(file: MigrationFile, exported: boolean): string[] {
  const classes = (file.pageObjects ?? []).flatMap((page, index) => {
    const chunk = emitPageClass(page, exported);
    return index === 0 ? chunk : ['', ...chunk];
  });
  const helpers = file.helpers ?? [];
  const fns = helpers.flatMap((fn, index) => {
    const chunk = emitFunction(fn, 'page');
    return index === 0 && classes.length === 0 ? chunk : ['', ...chunk];
  });
  const fixtures = helpers.length > 0 ? ['', ...emitFixtures(helpers)] : [];
  return [...classes, ...fns, ...fixtures];
}

// A hook is emitted unless every step is removed (for example a driver.quit() teardown).
export function isHookEmitted(hook: Hook): boolean {
  return hook.steps.some((s) => s.kind !== 'removed');
}

// Put at the top of every test when code outside the tests was dropped with a BLOCK flag.
export const SETUP_BLOCKED_COMMENT =
  '// playwright-migrate: code outside this test was not converted, so the test is marked fixme. See the BLOCK flags at the top of the file.';

export function emitPlaywrightRaw(file: MigrationFile): string {
  const setupBlocked = hasBlockedSetup(file);
  const blockedTests = new Set<Test>(
    collectTests(file)
      .filter((t) => deriveTestStatus(t) === 'blocked')
      .map((t) => t.test),
  );
  let usesExpect = librarySteps(file).some((step) => step.kind === 'assert');

  const items = (list: SuiteItem[]): string[] => {
    const chunks: string[][] = [];
    for (const item of list) {
      if (item.type === 'hook') {
        if (!isHookEmitted(item.hook)) continue;
        const b = body(item.hook.steps);
        usesExpect ||= b.usesExpect;
        chunks.push([`test.${item.hook.kind}(${fixtureArg(b)} {`, ...b.lines, '});']);
      } else if (item.type === 'test') {
        const t = item.test;
        const b = body(t.steps);
        usesExpect ||= b.usesExpect;
        const fn = blockedTests.has(t) ? 'test.fixme' : t.skipped ? 'test.skip' : 'test';
        const lines = setupBlocked ? [SETUP_BLOCKED_COMMENT, ...b.lines] : b.lines;
        chunks.push([`${fn}(${str(t.name)}, ${fixtureArg(b)} {`, ...lines, '});']);
      } else {
        const s = item.suite;
        const fn = s.skipped ? 'test.describe.skip' : 'test.describe';
        chunks.push([`${fn}(${str(s.name)}, () => {`, ...items(s.items), '});']);
      }
    }
    return chunks.flatMap((c, i) => (i === 0 ? c : ['', ...c]));
  };

  // WARN and BLOCK file flags print the rule message and the source they point to.
  const fileComments = file.fileFlags
    .filter((f) => f.level !== 'INFO')
    .flatMap((f) => [flagComment(f), ...sourceComment(f)]);
  const main = items(file.items);
  const pages = (file.pageObjects ?? []).length > 0;
  const helpers = (file.helpers ?? []).length > 0;
  const pageUsed = pages || helpers;
  const imported = (file.imports ?? []).flatMap((ref) => [
    `import { ${ref.names.join(', ')} } from ${str(ref.from)};`,
  ]);
  const library = libraryChunks(file, isLibraryModule(file));
  // Files with no library keep the original import line, byte for byte.
  const playwrightImport =
    !pages && !helpers && !file.fixtureFrom
      ? usesExpect
        ? "import { test, expect } from '@playwright/test';"
        : "import { test } from '@playwright/test';"
      : importLine(file, usesExpect, pageUsed);
  const head = [`// Migrated from: ${file.sourcePath}`, playwrightImport, ...imported, ''];
  const lines = [
    ...head,
    ...(fileComments.length > 0 ? [...fileComments, ''] : []),
    ...(library.length > 0 ? [...library, ''] : []),
    ...main,
  ];
  return lines.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

export async function emitPlaywright(file: MigrationFile): Promise<string> {
  return format(emitPlaywrightRaw(file), PRETTIER_OPTIONS);
}
