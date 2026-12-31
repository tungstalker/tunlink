import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('Topology & System Matrix performance optimizations + Lite Mode', () => {
  const indexHtml = fs.readFileSync(path.resolve('public/index.html'), 'utf8');
  const topoCss = fs.readFileSync(path.resolve('public/topology-flow.css'), 'utf8');
  const styleCss = fs.readFileSync(path.resolve('public/style.css'), 'utf8');
  const topoJs = fs.readFileSync(path.resolve('public/topology-flow.js'), 'utf8');
  const appJs = fs.readFileSync(path.resolve('public/app.js'), 'utf8');

  it('adds #btn-topo-lite toggle button in Topology header', () => {
    assert.match(indexHtml, /id="btn-topo-lite"/);
    assert.match(indexHtml, /Chế độ Nhẹ/);
  });

  it('removes GPU-heavy CSS filters/backdrop-filter and preserves layer z-index order', () => {
    assert.equal(/feGaussianBlur/i.test(topoCss), false);
    assert.equal(/drop-shadow/i.test(topoCss), false);
    assert.equal(/backdrop-filter/i.test(topoCss), false);
    assert.equal(/filter:\s*grayscale/i.test(topoCss), false);

    assert.match(topoCss, /\.topo-stage\.is-paused/);
    assert.match(topoCss, /\.topo-stage\.is-tab-hidden/);
    assert.match(topoCss, /\.topo-stage\.is-lite-mode/);

    const idleZ = Number((topoCss.match(/\.topo-svg-idle\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    const activeZ = Number((topoCss.match(/\.topo-svg-active\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    const nodesZ = Number((topoCss.match(/\.topo-nodes-layer\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    const labelZ = Number((topoCss.match(/\.topo-labels-layer\s*\{[^}]*z-index:\s*(\d+)/) || [])[1]);
    assert.ok(idleZ < activeZ && activeZ < nodesZ && nodesZ < labelZ);
  });

  it('uses GPU-only transform/opacity animations in System Matrix and honors Lite/hidden mode', () => {
    const pulseBlock = (styleCss.match(/@keyframes\s+matrixPulse\s*\{[^}]*(?:\{[^}]*\}[^}]*)*\}/) || [''])[0];
    assert.ok(pulseBlock.length > 0);
    assert.equal(/box-shadow/i.test(pulseBlock), false);
    assert.match(pulseBlock, /transform:/);

    const beamBlock = (styleCss.match(/@keyframes\s+flowBeamMove\s*\{[^}]*(?:\{[^}]*\}[^}]*)*\}/) || [''])[0];
    assert.ok(beamBlock.length > 0);
    assert.equal(/\bleft:/i.test(beamBlock), false);
    assert.match(beamBlock, /translateX/);

    assert.match(styleCss, /html\[data-topo-lite="1"\]/);
    assert.match(styleCss, /html\.is-tab-hidden/);
  });

  it('implements IntersectionObserver, single visibilitychange listener, 25fps rAF stop-when-idle, 300ms throttle, and Lite Mode API', () => {
    assert.match(topoJs, /STORAGE_LITE_KEY\s*=\s*'tunlink_topo_lite_v1'/);
    assert.match(topoJs, /UPDATE_THROTTLE_MS\s*=\s*300/);
    assert.match(topoJs, /TARGET_ANIM_FPS\s*=\s*25/);
    assert.match(topoJs, /new IntersectionObserver/);
    assert.match(topoJs, /cancelAnimationFrame/);
    assert.match(topoJs, /setAttribute\('stroke-dashoffset'/);
    assert.match(topoJs, /isLiteMode/);
    assert.match(topoJs, /setLiteMode/);
    assert.match(topoJs, /toggleLiteMode/);
    assert.match(topoJs, /getPerfState/);

    const visListeners = topoJs.match(/addEventListener\(\s*'visibilitychange'/g) || [];
    assert.equal(visListeners.length, 1, `expected 1 visibilitychange listener, found ${visListeners.length}`);
  });

  it('guards System Matrix renders with dirty-check fingerprints and visibility checks', () => {
    assert.match(appJs, /let lastDashMatrixFp = ''/);
    assert.match(appJs, /let lastSideMatrixFp = ''/);
    assert.match(appJs, /function buildMatrixRenderFingerprint/);
    assert.match(appJs, /offsetParent !== null/);
  });
});
