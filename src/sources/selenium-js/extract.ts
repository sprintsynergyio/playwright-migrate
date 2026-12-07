// Selenium JavaScript (WebDriverJS) extractor. It reads a Mocha-style file that imports
// selenium-webdriver and builds the same IR as the Java and Python extractors.
// A statement that is not one of the mapped calls becomes an unknown step, so it cannot pass.
import type { Node } from 'web-tree-sitter';
import type {
  FileFlag,
  HookKind,
  MigrationFile,
  SourceSpan,
  Step,
  SuiteItem,
} from '../../core/ir.js';
import { actionStep, assertStep, byLocator, removedStep, sleepStep } from '../selenium/common.js';
import type { ByKind, Found } from '../selenium/common.js';
import {
  Blocked,
  blockedStep,
  fileFlag,
  lineOf,
  makeFlag,
  named,
  spanOf,
  withStatus,
} from '../shared.js';
import { integerValue, stringValue } from '../cypress-js/extract.js';

const unknown = (): Blocked => new Blocked('CORE_UNKNOWN_STATEMENT');

const BY: Readonly<Record<string, ByKind>> = {
  css: 'css',
  id: 'id',
  xpath: 'xpath',
  name: 'name',
  className: 'className',
  linkText: 'linkText',
  partialLinkText: 'partialLinkText',
};

const SUITES = ['describe', 'context'];
const TESTS = ['it', 'test', 'specify'];
const HOOKS: Record<string, HookKind> = {
  beforeEach: 'beforeEach',
  afterEach: 'afterEach',
};

type Value =
  { kind: 'driver' } | { kind: 'url' } | { kind: 'title' } | { kind: 'text'; found: Found };

type Scope = { drivers: Set<string>; vars: Map<string, Value> };

const copyScope = (scope: Scope): Scope => ({
  drivers: new Set(scope.drivers),
  vars: new Map(scope.vars),
});

function unwrap(node: Node): Node {
  let cur = node;
  if (cur.type === 'expression_statement') {
    const inner = named(cur)[0];
    if (inner) cur = inner;
  }
  while (cur.type === 'await_expression' || cur.type === 'parenthesized_expression') {
    const inner = cur.childForFieldName('argument') ?? named(cur)[0];
    if (!inner) break;
    cur = inner;
  }
  return cur;
}

function callOf(node: Node): { name: string; object?: Node; args: Node[] } | undefined {
  const expr = unwrap(node);
  if (expr.type !== 'call_expression') return undefined;
  const fn = expr.childForFieldName('function');
  const argsNode = expr.childForFieldName('arguments');
  if (!fn || argsNode?.type !== 'arguments') return undefined;
  const args = named(argsNode);
  if (fn.type === 'identifier') return { name: fn.text, args };
  if (fn.type !== 'member_expression') return undefined;
  const object = fn.childForFieldName('object');
  const name = fn.childForFieldName('property')?.text;
  if (!object || !name) return undefined;
  return { name, object, args };
}

function isBuilder(node: Node): boolean {
  const call = callOf(node);
  if (!call || call.name !== 'build') return false;
  return unwrap(node).text.includes('Builder');
}

function byCall(node: Node | undefined): Found {
  const call = node ? callOf(node) : undefined;
  if (!call || call.object?.type !== 'identifier' || call.object.text !== 'By') throw unknown();
  const kind = BY[call.name];
  const text = stringValue(call.args[0]);
  if (!kind || call.args.length !== 1 || text === undefined) throw unknown();
  return byLocator(kind, text, lineOf(node!));
}

function evaluate(node: Node, scope: Scope): Value {
  const expr = unwrap(node);
  if (expr.type === 'identifier') {
    if (scope.drivers.has(expr.text)) return { kind: 'driver' };
    const stored = scope.vars.get(expr.text);
    if (stored) return stored;
    throw unknown();
  }
  const call = callOf(expr);
  if (!call?.object) throw unknown();
  const base = evaluate(call.object, scope);
  if (base.kind === 'driver' && call.name === 'getCurrentUrl' && call.args.length === 0) {
    return { kind: 'url' };
  }
  if (base.kind === 'driver' && call.name === 'getTitle' && call.args.length === 0) {
    return { kind: 'title' };
  }
  if ((base.kind === 'driver' || base.kind === 'text') && call.name === 'findElement') {
    if (base.kind === 'text') throw unknown();
    return { kind: 'text', found: byCall(call.args[0]) };
  }
  if (base.kind === 'text' && call.name === 'getText' && call.args.length === 0) return base;
  throw unknown();
}

