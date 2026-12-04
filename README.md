# ⚡ TunLink v5.13.133 — Personal Multi-Machine AI Swarm, Blockchain Swarm Alliance & Remote Portal

<p align="center">
  <strong>Turn all your PCs, GPUs, Servers &amp; Android Phones into ONE Private AI Swarm + Remote Web Portal — and optionally join a Tamper-Proof Global AI Swarm Alliance or Zero-Token Private Friend Network.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-18%2B%20Pure%20ESM-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 18+" />
  <img src="https://img.shields.io/badge/Dependencies-ZERO%20(0%20npm%20packages)-0ea5e9?style=flat-square" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/OS-Windows%20%7C%20Ubuntu%2FLinux%20%7C%20macOS%20%7C%20Android-6366f1?style=flat-square" alt="Cross Platform" />
  <img src="https://img.shields.io/badge/UI-English%20%26%20Ti%E1%BA%BFng%20Vi%E1%BB%87t-10b981?style=flat-square" alt="Bilingual UI" />
  <img src="https://img.shields.io/badge/Repo-Official%20Read--Only%20(No%20External%20PRs)-dc2626?style=flat-square" alt="Official Read-Only Security Policy" />
  <img src="https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square" alt="MIT License" />
</p>

<p align="center">
  🌐 <strong>English</strong> | <a href="./README.vi.md">🇻🇳 Tiếng Việt (README.vi.md)</a>
</p>

> [!IMPORTANT]
> **🛡️ Security & Read-Only Official Repository Notice:**
> Because TunLink is a remote machine control & system administration tool, **`https://github.com/tungstalker/tunlink` is a Read-Only Official Repository**. External Pull Requests and third-party file edits are strictly prohibited and automatically closed/locked to protect users from remote-access malware, backdoors, and supply-chain tampering. Always download TunLink **only** from the official repository by `@tungstalker` — never trust unofficial forks or modified builds. See [SECURITY.md](./SECURITY.md) & [CONTRIBUTING.md](./CONTRIBUTING.md).

---

## 🚀 1-Click All-in-One Installation & Uninstall

**Zero npm dependencies (`npm install` is NOT needed!).**

### Windows — 1-Click All-in-One Installer
```powershell
git clone https://github.com/tungstalker/tunlink.git
cd tunlink
```
1. **Install & Launch (1-Click):** Double-click **`Install-TunLink.bat`**.
   - Automatically requests **Administrator (UAC)** permission.
   - Checks & installs **Node.js LTS**, **Git**, and **Python 3 + Pillow** (so Windows Remote Web works out-of-the-box) via `winget` if missing.
   - Opens Windows Firewall ports (**`48788/TCP`** & **`48787/UDP`**) for LAN Private & Public profiles.
   - Registers the Windows Auto-Start Scheduled Task (`AtLogOn`, Interactive, `RunLevel Highest`) + Startup Registry fallback.
   - Creates a **`TunLink.lnk`** Desktop shortcut and automatically opens **`http://localhost:48788`** in your browser!
2. **Switch Language:** Click **`🌐 VI → EN`** in the top-right header (or visit `http://localhost:48788/?lang=en`).
3. **Complete Uninstall (1-Click):** Double-click **`Uninstall-TunLink.bat`**.
   - Auto-elevates to **Administrator (UAC)**, asks confirmation, stops all TunLink processes, removes the Scheduled Task, Startup Registry entries (`HKCU` & `HKLM`), Firewall rules, and Desktop shortcut, with optional prompts to disable Windows Auto-Login, delete `data/`, or remove the entire TunLink folder.

### Ubuntu / Linux — 1-Click Setup & Uninstall
```bash
git clone https://github.com/tungstalker/tunlink.git ~/TunLink
cd ~/TunLink
bash setup-ubuntu.sh
```
- `setup-ubuntu.sh` installs lightweight remote desktop helpers (`scrot`, `xdotool`, `xclip`), opens `ufw` ports (`48788/TCP`, `48787/UDP`), and configures the `systemd --user` background service so TunLink auto-starts on boot.
- **Open Dashboard:** `http://localhost:48788/?lang=en`
- **View Live Logs:** `journalctl --user -u tunlink -n 20`
- **Update to Latest:** `./update-tunlink.sh`
- **Complete Uninstall:** `bash uninstall-tunlink.sh` (stops & removes `tunlink.service` and desktop autostart, with optional UFW rule cleanup, GDM3/LightDM/SDDM auto-login reset, and `data/` or folder removal).

