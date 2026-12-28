import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { DATA_DIR } from '../config.mjs';
import { findChromiumExecutable, MiniWebSocket, parseHtmlPageSummary } from '../browser-agent.mjs';
import { getToolsRuntimeDir } from '../tool-installer.mjs';

const require = createRequire(import.meta.url);
const SENSITIVE_FIELD_RE = /(pass|pwd|secret|token|api[-_]?key|otp|auth|cookie|cred|ssn)/i;

export const DEFAULT_PLAYWRIGHT_PROFILE_DIR = path.join(os.homedir(), '.tunlink', 'browser-profile');

export function isSystemChromeProfileDir(targetDir = '') {
  const norm = path.resolve(String(targetDir || '')).replace(/\\/g, '/').toLowerCase();
  if (!norm) return false;
  const patterns = [
    /\/\.config\/google-chrome(\/|$)/,
    /\/\.config\/chromium(\/|$)/,
    /\/\.config\/microsoft-edge(\/|$)/,
    /\/appdata\/local\/google\/chrome\/user data(\/|$)/,
    /\/appdata\/local\/chromium\/user data(\/|$)/,
    /\/appdata\/local\/microsoft\/edge\/user data(\/|$)/,
    /\/library\/application support\/google\/chrome(\/|$)/,
    /\/library\/application support\/chromium(\/|$)/
  ];
  return patterns.some((re) => re.test(norm));
}

function tryResolveNodePlaywright(toolsDir = '') {
  const resolvedTools = getToolsRuntimeDir(toolsDir);
  const candidates = [
    'playwright',
    'playwright-core',
    path.join(resolvedTools, 'node', 'node_modules', 'playwright'),
    path.join(resolvedTools, 'node', 'node_modules', 'playwright-core')
  ];
  for (const mod of candidates) {
    try {
      require.resolve(mod);
      return mod;
    } catch {}
  }
  return '';
}

function checkPythonPlaywright(pythonPath = '') {
  if (!pythonPath || !fs.existsSync(pythonPath)) return false;
  try {
    execFileSync(pythonPath, ['-c', 'import playwright'], {
      stdio: ['ignore', 'ignore', 'ignore'],
      timeout: 3000
    });
    return true;
  } catch {
    return false;
  }
}

export function detectPlaywrightBackend({ toolsDir = '' } = {}) {
  const resolvedTools = getToolsRuntimeDir(toolsDir);
  const nodeMod = tryResolveNodePlaywright(toolsDir);
  const venvPy = process.platform === 'win32'
    ? path.join(resolvedTools, 'venv', 'Scripts', 'python.exe')
    : path.join(resolvedTools, 'venv', 'bin', 'python');
  const hasPyPw = checkPythonPlaywright(venvPy);
  const chromiumPath = findChromiumExecutable();

  if (nodeMod) {
    return { available: true, mode: 'node-playwright', nodeModule: nodeMod, chromiumPath, pythonPath: hasPyPw ? venvPy : '' };
  }
  if (hasPyPw) {
    return { available: true, mode: 'python-playwright', nodeModule: '', chromiumPath, pythonPath: venvPy };
  }
  if (chromiumPath) {
    return { available: true, mode: 'cdp-chromium', nodeModule: '', chromiumPath, pythonPath: '' };
  }
  return { available: false, mode: 'none', nodeModule: '', chromiumPath: '', pythonPath: '' };
}

function getFreeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function redactActionSummary(action = {}) {
  const type = String(action?.type || '').toLowerCase();
  const selector = String(action?.selector || '');
  const isSensitive = type === 'fill' && (SENSITIVE_FIELD_RE.test(selector) || SENSITIVE_FIELD_RE.test(String(action?.name || action?.label || '')));
  const summary = { type };
  if (selector) summary.selector = selector;
  if (isSensitive) summary.value = '[REDACTED]';
  else if (type === 'fill' && action?.value !== undefined) summary.valueLength = String(action.value).length;
  return summary;
}

