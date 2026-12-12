import fs from 'node:fs';
const p = process.cwd() + '/src/gpu-fan.mjs';
let s = fs.readFileSync(p, 'utf8');
const log = [];
if (s.indexOf('readFanDetails') < 0) {
  const helper = [
    'async function readFanDetails(gpus) {',
    '  if (!display) return [];',
    '  const out = [];',
    '  for (const g of gpus) {',
    '    const a = await run(' + "'nvidia-settings'" + ', [' + "'-c'" + ', display, ' + "'-q'" + ', ' + "'[fan:'" + ' + g.index + ' + "'" + ']/GPUCurrentFanSpeed' + "'" + ', ' + "'-t'" + '], 6000);',
    '    const b = await run(' + "'nvidia-settings'" + ', [' + "'-c'" + ', display, ' + "'-q'" + ', ' + "'[fan:'" + ' + g.index + ' + "'" + ']/GPUCurrentFanSpeedRPM' + "'" + ', ' + "'-t'" + '], 6000);',
    '    out.push({ index: g.index, pct: a.ok ? String(a.stdout).trim().slice(0, 12) : ' + "''" + ', rpm: b.ok ? String(b.stdout).trim().slice(0, 12) : ' + "''" + ' });',
    '  }',
    '  return out;',
    '}',
    ''
  ].join(String.fromCharCode(10));
  s = s.replace('async function state() {', helper + 'async function state() {');
  log.push('helper');
}
if (s.indexOf('fanDetails:') < 0) {
  s = s.replace('    maxTempC: maxTemp || null,', '    maxTempC: maxTemp || null,' + String.fromCharCode(10) + '    fanDetails: await readFanDetails(gpus),');
  log.push('state-field');
}
fs.writeFileSync(p, s);
const pkg = JSON.parse(fs.readFileSync(process.cwd() + '/package.json', 'utf8'));
pkg.version = '5.24.3';
fs.writeFileSync(process.cwd() + '/package.json', JSON.stringify(pkg, null, 2) + String.fromCharCode(10));
console.log('PATCH3 ' + log.join(', ') + ' pkg 5.24.3');
