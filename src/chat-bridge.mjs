import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDataDir } from './config.mjs';

const VAULT_PATH = path.join(DATA_DIR, 'chat-bridge.vault.json');
const VAULT_KEY_PATH = path.join(DATA_DIR, 'chat-bridge.key');

function getOrCreateBridgeKey() {
  ensureDataDir();
  if (fs.existsSync(VAULT_KEY_PATH)) {
    try {
      const hex = fs.readFileSync(VAULT_KEY_PATH, 'utf8').trim();
      if (/^[a-fA-F0-9]{64}$/.test(hex)) return Buffer.from(hex, 'hex');
    } catch {}
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(VAULT_KEY_PATH, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
  return key;
}

function encryptSecret(plain) {
  const s = String(plain || '');
  if (!s) return '';
  const key = getOrCreateBridgeKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(s, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

function decryptSecret(stored) {
  const s = String(stored || '');
  if (!s) return '';
  if (!s.startsWith('enc:v1:')) return s;
  try {
    const [, , ivHex, tagHex, dataHex] = s.split(':');
    const key = getOrCreateBridgeKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const dec = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
    return dec.toString('utf8');
  } catch {
    return '';
  }
}

function maskSecret(plain) {
  const s = String(plain || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 5)}...${s.slice(-4)}`;
}

function splitChunks(text, maxLen = 1900) {
  const s = String(text || '').trim() || '(Trống)';
  if (s.length <= maxLen) return [s];
  const chunks = [];
  let rest = s;
  while (rest.length > maxLen) {
    let cut = rest.lastIndexOf('\n', maxLen);
    if (cut < Math.floor(maxLen * 0.5)) cut = maxLen;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function parseIdList(raw) {
  if (Array.isArray(raw)) {
    return Array.from(new Set(raw.map((x) => String(x || '').trim()).filter(Boolean)));
  }
  return Array.from(
    new Set(
      String(raw || '')
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    )
  );
}

export class ChatBridgeManager {
  constructor({ getConfig, swarm, ecosystem = null, cloudHub = null, selfEvolve = null, getLinkedNodes = null } = {}) {
    this.getConfig = getConfig;
    this.swarm = swarm;
    this.ecosystem = ecosystem;
    this.cloudHub = cloudHub;
    this.selfEvolve = selfEvolve;
    this.getLinkedNodes = getLinkedNodes;
    this.vault = this.load();

    // Runtime state (RAM only)
    this.tgRunning = false;
    this.tgAbort = null;
    this.tgOffset = 0;
    this.tgStatus = { connected: false, botUsername: '', lastError: '', pairingUntil: 0 };

    this.dcWs = null;
    this.dcHeartbeat = null;
    this.dcReconnectTimer = null;
    this.dcSeq = null;
    this.dcStopping = false;
    this.dcStatus = { connected: false, botTag: '', botUserId: '', lastError: '', pairingUntil: 0 };
  }

  defaultVault() {
    return {
      version: 1,
      telegram: {
        enabled: false,
        botTokenEnc: '',
        allowedChatIds: [],
        defaultMode: 'swarm', // swarm | direct
        defaultProjectId: '',
        mirrorWebChat: false,
        stats: { received: 0, replied: 0, lastAt: null }
      },
      discord: {
        enabled: false,
        botTokenEnc: '',
        webhookUrlEnc: '',
        allowedChannelIds: [],
        allowedUserIds: [],
        defaultMode: 'swarm',
        defaultProjectId: '',
        mirrorWebChat: false,
        stats: { received: 0, replied: 0, lastAt: null }
      },
      messageLog: []
    };
  }

  load() {
    ensureDataDir();
    if (!fs.existsSync(VAULT_PATH)) {
      const init = this.defaultVault();
      fs.writeFileSync(VAULT_PATH, JSON.stringify(init, null, 2), { encoding: 'utf8', mode: 0o600 });
      return init;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(VAULT_PATH, 'utf8'));
      const def = this.defaultVault();
      return {
        version: 1,
        telegram: { ...def.telegram, ...(parsed.telegram || {}) },
        discord: { ...def.discord, ...(parsed.discord || {}) },
        messageLog: Array.isArray(parsed.messageLog) ? parsed.messageLog : []
      };
    } catch {
      return this.defaultVault();
    }
  }

  save() {
    ensureDataDir();
    this.vault.messageLog = (this.vault.messageLog || []).slice(0, 60);
    fs.writeFileSync(VAULT_PATH, JSON.stringify(this.vault, null, 2), { encoding: 'utf8', mode: 0o600 });
  }

  recordMessage(entry) {
    this.vault.messageLog.unshift({
      id: `cb-${crypto.randomBytes(4).toString('hex')}`,
      at: new Date().toISOString(),
      ...entry
    });
    this.vault.messageLog = this.vault.messageLog.slice(0, 60);
    this.save();
  }

  start() {
    if (this.vault.telegram.enabled && this.vault.telegram.botTokenEnc) {
      this.startTelegramLoop();
    }
    if (this.vault.discord.enabled && this.vault.discord.botTokenEnc) {
      this.startDiscordGateway();
    }
  }

  stop() {
    this.stopTelegramLoop();
    this.stopDiscordGateway();
  }

  getPublicState() {
    const now = Date.now();
    const tg = this.vault.telegram;
    const dc = this.vault.discord;
    return {
      telegram: {
        enabled: Boolean(tg.enabled),
        hasToken: Boolean(tg.botTokenEnc),
        tokenPreview: tg.botTokenEnc ? maskSecret(decryptSecret(tg.botTokenEnc)) : '',
        allowedChatIds: tg.allowedChatIds || [],
        defaultMode: tg.defaultMode || 'swarm',
        defaultProjectId: tg.defaultProjectId || '',
        mirrorWebChat: Boolean(tg.mirrorWebChat),
        connected: Boolean(this.tgStatus.connected && this.tgRunning),
        botUsername: this.tgStatus.botUsername || '',
        lastError: this.tgStatus.lastError || '',
        pairingActive: this.tgStatus.pairingUntil > now,
        pairingSecLeft: Math.max(0, Math.ceil((this.tgStatus.pairingUntil - now) / 1000)),
        stats: tg.stats || {}
      },
      discord: {
        enabled: Boolean(dc.enabled),
        hasToken: Boolean(dc.botTokenEnc),
        tokenPreview: dc.botTokenEnc ? maskSecret(decryptSecret(dc.botTokenEnc)) : '',
        hasWebhook: Boolean(dc.webhookUrlEnc),
        allowedChannelIds: dc.allowedChannelIds || [],
        allowedUserIds: dc.allowedUserIds || [],
        defaultMode: dc.defaultMode || 'swarm',
        defaultProjectId: dc.defaultProjectId || '',
        mirrorWebChat: Boolean(dc.mirrorWebChat),
        connected: Boolean(this.dcStatus.connected),
        botTag: this.dcStatus.botTag || '',
        botUserId: this.dcStatus.botUserId || '',
        lastError: this.dcStatus.lastError || '',
        pairingActive: this.dcStatus.pairingUntil > now,
        pairingSecLeft: Math.max(0, Math.ceil((this.dcStatus.pairingUntil - now) / 1000)),
        stats: dc.stats || {}
      },
      messageLog: (this.vault.messageLog || []).slice(0, 25)
    };
  }

  // =========================================================
  // Configuration & Pairing Controls
  // =========================================================
  updateTelegramConfig(patch = {}) {
    const tg = this.vault.telegram;
    if (typeof patch.enabled === 'boolean') tg.enabled = patch.enabled;
    if (typeof patch.botToken === 'string' && patch.botToken.trim()) {
      tg.botTokenEnc = encryptSecret(patch.botToken.trim());
    }
    if (patch.allowedChatIds !== undefined) tg.allowedChatIds = parseIdList(patch.allowedChatIds);
    if (patch.defaultMode === 'swarm' || patch.defaultMode === 'direct') tg.defaultMode = patch.defaultMode;
    if (typeof patch.defaultProjectId === 'string') tg.defaultProjectId = patch.defaultProjectId.trim();
    if (typeof patch.mirrorWebChat === 'boolean') tg.mirrorWebChat = patch.mirrorWebChat;
    this.save();

    this.stopTelegramLoop();
    if (tg.enabled && tg.botTokenEnc) {
      this.startTelegramLoop();
    }
    return this.getPublicState();
  }

  updateDiscordConfig(patch = {}) {
    const dc = this.vault.discord;
    if (typeof patch.enabled === 'boolean') dc.enabled = patch.enabled;
    if (typeof patch.botToken === 'string' && patch.botToken.trim()) {
      dc.botTokenEnc = encryptSecret(patch.botToken.trim());
    }
    if (typeof patch.webhookUrl === 'string') {
      dc.webhookUrlEnc = patch.webhookUrl.trim() ? encryptSecret(patch.webhookUrl.trim()) : '';
    }
    if (patch.allowedChannelIds !== undefined) dc.allowedChannelIds = parseIdList(patch.allowedChannelIds);
    if (patch.allowedUserIds !== undefined) dc.allowedUserIds = parseIdList(patch.allowedUserIds);
    if (patch.defaultMode === 'swarm' || patch.defaultMode === 'direct') dc.defaultMode = patch.defaultMode;
    if (typeof patch.defaultProjectId === 'string') dc.defaultProjectId = patch.defaultProjectId.trim();
    if (typeof patch.mirrorWebChat === 'boolean') dc.mirrorWebChat = patch.mirrorWebChat;
    this.save();

    this.stopDiscordGateway();
    if (dc.enabled && dc.botTokenEnc) {
      this.startDiscordGateway();
    }
    return this.getPublicState();
  }

  enablePairing(platform, durationSec = 90) {
    const until = Date.now() + Math.max(15, Math.min(300, Number(durationSec) || 90)) * 1000;
    if (platform === 'telegram') {
      this.tgStatus.pairingUntil = until;
      if (this.vault.telegram.botTokenEnc && !this.tgRunning) {
        this.vault.telegram.enabled = true;
        this.save();
        this.startTelegramLoop();
      }
      return { ok: true, platform: 'telegram', message: 'Đã mở ghép đôi Telegram 90 giây! Hãy mở Bot Telegram và nhắn `/pair`.' };
    }
    if (platform === 'discord') {
      this.dcStatus.pairingUntil = until;
      if (this.vault.discord.botTokenEnc && !this.dcStatus.connected) {
        this.vault.discord.enabled = true;
        this.save();
        this.startDiscordGateway();
      }
      return { ok: true, platform: 'discord', message: 'Đã mở ghép đôi Discord 90 giây! Hãy nhắn `!pair` trong kênh Discord hoặc DM cho Bot.' };
    }
    throw new Error('Platform phải là telegram hoặc discord.');
  }

  async testConnection(platform) {
    if (platform === 'telegram') {
      const token = decryptSecret(this.vault.telegram.botTokenEnc);
      if (!token) throw new Error('Chưa nhập Telegram Bot Token.');
      const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/getMe`);
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(`Telegram Token lỗi: ${data.description || res.status}`);
      this.tgStatus.botUsername = data.result?.username || '';
      this.tgStatus.lastError = '';
      if ((this.vault.telegram.allowedChatIds || []).length > 0) {
        const cfg = this.getConfig ? this.getConfig() : {};
        await this.sendTelegramText(
          this.vault.telegram.allowedChatIds[0],
          `✅ Kết nối 2 chiều TunLink (${cfg.nodeName || 'PC'}) thành công!\nNhắn bất kỳ yêu cầu nào hoặc gõ /help để giao việc cho AI Swarm.`
        );
      }
      return { ok: true, botUsername: this.tgStatus.botUsername, message: `Telegram Bot @${this.tgStatus.botUsername} hoạt động tốt!` };
    }

    if (platform === 'discord') {
      const token = decryptSecret(this.vault.discord.botTokenEnc);
      if (!token) throw new Error('Chưa nhập Discord Bot Token.');
      const res = await fetch('https://discord.com/api/v10/users/@me', {
        headers: { Authorization: `Bot ${token}` }
      });
      const data = await res.json();
      if (!res.ok) throw new Error(`Discord Bot Token lỗi: ${data.message || res.status}`);
      this.dcStatus.botTag = data.username || '';
      this.dcStatus.botUserId = data.id || '';
      this.dcStatus.lastError = '';
      if ((this.vault.discord.allowedChannelIds || []).length > 0) {
        const cfg = this.getConfig ? this.getConfig() : {};
        await this.sendDiscordChannelText(
          this.vault.discord.allowedChannelIds[0],
          `✅ Kết nối 2 chiều TunLink (${cfg.nodeName || 'PC'}) thành công!\nNhắn tin hoặc gõ \`!help\` để giao việc cho AI Swarm.`
        );
      }
      return { ok: true, botTag: this.dcStatus.botTag, message: `Discord Bot @${this.dcStatus.botTag} hợp lệ & sẵn sàng!` };
    }

    throw new Error('Platform không hỗ trợ.');
  }

  // =========================================================
  // Shared Command Router (Used by BOTH Telegram & Discord!)
  // =========================================================
  async handleIncomingCommand({ platform, senderName, rawText, defaultMode = 'swarm', defaultProjectId = '' }) {
    const text = String(rawText || '').trim();
    if (!text) return '';

    const normalized = text.replace(/^!/, '/'); // Allow both /cmd and !cmd seamlessly!
    const lower = normalized.toLowerCase();

    if (lower === '/help' || lower === '/start') {
      const prefix = platform === 'discord' ? '!' : '/';
      return [
        `🤖 **TunLink AI Swarm Bridge**`,
        `• Gửi tin nhắn bình thường → Tự động giao việc cho AI Swarm (${defaultMode})`,
        `• \`${prefix}status\` → Xem trạng thái cụm máy AI, GPU/RAM, Model & NOD/Unsloth/OpenClaw/Hermes`,
        `• \`${prefix}swarm <yêu cầu>\` → Chạy AI Swarm đa máy`,
        `• \`${prefix}direct <câu hỏi>\` → Chat nhanh 1-1 với AI trưởng`,
        `• \`${prefix}agent <nod|unsloth|openclaw|hermes|tên> <lệnh>\` → Gửi thẳng cho Agent/phần mềm liên kết`,
        `• \`${prefix}backup\` → Tạo bản sao lưu thiết bị mã hóa AES-256 đẩy lên Cloud Drive`,
        `• \`${prefix}bug <mô tả lỗi/khó chịu>\` → Ghi log lỗi để AI tự sửa, test và Publish GitHub`
      ].join('\n');
    }

    if (/^\/bug\s+/i.test(normalized)) {
      const desc = normalized.replace(/^\/bug\s+/i, '').trim();
      const evo = typeof this.selfEvolve === 'function' ? this.selfEvolve() : this.selfEvolve;
      if (!evo) return '⚠️ Self-Evolve chưa sẵn sàng.';
      const iss = evo.reportIssue({
        kind: 'friction',
        severity: 'high',
        source: platform,
        title: desc.slice(0, 140),
        detail: `Báo từ ${platform} (${senderName}): ${desc}`
      });
      return `🧬 **Đã ghi Log sự cố \`${iss.id}\`!**\n• Nội dung: ${desc}\n• Mở tab **🐕 Watchdog & Tự sửa** trên TunLink để bấm **🛠️ AI Tự sửa → Test → Publish GitHub** (hoặc bật chế độ tự sửa hoàn toàn)!`;
    }

    if (lower === '/status' || lower === '/nodes') {
      const nodes = this.getLinkedNodes ? await this.getLinkedNodes() : [];
      const online = nodes.filter((n) => n.online);
      const lines = [`📊 **TunLink Cluster (${online.length}/${nodes.length} máy online):**`];
      for (const n of nodes.slice(0, 8)) {
        const gpu = n.gpu?.name ? `${n.gpu.name} (${n.gpu.vramGb || 0}GB)` : 'CPU';
        const mod = n.activeModel || n.ollama?.models?.[0]?.name || 'chưa nạp model';
        lines.push(`${n.online ? '🟢' : '⚪'} **${n.nodeName}** (${n.platform}) • ${gpu} • AI: \`${mod}\``);
      }
      if (this.ecosystem) {
        const eco = await this.ecosystem.getPublicState();
        const apps = (eco.builtins || []).map((b) => `${b.icon} ${b.name}: ${b.running ? '🟢 Running' : (b.installed ? '✅ Installed' : '⚪ Chưa cài')}`);
        lines.push('', '🔌 **Phần mềm & Agents:**', ...apps);
      }
      return lines.join('\n');
    }

    if (lower === '/backup') {
      if (!this.cloudHub) return '⚠️ Cloud Hub chưa sẵn sàng.';
      const res = await this.cloudHub.createDeviceBackup({ trigger: `${platform}-bot`, note: `Từ ${platform} (${senderName})` });
      const okClouds = (res.backup?.cloudCopies || []).filter((c) => c.ok).length;
      return `🛡️ **Backup thành công!**\n• File: \`${res.backup.fileName}\` (${(res.backup.sizeBytes / 1024).toFixed(1)} KB)\n• Đã đẩy lên ${okClouds}/${(res.backup.cloudCopies || []).length} ổ Cloud.`;
    }

    // /agent <target> <prompt>
    const agentMatch = normalized.match(/^\/agent\s+(\S+)\s+([\s\S]+)$/i);
    if (agentMatch) {
      if (!this.ecosystem) return '⚠️ Ecosystem Hub chưa sẵn sàng.';
      const target = agentMatch[1].trim();
      const prompt = agentMatch[2].trim();
      const out = await this.ecosystem.dispatchToAgent(target, { prompt });
      this.swarm?.appendChat({
        role: 'user',
        sender: `${platform === 'telegram' ? '✈️ Telegram' : '💬 Discord'} (${senderName}) → ${out.agentName}`,
        text: prompt
      });
      this.swarm?.appendChat({
        role: 'assistant',
        sender: `🔌 ${out.agentName} (${out.model || target})`,
        text: out.reply
      });
      return `🔌 **${out.agentName}** (\`${out.model || target}\`):\n${out.reply}`;
    }

    // /swarm <task> or /direct <msg> or normal message
    let mode = defaultMode;
    let instruction = text;
    if (/^\/swarm\s+/i.test(normalized)) {
      mode = 'swarm';
      instruction = normalized.replace(/^\/swarm\s+/i, '').trim();
    } else if (/^\/direct\s+/i.test(normalized)) {
      mode = 'direct';
      instruction = normalized.replace(/^\/direct\s+/i, '').trim();
    }

    if (!this.swarm) return '⚠️ AI Swarm chưa sẵn sàng.';
    const cfg = this.getConfig ? this.getConfig() : {};
    const submitted = await this.swarm.submitChatRequest({
      text: instruction,
      mode,
      leadAi: cfg.leadAi || null,
      projectId: defaultProjectId || '',
      sender: `${platform === 'telegram' ? '✈️ Telegram' : '💬 Discord'} (${senderName})`
    });

    const jobId = submitted?.job?.id;
    if (!jobId) return '⚠️ Không tạo được tác vụ AI Swarm.';

    // Wait for Swarm job to finish (up to 4 minutes)
    const deadline = Date.now() + 240000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1200));
      const job = this.swarm.getJob(jobId);
      if (!job) break;
      if (job.status === 'done') {
        return job.finalSummary || '✅ AI Swarm đã hoàn tất công việc!';
      }
      if (job.status === 'error') {
        return `❌ AI Swarm gặp lỗi: ${job.error || 'Không rõ nguyên nhân'}`;
      }
    }
    return `⏳ Tác vụ \`${jobId}\` vẫn đang chạy trên cụm máy TunLink — xem trực tiếp tiến độ tại trang /chat!`;
  }

  // Mirror a completed Web/Mobile /chat reply to Telegram & Discord if enabled
  async mirrorWebReply({ sender = 'Web Chat', instruction = '', reply = '' }) {
    const cleanReply = String(reply || '').trim();
    if (!cleanReply) return;
    // Avoid infinite echo if message originally came from Telegram/Discord
    if (/Telegram|Discord/i.test(String(sender || ''))) return;

    const summary = `💬 **TunLink Chat** (${sender})\n📝 *${String(instruction || '').slice(0, 180)}*\n\n${cleanReply.slice(0, 1500)}`;

    if (this.vault.telegram.mirrorWebChat && this.vault.telegram.botTokenEnc && (this.vault.telegram.allowedChatIds || []).length > 0) {
      this.sendTelegramText(this.vault.telegram.allowedChatIds[0], summary).catch(() => {});
    }
    if (this.vault.discord.mirrorWebChat) {
      const wh = decryptSecret(this.vault.discord.webhookUrlEnc);
      if (wh) {
        fetch(wh, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: summary.slice(0, 1900) })
        }).catch(() => {});
      } else if (this.vault.discord.botTokenEnc && (this.vault.discord.allowedChannelIds || []).length > 0) {
        this.sendDiscordChannelText(this.vault.discord.allowedChannelIds[0], summary).catch(() => {});
      }
    }
  }

  // =========================================================
  // 1. TELEGRAM LONG-POLLING BOT
  // =========================================================
  async sendTelegramText(chatId, text, replyToMessageId = null) {
    const token = decryptSecret(this.vault.telegram.botTokenEnc);
    if (!token || !chatId) return;
    for (const chunk of splitChunks(text, 3900)) {
      const payload = { chat_id: chatId, text: chunk };
      if (replyToMessageId) payload.reply_to_message_id = replyToMessageId;
      await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }).catch(() => {});
    }
  }

  startTelegramLoop() {
    if (this.tgRunning) return;
    const token = decryptSecret(this.vault.telegram.botTokenEnc);
    if (!token) return;
    this.tgRunning = true;
    this.tgStatus.lastError = '';

    (async () => {
      // Verify bot identity once
      try {
        const meRes = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/getMe`);
        const meData = await meRes.json();
        if (meRes.ok && meData.ok) {
          this.tgStatus.botUsername = meData.result?.username || '';
          this.tgStatus.connected = true;
        } else {
          throw new Error(meData.description || `HTTP ${meRes.status}`);
        }
      } catch (err) {
        this.tgStatus.connected = false;
        this.tgStatus.lastError = `Telegram lỗi đăng nhập: ${err.message}`;
        this.tgRunning = false;
        return;
      }

      while (this.tgRunning) {
        try {
          this.tgAbort = new AbortController();
          const res = await fetch(
            `https://api.telegram.org/bot${encodeURIComponent(token)}/getUpdates?timeout=25&offset=${this.tgOffset}&allowed_updates=${encodeURIComponent('["message"]')}`,
            { signal: this.tgAbort.signal }
          );
          const data = await res.json();
          if (!res.ok || !data.ok) {
            throw new Error(data.description || `HTTP ${res.status}`);
          }
          this.tgStatus.connected = true;
          this.tgStatus.lastError = '';

          for (const upd of data.result || []) {
            this.tgOffset = Math.max(this.tgOffset, Number(upd.update_id || 0) + 1);
            const msg = upd.message;
            if (!msg || !msg.text || msg.from?.is_bot) continue;
            const chatId = String(msg.chat?.id || '');
            const senderName = msg.from?.first_name || msg.from?.username || chatId;
            const text = String(msg.text || '').trim();

            // Pairing command check
            if (/^\/pair\b/i.test(text) && this.tgStatus.pairingUntil > Date.now()) {
              if (!this.vault.telegram.allowedChatIds.includes(chatId)) {
                this.vault.telegram.allowedChatIds.push(chatId);
                this.save();
              }
              this.tgStatus.pairingUntil = 0;
              await this.sendTelegramText(
                chatId,
                `✅ Đã ghép đôi thành công Telegram Chat ID \`${chatId}\` với TunLink!\nTừ giờ bạn có thể nhắn trực tiếp để giao việc cho AI Swarm (gõ /help xem lệnh).`,
                msg.message_id
              );
              this.recordMessage({ platform: 'telegram', direction: 'in', sender: senderName, text: `/pair (Đã khóa Chat ID ${chatId})` });
              continue;
            }

            // Security whitelist enforcement!
            const allowed = this.vault.telegram.allowedChatIds || [];
            if (allowed.length === 0 || !allowed.includes(chatId)) {
              if (/^\/(start|pair)/i.test(text)) {
                await this.sendTelegramText(
                  chatId,
                  `🔒 Chat ID của bạn là: ${chatId}\nĐể bảo mật, hãy bật "🔓 Ghép đôi 90s" trong TunLink rồi nhắn /pair (hoặc thêm ${chatId} vào danh sách Allowed Chat IDs).`,
                  msg.message_id
                );
              }
              continue;
            }

            // Dispatch in background so polling stays responsive!
            this.vault.telegram.stats = this.vault.telegram.stats || { received: 0, replied: 0 };
            this.vault.telegram.stats.received += 1;
            this.vault.telegram.stats.lastAt = new Date().toISOString();
            this.recordMessage({ platform: 'telegram', direction: 'in', sender: senderName, text: text.slice(0, 200) });

            fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendChatAction`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ chat_id: chatId, action: 'typing' })
            }).catch(() => {});

            this.handleIncomingCommand({
              platform: 'telegram',
              senderName,
              rawText: text,
              defaultMode: this.vault.telegram.defaultMode || 'swarm',
              defaultProjectId: this.vault.telegram.defaultProjectId || ''
            })
              .then(async (reply) => {
                if (reply) {
                  await this.sendTelegramText(chatId, reply, msg.message_id);
                  this.vault.telegram.stats.replied += 1;
                  this.recordMessage({ platform: 'telegram', direction: 'out', sender: 'TunLink AI', text: reply.slice(0, 200) });
                }
              })
              .catch(async (err) => {
                await this.sendTelegramText(chatId, `❌ Lỗi xử lý: ${err.message}`, msg.message_id);
              });
          }
        } catch (err) {
          if (!this.tgRunning) break;
          if (err?.name !== 'AbortError') {
            this.tgStatus.lastError = err.message || 'Lỗi polling Telegram';
            await new Promise((r) => setTimeout(r, 4000));
          }
        }
      }
    })();
  }

  stopTelegramLoop() {
    this.tgRunning = false;
    this.tgStatus.connected = false;
    try { this.tgAbort?.abort(); } catch {}
    this.tgAbort = null;
  }

  // =========================================================
  // 2. DISCORD GATEWAY V10 NATIVE WEBSOCKET BOT
  // =========================================================
  async sendDiscordChannelText(channelId, text, replyToMessageId = null) {
    const token = decryptSecret(this.vault.discord.botTokenEnc);
    if (!token || !channelId) return;
    const chunks = splitChunks(text, 1900);
    for (let i = 0; i < chunks.length; i++) {
      const payload = { content: chunks[i] };
      if (i === 0 && replyToMessageId) {
        payload.message_reference = { message_id: replyToMessageId, fail_if_not_exists: false };
      }
      await fetch(`https://discord.com/api/v10/channels/${encodeURIComponent(channelId)}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }).catch(() => {});
    }
  }

  startDiscordGateway() {
    if (this.dcWs) return;
    const token = decryptSecret(this.vault.discord.botTokenEnc);
    if (!token) return;
    if (typeof WebSocket !== 'function') {
      this.dcStatus.lastError = 'Phiên bản Node.js hiện tại chưa có WebSocket native cho Discord Gateway.';
      return;
    }

    this.dcStopping = false;
    this.dcStatus.lastError = '';

    const connect = () => {
      if (this.dcStopping || !this.vault.discord.enabled) return;
      try {
        const ws = new WebSocket('wss://gateway.discord.gg/?v=10&encoding=json');
        this.dcWs = ws;

        ws.addEventListener('message', (ev) => {
          let pkt;
          try { pkt = JSON.parse(String(ev.data || '{}')); } catch { return; }
          if (typeof pkt.s === 'number') this.dcSeq = pkt.s;

          // OP 10 Hello -> start heartbeat & send OP 2 Identify
          if (pkt.op === 10) {
            const intervalMs = Number(pkt.d?.heartbeat_interval || 41250);
            if (this.dcHeartbeat) clearInterval(this.dcHeartbeat);
            this.dcHeartbeat = setInterval(() => {
              try {
                if (ws.readyState === WebSocket.OPEN) {
                  ws.send(JSON.stringify({ op: 1, d: this.dcSeq }));
                }
              } catch {}
            }, intervalMs);

            // Intents: GUILD_MESSAGES (512) | DIRECT_MESSAGES (4096) | MESSAGE_CONTENT (32768) = 37376
            ws.send(JSON.stringify({
              op: 2,
              d: {
                token,
                intents: (1 << 9) | (1 << 12) | (1 << 15),
                properties: { os: process.platform, browser: 'TunLink', device: 'TunLink' }
              }
            }));
            return;
          }

          if (pkt.op === 1) {
            try { ws.send(JSON.stringify({ op: 1, d: this.dcSeq })); } catch {}
            return;
          }

          if (pkt.op === 0 && pkt.t === 'READY') {
            this.dcStatus.connected = true;
            this.dcStatus.botTag = pkt.d?.user?.username || '';
            this.dcStatus.botUserId = pkt.d?.user?.id || '';
            this.dcStatus.lastError = '';
            return;
          }

          if (pkt.op === 0 && pkt.t === 'MESSAGE_CREATE') {
            const msg = pkt.d;
            if (!msg || msg.author?.bot || !msg.content) return;
            const channelId = String(msg.channel_id || '');
            const userId = String(msg.author?.id || '');
            const senderName = msg.author?.global_name || msg.author?.username || userId;
            let content = String(msg.content || '').trim();

            // Strip @Bot mention prefix if present
            if (this.dcStatus.botUserId) {
              content = content.replace(new RegExp(`^<@!?${this.dcStatus.botUserId}>\\s*`, 'i'), '').trim();
            }
            if (!content) return;

            // Pairing command check
            if (/^[!/]pair\b/i.test(content) && this.dcStatus.pairingUntil > Date.now()) {
              if (!this.vault.discord.allowedChannelIds.includes(channelId)) {
                this.vault.discord.allowedChannelIds.push(channelId);
              }
              if (!this.vault.discord.allowedUserIds.includes(userId)) {
                this.vault.discord.allowedUserIds.push(userId);
              }
              this.save();
              this.dcStatus.pairingUntil = 0;
              this.sendDiscordChannelText(
                channelId,
                `✅ Đã ghép đôi thành công kênh Discord \`${channelId}\` (User: \`${userId}\`) với TunLink!\nTừ giờ bạn có thể nhắn trực tiếp ở đây để giao việc cho AI Swarm (gõ \`!help\` xem lệnh).`,
                msg.id
              );
              this.recordMessage({ platform: 'discord', direction: 'in', sender: senderName, text: `!pair (Kênh ${channelId})` });
              return;
            }

            // Security whitelist enforcement!
            const allowedChs = this.vault.discord.allowedChannelIds || [];
            const allowedUsers = this.vault.discord.allowedUserIds || [];
            const channelOk = allowedChs.length > 0 && allowedChs.includes(channelId);
            const userOk = allowedUsers.length === 0 || allowedUsers.includes(userId);
            if (!channelOk || !userOk) return;

            this.vault.discord.stats = this.vault.discord.stats || { received: 0, replied: 0 };
            this.vault.discord.stats.received += 1;
            this.vault.discord.stats.lastAt = new Date().toISOString();
            this.recordMessage({ platform: 'discord', direction: 'in', sender: senderName, text: content.slice(0, 200) });

            fetch(`https://discord.com/api/v10/channels/${encodeURIComponent(channelId)}/typing`, {
              method: 'POST',
              headers: { Authorization: `Bot ${token}` }
            }).catch(() => {});

            this.handleIncomingCommand({
              platform: 'discord',
              senderName,
              rawText: content,
              defaultMode: this.vault.discord.defaultMode || 'swarm',
              defaultProjectId: this.vault.discord.defaultProjectId || ''
            })
              .then(async (reply) => {
                if (reply) {
                  await this.sendDiscordChannelText(channelId, reply, msg.id);
                  this.vault.discord.stats.replied += 1;
                  this.recordMessage({ platform: 'discord', direction: 'out', sender: 'TunLink AI', text: reply.slice(0, 200) });
                }
              })
              .catch(async (err) => {
                await this.sendDiscordChannelText(channelId, `❌ Lỗi xử lý: ${err.message}`, msg.id);
              });
          }
        });

        ws.addEventListener('close', (ev) => {
          this.dcStatus.connected = false;
          this.dcWs = null;
          if (this.dcHeartbeat) {
            clearInterval(this.dcHeartbeat);
            this.dcHeartbeat = null;
          }
          if (ev.code === 4004) {
            this.dcStatus.lastError = 'Discord Bot Token không hợp lệ (code 4004).';
            return;
          }
          if (ev.code === 4014) {
            this.dcStatus.lastError = 'Chưa bật "MESSAGE CONTENT INTENT" trong Discord Developer Portal → Bot → Privileged Gateway Intents!';
            return;
          }
          if (!this.dcStopping && this.vault.discord.enabled) {
            this.dcReconnectTimer = setTimeout(connect, 5000);
          }
        });

        ws.addEventListener('error', () => {
          this.dcStatus.lastError = 'Lỗi kết nối Discord Gateway WebSocket.';
        });
      } catch (err) {
        this.dcStatus.lastError = err.message;
      }
    };

    connect();
  }

  stopDiscordGateway() {
    this.dcStopping = true;
    this.dcStatus.connected = false;
    if (this.dcReconnectTimer) {
      clearTimeout(this.dcReconnectTimer);
      this.dcReconnectTimer = null;
    }
    if (this.dcHeartbeat) {
      clearInterval(this.dcHeartbeat);
      this.dcHeartbeat = null;
    }
    try { this.dcWs?.close(); } catch {}
    this.dcWs = null;
  }
}