const PYTHON_RUNNER_SCRIPT = `
import json, sys, os, time
payload = json.loads(sys.stdin.read())
mode = payload.get("mode")
from playwright.sync_api import sync_playwright

def run():
    t0 = time.time()
    profile_dir = payload.get("profileDir") or ""
    headed = bool(payload.get("headed"))
    timeout_ms = int(payload.get("timeoutMs") or 45000)
    args = ["--remote-debugging-address=127.0.0.1", "--no-first-run", "--no-default-browser-check"]
    with sync_playwright() as p:
        ctx = None
        browser = None
        try:
            if profile_dir:
                ctx = p.chromium.launch_persistent_context(profile_dir, headless=not headed, args=args)
                page = ctx.pages[0] if ctx.pages else ctx.new_page()
            else:
                browser = p.chromium.launch(headless=not headed, args=args)
                ctx = browser.new_context()
                page = ctx.new_page()
            page.set_default_timeout(timeout_ms)

            if mode == "read":
                url = payload["url"]
                resp = page.goto(url, wait_until="networkidle" if payload.get("renderJs", True) else "domcontentloaded")
                title = page.title() or ""
                text = (page.inner_text("body") or "")[:int(payload.get("maxChars") or 24000)]
                links = page.eval_on_selector_all("a[href]", "els => els.slice(0,100).map(e => ({text:(e.innerText||'').trim().slice(0,120), href:e.href}))")
                return {"ok": True, "engine": "playwright", "url": page.url, "title": title, "markdown": text, "text": text, "links": links, "statusCode": resp.status if resp else 0, "durationMs": int((time.time()-t0)*1000)}

            if mode == "interact":
                resp = page.goto(payload["taskUrl"], wait_until="domcontentloaded")
                action_results = []
                extracted = {}
                screenshot_path = ""
                for act in payload.get("actions") or []:
                    atype = str(act.get("type") or "").lower()
                    sel = str(act.get("selector") or "")
                    entry = {"type": atype, "ok": True}
                    if sel:
                        entry["selector"] = sel
                    try:
                        if atype == "click":
                            page.click(sel)
                        elif atype == "fill":
                            page.fill(sel, str(act.get("value") or ""))
                        elif atype == "select":
                            page.select_option(sel, str(act.get("value") or ""))
                        elif atype == "wait":
                            page.wait_for_timeout(int(act.get("ms") or act.get("timeoutMs") or 1000))
                        elif atype == "wait_for_selector":
                            page.wait_for_selector(sel, timeout=int(act.get("timeoutMs") or timeout_ms))
                        elif atype == "wait_for_url":
                            page.wait_for_url(str(act.get("url") or act.get("pattern") or "**"), timeout=int(act.get("timeoutMs") or timeout_ms))
                        elif atype == "wait_for_user":
                            wait_ms = int(act.get("timeoutMs") or 60000)
                            if sel:
                                page.wait_for_selector(sel, timeout=wait_ms)
                            else:
                                page.wait_for_timeout(min(wait_ms, 15000))
                        elif atype == "press":
                            page.keyboard.press(str(act.get("key") or "Enter"))
                        elif atype == "scroll":
                            page.mouse.wheel(0, int(act.get("deltaY") or 600))
                        elif atype == "extract":
                            key = str(act.get("name") or sel or "content")
                            extracted[key] = page.inner_text(sel) if sel else page.inner_text("body")
                        elif atype == "screenshot" and payload.get("screenshotPath"):
                            page.screenshot(path=payload["screenshotPath"], full_page=bool(act.get("fullPage")))
                            screenshot_path = payload["screenshotPath"]
                        else:
                            entry["ok"] = False
                            entry["error"] = f"Unsupported action: {atype}"
                    except Exception as ex:
                        entry["ok"] = False
                        entry["error"] = str(ex)[:300]
                    action_results.append(entry)
                return {"ok": all(a.get("ok") for a in action_results), "engine": "playwright", "url": page.url, "title": page.title() or "", "actions": action_results, "extracted": extracted, "screenshotPath": screenshot_path, "durationMs": int((time.time()-t0)*1000)}

            if mode == "test_app":
                console_errors = []
                page.on("console", lambda msg: console_errors.append(msg.text[:300]) if msg.type == "error" else None)
                page.on("pageerror", lambda err: console_errors.append(str(err)[:300]))
                resp = page.goto(payload["targetUrl"], wait_until="networkidle")
                status = resp.status if resp else 0
                checks_out = []
                for chk in payload.get("checks") or []:
                    ctype = str(chk.get("type") or "").lower()
                    passed = False
                    detail = ""
                    try:
                        if ctype == "status":
                            exp = int(chk.get("expected") or 200)
                            passed = (status == exp)
                            detail = f"status={status} expected={exp}"
                        elif ctype == "selector_visible":
                            sel = str(chk.get("selector") or "")
                            passed = page.locator(sel).first.is_visible()
                            detail = f"selector={sel}"
                        elif ctype == "text_contains":
                            needle = str(chk.get("text") or "")
                            sel = str(chk.get("selector") or "body")
                            hay = page.inner_text(sel) or ""
                            passed = needle.lower() in hay.lower()
                            detail = f"needle={needle[:80]}"
                        elif ctype == "title_contains":
                            needle = str(chk.get("text") or "")
                            title = page.title() or ""
                            passed = needle.lower() in title.lower()
                            detail = f"title={title[:80]}"
                        elif ctype == "no_console_errors":
                            passed = len(console_errors) == 0
                            detail = f"errors={len(console_errors)}"
                        elif ctype == "js_assert":
                            val = page.evaluate(str(chk.get("expression") or "false"))
                            passed = bool(val)
                            detail = f"result={val}"
                        else:
                            detail = f"Unsupported check: {ctype}"
                    except Exception as ex:
                        detail = str(ex)[:200]
                    checks_out.append({"type": ctype, "passed": passed, "detail": detail})
                sp = payload.get("screenshotPath") or ""
                saved_path = ""
                if payload.get("captureScreenshot", True) and sp:
                    page.screenshot(path=sp, full_page=False)
                    saved_path = sp
                passed_count = sum(1 for c in checks_out if c["passed"])
                failed_count = len(checks_out) - passed_count
                return {"ok": failed_count == 0, "engine": "playwright", "targetUrl": payload["targetUrl"], "finalUrl": page.url, "statusCode": status, "passed": passed_count, "failed": failed_count, "checks": checks_out, "consoleErrors": console_errors[:20], "screenshotPath": saved_path, "durationMs": int((time.time()-t0)*1000)}
            return {"ok": False, "engine": "playwright", "error": f"Unknown mode: {mode}"}
        finally:
            try:
                if ctx: ctx.close()
            except Exception: pass
            try:
                if browser: browser.close()
            except Exception: pass

print(json.dumps(run()))
`;

