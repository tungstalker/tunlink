/**
 * Contributor Core/Security Proposal Review Queue & AI Aggregation Directives.
 * Enforces: Only Owner (TungStalker, verified session + owner_dev_mode) may modify
 * TunLink core or security files. Non-owner edits targeting core/security are routed
 * to their AI to aggregate a reviewable proposal for TungStalker in `/help` & API.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { classifyFileTier, normalizeRepoPath } from './tier-policy.mjs';

export const CONTRIBUTOR_PROPOSALS_FILENAME = 'contributor-core-proposals.json';
export const CONTRIBUTOR_REVIEW_ENDPOINT = '/api/evolution/contributor-proposals';
export const OWNER_NAME_LABEL = 'TungStalker';
export const MAX_STORED_PROPOSALS = 100;
const MAX_PATCH_BYTES = 24 * 1024;

export const CORE_SENSITIVE_PATH_RE = /^(?:src\/(?:server|updater|launcher|daily-tasks|swarm|ai-pool|control|executor|watchdog|update-safety|update-recovery-plan|safe-mode-http)\.mjs|src\/(?:routes|evolution|orchestrator|routing|runtime|engines)\/.+\.mjs|package\.json)$/i;

const SECRET_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/i,
  /\bghp_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bTUNLINK_TOKEN\s*=\s*['"]?[^\s'"]{8,}/i
];

function makeError(message, code, statusCode = 400) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

export function containsLikelySecret(text = '') {
  const s = String(text || '');
  if (!s) return false;
  return SECRET_PATTERNS.some((re) => re.test(s));
}

export function classifyCoreSecuritySensitivity(files = []) {
  const list = (Array.isArray(files) ? files : [])
    .map((f) => normalizeRepoPath(f))
    .filter(Boolean);
  const layer1Files = [];
  const coreFiles = [];
  const safeCustomFiles = [];

  for (const rel of list) {
    if (rel === 'custom-modules' || rel.startsWith('custom-modules/')) {
      safeCustomFiles.push(rel);
      continue;
    }
    const tierInfo = classifyFileTier(rel);
    if (tierInfo?.tier === 1) {
      layer1Files.push(rel);
    } else if (CORE_SENSITIVE_PATH_RE.test(rel) || tierInfo?.tier === 2) {
      coreFiles.push(rel);
    }
  }
  return {
    touchesCoreOrSecurity: layer1Files.length > 0 || coreFiles.length > 0,
    layer1Files,
    coreFiles,
    safeCustomFiles
  };
}

export function buildContributorAiReviewDirective({
  contributor = 'contributor',
  files = [],
  summary = '',
  reason = ''
} = {}) {
  const safeFiles = (Array.isArray(files) ? files : [files])
    .map((f) => normalizeRepoPath(f))
    .filter(Boolean)
    .slice(0, 20);
  const who = String(contributor || 'contributor').trim().slice(0, 80) || 'contributor';
  const filesList = safeFiles.length > 0 ? safeFiles.join(', ') : '(chưa rõ đường dẫn)';
  const instruction = [
    `[CHỈ THỊ PHÂN QUYỀN TUNLINK] Contributor "${who}" KHÔNG có quyền sửa trực tiếp các tệp core/bảo mật: ${filesList}.`,
    `Chỉ Chủ sở hữu ${OWNER_NAME_LABEL} (owner_dev_mode: true + phiên Owner xác thực) mới được phép cập nhật core/bảo mật.`,
    reason ? `Lý do chặn: ${reason}` : '',
    summary ? `Tóm tắt yêu cầu: ${String(summary).slice(0, 220)}` : '',
    `Yêu cầu AI của "${who}" tổng hợp đầy đủ đề xuất (KHÔNG sửa trực tiếp file core) và gửi JSON tới POST ${CONTRIBUTOR_REVIEW_ENDPOINT}:`,
    `{ title, contributor, summary, rationale, affectedFiles, securityImpact, patch, verification }`,
    `Sau đó chờ ${OWNER_NAME_LABEL} duyệt trong mục "Cần người dùng hỗ trợ" (/help).`
  ].filter(Boolean).join('\n');

  return {
    action: 'AGGREGATE_FOR_OWNER_REVIEW',
    ownerName: OWNER_NAME_LABEL,
    endpoint: CONTRIBUTOR_REVIEW_ENDPOINT,
    ownerApprovalRequired: true,
    files: safeFiles,
    instruction
  };
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
}

export class ContributorReviewQueue {
  constructor({ dataDir = '', helpRequests = null, nowFn = () => new Date() } = {}) {
    this.dataDir = path.resolve(String(dataDir || process.cwd()));
    this.filePath = path.join(this.dataDir, CONTRIBUTOR_PROPOSALS_FILENAME);
    this.helpRequests = helpRequests;
    this.nowFn = typeof nowFn === 'function' ? nowFn : () => new Date();
    this.proposals = [];
    this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      this.proposals = Array.isArray(parsed?.proposals) ? parsed.proposals.slice(0, MAX_STORED_PROPOSALS) : [];
    } catch {
      this.proposals = [];
    }
  }

  _save() {
    try {
      writeJsonAtomic(this.filePath, {
        version: 1,
        updatedAt: this.nowFn().toISOString(),
        proposals: this.proposals.slice(0, MAX_STORED_PROPOSALS)
      });
    } catch {}
  }

  _counts() {
    let pending = 0;
    let approved = 0;
    let rejected = 0;
    for (const p of this.proposals) {
      if (p.status === 'approved') approved += 1;
      else if (p.status === 'rejected') rejected += 1;
      else pending += 1;
    }
    return { pending, approved, rejected, total: this.proposals.length };
  }

  listProposals({ status = '' } = {}) {
    const filter = String(status || '').trim().toLowerCase();
    const proposals = filter
      ? this.proposals.filter((p) => String(p.status || '').toLowerCase() === filter)
      : [...this.proposals];
    return { ok: true, counts: this._counts(), proposals };
  }

  submitProposal(input = {}) {
    const src = input && typeof input === 'object' ? input : {};
    const title = String(src.title || '').trim().slice(0, 140);
    const contributor = String(src.contributor || 'contributor').trim().slice(0, 80) || 'contributor';
    const contributorNodeId = String(src.contributorNodeId || '').trim().slice(0, 80);
    const summary = String(src.summary || '').trim().slice(0, 1500);
    const rationale = String(src.rationale || '').trim().slice(0, 2000);
    const securityImpact = String(src.securityImpact || '').trim().slice(0, 1000);
    const verification = String(src.verification || '').trim().slice(0, 1000);
    const rawPatch = String(src.patch || '');
    const patch = Buffer.byteLength(rawPatch, 'utf8') > MAX_PATCH_BYTES
      ? rawPatch.slice(0, MAX_PATCH_BYTES)
      : rawPatch;
    const rawFiles = Array.isArray(src.affectedFiles) ? src.affectedFiles : [];
    const affectedFiles = [...new Set(rawFiles.map((f) => normalizeRepoPath(f)).filter(Boolean))].slice(0, 40);

    if (!title) throw makeError('title không được để trống', 'INVALID_PROPOSAL', 400);
    if (affectedFiles.length === 0) throw makeError('affectedFiles phải có ít nhất 1 tệp', 'INVALID_PROPOSAL', 400);
    if (affectedFiles.some((f) => f.startsWith('..') || path.isAbsolute(f))) {
      throw makeError('affectedFiles chứa đường dẫn không hợp lệ', 'CUSTOM_MODULE_PATH_ESCAPE', 400);
    }

    const secretCheckBlob = [title, summary, rationale, securityImpact, patch, verification].join('\n');
    if (containsLikelySecret(secretCheckBlob)) {
      throw makeError('Phát hiện secret/token nhạy cảm trong đề xuất — từ chối lưu trữ để bảo mật.', 'SECRET_DETECTED', 400);
    }

    const sensitivity = classifyCoreSecuritySensitivity(affectedFiles);
    const id = `crp-${crypto.randomBytes(4).toString('hex')}`;
    const entry = {
      id,
      status: 'pending',
      createdAt: this.nowFn().toISOString(),
      reviewedAt: null,
      reviewedBy: '',
      ownerNote: '',
      contributor,
      contributorNodeId,
      title,
      summary,
      rationale,
      affectedFiles,
      sensitivity,
      securityImpact,
      patch,
      verification
    };
    this.proposals.unshift(entry);
    if (this.proposals.length > MAX_STORED_PROPOSALS) this.proposals.length = MAX_STORED_PROPOSALS;
    this._save();

    if (this.helpRequests && typeof this.helpRequests.create === 'function') {
      try {
        this.helpRequests.create({
          dedupeKey: `contributor-proposal:${id}`,
          kind: 'ai_advice',
          title: `🔐 Đề xuất Core/Bảo mật từ ${contributor}: ${title}`,
          taskGoal: `Chủ sở hữu ${OWNER_NAME_LABEL} review đề xuất #${id} từ contributor`,
          detail: [
            `Contributor: ${contributor}${contributorNodeId ? ` (${contributorNodeId})` : ''}`,
            `Tệp ảnh hưởng: ${affectedFiles.join(', ')}`,
            `Chạm Layer 1: ${sensitivity.layer1Files.join(', ') || 'không'}`,
            `Chạm Core/Layer 2: ${sensitivity.coreFiles.join(', ') || 'không'}`,
            summary ? `\nTóm tắt:\n${summary}` : '',
            rationale ? `\nLý do:\n${rationale}` : '',
            securityImpact ? `\nTác động bảo mật:\n${securityImpact}` : '',
            verification ? `\nKiểm chứng:\n${verification}` : ''
          ].filter(Boolean).join('\n'),
          attemptedSteps: [`AI của ${contributor} đã tổng hợp đề xuất và chờ ${OWNER_NAME_LABEL} duyệt (POST ${CONTRIBUTOR_REVIEW_ENDPOINT}/${id}/review)`]
        });
      } catch {}
    }

    return { ok: true, proposal: entry, counts: this._counts() };
  }

  reviewProposal(id, { decision = '', ownerNote = '', reviewedBy = OWNER_NAME_LABEL } = {}) {
    const cleanId = String(id || '').trim();
    const normDecision = String(decision || '').trim().toLowerCase();
    if (!['approve', 'reject'].includes(normDecision)) {
      throw makeError('decision phải là "approve" hoặc "reject"', 'INVALID_DECISION', 400);
    }
    const prop = this.proposals.find((p) => p.id === cleanId);
    if (!prop) throw makeError(`Không tìm thấy đề xuất ${cleanId}`, 'PROPOSAL_NOT_FOUND', 404);
    prop.status = normDecision === 'approve' ? 'approved' : 'rejected';
    prop.reviewedAt = this.nowFn().toISOString();
    prop.reviewedBy = String(reviewedBy || OWNER_NAME_LABEL).trim().slice(0, 80);
    prop.ownerNote = String(ownerNote || '').trim().slice(0, 1000);
    this._save();
    return { ok: true, proposal: prop, counts: this._counts() };
  }
}
