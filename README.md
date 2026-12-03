# ⚡ TunLink v5.9.0 — Personal Multi-Machine AI Swarm, Blockchain Swarm Alliance & Remote Portal

<p align="center">
  <strong>Turn all your PCs, GPUs, Servers &amp; Android Phones into ONE Private AI Swarm + Remote Web Portal — and optionally join a Tamper-Proof Global AI Swarm Alliance or Zero-Token Private Friend Network.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-18%2B%20Pure%20ESM-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 18+" />
  <img src="https://img.shields.io/badge/Dependencies-ZERO%20(0%20npm%20packages)-0ea5e9?style=flat-square" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/OS-Windows%20%7C%20Ubuntu%2FLinux%20%7C%20macOS%20%7C%20Android-6366f1?style=flat-square" alt="Cross Platform" />
  <img src="https://img.shields.io/badge/UI-English%20%26%20Ti%E1%BA%BFng%20Vi%E1%BB%87t-10b981?style=flat-square" alt="Bilingual UI" />
  <img src="https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square" alt="MIT License" />
</p>

<p align="center">
  🌐 <strong>English</strong> | <a href="./README.vi.md">🇻🇳 Tiếng Việt (README.vi.md)</a>
</p>

---

## ✨ Why Try TunLink?

Have a gaming GPU desktop at home, a Linux laptop, an office workstation, and a smartphone? **TunLink** links them all together in **60 seconds** with **zero external dependencies (`npm install` is NOT even needed!)**, **zero third-party cloud accounts**, and **zero monthly fees**:

- **🚀 Zero-Dependency Pure Node.js**: Clone and run immediately. Everything — Ed25519 cryptography, Blockchain ledger, WebSocket agent tunnel, LAN UDP discovery, Reverse Proxy, File Streaming, and Web/Mobile PWA — is built purely on Node.js built-ins.
- **🤝 Global Swarm Alliance (Tamper-Proof Blockchain Token Economy)**: Pool idle Local AI GPU power with verified TunLink clusters worldwide. Start with **10,000,000 free starter Tokens (`TLT`)**, earn more by helping peers, and **protect your wallet with a 1-click Zero-Cost Local AI Kill-Switch** that cuts off 100% of paid CLIs & APIs.
- **👥 Private Friend Alliance Groups (0 Tokens — Free Sharing)**: Spin up an invite-only friend network (`tla-group://...`, `HMAC-SHA256` + `Ed25519`) to share GPUs freely with friends at **0 Tokens**, complete with transparent per-member **Send/Receive Logs**, member blocking, and 1-click leave.
- **🧠 Multi-Machine AI Swarm & Fullscreen Chat PWA (`/chat`)**: Orchestrate **Ollama**, **Claude Code**, **Codex**, **Gemini CLI**, **OpenCode**, **Antigravity**, and multi-provider API pools from desktop or mobile (with Voice AI!).
- **🖥️ One Unified Personal Web Portal (`/1`, `/2`, `/3`)**: Access every machine via your own Cloudflare Tunnel domain with 60 FPS RDP, browser screen control, full File Explorer, persistent Terminal, Wake-on-LAN, and 2-way Clipboard Sync.
- **🌐 Instant Bilingual UI (`English` ⇄ `Tiếng Việt`)**: Switch the entire Dashboard, Swarm Alliance & AI Chat UI between English and Vietnamese in one click.

---

## 🚀 60-Second Quick Start

**Prerequisite:** **Node.js 18+** (Node.js 20+ LTS recommended). No `npm install` required!

### Windows
```powershell
git clone https://github.com/tungstalker/tunlink.git
cd tunlink
```
1. *(First time only)* Right-click **`Setup-Firewall.bat`** → **Run as administrator** to open LAN ports (`48788/TCP` & `48787/UDP`).
2. Double-click **`Start-TunLink.bat`** — your browser opens automatically at **`http://localhost:48788`**.
3. Click **`🌐 VI → EN`** in the top-right header to switch to English (or visit `http://localhost:48788/?lang=en`).