class StatementConverter {
  constructor(
    private readonly scope: Scope,
    private readonly span: SourceSpan,
  ) {}

  run(statement: Node): Step[] {
    if (statement.type === 'lexical_declaration') return this.declaration(statement);
    const expr = unwrap(statement);
    if (expr.type === 'assignment_expression') return this.assignment(expr);
    if (expr.type === 'call_expression') return this.call(expr);
    throw unknown();
  }

  private declaration(statement: Node): Step[] {
    const declarators = named(statement).filter((n) => n.type === 'variable_declarator');
    const declarator = declarators[0];
    if (declarators.length !== 1 || !declarator) throw unknown();
    const name = declarator.childForFieldName('name');
    const value = declarator.childForFieldName('value');
    if (name?.type !== 'identifier') throw unknown();
    if (!value) {
      if (this.scope.drivers.has(name.text) || name.text === 'driver') {
        this.scope.drivers.add(name.text);
        return [removedStep('driver-lifecycle', 'CORE_DRIVER_LIFECYCLE', this.span)];
      }
      throw unknown();
    }
    if (isBuilder(value)) {
      this.scope.drivers.add(name.text);
      return [removedStep('driver-lifecycle', 'CORE_DRIVER_LIFECYCLE', this.span)];
    }
    const stored = evaluate(value, this.scope);
    if (stored.kind === 'url' || stored.kind === 'title' || stored.kind === 'text') {
      this.scope.vars.set(name.text, stored);
      return [removedStep('stored-element', 'CORE_STORED_ELEMENT', this.span)];
    }
    throw unknown();
  }

  private assignment(expr: Node): Step[] {
    const left = expr.childForFieldName('left');
    const right = expr.childForFieldName('right');
    let operator = '';
    for (let i = 0; i < expr.childCount; i++) {
      const child = expr.child(i);
      if (child && !child.isNamed) operator = child.text;
    }
    if (left?.type !== 'identifier' || !right || operator !== '=') throw unknown();
    if (isBuilder(right)) {
      this.scope.drivers.add(left.text);
      return [removedStep('driver-lifecycle', 'CORE_DRIVER_LIFECYCLE', this.span)];
    }
    throw unknown();
  }

  private call(expr: Node): Step[] {
    const call = callOf(expr);
    if (!call) throw unknown();
    if (call.name === 'expect' && call.args.length === 1 && !call.object) {
      throw unknown();
    }
    if (
      call.object &&
      (call.name === 'toContain' || call.name === 'toBe' || call.name === 'toEqual') &&
      call.args.length === 1
    ) {
      return this.expectOn(call.object, call.name, call.args[0]!);
    }
    if (!call.object) throw unknown();
    const base = evaluate(call.object, this.scope);
    if (base.kind === 'driver') return [this.driverCall(call.name, call.args)];
    if (
      base.kind === 'text' &&
      (call.name === 'sendKeys' || call.name === 'click' || call.name === 'clear')
    ) {
      return [this.elementAction(base.found, call.name, call.args)];
    }
    throw unknown();
  }

  private driverCall(name: string, args: Node[]): Step {
    if (name === 'get') {
      const url = stringValue(args[0]);
      if (args.length !== 1 || url === undefined) throw unknown();
      return withStatus({ kind: 'navigate', action: 'goto', url, span: this.span, flags: [] });
    }
    if ((name === 'quit' || name === 'close') && args.length === 0) {
      return removedStep('driver-lifecycle', 'CORE_DRIVER_LIFECYCLE', this.span);
    }
    if (name === 'executeScript' || name === 'executeAsyncScript') {
      throw new Blocked('CORE_JS_EXECUTOR');
    }
    if (name === 'sleep') {
      const ms = integerValue(args[0]);
      if (args.length !== 1 || ms === undefined) throw new Blocked('CORE_CUSTOM_WAIT');
      return sleepStep(ms, this.span);
    }
    if (name === 'navigate' && args.length === 0) throw unknown();
    throw unknown();
  }