### macOS / Manual Run
```bash
git clone https://github.com/tungstalker/tunlink.git
cd tunlink
npm start
```

---

## ✨ What's New in TunLink v5.13.0

- **🔀 Hardware-Aware AI Swarm Workflow Tab (`workflow-engine.mjs`)**: Added a dedicated **Workflow** menu tab to inspect active DAG Waves live, monitor Local AI workers & Daily Task idle triggers, view the **CLI & AI Quota Graph** (so AIs auto-avoid exhausted CLIs and prioritize free Local GPUs), and customize per-project execution presets (`hardware-optimal`, `parallel-gpu-swarm`, `low-vram-sequential`, `code-review-verify`, `hybrid-local-cloud`, `research-synthesis`), GPU/VRAM/thermal concurrency limits, zero-conflict file locks, stage node/engine pins, review & verify stages, and live retry/stop controls.
- **🪟 Native Windows `.exe` Installer & System Tray App (`TunLink-Setup.exe`)**: Built standalone native Windows `.exe` installers (`TunLink-Setup.exe`, `TunLink.exe`, `TunLink-Uninstall.exe`) with no `.bat` required — auto-detects and installs Node.js, Git, Python+Pillow, configures Firewall & auto-start, launches immediately into the System Tray, and adds a Swarm Readiness check per machine.
- **🧹 Streamlined Header & Link-First Discovery**: Kept only Swarm Switcher, Update, and Logout in the top header; removed the quick machine switcher strip and default UDP LAN scanning (link/login first).
- **🛡️ Remote Desktop, File Bridge & ACL Hardening**: Added built-in PowerShell `.NET` screen/input fallback on Windows, Reverse WebSocket file transfer support (`agent-ws://`), Control ACL enforcement when writing files into remote project folders, and **CrossDesk (`github.com/kunkundi/crossdesk`)** integration (1-click auto-install, Desktop App, Web Client `web.crossdesk.cn` & Direct IP `:52888`) alongside RustDesk, RDP/VNC, and Remote Web.

## ✨ What's New in TunLink v5.12.0

- **🐝 Multi-Swarm Membership (Isolated Swarms per Machine)**: A single machine can now belong to multiple independent Swarms at once (your own Owner Swarm + any number of Member Swarms) with strict cross-Swarm isolation — machines in Swarm A never see or route to machines in Swarm B unless explicitly shared.
- **🔢 Independent `/1 /2 /3` Slot Tables per Swarm**: Each Swarm maintains its own canonical slot numbering. Local `/1 /2 /3` slots follow only the Hub of the currently active Swarm and never overwrite your own Swarm's layout.
- **🔀 Active Swarm Switcher, Rename, Leave & Target Swarm Jobs**: Switch active Swarms from the header pill or **My Swarms** sidebar panel, rename local Swarm aliases, leave individual member Swarms cleanly (auto-unpairing only peers with no remaining shared Swarm), toggle cross-Swarm visibility with Swarm badges on every machine card, and pick which Swarm executes each AI Swarm job.

## ✨ What's New in TunLink v5.11.0

