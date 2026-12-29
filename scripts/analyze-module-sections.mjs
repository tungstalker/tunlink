#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REGEX_PREV_KEYWORDS = new Set([
  'return', 'throw', 'case', 'delete', 'void', 'typeof', 'yield', 'await',
  'in', 'instanceof', 'of', 'new', 'do', 'else'
]);

const NON_METHOD_KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'with', 'do', 'else', 'try', 'finally', 'return', 'new'
]);

function isIdentChar(ch) {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

function canStartRegex(code, slashIdx) {
  let i = slashIdx - 1;
  while (i >= 0 && /\s/.test(code[i])) i -= 1;
  if (i < 0) return true;
  const prev = code[i];
  if ('([{:;,=!?&|+-*%^~<>'.includes(prev)) return true;
  if (prev === '.') return false;
  if (isIdentChar(prev)) {
    let end = i;
    while (i >= 0 && isIdentChar(code[i])) i -= 1;
    const word = code.slice(i + 1, end + 1);
    return REGEX_PREV_KEYWORDS.has(word);
  }
  return false;
}

function parseDeclaration(headerText, depth, parenDepth) {
  if (parenDepth > 0) return null;
  const clean = headerText.replace(/^\s*(?:\/\/.*|\/\*[\s\S]*?\*\/)\s*/gm, '').trim();
  if (!clean) return null;

  let m = clean.match(/^(?:export\s+(?:default\s+)?)?class\s+([A-Za-z0-9_$]+)/);
  if (m && depth === 0) return { kind: 'class', name: m[1] };

  m = clean.match(/^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z0-9_$]+)?\s*\(/);
  if (m && depth === 0) return { kind: 'function', name: m[1] || '<anonymous>' };

  m = clean.match(/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z0-9_$]+)\s*=>\s*\{$/);
  if (m && depth === 0) return { kind: 'arrow', name: m[1] };

  if (depth === 1) {
    m = clean.match(/^(?:static\s+)?(?:async\s+)?(?:get\s+|set\s+)?([A-Za-z0-9_$#]+)\s*\(/);
    if (m && !NON_METHOD_KEYWORDS.has(m[1])) {
      return { kind: 'method', name: m[1] };
    }
  }
  return null;
}

export function analyzeModuleSections({ filePath = 'src/swarm.mjs' } = {}) {
  const resolved = path.resolve(filePath);
  const code = fs.readFileSync(resolved, 'utf8');
  const lines = code.split('\n');
  const totalLines = lines.length;

  let depth = 0;
  let parenDepth = 0;
  let lineNo = 1;
  let i = 0;
  let lineStart = 0;
  const openStack = [];
  const sections = [];

  let mode = 'code'; // code | lineComment | blockComment | single | double | template | regex
  let inRegexClass = false;
  const templateBraceStack = [];

  const getHeaderAt = (idx) => {
    const rawLine = code.slice(lineStart, idx);
    return rawLine.trim();
  };

  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];

    if (mode === 'lineComment') {
      if (ch === '\n') {
        mode = 'code';
        lineNo += 1;
        lineStart = i + 1;
      }
      i += 1;
      continue;
    }

    if (mode === 'blockComment') {
      if (ch === '\n') {
        lineNo += 1;
        lineStart = i + 1;
      } else if (ch === '*' && next === '/') {
        mode = 'code';
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }

    if (mode === 'single' || mode === 'double') {
      const q = mode === 'single' ? "'" : '"';
      if (ch === '\\') {
        if (next === '\n') { lineNo += 1; lineStart = i + 2; }
        i += 2;
        continue;
      }
      if (ch === '\n') { lineNo += 1; lineStart = i + 1; mode = 'code'; }
      else if (ch === q) mode = 'code';
      i += 1;
      continue;
    }

    if (mode === 'regex') {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '\n') {
        lineNo += 1;
        lineStart = i + 1;
        mode = 'code';
        inRegexClass = false;
      } else if (ch === '[') {
        inRegexClass = true;
      } else if (ch === ']') {
        inRegexClass = false;
      } else if (ch === '/' && !inRegexClass) {
        mode = 'code';
      }
      i += 1;
      continue;
    }

    if (mode === 'template') {
      if (ch === '\\') {
        if (next === '\n') { lineNo += 1; lineStart = i + 2; }
        i += 2;
        continue;
      }
      if (ch === '\n') {
        lineNo += 1;
        lineStart = i + 1;
      } else if (ch === '`') {
        mode = 'code';
      } else if (ch === '$' && next === '{') {
        templateBraceStack.push(depth);
        depth += 1;
        mode = 'code';
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }

    // mode === 'code'
    if (ch === '\n') {
      lineNo += 1;
      lineStart = i + 1;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      mode = 'lineComment';
      i += 2;
      continue;
    }
    if (ch === '/' && next === '*') {
      mode = 'blockComment';
      i += 2;
      continue;
    }
    if (ch === "'") { mode = 'single'; i += 1; continue; }
    if (ch === '"') { mode = 'double'; i += 1; continue; }
    if (ch === '`') { mode = 'template'; i += 1; continue; }
    if (ch === '/' && canStartRegex(code, i)) {
      mode = 'regex';
      inRegexClass = false;
      i += 1;
      continue;
    }

    if (ch === '(') { parenDepth += 1; i += 1; continue; }
    if (ch === ')') { parenDepth = Math.max(0, parenDepth - 1); i += 1; continue; }

    if (ch === '{') {
      const header = getHeaderAt(i + 1);
      const decl = (depth === 0 || depth === 1) ? parseDeclaration(header, depth, parenDepth) : null;
      openStack.push({ depth, startLine: lineNo, decl });
      depth += 1;
      i += 1;
      continue;
    }

    if (ch === '}') {
      depth = Math.max(0, depth - 1);
      if (templateBraceStack.length > 0 && templateBraceStack[templateBraceStack.length - 1] === depth) {
        templateBraceStack.pop();
        mode = 'template';
        i += 1;
        continue;
      }
      const entry = openStack.pop();
      if (entry && entry.decl) {
        sections.push({
          kind: entry.decl.kind,
          name: entry.decl.name,
          startLine: entry.startLine,
          endLine: lineNo,
          loc: lineNo - entry.startLine + 1
        });
      }
      i += 1;
      continue;
    }

    i += 1;
  }

  // Fallback for multi-line signatures like `function foo(\n  a,\n  b\n) {`
  // Only report classes separately so Top N focuses on methods & functions.
  const classes = sections.filter((s) => s.kind === 'class').sort((a, b) => b.loc - a.loc);
  const blocks = sections.filter((s) => s.kind !== 'class').sort((a, b) => b.loc - a.loc);

  return {
    filePath: path.relative(process.cwd(), resolved) || path.basename(resolved),
    totalLines,
    totalSections: sections.length,
    classes,
    blocks
  };
}

export function formatModuleSectionsReport(result, { topN = 25 } = {}) {
  const lines = [
    `=== Module Sections X-Ray: ${result.filePath} (${result.totalLines} lines, ${result.totalSections} blocks) ===`
  ];
  if (result.classes.length > 0) {
    lines.push('Classes:');
    for (const c of result.classes) {
      lines.push(`  - class ${c.name}: ${c.startLine}..${c.endLine} (${c.loc} LOC)`);
    }
  }
  const top = result.blocks.slice(0, Math.max(1, topN));
  lines.push(`Top ${top.length} Largest Functions / Methods:`);
  top.forEach((s, idx) => {
    lines.push(`  ${String(idx + 1).padStart(2, ' ')}. [${s.kind}] ${s.name}: ${s.startLine}..${s.endLine} (${s.loc} LOC)`);
  });
  return lines.join('\n');
}

function parseArgs(argv) {
  let filePath = 'src/swarm.mjs';
  let topN = 25;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--top' && argv[i + 1]) {
      topN = Math.max(1, Number.parseInt(argv[i + 1], 10) || 25);
      i += 1;
    } else if (!arg.startsWith('--')) {
      filePath = arg;
    }
  }
  return { filePath, topN };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { filePath, topN } = parseArgs(process.argv.slice(2));
  const result = analyzeModuleSections({ filePath });
  console.log(formatModuleSectionsReport(result, { topN }));
}
