#!/usr/bin/env node
// Count static registration sites, never execute test files. A loop can register
// many runtime tests and an environment gate may skip none of its sites.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { discover } from './test_execution.mjs';
export { TEST_PATTERN, BENCH_PATTERN } from './test_execution.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const test = { kind: 'test' };
const exportsByName = new Map([
  ['default', test], ['test', test], ['it', test], ['only', { ...test, only: true }],
  ['skip', { ...test, skip: true }], ['todo', { ...test, skip: true }],
  ['describe', { kind: 'suite' }], ['suite', { kind: 'suite' }],
]);

function member(base, name) {
  if (!base) return;
  if (base.kind === 'namespace' || base === test) return exportsByName.get(name);
  if (base.kind === 'context') {
    if (name === 'test') return test;
    if (name === 'skip' || name === 'todo') return { kind: 'mark', owner: base.owner };
  }
  if (base.kind === 'suite') {
    if (name === 'only') return { ...base, only: true };
    if (name === 'skip' || name === 'todo') return { ...base, skip: true };
  }
}

function isolatedProgram(file) {
  return ts.createProgram([file], {
    target: ts.ScriptTarget.Latest, types: [], noLib: true, noResolve: true,
  });
}

function parameterMaySkip(checker, decl, index) {
  const parameter = decl?.parameters?.[index]?.name;
  if (!parameter || !ts.isIdentifier(parameter) || !decl.body) return false;
  const symbol = checker.getSymbolAtLocation(parameter);
  function findSkip(node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        ['skip', 'todo'].includes(node.expression.name.text) &&
        checker.getSymbolAtLocation(node.expression.expression) === symbol) return true;
    return ts.forEachChild(node, findSkip);
  }
  return !!symbol && !!findSkip(decl.body);
}

// Only inspect direct named function exports of test/lib. Store parameter
// indices for the duration of one inventory, never retain programs or run code.
function helperSkips(file) {
  const program = isolatedProgram(file);
  const source = program.getSourceFile(file);
  const result = new Map();
  if (!source) return result;
  const checker = program.getTypeChecker();
  for (const decl of source.statements) {
    if (!ts.isFunctionDeclaration(decl) || !decl.name ||
        !decl.modifiers?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword)) continue;
    result.set(decl.name.text, decl.parameters.map((_, i) => parameterMaySkip(checker, decl, i)));
  }
  return result;
}