export class PlaywrightAdapter {
  constructor({
    profileDir = DEFAULT_PLAYWRIGHT_PROFILE_DIR,
    toolsDir = '',
    dataDir = DATA_DIR,
    backendMode = '',
    timeoutMs = 45_000
  } = {}) {
    this.profileDir = String(profileDir || DEFAULT_PLAYWRIGHT_PROFILE_DIR).trim();
    this.toolsDir = String(toolsDir || '').trim();
    this.dataDir = String(dataDir || DATA_DIR).trim();
    this.backendMode = String(backendMode || '').trim();
    this.timeoutMs = Math.max(3000, Number(timeoutMs) || 45_000);
  }

  _ensureProfileDir(dir) {
    const resolved = path.resolve(String(dir || this.profileDir));
    if (isSystemChromeProfileDir(resolved)) {
      throw new Error(`Security guardrail violation: refusing to use personal system Chrome profile directory "${resolved}"`);
    }
    fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
    return resolved;
  }

  _ensureScreenshotDir() {
    const dir = path.join(this.dataDir, 'browser-screenshots');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  _getBackend() {
    const detected = detectPlaywrightBackend({ toolsDir: this.toolsDir });
    if (this.backendMode) {
      return { ...detected, mode: this.backendMode, available: this.backendMode !== 'none' };
    }
    return detected;
  }

  isAvailable() {
    return this._getBackend().available;
  }

  _runPythonRunner(pythonPath, payload, timeoutMs) {
    return new Promise((resolve) => {
      const child = spawn(pythonPath, ['-c', PYTHON_RUNNER_SCRIPT], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { child.kill('SIGKILL'); } catch {}
          resolve({ ok: false, engine: 'playwright', code: 'TIMEOUT', error: 'Playwright Python runner timed out.' });
        }
      }, timeoutMs + 10_000);
      timer.unref?.();

      child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
      child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
      child.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ ok: false, engine: 'playwright', error: err.message });
        }
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
        const last = lines[lines.length - 1] || '';
        try {
          resolve(JSON.parse(last));
        } catch {
          resolve({
            ok: false,
            engine: 'playwright',
            error: (stderr.trim() || last || `Python Playwright exited with code ${code}`).slice(0, 400)
          });
        }
      });
      child.stdin.write(JSON.stringify(payload));
      child.stdin.end();
    });
  }

  async _withCdpSession({ profileDir, headed = false, timeoutMs = 45_000 }, fn) {
    const chromiumPath = findChromiumExecutable();
    if (!chromiumPath) {
      throw new Error('No Chromium executable found.');
    }
    const port = await getFreeLoopbackPort();
    const useHeadless = !headed || (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY);
    const args = [
      '--remote-debugging-address=127.0.0.1',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--window-size=1280,860'
    ];
    if (useHeadless) args.push('--headless=new', '--disable-gpu');
    args.push('about:blank');

    const child = spawn(chromiumPath, args, { detached: false, stdio: 'ignore' });
    let ws = null;
    try {
      let wsUrl = '';
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        try {
          const r = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
          if (r.ok) {
            const list = await r.json();
            const page = (list || []).find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || (list || [])[0];
            if (page?.webSocketDebuggerUrl) {
              wsUrl = page.webSocketDebuggerUrl;
              break;
            }
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 150));
      }
      if (!wsUrl) throw new Error('Timed out waiting for Chromium CDP endpoint on 127.0.0.1');

      ws = new MiniWebSocket(wsUrl, { timeoutMs: 8000 });
      await ws.connect();

      let seq = 1;
      const pending = new Map();
      const consoleErrors = [];

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw);
          if (msg.id && pending.has(msg.id)) {
            const { resolve, reject, timer } = pending.get(msg.id);
            pending.delete(msg.id);
            clearTimeout(timer);
            if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
            else resolve(msg.result || {});
          } else if (msg.method === 'Runtime.exceptionThrown') {
            const txt = msg.params?.exceptionDetails?.text || 'Runtime exception';
            consoleErrors.push(String(txt).slice(0, 300));
          } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
            const txt = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
            consoleErrors.push(String(txt).slice(0, 300));
          }
        } catch {}
      });

      const send = (method, params = {}, callTimeout = Math.min(timeoutMs, 15_000)) => new Promise((resolve, reject) => {
        const id = seq++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`CDP timeout on ${method}`));
        }, callTimeout);
        timer.unref?.();
        pending.set(id, { resolve, reject, timer });
        ws.sendText(JSON.stringify({ id, method, params }));
      });

      await send('Page.enable');
      await send('Runtime.enable');
      return await fn({ send, consoleErrors });
    } finally {
      try { ws?.close?.(); } catch {}
      try { if (!child.killed) child.kill('SIGTERM'); } catch {}
    }
  }

  async _cdpNavigateAndWait(send, url, waitMs = 1500) {
    await send('Page.navigate', { url });
    await new Promise((r) => setTimeout(r, waitMs));
  }

  async _cdpEval(send, expression) {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'JS eval error');
    }
    return res?.result?.value;
  }

  async read(url, { renderJs = true, timeoutMs = 30_000, maxChars = 24_000 } = {}) {
    const started = Date.now();
    const backend = this._getBackend();
    if (!backend.available) {
      return { ok: false, engine: 'playwright', code: 'PLAYWRIGHT_NOT_INSTALLED', error: 'No Playwright/Chromium backend available.', durationMs: 0 };
    }

    if (backend.mode === 'python-playwright' && backend.pythonPath) {
      return this._runPythonRunner(backend.pythonPath, { mode: 'read', url, renderJs, timeoutMs, maxChars }, timeoutMs);
    }

    const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-pw-read-'));
    try {
      return await this._withCdpSession({ profileDir: tmpProfile, headed: false, timeoutMs }, async ({ send }) => {
        await this._cdpNavigateAndWait(send, url, renderJs ? 2500 : 800);
        const snap = await this._cdpEval(send, `(() => ({
          url: location.href,
          title: document.title || '',
          text: (document.body ? document.body.innerText : '').slice(0, ${Math.max(500, Number(maxChars) || 24_000)}),
          links: Array.from(document.querySelectorAll('a[href]')).slice(0, 100).map(a => ({ text: (a.innerText || '').trim().slice(0, 120), href: a.href }))
        }))()`);
        return {
          ok: true,
          engine: 'playwright',
          url: snap?.url || url,
          title: snap?.title || '',
          markdown: snap?.text || '',
          text: snap?.text || '',
          links: Array.isArray(snap?.links) ? snap.links : [],
          durationMs: Date.now() - started
        };
      });
    } catch (err) {
      return { ok: false, engine: 'playwright', url, error: err?.message || String(err), durationMs: Date.now() - started };
    } finally {
      try { fs.rmSync(tmpProfile, { recursive: true, force: true }); } catch {}
    }
  }

  async interact({ taskUrl, actions = [], session = 'persistent', headed = false, timeoutMs = 60_000 } = {}) {
    const started = Date.now();
    const backend = this._getBackend();
    if (!backend.available) {
      return { ok: false, engine: 'playwright', code: 'PLAYWRIGHT_NOT_INSTALLED', error: 'No Playwright/Chromium backend available.', durationMs: 0 };
    }

    const isEphemeral = String(session || 'persistent').toLowerCase() === 'ephemeral';
    const profileDir = isEphemeral
      ? fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-pw-eph-'))
      : this._ensureProfileDir(this.profileDir);

    const needsShot = actions.some((a) => String(a?.type || '').toLowerCase() === 'screenshot');
    const screenshotPath = needsShot
      ? path.join(this._ensureScreenshotDir(), `interact-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.png`)
      : '';

    try {
      if (backend.mode === 'python-playwright' && backend.pythonPath) {
        const res = await this._runPythonRunner(backend.pythonPath, {
          mode: 'interact',
          taskUrl,
          actions,
          profileDir,
          headed: Boolean(headed),
          timeoutMs,
          screenshotPath
        }, timeoutMs);
        const safeActions = (Array.isArray(res?.actions) ? res.actions : actions).map((a, idx) => ({
          ...redactActionSummary(actions[idx] || a),
          ok: a?.ok !== false,
          ...(a?.error ? { error: a.error } : {})
        }));
        return { ...res, profileDir: isEphemeral ? 'ephemeral' : profileDir, actions: safeActions };
      }

      return await this._withCdpSession({ profileDir, headed: Boolean(headed), timeoutMs }, async ({ send }) => {
        await this._cdpNavigateAndWait(send, taskUrl, 1800);
        const actionResults = [];
        const extracted = {};
        let savedShot = '';
        let screenshotBase64 = '';

        for (const act of Array.isArray(actions) ? actions : []) {
          const atype = String(act?.type || '').toLowerCase();
          const sel = String(act?.selector || '');
          const summary = redactActionSummary(act);
          try {
            if (atype === 'click') {
              await this._cdpEval(send, `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('Selector not found'); el.click(); return true; })()`);
            } else if (atype === 'fill') {
              await this._cdpEval(send, `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('Selector not found'); el.focus(); el.value = ${JSON.stringify(String(act?.value ?? ''))}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            } else if (atype === 'select') {
              await this._cdpEval(send, `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('Selector not found'); el.value = ${JSON.stringify(String(act?.value ?? ''))}; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            } else if (atype === 'wait') {
              await new Promise((r) => setTimeout(r, Math.min(30_000, Math.max(50, Number(act?.ms || act?.timeoutMs || 1000)))));
            } else if (atype === 'wait_for_selector' || atype === 'wait_for_user') {
              const waitDeadline = Date.now() + Math.min(120_000, Math.max(1000, Number(act?.timeoutMs || (atype === 'wait_for_user' ? 60_000 : 15_000))));
              if (sel) {
                let found = false;
                while (Date.now() < waitDeadline) {
                  found = await this._cdpEval(send, `Boolean(document.querySelector(${JSON.stringify(sel)}))`);
                  if (found) break;
                  await new Promise((r) => setTimeout(r, 300));
                }
                if (!found) throw new Error(`Timed out waiting for selector: ${sel}`);
              } else {
                await new Promise((r) => setTimeout(r, Math.min(15_000, Number(act?.ms || 3000))));
              }
            } else if (atype === 'wait_for_url') {
              const pat = String(act?.url || act?.pattern || '');
              const waitDeadline = Date.now() + Math.min(60_000, Math.max(1000, Number(act?.timeoutMs || 15_000)));
              let matched = false;
              while (Date.now() < waitDeadline) {
                const cur = await this._cdpEval(send, 'location.href');
                if (String(cur || '').includes(pat)) { matched = true; break; }
                await new Promise((r) => setTimeout(r, 250));
              }
              if (!matched) throw new Error(`Timed out waiting for URL containing: ${pat}`);
            } else if (atype === 'press') {
              const key = String(act?.key || 'Enter');
              await send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key === 'Enter' ? '\r' : undefined });
              await send('Input.dispatchKeyEvent', { type: 'keyUp', key });
            } else if (atype === 'scroll') {
              await this._cdpEval(send, `window.scrollBy(0, ${Number(act?.deltaY) || 600})`);
            } else if (atype === 'extract') {
              const key = String(act?.name || sel || 'content');
              extracted[key] = await this._cdpEval(send, sel
                ? `(document.querySelector(${JSON.stringify(sel)})?.innerText || '')`
                : '(document.body?.innerText || "")');
            } else if (atype === 'screenshot') {
              const shot = await send('Page.captureScreenshot', { format: 'png' });
              if (shot?.data) {
                screenshotBase64 = shot.data;
                if (screenshotPath) {
                  fs.writeFileSync(screenshotPath, Buffer.from(shot.data, 'base64'));
                  savedShot = screenshotPath;
                }
              }
            } else {
              throw new Error(`Unsupported action: ${atype}`);
            }
            actionResults.push({ ...summary, ok: true });
          } catch (err) {
            actionResults.push({ ...summary, ok: false, error: err?.message || String(err) });
          }
        }

        const pageInfo = await this._cdpEval(send, '({ url: location.href, title: document.title || "" })');
        return {
          ok: actionResults.every((a) => a.ok),
          engine: 'playwright',
          profileDir: isEphemeral ? 'ephemeral' : profileDir,
          url: pageInfo?.url || taskUrl,
          title: pageInfo?.title || '',
          actions: actionResults,
          extracted,
          screenshotPath: savedShot,
          ...(screenshotBase64 ? { screenshotBase64 } : {}),
          durationMs: Date.now() - started
        };
      });
    } catch (err) {
      return { ok: false, engine: 'playwright', url: taskUrl, error: err?.message || String(err), durationMs: Date.now() - started };
    } finally {
      if (isEphemeral) {
        try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
      }
    }
  }

  async testApp({ targetUrl, checks = [], captureScreenshot = true, timeoutMs = 45_000 } = {}) {
    const started = Date.now();
    const backend = this._getBackend();
    if (!backend.available) {
      return { ok: false, engine: 'playwright', code: 'PLAYWRIGHT_NOT_INSTALLED', error: 'No Playwright/Chromium backend available.', durationMs: 0 };
    }

    const screenshotPath = captureScreenshot
      ? path.join(this._ensureScreenshotDir(), `test-app-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.png`)
      : '';

    if (backend.mode === 'python-playwright' && backend.pythonPath) {
      const res = await this._runPythonRunner(backend.pythonPath, {
        mode: 'test_app',
        targetUrl,
        checks,
        captureScreenshot: Boolean(captureScreenshot),
        screenshotPath,
        timeoutMs
      }, timeoutMs);
      let screenshotBase64 = '';
      if (res?.screenshotPath && fs.existsSync(res.screenshotPath)) {
        try { screenshotBase64 = fs.readFileSync(res.screenshotPath).toString('base64'); } catch {}
      }
      return { ...res, ...(screenshotBase64 ? { screenshotBase64 } : {}) };
    }

    const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'tunlink-pw-test-'));
    try {
      return await this._withCdpSession({ profileDir: tmpProfile, headed: false, timeoutMs }, async ({ send, consoleErrors }) => {
        // Probe HTTP status safely without logging auth headers/cookies
        let statusCode = 0;
        try {
          const probe = await fetch(targetUrl, { redirect: 'follow', signal: AbortSignal.timeout(Math.min(10_000, timeoutMs)) });
          statusCode = probe.status;
        } catch {}

        await this._cdpNavigateAndWait(send, targetUrl, 1500);
        const checksOut = [];

        for (const chk of Array.isArray(checks) ? checks : []) {
          const ctype = String(chk?.type || '').toLowerCase();
          let passed = false;
          let detail = '';
          try {
            if (ctype === 'status') {
              const exp = Number(chk?.expected || 200);
              passed = statusCode === exp;
              detail = `status=${statusCode} expected=${exp}`;
            } else if (ctype === 'selector_visible') {
              const sel = String(chk?.selector || '');
              passed = Boolean(await this._cdpEval(send, `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; })()`));
              detail = `selector=${sel}`;
            } else if (ctype === 'text_contains') {
              const needle = String(chk?.text || '');
              const sel = String(chk?.selector || 'body');
              const hay = String(await this._cdpEval(send, `(document.querySelector(${JSON.stringify(sel)})?.innerText || '')`) || '');
              passed = hay.toLowerCase().includes(needle.toLowerCase());
              detail = `needle=${needle.slice(0, 80)}`;
            } else if (ctype === 'title_contains') {
              const needle = String(chk?.text || '');
              const title = String(await this._cdpEval(send, 'document.title || ""') || '');
              passed = title.toLowerCase().includes(needle.toLowerCase());
              detail = `title=${title.slice(0, 80)}`;
            } else if (ctype === 'no_console_errors') {
              passed = consoleErrors.length === 0;
              detail = `errors=${consoleErrors.length}`;
            } else if (ctype === 'js_assert') {
              const val = await this._cdpEval(send, String(chk?.expression || 'false'));
              passed = Boolean(val);
              detail = `result=${String(val)}`;
            } else {
              detail = `Unsupported check: ${ctype}`;
            }
          } catch (err) {
            detail = err?.message || String(err);
          }
          checksOut.push({ type: ctype, passed, detail });
        }

        let screenshotBase64 = '';
        let savedPath = '';
        if (captureScreenshot) {
          const shot = await send('Page.captureScreenshot', { format: 'png' });
          if (shot?.data) {
            screenshotBase64 = shot.data;
            fs.writeFileSync(screenshotPath, Buffer.from(shot.data, 'base64'));
            savedPath = screenshotPath;
          }
        }

        const pageMeta = await this._cdpEval(send, '({ url: location.href, title: document.title || "" })');
        const passedCount = checksOut.filter((c) => c.passed).length;
        const failedCount = checksOut.length - passedCount;
        return {
          ok: failedCount === 0,
          engine: 'playwright',
          targetUrl,
          finalUrl: pageMeta?.url || targetUrl,
          title: pageMeta?.title || '',
          statusCode,
          passed: passedCount,
          failed: failedCount,
          checks: checksOut,
          consoleErrors: consoleErrors.slice(0, 20),
          screenshotPath: savedPath,
          ...(screenshotBase64 ? { screenshotBase64 } : {}),
          durationMs: Date.now() - started
        };
      });
    } catch (err) {
      return { ok: false, engine: 'playwright', targetUrl, error: err?.message || String(err), durationMs: Date.now() - started };
    } finally {
      try { fs.rmSync(tmpProfile, { recursive: true, force: true }); } catch {}
    }
  }
}
