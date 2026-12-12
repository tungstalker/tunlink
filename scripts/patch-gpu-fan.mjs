import fs from 'node:fs';
const root = process.cwd();
const rd = (p) => fs.readFileSync(root + p, 'utf8');
const log = [];
let srv = rd('/src/server.mjs');
const imp = "import { handleGpuFanRequest } from './gpu-fan.mjs';";
if (srv.indexOf(imp) < 0) { srv = imp + String.fromCharCode(10) + srv; log.push('import'); }
const anchor = "      if (req.method === 'GET' && pathname === '/api/machine/settings') {";
if (srv.indexOf(anchor) < 0) throw new Error('missing settings anchor');
if (srv.indexOf("pathname === '/api/gpu/fan'") < 0) {
  srv = srv.replace(anchor, rd('/scripts/gpu-fan-route.txt') + anchor);
  log.push('route');
}
fs.writeFileSync(root + '/src/server.mjs', srv);
let html = rd('/public/index.html');
const hAnchor = '<div id="machine-settings-box" class="machine-setup-panel mt-12">';
if (html.indexOf(hAnchor) < 0) throw new Error('missing html anchor');
if (html.indexOf('id="gpu-fan-box"') < 0) { html = html.replace(hAnchor, rd('/scripts/gpu-fan-card.html') + hAnchor); log.push('card'); }
fs.writeFileSync(root + '/public/index.html', html);
let app = rd('/public/app.js');
if (app.indexOf('loadGpuFan(targetId),') < 0) {
  const aAnchor = '    loadMachineSoftware(targetId),';
  if (app.indexOf(aAnchor) < 0) throw new Error('missing app anchor');
  app = app.replace(aAnchor, '    loadGpuFan(targetId),' + String.fromCharCode(10) + aAnchor);
  log.push('hook');
}
if (app.indexOf('async function loadGpuFan(') < 0) { app = app + String.fromCharCode(10) + rd('/scripts/gpu-fan-ui.js'); log.push('ui'); }
fs.writeFileSync(root + '/public/app.js', app);
const pkg = JSON.parse(rd('/package.json'));
if (pkg.version !== '5.24.0') { pkg.version = '5.24.0'; fs.writeFileSync(root + '/package.json', JSON.stringify(pkg, null, 2) + String.fromCharCode(10)); log.push('pkg'); }
console.log('PATCHED: ' + log.join(', '));