- **⬇️ Download & Join Swarm on Login Gate**: New machines without TunLink see an OS-aware **Download TunLink** button (Windows, Ubuntu/Linux, macOS, Android) right on the login screen; machines already running TunLink locally see a 1-click **Join Swarm** button backed by localhost anti-CSRF confirmation (`/join-swarm`).
- **🔐 Zero-Trust Per-Machine Control PIN & Access Control List**: Joining a Swarm grants visibility, Chat/AI Swarm, and Inbox sharing only — **zero remote control by default**. Each machine keeps its own **Control PIN** and **1-way Control Allowlist** (`controlAllowedPeers`):
  - **Proactive Grant / Revoke**: Toggle control permissions for each Swarm member directly on the target machine.
  - **On-Demand PIN Unlock**: From any new machine (e.g., Machine #4), click **Request Control Access** and enter the target machine's Control PIN to unlock remote control immediately without walking between machines.
  - **Persistent Grants Across PIN Rotation**: Changing a machine's Control PIN never revokes already-authorized machines.

## ✨ What's New in TunLink v5.10.0

- **🧰 OS-Aware 1-Click Essential Software & AI CLI Installer (Control & Remote)**: Click any linked machine in **Control & Remote** to see tailored 1-click software & AI CLI install buttons (`Antigravity`, `OpenCode`, `Claude Code`, `Codex`, `Gemini`, `OpenClaw`, `Hermes`, `NOD`) automatically matched to that machine's OS (Windows `winget`/`npm`/`pip`, Ubuntu/Linux `apt`/`npm`/script, macOS `brew`/`npm`) — quickly install essential runtimes, AI CLIs, and remote tools on any remote PC with zero manual typing.
- **🔓 Remote Auto-Login on Boot (Unattended Reboot & Reconnect)**: Enter a machine's OS username & password right inside **Control & Remote** to configure **Auto-Login on Boot** (Windows Winlogon / Ubuntu GDM3, LightDM, SDDM). After any remote reboot or power restore, the machine automatically logs straight into its Desktop session and launches TunLink so Remote Web, RDP, and AI Swarm come back online unattended.
- **⚡ 1-Click All-in-One Windows Installer & Uninstaller (`Install-TunLink.bat` / `Uninstall-TunLink.bat`) + `uninstall-tunlink.sh`**: Automatic UAC Administrator elevation, zero manual firewall/task setup, and clean full uninstall on both Windows and Ubuntu/Linux.
- **🛡️ Hardened Read-Only GitHub Repository Policy**: Automated PR blocker (`lock-contributions.yml`), `CODEOWNERS`, `SECURITY.md`, and `CONTRIBUTING.md` ensure every official file comes exclusively from `@tungstalker`.

---

## 🔥 Core Capabilities

### 1. 🖥️ Complete Remote Workstation Toolkit (Control & Remote)
- **OS-Aware 1-Click Software Installer**: Install essential tools remotely per target OS directly from the machine drawer.
- **Remote Auto-Login on Boot**: Seamlessly sign into Windows/Linux Desktop after reboot and auto-start TunLink for 24/7 headless or unattended machines.
- **60 FPS Auto-Login RDP**, **1-Click RustDesk**, **Tailscale VPN Mesh** (3-tier smart routing: LAN → Tailscale → Domain), and **Browser Live Screen Control** (mouse, drag-drop, Unicode typing, hotkeys).
- **Full Remote File Explorer** (browse drives, edit code inline, stream 500MB+ files with SHA-256 verification).
- **Persistent Remote Terminal**, **Wake-on-LAN** (including Internet Relay WOL), **2-Way Auto Clipboard Sync**, **Live CPU/RAM/GPU/Battery Telemetry**, **Cloud Backup (Google Drive / OneDrive / GitHub)**, and **Telegram/Discord Chat Bridge**.

### 2. 🤝 Global Swarm Alliance & Tamper-Proof Blockchain Ledger (`TLT`)
Click **Join Swarm Alliance** to connect your local AI Swarm to other verified TunLink nodes across the Internet:
- **🛡️ 100% Zero-Cost Protection (Paid CLI/API Cutoff ON by Default)**: One master toggle cuts off **all paid APIs** (`OpenAI`, `Anthropic`, `Gemini`, `DeepSeek`, `OpenRouter`...) and **all paid CLIs** (`claude`, `codex`, `gemini`, `agy`, `opencode`) so you only share **free Local AI (Ollama)** — with per-model allow/exclude lists, concurrency caps, daily token quotas, GPU thermal guard (>82°C pause), and owner-busy priority.
- **⛓️ Tamper-Proof Cryptographic Token Economy**:
  - **10,000,000 Free Starter `TLT` Tokens** granted once per Ed25519 wallet + hardware fingerprint (with anti-Sybil Proof-of-Work).
  - **Give-to-Get Rule**: Once your 10M starter pool is spent, you can only receive further help by contributing compute to the Alliance — verified independently by providers against the synchronized Blockchain.
  - **3-Step Dual-Signed Settlements**: Every job requires Ed25519 signatures on `JOB_REQUEST` (requester) + `JOB_RESULT` (provider) + `RECEIPT_ACK` (requester), sealed into SHA-256 **Merkle Tree + Proof-of-Work** blocks. Any local file tampering is detected immediately and locks spending.
- **✅ Official & Latest Version Attestation**: Only clean, unmodified installations of the **latest official** `tungstalker/tunlink` release can join the Global Alliance (verified via 4-layer repo origin + GitHub latest version + SHA-256 code digest + signed peer attestation).

### 3. 👥 Private Friend Alliance Groups (0 Tokens + Send/Receive Fair-Use Log)
Want to pool GPUs purely with your close friends or dev team with **zero token accounting**?
- Click **Create New Private Friend Group** to generate a 256-bit encrypted invite link (`tla-group://...`).
- Friends paste the invite link to connect via mutual `Ed25519` + `HMAC-SHA256` handshake.
- **0 Tokens charged (`group-free`)** — everyone shares freely while still keeping the **Paid CLI/API Cutoff** and **Shell/File Sandbox** active.
- Transparent **per-member Send/Receive logs** show exactly how many jobs & tokens you requested vs. helped each friend — block any member or click **Leave Group** anytime to revoke access immediately.

### 4. 🔒 Privacy-First Project Alliance Opt-in in AI Chat (`/chat`)
When chatting with AI on a coding project:
- Every project has an explicit **Allow Alliance help for this project** checkbox + **Global Default settings** (default **ON/OFF** + **Designated Group** for all new chats & projects, configurable in **Settings**, **Swarm Alliance**, and **AI Chat**).
- **Automatic Outbound Secret Redactor**: Before any text leaves your PC, TunLink automatically strips API keys (`sk-*`, `ghp_*`, `AIza*`, `AKIA*`), JWTs, database passwords, `.env` secrets, PEM keys, OS usernames (`C:\Users\...`, `/home/...`), and local project root paths.
- **Zero Remote File or Shell Access**: External Alliance peers **never** see your filesystem, cannot read files, and cannot run shell commands — only your local Lead AI touches project files.

### 5. 🌐 Unified Personal Cloud Portal (`/1`, `/2`, `/3`) & Mobile PWA (`/chat`)
- **Single Fixed Domain via Cloudflare Tunnel**: Access all linked PCs from your phone or any browser via `/1`, `/2`, `/3` routes with automatic secondary-machine slot routing.
- **Hardened Web Auth**: Mandatory `scrypt`-hashed password gate for external access, 1-year `HttpOnly; Secure` trusted device sessions, remote device revocation, and localhost-only anti-AI desktop password reset.
- **Mobile AI Chat PWA (`/chat`)**: Installable on iOS/Android (*Add to Home Screen*) with Voice AI (STT/TTS), project-isolated conversations, live model switching, and customizable module dock.

### 6. 🧪 Multi-Machine Model Lab & LAN P2P Model Streaming
- Benchmark local Ollama models across every machine (`tok/s`, `TTFT`, VRAM, quality grade `S/A/B/C/D`).
- **Top-3 Auto-Quota + Lock/Unlock**: Protect favorite models with a lock while auto-pruning low-efficiency ones.
- **Zero-Internet LAN P2P Model Transfer**: Stream multi-GB GGUF blobs directly over Gigabit LAN with blob deduplication and SHA-256 verification (auto-falls back to online pull over WAN).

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

- **Read-Only Official Repository (Anti-Malware Lock)**: External Pull Requests and third-party edits are automatically blocked and locked via `.github/workflows/lock-contributions.yml` and `.github/CODEOWNERS`. Only `@tungstalker` commits code to the official repository. See [SECURITY.md](./SECURITY.md) and [CONTRIBUTING.md](./CONTRIBUTING.md).
- **Zero External Supply-Chain Risk**: 0 npm dependencies (`node_modules` not required).
- **Built-in Secret Guard (`src/secret-guard.mjs`)**: Pre-commit scanner blocks accidental commits of `data/`, wallets, vaults, API keys, tokens, private keys, or passwords.
- **Sandboxed Alliance Compute**: Internet peers are strictly limited to text/AI inference — shell, filesystem, and desktop control APIs are hard-blocked.
- **Automated Test Suite**: Run `node --test tests/*.test.mjs` to verify all cryptography, Blockchain tamper detection, Give-to-Get rules, Paid CLI/API cutoffs, Private Friend Groups, Secret Redaction, Model Lab, and Slot Routing.

---

## 📄 License

Released under the **MIT License** — see [LICENSE](./LICENSE). For your safety, always run official unmodified releases downloaded directly from `https://github.com/tungstalker/tunlink`.