// Bind one file at a time for lexical identity (including shadowed names),
// without loading project imports, ambient declarations or application code.
function inspectFile(file, libRoot, helpers) {
  const program = isolatedProgram(file);
  const source = program.getSourceFile(file);
  if (!source) return { errors: ['unreadable'] };
  if (!source.text.trim()) return { errors: ['empty'] };
  const syntax = program.getSyntacticDiagnostics(source);
  if (syntax.length) return { errors: syntax.map(d => {
    const { line, character } = source.getLineAndCharacterOfPosition(d.start ?? 0);
    return `syntax:${line + 1}:${character + 1}:TS${d.code}`;
  }) };
  const checker = program.getTypeChecker();
  const bindings = new Map();
  const possibleSkips = new Set();
  const errors = [];
  let imported = false;
  let declarations = 0;

  function bind(name, value) {
    if (!value || !name) return;
    if (ts.isObjectBindingPattern(name)) {
      for (const item of name.elements) {
        if (!item.dotDotDotToken) bind(item.name, member(value, (item.propertyName ?? item.name).text));
      }
    } else if (ts.isIdentifier(name)) {
      const symbol = checker.getSymbolAtLocation(name);
      if (symbol) bindings.set(symbol, value);
    }
  }

  function resolveValue(expr) {
    if (!expr) return;
    if (ts.isIdentifier(expr)) return bindings.get(checker.getSymbolAtLocation(expr));
    if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) ||
        ts.isSatisfiesExpression(expr) || ts.isNonNullExpression(expr)) return resolveValue(expr.expression);
    if (ts.isPropertyAccessExpression(expr)) return member(resolveValue(expr.expression), expr.name.text);
    if (ts.isElementAccessExpression(expr) && ts.isStringLiteralLike(expr.argumentExpression)) {
      return member(resolveValue(expr.expression), expr.argumentExpression.text);
    }
    if (ts.isConditionalExpression(expr)) {
      const yes = resolveValue(expr.whenTrue);
      const no = resolveValue(expr.whenFalse);
      if (yes && yes.kind === no?.kind) return { ...yes, skip: yes.skip || no.skip, only: yes.only || no.only };
    }
    if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === 'require' &&
        !checker.getSymbolAtLocation(expr.expression)?.declarations?.length && expr.arguments.length === 1 &&
        ts.isStringLiteral(expr.arguments[0]) && expr.arguments[0].text === 'node:test') {
      imported = true;
      return test;
    }
    if (ts.isObjectLiteralExpression(expr)) {
      const options = { kind: 'options', skip: false, only: false };
      for (const prop of expr.properties) {
        if (ts.isSpreadAssignment(prop)) {
          const spread = resolveValue(prop.expression);
          options.skip ||= !!spread?.skip;
          options.only ||= !!spread?.only;
          continue;
        }
        const key = ts.isComputedPropertyName(prop.name) ? prop.name.expression : prop.name;
        if (!ts.isIdentifier(key) && !ts.isStringLiteralLike(key)) continue;
        if (ts.isComputedPropertyName(prop.name) && ts.isIdentifier(key)) continue;
        if (prop.initializer?.kind === ts.SyntaxKind.FalseKeyword) continue;
        if (key.text === 'only') options.only = true;
        if (key.text === 'skip' || key.text === 'todo') options.skip = true;
      }
      return options;
    }
  }

  for (const stmt of source.statements) {
    if (!ts.isImportDeclaration(stmt) || stmt.moduleSpecifier.text !== 'node:test') continue;
    const clause = stmt.importClause;
    if (!clause || clause.isTypeOnly) continue;
    bind(clause.name, test);
    const named = clause.namedBindings;
    if (named && ts.isNamespaceImport(named)) bind(named.name, { kind: 'namespace' });
    else for (const spec of named?.elements ?? []) {
      if (!spec.isTypeOnly) bind(spec.name, exportsByName.get((spec.propertyName ?? spec.name).text));
    }
    imported ||= !!clause.name || (!!named && (ts.isNamespaceImport(named) || named.elements.some(s => !s.isTypeOnly)));
  }

  // withSharp(t, ...) and similar local helpers gate several registrations.
  // Follow one direct argument/parameter edge using symbols, never helper names.
  const skipParameters = new Map();
  function maySkip(fn, index) {
    if (!ts.isIdentifier(fn)) return false;
    const symbol = checker.getSymbolAtLocation(fn);
    const spec = symbol?.declarations?.[0];
    if (spec && ts.isImportSpecifier(spec) && !spec.isTypeOnly && !spec.parent.parent.isTypeOnly) {
      const path = spec.parent.parent.parent.moduleSpecifier.text;
      if (!path.startsWith('.') || !path.endsWith('.ts')) return false;
      const ref = resolve(dirname(file), path);
      if (dirname(ref) !== libRoot) return false;
      if (!helpers.has(ref)) helpers.set(ref, helperSkips(ref));
      return helpers.get(ref).get((spec.propertyName ?? spec.name).text)?.[index] ?? false;
    }
    let decl = symbol?.valueDeclaration;
    if (decl && ts.isVariableDeclaration(decl)) decl = decl.initializer;
    const parameter = decl?.parameters?.[index]?.name;
    if (!parameter || !ts.isIdentifier(parameter) || !decl.body) return false;
    if (!skipParameters.has(parameter)) {
      skipParameters.set(parameter, parameterMaySkip(checker, decl, index));
    }
    return skipParameters.get(parameter);
  }

  function visit(node, parentSkipped = false) {
    if (ts.isVariableDeclaration(node)) bind(node.name, resolveValue(node.initializer));
    if (ts.isCallExpression(node)) {
      const callee = resolveValue(node.expression);
      if (callee?.kind === 'mark') possibleSkips.add(callee.owner);
      if (!callee && ts.isIdentifier(node.expression)) {
        node.arguments.forEach((arg, index) => {
          const context = ts.isIdentifier(arg) && resolveValue(arg);
          if (context?.kind === 'context' && maySkip(node.expression, index)) possibleSkips.add(context.owner);
        });
      }
      if (callee?.kind === 'test' || callee?.kind === 'suite') {
        const options = node.arguments.slice(0, 2).map(resolveValue).filter(v => v?.kind === 'options');
        const skipped = parentSkipped || callee.skip || options.some(o => o.skip);
        if (callee.only || options.some(o => o.only))
          errors.push('focused-registration:' + (source.getLineAndCharacterOfPosition(node.getStart()).line + 1));
        if (callee.kind === 'test') {
          declarations++;
          if (skipped) possibleSkips.add(node);
          const callback = node.arguments.at(-1);
          if (callback && (ts.isFunctionExpression(callback) || ts.isArrowFunction(callback))) {
            bind(callback.parameters[0]?.name, { kind: 'context', owner: node });
          } else if (callback && maySkip(callback, 0)) {
            possibleSkips.add(node);
          }
        }
        parentSkipped = skipped;
      }
    }
    ts.forEachChild(node, child => visit(child, parentSkipped));
  }
  visit(source);
  if (!imported) errors.push('missing-node-test-import');
  if (!declarations) errors.push('missing-test-declaration');
  return { declarations, possibleSkips: possibleSkips.size, errors };
}

export function inspectTestInventory(root = ROOT) {
  const files = discover(root);
  const libRoot = resolve(root, 'test/lib');
  const helpers = new Map();
  const tests = { files: 0, declarations: 0, possibleSkips: 0 };
  const benchmarks = { ...tests };
  const errors = [];
  const warnings = [];
  for (const path of files) {
    const counts = path.endsWith('.bench.ts') ? benchmarks : tests;
    const result = inspectFile(resolve(root, path), libRoot, helpers);
    counts.files++;
    counts.declarations += result.declarations ?? 0;
    counts.possibleSkips += result.possibleSkips ?? 0;
    for (const error of result.errors) errors.push(`${path}:${error}`);
    if (result.possibleSkips) warnings.push(`${path}:possible-skip-or-todo=${result.possibleSkips}`);
  }
  if (!tests.files) errors.push('test:no-test-files');
  return { files, tests, benchmarks, warnings, errors };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const { files, ...report } = inspectTestInventory();
  console.log(JSON.stringify(report, null, 2));
  if (report.errors.length) process.exitCode = 1;
}