### Ubuntu / Linux
```bash
git clone https://github.com/tungstalker/tunlink.git ~/TunLink
cd ~/TunLink
bash setup-ubuntu.sh
```
`setup-ubuntu.sh` automatically opens `ufw` ports (`48788/TCP`, `48787/UDP`) and installs a `systemd --user` background service so TunLink starts automatically on boot.
- Open Dashboard: **`http://localhost:48788/?lang=en`**
- View live logs: `journalctl --user -u tunlink -n 20`
- Run directly without systemd: `./start-tunlink.sh`
- Update to latest: `./update-tunlink.sh`

### macOS / Manual Run
```bash
git clone https://github.com/tungstalker/tunlink.git
cd tunlink
npm start
```

---

## 🔥 Core Capabilities

### 1. 🤝 Global Swarm Alliance & Tamper-Proof Blockchain Ledger (`TLT`)
Click **Join Swarm Alliance** to connect your local AI Swarm to other verified TunLink nodes across the Internet:
- **🛡️ 100% Zero-Cost Protection (Paid CLI/API Cutoff ON by Default)**: One master toggle cuts off **all paid APIs** (`OpenAI`, `Anthropic`, `Gemini`, `DeepSeek`, `OpenRouter`...) and **all paid CLIs** (`claude`, `codex`, `gemini`, `agy`, `opencode`) so you only share **free Local AI (Ollama)** — with per-model allow/exclude lists, concurrency caps, daily token quotas, GPU thermal guard (>82°C pause), and owner-busy priority.
- **⛓️ Tamper-Proof Cryptographic Token Economy**:
  - **10,000,000 Free Starter `TLT` Tokens** granted once per Ed25519 wallet + hardware fingerprint (with anti-Sybil Proof-of-Work).
  - **Give-to-Get Rule**: Once your 10M starter pool is spent, you can only receive further help by contributing compute to the Alliance — verified independently by providers against the synchronized Blockchain.
  - **3-Step Dual-Signed Settlements**: Every job requires Ed25519 signatures on `JOB_REQUEST` (requester) + `JOB_RESULT` (provider) + `RECEIPT_ACK` (requester), sealed into SHA-256 **Merkle Tree + Proof-of-Work** blocks. Any local file tampering is detected immediately and locks spending.
- **✅ Official & Latest Version Attestation**: Only clean, unmodified installations of the **latest official** `tungstalker/tunlink` release can join the Global Alliance (verified via 4-layer repo origin + GitHub latest version + SHA-256 code digest + signed peer attestation).

### 2. 👥 Private Friend Alliance Groups (0 Tokens + Send/Receive Fair-Use Log)
Want to pool GPUs purely with your close friends or dev team with **zero token accounting**?
- Click **Create New Private Friend Group** to generate a 256-bit encrypted invite link (`tla-group://...`).
- Friends paste the invite link to connect via mutual `Ed25519` + `HMAC-SHA256` handshake.
- **0 Tokens charged (`group-free`)** — everyone shares freely while still keeping the **Paid CLI/API Cutoff** and **Shell/File Sandbox** active.
- Transparent **per-member Send/Receive logs** show exactly how many jobs & tokens you requested vs. helped each friend — block any member or click **Leave Group** anytime to revoke access immediately.

### 3. 🔒 Privacy-First Project Alliance Opt-in in AI Chat (`/chat`)
When chatting with AI on a coding project:
- Every project has an explicit **Allow Alliance help for this project** checkbox + **Global Default settings** (default **ON/OFF** + **Designated Group** for all new chats & projects, configurable in **Settings**, **Swarm Alliance**, and **AI Chat**).
- **Automatic Outbound Secret Redactor**: Before any text leaves your PC, TunLink automatically strips API keys (`sk-*`, `ghp_*`, `AIza*`, `AKIA*`), JWTs, database passwords, `.env` secrets, PEM keys, OS usernames (`C:\Users\...`, `/home/...`), and local project root paths.
- **Zero Remote File or Shell Access**: External Alliance peers **never** see your filesystem, cannot read files, and cannot run shell commands — only your local Lead AI touches project files.

### 4. 🌐 Unified Personal Cloud Portal (`/1`, `/2`, `/3`) & Mobile PWA (`/chat`)
- **Single Fixed Domain via Cloudflare Tunnel**: Access all linked PCs from your phone or any browser via `/1`, `/2`, `/3` routes with automatic secondary-machine slot routing.
- **Hardened Web Auth**: Mandatory `scrypt`-hashed password gate for external access, 1-year `HttpOnly; Secure` trusted device sessions, remote device revocation, and localhost-only anti-AI desktop password reset.
- **Mobile AI Chat PWA (`/chat`)**: Installable on iOS/Android (*Add to Home Screen*) with Voice AI (STT/TTS), project-isolated conversations, live model switching, and customizable module dock.

