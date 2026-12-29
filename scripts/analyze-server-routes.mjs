#!/usr/bin/env node
/**
 * TunLink `src/server.mjs` Route X-Ray Analyzer (zero npm runtime deps).
 * Scans route branches, groups by prefix (/api/<seg1> or /<seg1>), computes
 * handler counts, line ranges, and non-overlapping estimated LOC per group.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROUTE_EXPR_RE = /(?:prePathname|pathname)\s*(?:===\s*['"](\/[^'"]*)['"]|\.startsWith\(\s*['"](\/[^'"]*)['"]\s*\)|\.match\(\s*\/\^(\\\/[^/]+(?:\\\/[^/]*)*))/g;
const REGEX_TEST_RE = /\/\^(\\\/(?:api\\\/)?[a-zA-Z0-9_.\-\\]+)[^/]*\/[a-z]*\.test\(\s*(?:prePathname|pathname)\s*\)/g;

function normalizeGroupPrefix(rawPath) {
  const clean = String(rawPath || '').replace(/\\\//g, '/').replace(/\.\*.*$/, '').replace(/\$$/, '');
  const segs = clean.split('/').filter(Boolean);
  if (segs.length === 0) return '/';
  if (segs[0] === 'api' && segs.length >= 2) {
    return `/api/${segs[1].replace(/[^a-zA-Z0-9_.-].*$/, '')}`;
  }
  return `/${segs[0].replace(/[^a-zA-Z0-9_.-].*$/, '')}`;
}

function countBraceDelta(line) {
  let delta = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    const next = line[i + 1];
    if (!inSingle && !inDouble && !inTemplate && ch === '/' && next === '/') break;
    if (!inSingle && !inDouble && !inTemplate && ch === '/' && next === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end >= 0) { i = end + 1; continue; }
      break;
    }
    if (ch === '\\' && (inSingle || inDouble || inTemplate)) { i += 1; continue; }
    if (ch === "'" && !inDouble && !inTemplate) { inSingle = !inSingle; continue; }
    if (ch === '"' && !inSingle && !inTemplate) { inDouble = !inDouble; continue; }
    if (ch === '`' && !inSingle && !inDouble) { inTemplate = !inTemplate; continue; }
    if (!inSingle && !inDouble && !inTemplate) {
      if (ch === '{') delta += 1;
      else if (ch === '}') delta -= 1;
    }
  }
  return delta;
}

function findBlockEndLine(lines, startIdx) {
  let depth = 0;
  let opened = false;
  const maxScan = Math.min(lines.length - 1, startIdx + 1200);
  for (let i = startIdx; i <= maxScan; i += 1) {
    const line = lines[i];
    const delta = countBraceDelta(line);
    if (!opened && line.includes('{')) opened = true;
    depth += delta;
    if (opened && depth <= 0) return i;
    if (!opened && i > startIdx + 6 && /;\s*$/.test(line.trim())) return i;
  }
  return Math.min(lines.length - 1, startIdx + 20);
}

function sumMergedLineRanges(ranges) {
  if (ranges.length === 0) return 0;
  const sorted = [...ranges].sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
  let total = 0;
  let [curStart, curEnd] = sorted[0];
  for (let i = 1; i < sorted.length; i += 1) {
    const [s, e] = sorted[i];
    if (s <= curEnd + 1) {
      curEnd = Math.max(curEnd, e);
    } else {
      total += (curEnd - curStart + 1);
      curStart = s;
      curEnd = e;
    }
  }
  total += (curEnd - curStart + 1);
  return total;
}

export function analyzeServerRoutes({ serverPath = path.join(process.cwd(), 'src', 'server.mjs') } = {}) {
  const absPath = path.resolve(serverPath);
  const content = fs.readFileSync(absPath, 'utf8');
  const lines = content.split(/\r?\n/);
  const groupMap = new Map();
  let totalRoutes = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!/^(?:}\s*else\s+)?if\s*\(/.test(trimmed)) continue;

    // Collect condition text across up to 8 lines until matching condition line opens `{` or returns.
    let condEnd = i;
    let cond = lines[i];
    while (condEnd < Math.min(lines.length - 1, i + 8) && !cond.includes('{') && !/return\b/.test(cond)) {
      condEnd += 1;
      cond += ` ${lines[condEnd].trim()}`;
    }

    const prefixes = new Set();
    let m;
    ROUTE_EXPR_RE.lastIndex = 0;
    while ((m = ROUTE_EXPR_RE.exec(cond)) !== null) {
      const raw = m[1] || m[2] || m[3] || '';
      if (raw) prefixes.add(normalizeGroupPrefix(raw));
    }
    REGEX_TEST_RE.lastIndex = 0;
    while ((m = REGEX_TEST_RE.exec(cond)) !== null) {
      if (m[1]) prefixes.add(normalizeGroupPrefix(m[1]));
    }

    if (prefixes.size === 0) continue;
    const endIdx = findBlockEndLine(lines, i);
    const startLine = i + 1;
    const endLine = endIdx + 1;
    totalRoutes += 1;

    // Avoid counting giant outer auth/router wrappers that span > 900 lines as one group's LOC.
    const isOuterWrapper = (endLine - startLine + 1) > 900;
    for (const prefix of prefixes) {
      if (!groupMap.has(prefix)) {
        groupMap.set(prefix, { prefix, endpoints: 0, minLine: startLine, maxLine: endLine, ranges: [] });
      }
      const g = groupMap.get(prefix);
      g.endpoints += 1;
      g.minLine = Math.min(g.minLine, startLine);
      g.maxLine = Math.max(g.maxLine, endLine);
      if (!isOuterWrapper) g.ranges.push([startLine, endLine]);
    }
  }

  const groups = [...groupMap.values()]
    .map((g) => ({
      prefix: g.prefix,
      endpoints: g.endpoints,
      minLine: g.minLine,
      maxLine: g.maxLine,
      estimatedLoc: sumMergedLineRanges(g.ranges)
    }))
    .sort((a, b) => (b.estimatedLoc - a.estimatedLoc) || (b.endpoints - a.endpoints) || a.prefix.localeCompare(b.prefix));

  return {
    serverPath: absPath,
    totalLines: lines.length,
    totalRoutes,
    totalGroups: groups.length,
    groups
  };
}

export function formatServerRoutesReport(result, { topN = 20 } = {}) {
  const top = result.groups.slice(0, topN);
  const lines = [
    '=== TunLink src/server.mjs Route X-Ray ===',
    `Total lines: ${result.totalLines} | Route branches: ${result.totalRoutes} | Groups: ${result.totalGroups}`,
    '',
    `Top ${top.length} Route Groups (sorted by estimated LOC):`,
    'Rank | Prefix                   | Endpoints | Line Range        | Est. LOC',
    '-----+--------------------------+-----------+-------------------+---------'
  ];
  top.forEach((g, idx) => {
    const rank = String(idx + 1).padStart(4);
    const prefix = g.prefix.padEnd(24);
    const ep = String(g.endpoints).padStart(9);
    const range = `${g.minLine}..${g.maxLine}`.padEnd(17);
    const loc = String(g.estimatedLoc).padStart(8);
    lines.push(`${rank} | ${prefix} | ${ep} | ${range} | ${loc}`);
  });
  return lines.join('\n');
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectRun) {
  const result = analyzeServerRoutes();
  console.log(formatServerRoutesReport(result, { topN: 20 }));
}
