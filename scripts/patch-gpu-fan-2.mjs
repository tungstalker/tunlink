import fs from 'node:fs';
const root = process.cwd();
const rd = (p) => fs.readFileSync(root + p, 'utf8');
const log = [];
let srv = rd('/src/server.mjs');
const anchor = "      if (req.method === 'GET' && pathname === '/api/machine/settings') {";
if (srv.indexOf(anchor) < 0) throw new Error('no settings anchor');
if (srv.indexOf("pathname === '/api/mesh/gpu/fan'") < 0) {
  srv = srv.replace(anchor, rd('/scripts/gpu-fan-mesh.txt') + anchor);
  log.push('mesh-route');
}
fs.writeFileSync(root + '/src/server.mjs', srv);
let app = rd('/public/app.js');
const marker = '// ==== GPU FAN CONTROL';
const idx = app.indexOf(marker);
if (idx < 0) throw new Error('no ui marker');
app = app.slice(0, idx) + rd('/scripts/gpu-fan-ui.js');
fs.writeFileSync(root + '/public/app.js', app);
log.push('ui-refreshed');
const pkg = JSON.parse(rd('/package.json'));
pkg.version = '5.24.2';
fs.writeFileSync(root + '/package.json', JSON.stringify(pkg, null, 2) + String.fromCharCode(10));
log.push('pkg 5.24.2');
console.log('PATCH2 ' + log.join(', '));