  private elementAction(found: Found, name: string, args: Node[]): Step {
    const flags = [...found.notes];
    const target = found.locator;
    if ((name === 'click' || name === 'clear') && args.length === 0) {
      return actionStep({ kind: 'action', action: name, target }, this.span, flags);
    }
    if (name === 'sendKeys' && args.length === 1) {
      const text = stringValue(args[0]);
      if (text === undefined) throw unknown();
      flags.push(makeFlag('CORE_FILL_REPLACES_VALUE', this.span.startLine));
      return actionStep({ kind: 'action', action: 'fill', target, value: text }, this.span, flags);
    }
    throw unknown();
  }

  // expect(subject).toContain(text) or toBe / toEqual. subject was the object of the matcher.
  private expectOn(subjectNode: Node, matcher: string, expectedNode: Node): Step[] {
    const expectCall = callOf(subjectNode);
    if (
      !expectCall ||
      expectCall.name !== 'expect' ||
      expectCall.args.length !== 1 ||
      expectCall.object
    ) {
      throw new Blocked('CORE_UNSUPPORTED_ASSERTION', { detail: matcher });
    }
    const expected = stringValue(expectedNode);
    if (expected === undefined)
      throw new Blocked('CORE_UNSUPPORTED_ASSERTION', { detail: matcher });
    const subject = evaluate(expectCall.args[0]!, this.scope);
    const contains = matcher === 'toContain';
    if (subject.kind === 'url') {
      return [
        assertStep(
          {
            assertion: contains ? 'urlContains' : 'url',
            target: 'page',
            expected,
            negated: false,
            notes: [],
          },
          this.span,
          'assertion',
        ),
      ];
    }
    if (subject.kind === 'title') {
      return [
        assertStep(
          {
            assertion: contains ? 'titleContains' : 'title',
            target: 'page',
            expected,
            negated: false,
            notes: [],
          },
          this.span,
          'assertion',
        ),
      ];
    }
    if (subject.kind === 'text') {
      return [
        assertStep(
          {
            assertion: contains ? 'containText' : 'text',
            target: subject.found.locator,
            expected,
            negated: false,
            notes: subject.found.notes,
          },
          this.span,
          'assertion',
        ),
      ];
    }
    throw new Blocked('CORE_UNSUPPORTED_ASSERTION', { detail: matcher });
  }
}

function countAssertions(node: Node): number {
  let count = 0;
  if (node.type === 'call_expression') {
    const fn = node.childForFieldName('function');
    if (fn?.type === 'identifier' && fn.text === 'expect') count += 1;
  }
  for (const child of node.namedChildren) if (child) count += countAssertions(child);
  return count;
}

type Counters = { assertions: number; statements: number };

function bodySteps(statements: Node[], scope: Scope, counters: Counters): Step[] {
  const steps: Step[] = [];
  for (const statement of statements) {
    if (statement.type === 'comment') continue;
    const span = spanOf(statement);
    const assertions = countAssertions(statement);
    counters.statements += 1;
    counters.assertions += assertions;
    try {
      steps.push(...new StatementConverter(scope, span).run(statement));
    } catch (error) {
      if (!(error instanceof Blocked)) throw error;
      steps.push(blockedStep(error, span, assertions));
    }
  }
  return steps;
}

type Block = { kind: 'suite' | 'test' | 'hook'; name: string; args: Node[] };

function blockCall(node: Node): Block | undefined {
  const call = node.type === 'expression_statement' ? named(node)[0] : node;
  if (call?.type !== 'call_expression') return undefined;
  const fn = call.childForFieldName('function');
  const argsNode = call.childForFieldName('arguments');
  if (!fn || argsNode?.type !== 'arguments') return undefined;
  const name = fn.type === 'identifier' ? fn.text : undefined;
  if (!name) return undefined;
  const kind = SUITES.includes(name)
    ? 'suite'
    : TESTS.includes(name)
      ? 'test'
      : HOOKS[name]
        ? 'hook'
        : undefined;
  if (!kind) return undefined;
  return { kind, name, args: named(argsNode) };
}

