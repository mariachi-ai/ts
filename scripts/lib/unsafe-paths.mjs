/**
 * Finds paths of outgoing requests that are built from a value without `pathSegment` (`@mariachi/core`): in a
 * template or a joined string, every value after the first slash of the path and before a `?` or `#` has to be a
 * call to `pathSegment`, or to a function that returns one (in the same file, or in HELPERS).
 *
 * It reads the syntax, not the types. The scheme and host (`https://${host}`) and what comes before the first slash
 * (`${base}${path}`) aren't part of the path. Text with a space in it isn't a path, and neither are the arguments of
 * an error (a message, a code).
 */
import ts from 'typescript';

const HELPER = 'pathSegment';
/** Exported functions that return a `pathSegment`. */
const HELPERS = [HELPER, 'meetingPathId'];

/** @returns {Array<{ line: number; text: string }>} */
export function unsafePaths(source, fileName = 'file.ts') {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const safe = new Set([...HELPERS, ...helpersOf(file)]);
  const found = [];
  const report = (node) => found.push({ line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1, text: node.getText(file) });

  const visit = (node) => {
    if (ts.isNewExpression(node) && /Error(Class)?$/.test(node.expression.getText(file))) return;
    if (ts.isTemplateExpression(node)) template(node);
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) joined(node);
    ts.forEachChild(node, visit);
  };

  const isSafe = (expression) => ts.isCallExpression(expression) && ts.isIdentifier(expression.expression) && safe.has(expression.expression.text);

  function template(node) {
    const text = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join('');
    if (/\s/.test(text.split('?')[0])) return;
    let state = after('start', node.head.text);
    for (const span of node.templateSpans) {
      if (state === 'path' && !isSafe(span.expression)) report(span.expression);
      state = after(state === 'start' ? 'base' : state, span.literal.text);
    }
  }

  function joined(node) {
    const left = ts.isBinaryExpression(node.left) ? node.left.right : node.left;
    if (ts.isStringLiteralLike(left) && !/\s/.test(left.text) && after('start', left.text) === 'path' && left.text.endsWith('/') && !ts.isStringLiteralLike(node.right) && !isSafe(node.right)) report(node.right);
  }

  visit(file);
  return found;
}

/** Where the text leaves off: before the path, in the host, in the path, or past it. */
function after(state, text) {
  if (state === 'done') return state;
  const end = text.search(/[?#]/);
  let rest = end === -1 ? text : text.slice(0, end);
  if (state === 'start' || state === 'base') rest = rest.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '').replace(/^:\/\/[^/]*/, '');
  const inPath = state === 'path' || rest.includes('/');
  return end !== -1 ? 'done' : inPath ? 'path' : 'base';
}

/** Functions of this file whose every answer is a `pathSegment` of something: `const id = (n) => pathSegment(n)`. */
function helpersOf(file) {
  const names = new Set();
  const answers = (body) => {
    if (!ts.isBlock(body)) return [body];
    const out = [];
    const walk = (n) => {
      if (ts.isReturnStatement(n)) out.push(n.expression);
      else if (!ts.isFunctionLike(n)) ts.forEachChild(n, walk);
    };
    walk(body);
    return out;
  };
  const uses = (e) => e && ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === HELPER;
  const visit = (n) => {
    if (ts.isFunctionDeclaration(n) && n.name && n.body) {
      const all = answers(n.body);
      if (all.length && all.every(uses)) names.add(n.name.text);
    } else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isArrowFunction(n.initializer)) {
      const all = answers(n.initializer.body);
      if (all.length && all.every(uses)) names.add(n.name.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return names;
}