### 5. 🧪 Multi-Machine Model Lab & LAN P2P Model Streaming
- Benchmark local Ollama models across every machine (`tok/s`, `TTFT`, VRAM, quality grade `S/A/B/C/D`).
- **Top-3 Auto-Quota + Lock/Unlock**: Protect favorite models with a lock while auto-pruning low-efficiency ones.
- **Zero-Internet LAN P2P Model Transfer**: Stream multi-GB GGUF blobs directly over Gigabit LAN with blob deduplication and SHA-256 verification (auto-falls back to online pull over WAN).

### 6. 🖥️ Complete Remote Workstation Toolkit
- **60 FPS Auto-Login RDP**, **1-Click RustDesk**, **Tailscale VPN Mesh** (3-tier smart routing: LAN → Tailscale → Domain), and **Browser Live Screen Control** (mouse, drag-drop, Unicode typing, hotkeys).
- **Full Remote File Explorer** (browse drives, edit code inline, stream 500MB+ files with SHA-256 verification).
- **Persistent Remote Terminal**, **Wake-on-LAN** (including Internet Relay WOL), **2-Way Auto Clipboard Sync**, **Live CPU/RAM/GPU/Battery Telemetry**, **Cloud Backup (Google Drive / OneDrive / GitHub)**, and **Telegram/Discord Chat Bridge**.

---

## 🔗 Pairing Two Machines (2-Way Mutual Trust)

1. Start **TunLink** on both machines on the same LAN — they auto-discover each other within ~3 seconds via UDP `48787`.
2. On **Machine A**, enter **Machine B's 6-digit pairing code** and click **Connect**.
3. On **Machine B**, enter **Machine A's pairing code** to confirm.
4. Done! Both machines derive a unique **256-bit shared secret** stored locally in `data/tunlink.config.json` and reconnect automatically forever (even across WAN via Cloudflare Tunnel or Tailscale).

---

## 🔌 Local Automation & Inter-AI Bus API

External agents (Antigravity, Claude Code, OpenCode, NOD, custom scripts) can orchestrate your entire fleet locally at `http://127.0.0.1:48788`:

| Endpoint | Description |
| --- | --- |
| `GET /api/mesh/nodes` | List linked machines, GPUs/VRAM, Ollama models, CLIs, projects & Inbox |
| `GET /api/ai-bus/roster` | Live AI capability roster across all online PCs & Android devices |
| `POST /api/ai-bus/ask` / `/swarm` | Dispatch single-node AI prompts or parallel multi-machine Swarm tasks |
| `GET /api/alliance/status` | Swarm Alliance wallet, Blockchain integrity, Private Groups & Peers |
| `POST /api/alliance/dispatch` | Dispatch AI jobs to Global Swarm Alliance (`TLT`) or Private Friend Group (`0 TLT`) |
| `POST /api/mesh/files/send-path` | Stream local files to any peer's Inbox or project directory (SHA-256 verified) |
| `POST /api/mesh/wol` | Wake offline PCs over LAN or Internet via online relay peer |
| `GET /api/mesh/telemetry` | Live CPU, RAM, GPU temp/VRAM & battery telemetry |

---

## 🛡️ Security & Privacy by Design

- **Zero External Supply-Chain Risk**: 0 npm dependencies (`node_modules` not required).
- **Built-in Secret Guard (`src/secret-guard.mjs`)**: Pre-commit scanner blocks accidental commits of `data/`, wallets, vaults, API keys, tokens, private keys, or passwords.
- **Sandboxed Alliance Compute**: Internet peers are strictly limited to text/AI inference — shell, filesystem, and desktop control APIs are hard-blocked.
- **Automated Test Suite**: Run `node --test tests/*.test.mjs` to verify all cryptography, Blockchain tamper detection, Give-to-Get rules, Paid CLI/API cutoffs, Private Friend Groups, Secret Redaction, Model Lab, and Slot Routing.

---

## 📄 License

Released under the **MIT License** — see [LICENSE](./LICENSE). Clone it, self-host it, customize it, and build your own AI Swarm!
