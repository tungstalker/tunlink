import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const globalHeaderPath = join(__dirname, '../../public/global-header.js');

describe('global-header.js DOM ID wiring', () => {
  test('file exists and is valid JavaScript', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(content.length > 0, 'global-header.js should not be empty');
    
    // Check for IIFE pattern
    assert.ok(content.includes('(function ()'), 'Should use IIFE pattern');
    assert.ok(content.includes("'use strict'"), 'Should use strict mode');
  });

  test('has init guard to prevent double initialization', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes('__TUNLINK_GLOBAL_HEADER_INIT__'),
      'Should have init guard variable'
    );
  });

  test('defines NAV_ITEMS array', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(content.includes('NAV_ITEMS'), 'Should define NAV_ITEMS constant');
    
    const navItemsMatch = content.match(/NAV_ITEMS\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(navItemsMatch, 'NAV_ITEMS should be assigned as array literal');
    
    if (navItemsMatch) {
      const navItemsContent = navItemsMatch[1];
      
      // Should have at least 5 nav items
      const itemMatches = navItemsContent.match(/\{\s*id\s*:/g);
      assert.ok(itemMatches && itemMatches.length >= 5, 'Should have at least 5 nav items with id properties');
    }
  });

  test('builds header element with correct ID', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes("id = 'tunlink-global-header'") || content.includes('id = "tunlink-global-header"'),
      'Should set id to tunlink-global-header'
    );
  });

  test('includes version display element', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes('tl-gh-version'),
      'Should have version display element with tl-gh-version'
    );
  });

  test('includes help badge element', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes('tl-gh-help-badge'),
      'Should have help badge element with tl-gh-help-badge'
    );
  });

  test('includes reload button', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes('tl-gh-reload'),
      'Should have reload button with tl-gh-reload'
    );
  });

  test('has syncHeight function', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes('function syncHeight'),
      'Should define syncHeight function'
    );
  });

  test('has refreshMeta function', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes('function refreshMeta'),
      'Should define refreshMeta function'
    );
  });

  test('has refreshHelpBadge function', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes('function refreshHelpBadge'),
      'Should define refreshHelpBadge function'
    );
  });

  test('has mount function', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes('function mount'),
      'Should define mount function'
    );
  });

  test('uses DOMContentLoaded event listener', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes("'DOMContentLoaded'"),
      'Should use DOMContentLoaded event listener'
    );
  });

  test('checks document.readyState before mounting', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes("document.readyState === 'loading'"),
      'Should check document.readyState before mounting'
    );
  });

  test('sets aria-label for banner role', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes("aria-label") && content.includes('Thanh điều hướng toàn hệ thống TunLink'),
      'Should set aria-label with Vietnamese text'
    );
  });

  test('uses aria-current=page for active links', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes('aria-current'),
      'Should use aria-current for active links'
    );
  });

  test('has aria-disabled state on reload button', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes('aria-disabled'),
      'Should have aria-disabled state on reload button'
    );
  });

  test('has debounce logic for reload button', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes('reloadDebounce'),
      'Should have reloadDebounce variable for click prevention'
    );
  });

  test('checks for existing header before mounting', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes("getElementById('tunlink-global-header')"),
      'Should check for existing header before mounting'
    );
  });

  test('adds tl-has-global-header class to documentElement', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes("classList.add('tl-has-global-header')"),
      'Should add tl-has-global-header class to documentElement'
    );
  });

  test('sets CSS custom property for header height', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes('--tl-global-header-h'),
      'Should set --tl-global-header-h CSS custom property'
    );
  });

  test('sets CSS custom property for topbar height', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes('--tl-topbar-h'),
      'Should set --tl-topbar-h CSS custom property'
    );
  });

  test('calls syncHeight on window resize', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes("addEventListener('resize'"),
      'Should add resize event listener'
    );
  });

  test('sets version text content from API', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes('v${'),
      'Should set version text with v prefix'
    );
  });

  test('has API endpoints defined', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes("'/api/health'"),
      'Should include /api/health endpoint'
    );
  });

  test('has help requests API endpoint', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes("'/api/help/requests'"),
      'Should include /api/help/requests endpoint'
    );
  });

  test('has 15 second interval for help badge refresh', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes('15000'),
      'Should have 15 second interval for help badge refresh'
    );
  });

  test('has error handling for fetch operations', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes('catch'),
      'Should have error handling in fetch operations'
    );
  });

  test('checks res.ok before processing JSON', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes('if (!res.ok) return'),
      'Should check res.ok before processing JSON'
    );
  });

  test('returns early when not body element', () => {
    const content = readFileSync(globalHeaderPath, 'utf8');
    assert.ok(
      content.includes('if (!document.body'),
      'Should return early when body is not present'
    );
  });
});