function callbackBody(node: Node | undefined): Node[] | undefined {
  if (!node) return undefined;
  const fn =
    node.type === 'function' ||
    node.type === 'function_expression' ||
    node.type === 'arrow_function'
      ? node
      : undefined;
  // async () => is still an arrow_function. function() is a function or function_expression.
  const body = fn?.childForFieldName('body');
  if (!body) return undefined;
  if (body.type === 'statement_block') return named(body);
  return fn?.type === 'arrow_function' ? [body] : undefined;
}

function isDriverDeclaration(statement: Node): boolean {
  if (statement.type !== 'lexical_declaration' && statement.type !== 'variable_declaration') {
    return false;
  }
  const declarators = named(statement).filter((n) => n.type === 'variable_declarator');
  if (declarators.length !== 1) return false;
  const name = declarators[0]?.childForFieldName('name');
  const value = declarators[0]?.childForFieldName('value');
  return name?.text === 'driver' && !value;
}

function isSeleniumImport(statement: Node): boolean {
  if (statement.type === 'import_statement') return statement.text.includes('selenium-webdriver');
  return statement.text.includes('selenium-webdriver') && statement.text.includes('require(');
}

const UNTITLED = '(untitled)';

function findTests(node: Node, titlePath: string[]): string[][] {
  const block =
    node.type === 'call_expression' || node.type === 'expression_statement'
      ? blockCall(node)
      : undefined;
  if (block?.kind === 'hook') return [];
  if (block?.kind === 'test') return [[...titlePath, stringValue(block.args[0]) ?? UNTITLED]];
  const inner =
    block?.kind === 'suite' ? [...titlePath, stringValue(block.args[0]) ?? UNTITLED] : titlePath;
  return named(node).flatMap((child) => findTests(child, inner));
}

type Context = { counters: Counters; fileFlags: FileFlag[] };

function extractItems(
  statements: Node[],
  titlePath: string[],
  scope: Scope,
  ctx: Context,
): SuiteItem[] {
  const items: SuiteItem[] = [];
  for (const statement of statements) {
    if (isDriverDeclaration(statement)) {
      scope.drivers.add('driver');
      ctx.fileFlags.push(fileFlag('CORE_DRIVER_LIFECYCLE', statement));
      continue;
    }
    const block = blockCall(statement);
    const span = spanOf(statement);
    const title = block?.kind === 'hook' ? undefined : stringValue(block?.args[0]);
    const body = callbackBody(block?.kind === 'hook' ? block.args[0] : block?.args[1]);
    const argCount = block?.kind === 'hook' ? 1 : 2;
    const valid =
      block !== undefined &&
      block.args.length === argCount &&
      body !== undefined &&
      (block.kind === 'hook' || title !== undefined);
    if (!valid) {
      const assertions = countAssertions(statement);
      ctx.counters.assertions += assertions;
      ctx.fileFlags.push(
        fileFlag(
          'CORE_UNKNOWN_STATEMENT',
          statement,
          undefined,
          assertions,
          findTests(statement, titlePath),
        ),
      );
      continue;
    }
    if (block.kind === 'suite') {
      items.push({
        type: 'suite',
        suite: {
          name: title!,
          skipped: false,
          items: extractItems(body, [...titlePath, title!], scope, ctx),
          span,
        },
      });
    } else if (block.kind === 'test') {
      const steps = bodySteps(body, copyScope(scope), ctx.counters);
      items.push({ type: 'test', test: { name: title!, skipped: false, steps, span } });
    } else {
      const kind = HOOKS[block.name]!;
      const steps = bodySteps(body, scope, ctx.counters);
      items.push({ type: 'hook', hook: { kind, steps, span } });
    }
  }
  return items;
}

// Builds the IR for one Selenium JavaScript file. root is the program node.
export function extractSeleniumJs(root: Node, sourcePath: string): MigrationFile {
  const ctx: Context = { counters: { assertions: 0, statements: 0 }, fileFlags: [] };
  const scope: Scope = { drivers: new Set(['driver']), vars: new Map() };
  const statements = named(root).filter((statement) => !isSeleniumImport(statement));
  return {
    sourcePath,
    framework: 'selenium-js',
    items: extractItems(statements, [], scope, ctx),
    fileFlags: ctx.fileFlags,
    sourceAssertions: ctx.counters.assertions,
    sourceStatements: ctx.counters.statements,
    sourceTests: findTests(root, []).length,
  };
}
