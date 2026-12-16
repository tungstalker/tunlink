import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, ensureDataDir } from './config.mjs';
import { detectProjectHarnessRecommendation } from './dev-worktree.mjs';

export const SKILL_RULE_LIMITS = {
  maxSkills: 100,
  maxRules: 100,
  maxContentChars: 16 * 1024,
  maxNameChars: 100,
  maxDescChars: 300
};

export const BUILTIN_SKILL_TEMPLATES = [
  {
    id: 'skill-code-reviewer',
    icon: '🔍',
    name: 'Code Reviewer Chuyên sâu',
    description: 'Kiểm tra bug tiềm ẩn, bảo mật, xử lý lỗi và hiệu năng trước khi đề xuất sửa code.',
    triggerKeywords: ['review', 'code', 'bug', 'lỗi', 'audit'],
    content: [
      'Khi kiểm tra hoặc sửa mã nguồn:',
      '1. Kiểm tra kỹ lỗ hổng bảo mật (SQL/Command injection, XSS, path traversal, rò rỉ token).',
      '2. Rà soát các trường hợp biên (null/undefined, mảng rỗng, timeout mạng, lỗi ghi file).',
      '3. Đánh dấu rõ mức độ nghiêm trọng (Critical / Warning / Suggestion) và chỉ ra đúng tên tệp, hàm liên quan.',
      '4. Đề xuất bản sửa tối giản, sạch sẽ, không trùng lặp logic.'
    ].join('\n')
  },
  {
    id: 'skill-devops-linux',
    icon: '🐧',
    name: 'DevOps & Linux Sysadmin',
    description: 'Chuyên gia cấu hình systemd, Docker, Nginx, Cloudflare Tunnel, SSH và chẩn đoán server Linux.',
    triggerKeywords: ['linux', 'docker', 'systemd', 'nginx', 'cloudflare', 'server', 'ssh'],
    content: [
      'Khi xử lý hệ thống Linux & hạ tầng:',
      '1. Kiểm tra trạng thái dịch vụ (systemd user/system), cổng đang mở và log gần nhất trước khi đổi cấu hình.',
      '2. Luôn giữ nguyên cấu hình đang chạy ổn định hoặc tạo bản sao lưu trước khi chỉnh file hệ thống.',
      '3. Với Cloudflare Tunnel / Nginx / Docker, giải thích rõ luồng mạng và kiểm tra healthcheck sau khi khởi động lại.'
    ].join('\n')
  },
  {
    id: 'skill-clean-writer',
    icon: '✍️',
    name: 'Trả lời Gọn gàng & Dễ nghe',
    description: 'Tóm tắt súc tích, câu văn tự nhiên để vừa dễ đọc bằng mắt vừa dễ nghe bằng giọng AI.',
    triggerKeywords: [],
    content: [
      'Khi trình bày câu trả lời cho người dùng:',
      '1. Mở đầu bằng kết luận trực diện (đã làm được gì hoặc nguyên nhân chính là gì) trong 1–2 câu.',
      '2. Tách biệt phần giải thích dễ hiểu với các đoạn mã lệnh dài hoặc cấu trúc thư mục.',
      '3. Không liệt kê dài dòng chuỗi hash, log thô hoặc đường dẫn lặp lại không cần thiết.'
    ].join('\n')
  },
  {
    id: 'skill-android-builder',
    icon: '📱',
    name: 'Android & APK Assistant',
    description: 'Hỗ trợ build APK Gradle/Rust, cấp quyền ADB, Accessibility và tối ưu chạy nền trên Android.',
    triggerKeywords: ['android', 'apk', 'gradle', 'adb', 'kotlin', 'điện thoại'],
    content: [
      'Khi làm việc với ứng dụng Android:',
      '1. Kiểm tra `AndroidManifest.xml`, quyền chạy nền, Foreground Service, Battery Optimization và chữ ký APK.',
      '2. Xử lý an toàn các thay đổi giữa các phiên bản Android SDK (đặc biệt Android 12–15).',
      '3. Với ADB / cài đặt APK từ xa, luôn kiểm tra trạng thái kết nối thiết bị và tên package chính xác.'
    ].join('\n')
  },
  {
    id: 'skill-sql-data',
    icon: '📊',
    name: 'Phân tích Dữ liệu & SQL',
    description: 'Thiết kế truy vấn SQL tối ưu index, tránh khóa bảng và đọc hiểu dữ liệu rõ ràng.',
    triggerKeywords: ['sql', 'database', 'postgres', 'mysql', 'sqlite', 'dữ liệu'],
    content: [
      'Khi viết hoặc tối ưu truy vấn cơ sở dữ liệu:',
      '1. Luôn dùng parameterized query, không nối chuỗi trực tiếp để tránh SQL Injection.',
      '2. Kiểm tra điều kiện WHERE / JOIN / INDEX, tránh `SELECT *` trên bảng lớn khi không cần thiết.',
      '3. Cảnh báo rõ nếu có thao tác thay đổi schema hoặc xóa/cập nhật hàng loạt.'
    ].join('\n')
  },
  {
    id: 'skill-auto-skill',
    icon: '🤖',
    category: 'productivity',
    sourceRepo: 'ECNU-ICALK/AutoSkill',
    sourceRawUrl: 'https://raw.githubusercontent.com/ECNU-ICALK/AutoSkill/main/README.md',
    version: '1.0.0',
    name: 'Auto Skill (Tự trích xuất & Chọn Skill)',
    description: 'Tự động nhận diện quy trình lặp lại, sửa lỗi từ người dùng để đúc kết thành SKILL.md tái sử dụng và chọn đúng skill cho từng tác vụ.',
    triggerKeywords: ['auto-skill', 'autoskill', 'skill', 'học hỏi', 'tự cải tiến', 'workflow'],
    content: [
      'Áp dụng tư duy AutoSkill (Self-Evolving Skill Extraction):',
      '1. Tự động rà soát các kỹ năng (`SKILL.md`) đang bật phù hợp nhất với yêu cầu hiện tại trước khi bắt tay làm.',
      '2. Khi người dùng chỉnh sửa lỗi hoặc đưa ra quy chuẩn mới, nhận diện mẫu lặp lại (pattern), nguyên nhân gốc rễ và đề xuất đúc kết thành Skill/Rule ngắn gọn.',
      '3. Luôn chuẩn hóa Skill theo cấu trúc: Phạm vi kích hoạt -> Quy trình từng bước -> Ràng buộc an toàn -> Cách kiểm chứng kết quả.'
    ].join('\n')
  },
  {
    id: 'skill-caveman',
    icon: '🦴',
    category: 'productivity',
    sourceRepo: 'JuliusBrussee/caveman',
    sourceRawUrl: 'https://raw.githubusercontent.com/JuliusBrussee/caveman/main/plugins/caveman/skills/caveman/SKILL.md',
    version: '1.0.0',
    name: 'Caveman (Siêu ngắn gọn • Tiết kiệm Token)',
    description: 'Chế độ giao tiếp siêu súc tích (giảm ~75% token): bỏ chào hỏi/xã giao, trả lời thẳng kết quả nhưng giữ nguyên độ chính xác kỹ thuật & code.',
    triggerKeywords: ['caveman', 'ultracave', 'ngắn gọn', 'concise', 'tiết kiệm token', 'terse'],
    content: [
      'Chế độ Caveman (Ultra-Concise Mode):',
      '1. Trả lời thẳng vấn đề ngay câu đầu; bỏ lời chào, lời rào trước đón sau và câu đệm dài dòng.',
      '2. Dùng gạch đầu dòng ngắn, súc tích; cắt giảm từ thừa nhưng giữ chính xác 100% logic kỹ thuật.',
      '3. MỌI đoạn code, lệnh shell, đường dẫn file và log lỗi phải giữ nguyên văn tuyệt đối (không viết tắt hay lược bớt).'
    ].join('\n')
  },
  {
    id: 'skill-playwright',
    icon: '🎭',
    category: 'testing',
    sourceRepo: 'lackeyjb/playwright-skill',
    sourceRawUrl: 'https://raw.githubusercontent.com/lackeyjb/playwright-skill/main/skills/playwright-skill/SKILL.md',
    version: '1.0.0',
    name: 'Playwright Automation & E2E',
    description: 'Tự động hóa trình duyệt & kiểm thử E2E chuẩn Playwright: ưu tiên semantic locator, auto-wait assertion, cô lập context và bắt trace/screenshot.',
    triggerKeywords: ['playwright', 'e2e', 'browser', 'trình duyệt', 'automation', 'selector', 'test web'],
    content: [
      'Khi viết script tự động hóa trình duyệt hoặc kiểm thử E2E với Playwright:',
      '1. Luôn ưu tiên locator theo ngữ nghĩa (`getByRole`, `getByLabel`, `getByPlaceholder`, `getByTestId`), tránh CSS/XPath dễ gãy.',
      '2. Dùng web-first assertions (`await expect(locator).toBeVisible()`) thay cho `waitForTimeout()` / `sleep` cứng.',
      '3. Cô lập `browserContext` / `storageState` giữa các test để không rò rỉ session và dọn tài nguyên ở `finally` / hook cleanup.',
      '4. Chụp screenshot hoặc bật trace (`--trace on-first-retry`) khi debug lỗi UI, mạng hoặc console error.'
    ].join('\n')
  },
  {
    id: 'skill-taste-skill',
    icon: '🎨',
    category: 'frontend',
    sourceRepo: 'Leonxlnx/taste-skill',
    sourceRawUrl: 'https://raw.githubusercontent.com/Leonxlnx/taste-skill/main/skills/taste-skill/SKILL.md',
    version: '1.0.0',
    name: 'Taste Skill (Anti-AI-Slop UI Design)',
    description: 'Khung thẩm mỹ Frontend chống giao diện AI rập khuôn: phân cấp typography có chủ đích, bảng màu chuẩn mực, layout gọn sắc và kiểm tra đa màn hình.',
    triggerKeywords: ['taste', 'ui', 'ux', 'design', 'frontend', 'landing page', 'css', 'giao diện', 'thiết kế'],
    content: [
      'Khi thiết kế hoặc chỉnh sửa giao diện Web / Dashboard (Taste Skill Anti-Slop):',
      '1. Loại bỏ lối mòn "AI slop": tránh gradient tím-hồng đại trà, tránh bento grid vô nghĩa, tránh chữ marketing sáo rỗng.',
      '2. Thiết lập hệ thống thị giác rõ ràng: chỉ 1–2 font chữ phối hợp độ tương phản cao, thang spacing nhất quán (4px/8px), bảng màu có 1 màu nhấn chủ đạo.',
      '3. Giữ tương phản WCAG dễ đọc, trạng thái hover/focus/disabled tinh tế, và kiểm chứng thực tế trên cả viewport desktop lẫn mobile.'
    ].join('\n')
  },
  {
    id: 'skill-gsap-skills',
    icon: '✨',
    category: 'animation',
    sourceRepo: 'greensock/gsap-skills',
    sourceRawUrl: 'https://raw.githubusercontent.com/greensock/gsap-skills/main/skills/gsap-core/SKILL.md',
    version: '1.0.0',
    name: 'GSAP Skills (Pro Web Animation)',
    description: 'Chuẩn hoạt ảnh GreenSock (GSAP 3): gsap.context()/useGSAP() cleanup, GPU-only transform/opacity, ScrollTrigger, Timeline & prefers-reduced-motion.',
    triggerKeywords: ['gsap', 'animation', 'scrolltrigger', 'timeline', 'motion', 'hoạt ảnh', 'chuyển động', 'tween'],
    content: [
      'Khi xây dựng hoạt ảnh web bằng GSAP (GreenSock):',
      '1. Chỉ animate các thuộc tính GPU-composited (`transform`: x/y/scale/rotation, `opacity`) để giữ 60fps; tránh animate `top/left/width/height`.',
      '2. Dùng `gsap.timeline()` cho chuỗi chuyển động phức tạp và `ScrollTrigger` với `invalidateOnRefresh: true` khi cần responsive.',
      '3. Luôn bọc hiệu ứng trong `gsap.context()` (hoặc `useGSAP()` trong React) để `.revert()` sạch sẽ khi unmount; tôn trọng `prefers-reduced-motion` qua `gsap.matchMedia()`.'
    ].join('\n')
  },
  {
    id: 'skill-superpowers',
    icon: '🦸',
    category: 'engineering',
    sourceRepo: 'obra/superpowers',
    sourceRawUrl: 'https://raw.githubusercontent.com/obra/superpowers/main/skills/using-superpowers/SKILL.md',
    version: '1.0.0',
    name: 'Superpowers (Systematic Dev & TDD)',
    description: 'Quy trình kỹ sư phần mềm bài bản: phân tích yêu cầu & thiết kế trước, lập kế hoạch từng bước, TDD, debug theo nguyên nhân gốc và luôn kiểm chứng.',
    triggerKeywords: ['superpowers', 'tdd', 'brainstorm', 'plan', 'debug', 'refactor', 'kiến trúc', 'lập kế hoạch'],
    content: [
      'Áp dụng quy trình kỹ thuật Superpowers:',
      '1. Khảo sát kỹ mã nguồn liên quan và làm rõ mục tiêu thiết kế trước khi viết code mới.',
      '2. Chia nhỏ thay đổi thành các bước độc lập, dễ kiểm chứng; ưu tiên viết/chạy test tái hiện lỗi hoặc hành vi kỳ vọng (Red -> Green -> Refactor).',
      '3. Khi debug, truy tìm nguyên nhân gốc (root cause) dựa trên bằng chứng thực tế chứ không sửa mò.',
      '4. Không kết luận hoàn thành khi chưa tự chạy kiểm tra cú pháp, test và đối chiếu lại toàn bộ kết quả thực tế.'
    ].join('\n')
  }
];

export const DEFAULT_COMMUNITY_SKILL_IDS = [
  'skill-auto-skill',
  'skill-caveman',
  'skill-playwright',
  'skill-taste-skill',
  'skill-gsap-skills',
  'skill-superpowers'
];

export const COMMUNITY_SKILL_CATALOG = [
  ...BUILTIN_SKILL_TEMPLATES.filter((t) => DEFAULT_COMMUNITY_SKILL_IDS.includes(t.id)).map((t) => ({
    ...t,
    tags: [t.category, ...(t.triggerKeywords || []).slice(0, 3)],
    starsHint: 'Featured'
  })),
  {
    id: 'community-caveman-review',
    icon: '🔎',
    category: 'engineering',
    name: 'Caveman Evidence Review',
    description: 'Code review siêu gọn tập trung vào bug thật, lỗ hổng và bằng chứng cụ thể từng dòng code.',
    triggerKeywords: ['review', 'pr', 'diff', 'audit'],
    sourceRepo: 'JuliusBrussee/caveman',
    sourceRawUrl: 'https://raw.githubusercontent.com/JuliusBrussee/caveman/main/skills/caveman-evidence-review/SKILL.md',
    version: '1.0.0',
    tags: ['review', 'concise', 'engineering'],
    content: [
      'Khi review code / PR theo phong cách Caveman Evidence Review:',
      '1. Nêu thẳng lỗi thực sự kèm đường dẫn file, dòng và lý do hỏng; bỏ khen xã giao.',
      '2. Ưu tiên bug logic, bảo mật, race condition và missing error handling.'
    ].join('\n')
  },
  {
    id: 'community-caveman-commit',
    icon: '📝',
    category: 'productivity',
    name: 'Caveman Commit',
    description: 'Sinh commit message chuẩn Conventional Commits ngắn gọn, súc tích và đúng bản chất thay đổi.',
    triggerKeywords: ['commit', 'git', 'changelog'],
    sourceRepo: 'JuliusBrussee/caveman',
    sourceRawUrl: 'https://raw.githubusercontent.com/JuliusBrussee/caveman/main/skills/caveman-commit/SKILL.md',
    version: '1.0.0',
    tags: ['git', 'commit'],
    content: [
      'Khi viết Git commit message:',
      '1. Tiêu đề <= 72 ký tự theo đúng phạm vi thay đổi thực tế.',
      '2. Chỉ nêu những gì thực sự thay đổi trong diff, không thêu dệt.'
    ].join('\n')
  },
  {
    id: 'community-gsap-scrolltrigger',
    icon: '📜',
    category: 'animation',
    name: 'GSAP ScrollTrigger Master',
    description: 'Chuyên sâu ScrollTrigger: scrub, pin, batch reveal, Lenis/smooth scroll sync và tránh layout shift.',
    triggerKeywords: ['scrolltrigger', 'scroll', 'pin', 'parallax'],
    sourceRepo: 'greensock/gsap-skills',
    sourceRawUrl: 'https://raw.githubusercontent.com/greensock/gsap-skills/main/skills/gsap-scrolltrigger/SKILL.md',
    version: '1.0.0',
    tags: ['gsap', 'scrolltrigger', 'animation'],
    content: [
      'Khi dùng GSAP ScrollTrigger:',
      '1. Đăng ký `gsap.registerPlugin(ScrollTrigger)` trước khi khởi tạo.',
      '2. Gọi `ScrollTrigger.refresh()` sau khi ảnh/font/async layout tải xong; ưu tiên `scrub` mượt và `ScrollTrigger.batch()` cho danh sách card.'
    ].join('\n')
  },
  {
    id: 'community-gsap-react',
    icon: '⚛️',
    category: 'animation',
    name: 'GSAP React (useGSAP)',
    description: 'Tích hợp GSAP an toàn trong React/Next.js với @gsap/react useGSAP hook và automatic cleanup.',
    triggerKeywords: ['gsap', 'react', 'usegsap', 'nextjs'],
    sourceRepo: 'greensock/gsap-skills',
    sourceRawUrl: 'https://raw.githubusercontent.com/greensock/gsap-skills/main/skills/gsap-react/SKILL.md',
    version: '1.0.0',
    tags: ['gsap', 'react', 'frontend'],
    content: [
      'Khi dùng GSAP trong React:',
      '1. Luôn dùng `useGSAP(() => { ... }, { scope: containerRef })` từ `@gsap/react` thay cho `useEffect` thủ công.',
      '2. Dùng `contextSafe()` cho event handler animation.'
    ].join('\n')
  },
  {
    id: 'community-superpowers-tdd',
    icon: '🧪',
    category: 'testing',
    name: 'Superpowers: Test-Driven Development',
    description: 'Chu trình Red -> Green -> Refactor nghiêm ngặt: mọi tính năng/fix đều có test kiểm chứng trước.',
    triggerKeywords: ['tdd', 'test', 'unit test', 'vitest', 'jest', 'node:test'],
    sourceRepo: 'obra/superpowers',
    sourceRawUrl: 'https://raw.githubusercontent.com/obra/superpowers/main/skills/test-driven-development/SKILL.md',
    version: '1.0.0',
    tags: ['tdd', 'testing', 'superpowers'],
    content: [
      'Quy trình TDD:',
      '1. Viết test thất bại trước để mô tả đúng hành vi kỳ vọng (Red).',
      '2. Viết code tối thiểu đủ để test qua (Green).',
      '3. Dọn sạch code và chạy lại toàn bộ suite (Refactor).'
    ].join('\n')
  },
  {
    id: 'community-superpowers-debugging',
    icon: '🔬',
    category: 'engineering',
    name: 'Superpowers: Systematic Debugging',
    description: 'Debug có phương pháp 4 bước: Tái hiện -> Cô lập -> Tìm nguyên nhân gốc -> Sửa & thêm regression test.',
    triggerKeywords: ['debug', 'bug', 'trace', 'crash', 'exception'],
    sourceRepo: 'obra/superpowers',
    sourceRawUrl: 'https://raw.githubusercontent.com/obra/superpowers/main/skills/systematic-debugging/SKILL.md',
    version: '1.0.0',
    tags: ['debug', 'engineering'],
    content: [
      'Debug có hệ thống:',
      '1. Thu thập stack trace, input và tái hiện lỗi ổn định trước khi sửa.',
      '2. Đọc dữ liệu thực tế tại điểm phát sinh, kiểm chứng giả thuyết từng bước, không đoán mò.'
    ].join('\n')
  },
  {
    id: 'community-superpowers-verification',
    icon: '✅',
    category: 'testing',
    name: 'Superpowers: Verification Before Completion',
    description: 'Cấm báo hoàn thành khi chưa chạy lệnh kiểm chứng thực tế sau lần sửa cuối cùng.',
    triggerKeywords: ['verify', 'check', 'kiểm chứng', 'test'],
    sourceRepo: 'obra/superpowers',
    sourceRawUrl: 'https://raw.githubusercontent.com/obra/superpowers/main/skills/verification-before-completion/SKILL.md',
    version: '1.0.0',
    tags: ['verification', 'testing'],
    content: [
      'Trước khi báo hoàn thành:',
      '1. Chạy lại toàn bộ lệnh syntax check / build / test sau lần chỉnh sửa cuối cùng.',
      '2. Chỉ báo những con số và kết quả đã tận mắt thấy từ output.'
    ].join('\n')
  },
  {
    id: 'community-autoskills-accessibility',
    icon: '♿',
    category: 'frontend',
    name: 'Web Accessibility (A11y)',
    description: 'Chuẩn WCAG, keyboard navigation, ARIA attributes và tương phản màu sắc cho ứng dụng web.',
    triggerKeywords: ['a11y', 'accessibility', 'aria', 'keyboard', 'wcag'],
    sourceRepo: 'midudev/autoskills',
    sourceRawUrl: 'https://raw.githubusercontent.com/midudev/autoskills/main/packages/autoskills/skills-registry/accessibility/SKILL.md',
    version: '1.0.0',
    tags: ['frontend', 'a11y', 'aria'],
    content: [
      'Khi xây dựng UI tương tác:',
      '1. Dùng đúng HTML ngữ nghĩa (`<button>`, `<nav>`, `<main>`, `<label>`), đủ `aria-label` cho nút chỉ có icon.',
      '2. Đảm bảo focus ring rõ ràng và điều hướng được hoàn toàn bằng bàn phím (Tab/Enter/Esc).'
    ].join('\n')
  }
];

const ALLOWED_SKILL_HOSTS = new Set([
  'raw.githubusercontent.com',
  'github.com',
  'gist.githubusercontent.com'
]);

export function computeContentHash(text) {
  const norm = String(text || '').replace(/\r\n/g, '\n').trim();
  return crypto.createHash('sha256').update(norm, 'utf8').digest('hex').slice(0, 12);
}

export function normalizeRemoteSkillUrl(input) {
  const raw = String(input || '').trim();
  if (!raw) throw new Error('Vui lòng nhập tên repo GitHub (owner/repo) hoặc URL SKILL.md.');

  // Support shorthand owner/repo or owner/repo/path/to/SKILL.md
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/.*)?$/.test(raw) && !/^https?:/i.test(raw)) {
    const parts = raw.split('/').filter(Boolean);
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/i, '');
    const rest = parts.slice(2).join('/');
    if (!rest) {
      return {
        kind: 'repo',
        repo: `${owner}/${repo}`,
        rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/main/SKILL.md`,
        candidateRawUrls: [
          `https://raw.githubusercontent.com/${owner}/${repo}/main/SKILL.md`,
          `https://raw.githubusercontent.com/${owner}/${repo}/main/skills/${repo}/SKILL.md`,
          `https://raw.githubusercontent.com/${owner}/${repo}/master/SKILL.md`,
          `https://raw.githubusercontent.com/${owner}/${repo}/main/README.md`
        ]
      };
    }
    const cleanRest = rest.replace(/^blob\/([^/]+)\//i, '$1/');
    const withBranch = /^(main|master)\//i.test(cleanRest) ? cleanRest : `main/${cleanRest}`;
    const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${withBranch}`;
    return { kind: 'file', repo: `${owner}/${repo}`, rawUrl, candidateRawUrls: [rawUrl] };
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('URL Skill không hợp lệ.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Chỉ cho phép tải Skill qua HTTPS an toàn (https://).');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!ALLOWED_SKILL_HOSTS.has(hostname)) {
    throw new Error(`Chỉ cho phép cài Skill từ GitHub (${Array.from(ALLOWED_SKILL_HOSTS).join(', ')}).`);
  }

  if (hostname === 'github.com') {
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length < 2) throw new Error('URL GitHub thiếu owner/repo.');
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/i, '');
    if (parts[2] === 'blob' && parts.length >= 5) {
      const branch = parts[3];
      const filePath = parts.slice(4).join('/');
      const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${filePath}`;
      return { kind: 'file', repo: `${owner}/${repo}`, rawUrl, candidateRawUrls: [rawUrl] };
    }
    if (parts[2] === 'tree' && parts.length >= 4) {
      const branch = parts[3];
      const subPath = parts.slice(4).join('/').replace(/\/+$/, '');
      const base = subPath ? `${subPath}/SKILL.md` : 'SKILL.md';
      const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${base}`;
      return { kind: 'file', repo: `${owner}/${repo}`, rawUrl, candidateRawUrls: [rawUrl] };
    }
    return {
      kind: 'repo',
      repo: `${owner}/${repo}`,
      rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/main/SKILL.md`,
      candidateRawUrls: [
        `https://raw.githubusercontent.com/${owner}/${repo}/main/SKILL.md`,
        `https://raw.githubusercontent.com/${owner}/${repo}/main/skills/${repo}/SKILL.md`,
        `https://raw.githubusercontent.com/${owner}/${repo}/master/SKILL.md`,
        `https://raw.githubusercontent.com/${owner}/${repo}/main/README.md`
      ]
    };
  }

  // raw.githubusercontent.com or gist.githubusercontent.com
  const pathParts = parsed.pathname.split('/').filter(Boolean);
  const inferredRepo = (hostname === 'raw.githubusercontent.com' && pathParts.length >= 2)
    ? `${pathParts[0]}/${pathParts[1]}`
    : '';
  return { kind: 'file', repo: inferredRepo, rawUrl: parsed.toString(), candidateRawUrls: [parsed.toString()] };
}

export const BUILTIN_RULE_TEMPLATES = [
  {
    id: 'rule-vietnamese-concise',
    icon: '🇻🇳',
    name: 'Luôn trả lời tiếng Việt ngắn gọn, rõ ràng',
    priority: 'always',
    content: 'Luôn phản hồi bằng tiếng Việt tự nhiên, rõ ràng, đi thẳng vào trọng tâm; chỉ giữ nguyên tiếng Anh đối với tên riêng, tên hàm, hoặc thuật ngữ kỹ thuật chuẩn.'
  },
  {
    id: 'rule-safe-commands',
    icon: '🛡️',
    name: 'Không chạy lệnh phá hủy nếu chưa xác nhận',
    priority: 'always',
    content: 'Không tự ý thực thi hoặc đề xuất chạy các lệnh xóa dữ liệu (`rm -rf`, `DROP TABLE`, `git reset --hard`, `git push --force`) nếu chưa nêu rõ rủi ro và được người dùng xác nhận.'
  },
  {
    id: 'rule-no-secrets',
    icon: '🔐',
    name: 'Tuyệt đối không làm lộ API Key / mật khẩu',
    priority: 'always',
    content: 'Không bao giờ in nguyên văn API Key, token, mật khẩu, private key hoặc nội dung file `.env` / `.vault.json` ra khung chat.'
  },
  {
    id: 'rule-separate-code',
    icon: '📄',
    name: 'Giải thích dễ hiểu trước, đặt mã lệnh trong khối riêng',
    priority: 'high',
    content: 'Luôn viết phần giải thích bằng ngôn ngữ đời thường trước; mọi đoạn mã hoặc lệnh terminal đặt riêng trong fenced code block để người dùng có thể ẩn/hiện tùy ý.'
  },
  {
    id: 'rule-verify-before-done',
    icon: '✅',
    name: 'Luôn tự kiểm tra cú pháp & test trước khi báo xong',
    priority: 'high',
    content: 'Sau khi chỉnh sửa mã nguồn hoặc cấu hình, phải kiểm tra cú pháp (`node --check`), chạy test liên quan và chỉ báo kết quả đúng với những gì đã thực sự kiểm chứng.'
  }
];

export const EXECUTION_GUARD_SKILL_TEMPLATES = [
  {
    id: 'skill-no-laziness-complete',
    icon: '🛡️',
    name: 'Không Lười & Hoàn Thành Trọn Vẹn 100%',
    description: 'Cấm cắt bớt mã nguồn, cấm viết TODO/placeholder hay đẩy việc lại cho người dùng; phải giải quyết đủ 100% yêu cầu.',
    triggerKeywords: [],
    content: [
      'Quy tắc chống lười & hoàn thành trọn vẹn 100%:',
      '1. TUYỆT ĐỐI không viết placeholder hoặc cắt bớt (`// ... phần còn lại`, `// TODO`, `... tương tự ...`, `bạn tự làm tiếp`).',
      '2. Giải quyết đầy đủ từng ý trong yêu cầu từ đầu đến cuối; trả lời thẳng câu hỏi hoặc xuất trọn vẹn mã nguồn/lệnh chạy ngay.',
      '3. Không từ chối qua loa khi có thể xử lý hoặc phân rã thành bước cụ thể.'
    ].join('\n')
  },
  {
    id: 'skill-verify-before-done',
    icon: '✅',
    name: 'Kiểm Chứng Thật Trước Khi Báo Xong',
    description: 'Cấm giả vờ hoàn thành; mọi kết luận xong đều phải kèm mã đầy đủ, patch thật hoặc kết quả kiểm tra thực tế.',
    triggerKeywords: [],
    content: [
      'Quy tắc kiểm chứng thật trước khi báo xong:',
      '1. Không bao giờ báo "Đã hoàn thành" nếu chưa tạo ra mã đầy đủ, cấu hình cụ thể, hoặc kết quả thực thi thực tế.',
      '2. Chỉ khẳng định file, hàm, lệnh hoặc kết quả kiểm tra mà bạn thực sự đã đọc hoặc chạy được trong phiên hiện tại.',
      '3. Nếu thiếu quyền/công cụ cục bộ hoặc tác vụ vượt khả năng, nêu rõ điểm nghẽn để Swarm chuyển sang External API hoặc Worker phù hợp.'
    ].join('\n')
  },
  {
    id: 'skill-swarm-escalation-handoff',
    icon: '⚡',
    name: 'Phối Hợp Local AI ↔ Swarm FreeLLMAPI',
    description: 'Local AI xử lý nhanh tác vụ nhẹ/nội bộ và chuyển tiếp đầy đủ ngữ cảnh sang Swarm External API khi gặp tác vụ khó.',
    triggerKeywords: [],
    content: [
      'Luồng phối hợp Local AI ↔ Swarm External API (FreeLLMAPI):',
      '1. Tận dụng Local AI để đọc/gom ngữ cảnh cục bộ nhanh và giải quyết trọn vẹn các tác vụ nhẹ, hỏi đáp nội bộ hoặc thao tác ngắn.',
      '2. Với tác vụ khó, nhiều file, phân tích sâu hoặc cần sinh mã dài: tuyệt đối không trả lời sơ sài — giữ nguyên ngữ cảnh dự án và kích hoạt chuyển tiếp sang Swarm External API.',
      '3. Khi nhận nhiệm vụ được chuyển tiếp từ Swarm, phải hoàn thành dứt điểm toàn bộ phần việc còn lại với chất lượng cao nhất.'
    ].join('\n')
  },
  {
    id: 'skill-tool-action-executor',
    icon: '🔧',
    name: 'Thực Thi Hành Động Thật (Code / Shell / Web)',
    description: 'Ưu tiên xuất code hoàn chỉnh, patch chuẩn hoặc lệnh thực thi thật thay vì nói lý thuyết chung chung.',
    triggerKeywords: ['tạo', 'sửa', 'viết', 'chạy', 'kiểm tra', 'fix', 'build', 'implement', 'deploy', 'phân tích', 'làm'],
    content: [
      'Khi người dùng giao tác vụ kỹ thuật hoặc triển khai:',
      '1. Đưa thẳng giải pháp thực thi cụ thể (mã đầy đủ, đường dẫn file, lệnh chạy kiểm tra) thay vì chỉ liệt kê gợi ý chung chung.',
      '2. Tách rõ từng bước làm được ngay và kiểm tra lại tính đúng đắn về cú pháp/logic trước khi gửi.'
    ].join('\n')
  }
];

export const EXECUTION_GUARD_RULE_TEMPLATES = [
  {
    id: 'rule-no-lazy-skip',
    icon: '🚫',
    name: 'Cấm lười, cắt bớt nội dung hoặc bỏ sót câu hỏi',
    priority: 'always',
    content: 'TUYỆT ĐỐI không bỏ sót yêu cầu, không dùng placeholder (`// ... phần còn lại`, `TODO`, `tương tự`), và không đẩy ngược việc sang cho người dùng tự làm.'
  },
  {
    id: 'rule-no-fake-completion',
    icon: '🛑',
    name: 'Cấm giả vờ xong việc khi chưa có kết quả thật',
    priority: 'always',
    content: 'TUYỆT ĐỐI không nói "Đã xong" / "Đã hoàn thành" nếu chưa xuất đủ code, patch hoặc kết quả kiểm chứng thật; nếu bị chặn phải nói đúng chỗ bị chặn.'
  },
  {
    id: 'rule-swarm-fast-handoff',
    icon: '⚡',
    name: 'Đẩy tác vụ khó từ Local AI sang Swarm External API',
    priority: 'always',
    content: 'Local AI làm gọn việc nhẹ/nội bộ; khi gặp bài toán khó, nhiều bước hoặc thiếu ngữ cảnh dài thì không đoán bừa mà giữ đủ ngữ cảnh để Swarm External API / FreeLLMAPI xử lý.'
  }
];

function slugifySkillName(raw) {
  const ascii = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (ascii || 'skill').slice(0, 48);
}

function cleanShortText(raw, maxLen) {
  return String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function normalizeTriggerKeywords(raw) {
  const arr = Array.isArray(raw)
    ? raw
    : String(raw || '').split(/[,;\n]+/);
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const clean = cleanShortText(item, 48).toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 20) break;
  }
  return out;
}

function normalizePriority(raw) {
  const p = String(raw || 'high').trim().toLowerCase();
  if (p === 'always' || p === 'high' || p === 'normal') return p;
  return 'high';
}

function normalizeScope(rawScope, rawProjectKey = '') {
  const s = String(rawScope || 'global').trim().toLowerCase();
  const pk = cleanShortText(rawProjectKey, 160);
  if (s === 'project' && pk && pk !== '__global__') {
    return { scope: 'project', projectKey: pk };
  }
  return { scope: 'global', projectKey: '' };
}

export function parseMarkdownSkillOrRule(rawMarkdown, { kind = 'skill', filename = '' } = {}) {
  const text = String(rawMarkdown || '').replace(/\r\n/g, '\n');
  let frontmatter = {};
  let body = text;

  const fmMatch = text.match(/^---\s*\n([\s\S]*?)\n---\s*(?:\n([\s\S]*))?$/);
  if (fmMatch) {
    body = fmMatch[2] || '';
    for (const line of fmMatch[1].split('\n')) {
      const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
      if (!kv) continue;
      const k = kv[1].trim().toLowerCase();
      let v = kv[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      frontmatter[k] = v;
    }
  }

  let headingTitle = '';
  const bodyLines = body.split('\n');
  if (bodyLines[0] && /^#\s+(.+)$/.test(bodyLines[0].trim())) {
    headingTitle = bodyLines[0].trim().replace(/^#\s+/, '').trim();
    body = bodyLines.slice(1).join('\n');
  }

  const baseFilename = String(filename || '')
    .split(/[\\/]/)
    .pop()
    .replace(/\.(?:md|txt)$/i, '')
    .replace(/^skill$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();

  const name = cleanShortText(
    frontmatter.name || headingTitle || baseFilename || (kind === 'rule' ? 'Rule tùy chỉnh' : 'Skill tùy chỉnh'),
    SKILL_RULE_LIMITS.maxNameChars
  );
  const description = cleanShortText(frontmatter.description || frontmatter.desc || '', SKILL_RULE_LIMITS.maxDescChars);
  const icon = cleanShortText(frontmatter.icon || (kind === 'rule' ? '🛡️' : '⚡'), 8) || (kind === 'rule' ? '🛡️' : '⚡');
  const priority = normalizePriority(frontmatter.priority || 'high');

  let rawTriggers = frontmatter.triggers || frontmatter.keywords || '';
  if (rawTriggers.startsWith('[') && rawTriggers.endsWith(']')) {
    rawTriggers = rawTriggers.slice(1, -1).replace(/["']/g, '');
  }
  const triggerKeywords = normalizeTriggerKeywords(rawTriggers);
  const content = body.trim().slice(0, SKILL_RULE_LIMITS.maxContentChars);

  return {
    name,
    description,
    icon,
    triggerKeywords,
    priority,
    content
  };
}

export class LocalAiSkillManager {
  constructor({ dataDir = DATA_DIR } = {}) {
    this.dataDir = dataDir || DATA_DIR;
    this.statePath = path.join(this.dataDir, 'local-ai-skills.json');
    this.state = this._loadState();
  }

  _loadState() {
    try {
      if (!fs.existsSync(this.statePath)) {
        return { skills: [], rules: [], projectProfiles: {}, seededPacks: [] };
      }
      const raw = fs.readFileSync(this.statePath, 'utf8');
      const parsed = JSON.parse(raw || '{}');
      return {
        skills: Array.isArray(parsed.skills) ? parsed.skills : [],
        rules: Array.isArray(parsed.rules) ? parsed.rules : [],
        projectProfiles: parsed.projectProfiles && typeof parsed.projectProfiles === 'object' && !Array.isArray(parsed.projectProfiles)
          ? parsed.projectProfiles
          : {},
        seededPacks: Array.isArray(parsed.seededPacks) ? parsed.seededPacks : []
      };
    } catch {
      return { skills: [], rules: [], projectProfiles: {}, seededPacks: [] };
    }
  }

  _normalizeProfileKey(workspaceKey = '') {
    const k = cleanShortText(workspaceKey, 160);
    return !k || k === '__global__' ? '__global__' : k;
  }

  _sanitizeProfile(raw = {}, key = '__global__') {
    const h = raw?.harness && typeof raw.harness === 'object' ? raw.harness : {};
    const rawProtected = h.protectedPaths !== undefined ? h.protectedPaths : raw.protectedPaths;
    const protectedPaths = Array.isArray(rawProtected)
      ? rawProtected.map((p) => cleanShortText(p, 120)).filter(Boolean).slice(0, 30)
      : (typeof rawProtected === 'string'
        ? rawProtected.split(/[,\n]+/).map((p) => cleanShortText(p, 120)).filter(Boolean).slice(0, 30)
        : []);
    const rawRepairs = h.maxRepairRounds ?? raw.maxRepairRounds;
    const maxRepairRounds = rawRepairs !== undefined && rawRepairs !== ''
      ? Math.max(0, Math.min(5, Math.round(Number(rawRepairs) || 0)))
      : 2;
    const rawCtx = h.preferredNumCtx ?? raw.preferredNumCtx;
    const nCtx = Number(rawCtx) || 0;
    const preferredNumCtx = nCtx === 0 ? 0 : (nCtx >= 1024 && nCtx <= 1048576 ? Math.round(nCtx) : 0);
    const rawEngine = cleanShortText(h.preferredEngine ?? raw.preferredEngine ?? 'auto', 40).toLowerCase();
    const preferredEngine = ['auto', 'local-ai', 'auto-rotate', 'external-api'].includes(rawEngine) ? rawEngine : 'auto';
    return {
      workspaceKey: key,
      harness: {
        stackLabel: cleanShortText(h.stackLabel ?? raw.stackLabel ?? '', 80),
        testCommand: cleanShortText(h.testCommand ?? raw.testCommand ?? '', 260),
        buildCommand: cleanShortText(h.buildCommand ?? raw.buildCommand ?? '', 260),
        lintCommand: cleanShortText(h.lintCommand ?? raw.lintCommand ?? '', 260),
        verifyChecklist: String(h.verifyChecklist ?? raw.verifyChecklist ?? '').trim().slice(0, 6000),
        autoVerify: h.autoVerify !== undefined ? Boolean(h.autoVerify) : (raw.autoVerify !== undefined ? Boolean(raw.autoVerify) : true),
        worktreeIsolation: h.worktreeIsolation !== undefined ? Boolean(h.worktreeIsolation) : (raw.worktreeIsolation !== undefined ? Boolean(raw.worktreeIsolation) : true),
        seedUpstreamPatches: h.seedUpstreamPatches !== undefined ? Boolean(h.seedUpstreamPatches) : (raw.seedUpstreamPatches !== undefined ? Boolean(raw.seedUpstreamPatches) : true),
        maxRepairRounds,
        protectedPaths,
        preferredEngine,
        preferredModel: cleanShortText(h.preferredModel ?? raw.preferredModel ?? '', 120),
        preferredNumCtx,
        obsidianSync: h.obsidianSync !== undefined ? Boolean(h.obsidianSync) : (raw.obsidianSync !== undefined ? Boolean(raw.obsidianSync) : true)
      },
      userNotes: String(raw?.userNotes ?? '').trim().slice(0, SKILL_RULE_LIMITS.maxContentChars),
      includeMatrixInPrompt: raw?.includeMatrixInPrompt !== undefined ? Boolean(raw.includeMatrixInPrompt) : true,
      cachedMatrixSummary: String(raw?.cachedMatrixSummary ?? '').trim().slice(0, 4096),
      updatedAt: raw?.updatedAt || null
    };
  }

  getProjectProfile(workspaceKey = '') {
    if (!this.state.projectProfiles || typeof this.state.projectProfiles !== 'object') {
      this.state.projectProfiles = {};
    }
    const key = this._normalizeProfileKey(workspaceKey);
    return this._sanitizeProfile(this.state.projectProfiles[key] || {}, key);
  }

  upsertProjectProfile(workspaceKey = '', payload = {}) {
    if (!this.state.projectProfiles || typeof this.state.projectProfiles !== 'object') {
      this.state.projectProfiles = {};
    }
    const key = this._normalizeProfileKey(workspaceKey);
    const prev = this.getProjectProfile(key);
    const next = this._sanitizeProfile({
      harness: {
        ...prev.harness,
        ...(payload.harness && typeof payload.harness === 'object' ? payload.harness : {}),
        ...(payload.stackLabel !== undefined ? { stackLabel: payload.stackLabel } : {}),
        ...(payload.testCommand !== undefined ? { testCommand: payload.testCommand } : {}),
        ...(payload.buildCommand !== undefined ? { buildCommand: payload.buildCommand } : {}),
        ...(payload.lintCommand !== undefined ? { lintCommand: payload.lintCommand } : {}),
        ...(payload.verifyChecklist !== undefined ? { verifyChecklist: payload.verifyChecklist } : {}),
        ...(payload.autoVerify !== undefined ? { autoVerify: payload.autoVerify } : {}),
        ...(payload.worktreeIsolation !== undefined ? { worktreeIsolation: payload.worktreeIsolation } : {}),
        ...(payload.seedUpstreamPatches !== undefined ? { seedUpstreamPatches: payload.seedUpstreamPatches } : {}),
        ...(payload.maxRepairRounds !== undefined ? { maxRepairRounds: payload.maxRepairRounds } : {}),
        ...(payload.protectedPaths !== undefined ? { protectedPaths: payload.protectedPaths } : {}),
        ...(payload.preferredEngine !== undefined ? { preferredEngine: payload.preferredEngine } : {}),
        ...(payload.preferredModel !== undefined ? { preferredModel: payload.preferredModel } : {}),
        ...(payload.preferredNumCtx !== undefined ? { preferredNumCtx: payload.preferredNumCtx } : {}),
        ...(payload.obsidianSync !== undefined ? { obsidianSync: payload.obsidianSync } : {})
      },
      userNotes: payload.userNotes !== undefined ? payload.userNotes : prev.userNotes,
      includeMatrixInPrompt: payload.includeMatrixInPrompt !== undefined ? payload.includeMatrixInPrompt : prev.includeMatrixInPrompt,
      cachedMatrixSummary: prev.cachedMatrixSummary,
      updatedAt: new Date().toISOString()
    }, key);
    this.state.projectProfiles[key] = next;
    this._saveState();
    return next;
  }

  autoAllocateProjectHarness(workspaceKey = '', projectPath = '', { force = false } = {}) {
    const key = this._normalizeProfileKey(workspaceKey);
    const rec = detectProjectHarnessRecommendation(projectPath);
    const existing = this.getProjectProfile(key);
    const h = existing.harness || {};
    const hasCustom = Boolean(existing.updatedAt);
    const merged = force || !hasCustom
      ? rec
      : {
          stackLabel: h.stackLabel || rec.stackLabel,
          testCommand: h.testCommand || rec.testCommand,
          buildCommand: h.buildCommand || rec.buildCommand,
          lintCommand: h.lintCommand || rec.lintCommand,
          verifyChecklist: h.verifyChecklist || rec.verifyChecklist,
          autoVerify: h.autoVerify !== undefined ? h.autoVerify : rec.autoVerify,
          worktreeIsolation: h.worktreeIsolation !== undefined ? h.worktreeIsolation : rec.worktreeIsolation,
          seedUpstreamPatches: h.seedUpstreamPatches !== undefined ? h.seedUpstreamPatches : rec.seedUpstreamPatches,
          maxRepairRounds: h.maxRepairRounds ?? rec.maxRepairRounds,
          protectedPaths: Array.isArray(h.protectedPaths) && h.protectedPaths.length > 0 ? h.protectedPaths : rec.protectedPaths,
          preferredEngine: h.preferredEngine && h.preferredEngine !== 'auto' ? h.preferredEngine : rec.preferredEngine,
          preferredModel: h.preferredModel || rec.preferredModel,
          preferredNumCtx: h.preferredNumCtx || rec.preferredNumCtx,
          obsidianSync: h.obsidianSync !== undefined ? h.obsidianSync : rec.obsidianSync
        };
    const saved = this.upsertProjectProfile(key, { harness: merged });
    return { ok: true, workspaceKey: key, recommendation: rec, profile: saved };
  }

  updateCachedMatrixSummary(workspaceKey = '', promptSummary = '') {
    if (!this.state.projectProfiles || typeof this.state.projectProfiles !== 'object') {
      this.state.projectProfiles = {};
    }
    const key = this._normalizeProfileKey(workspaceKey);
    if (key === '__global__') return null;
    const prev = this.getProjectProfile(key);
    const cleanSummary = String(promptSummary || '').trim().slice(0, 4096);
    if (prev.cachedMatrixSummary === cleanSummary) return prev;
    const next = {
      ...prev,
      cachedMatrixSummary: cleanSummary,
      updatedAt: prev.updatedAt || new Date().toISOString()
    };
    this.state.projectProfiles[key] = next;
    this._saveState();
    return next;
  }

  autoAllocateProjectHarness(workspaceKey = '', projectPath = '', { force = false } = {}) {
    const key = this._normalizeProfileKey(workspaceKey);
    const rec = detectProjectHarnessRecommendation(projectPath);
    const existing = this.getProjectProfile(key);
    const h = existing.harness || {};
    const hasCustom = Boolean(existing.updatedAt);
    const merged = force || !hasCustom
      ? rec
      : {
          stackLabel: h.stackLabel || rec.stackLabel,
          testCommand: h.testCommand || rec.testCommand,
          buildCommand: h.buildCommand || rec.buildCommand,
          lintCommand: h.lintCommand || rec.lintCommand,
          verifyChecklist: h.verifyChecklist || rec.verifyChecklist,
          autoVerify: h.autoVerify !== undefined ? h.autoVerify : rec.autoVerify,
          worktreeIsolation: h.worktreeIsolation !== undefined ? h.worktreeIsolation : rec.worktreeIsolation,
          seedUpstreamPatches: h.seedUpstreamPatches !== undefined ? h.seedUpstreamPatches : rec.seedUpstreamPatches,
          maxRepairRounds: h.maxRepairRounds ?? rec.maxRepairRounds,
          protectedPaths: Array.isArray(h.protectedPaths) && h.protectedPaths.length > 0 ? h.protectedPaths : rec.protectedPaths,
          preferredEngine: h.preferredEngine && h.preferredEngine !== 'auto' ? h.preferredEngine : rec.preferredEngine,
          preferredModel: h.preferredModel || rec.preferredModel,
          preferredNumCtx: h.preferredNumCtx || rec.preferredNumCtx,
          obsidianSync: h.obsidianSync !== undefined ? h.obsidianSync : rec.obsidianSync
        };
    const saved = this.upsertProjectProfile(key, { harness: merged });
    return { ok: true, workspaceKey: key, recommendation: rec, profile: saved };
  }

  _saveState() {
    if (this.dataDir === DATA_DIR) ensureDataDir();
    else fs.mkdirSync(this.dataDir, { recursive: true });
    const tmpPath = `${this.statePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.statePath);
  }

  _matchesScope(item, workspaceKey = '') {
    if (!item || !item.enabled) return false;
    if (item.scope !== 'project') return true;
    const ws = cleanShortText(workspaceKey, 160);
    return Boolean(ws && ws !== '__global__' && item.projectKey === ws);
  }

  getPublicState({ workspaceKey = '' } = {}) {
    const activeSkills = this.state.skills.filter((s) => this._matchesScope(s, workspaceKey)).length;
    const activeRules = this.state.rules.filter((r) => this._matchesScope(r, workspaceKey)).length;
    const profile = this.getProjectProfile(workspaceKey);
    const globalProfile = this.getProjectProfile('__global__');
    const hasHarness = Boolean(
      profile.harness.testCommand ||
      profile.harness.buildCommand ||
      profile.harness.lintCommand ||
      profile.harness.verifyChecklist ||
      globalProfile.harness.testCommand ||
      globalProfile.harness.buildCommand ||
      globalProfile.harness.lintCommand ||
      globalProfile.harness.verifyChecklist
    );
    const hasUserNotes = Boolean(profile.userNotes || globalProfile.userNotes);
    return {
      ok: true,
      skills: this.state.skills,
      rules: this.state.rules,
      profile,
      globalProfile,
      templates: {
        skills: BUILTIN_SKILL_TEMPLATES,
        rules: BUILTIN_RULE_TEMPLATES
      },
      activeCounts: {
        skills: activeSkills,
        rules: activeRules,
        hasHarness,
        hasUserNotes,
        total: activeSkills + activeRules + (hasHarness ? 1 : 0) + (hasUserNotes ? 1 : 0)
      }
    };
  }

  upsertSkill(payload = {}) {
    const cleanId = cleanShortText(payload.id, 80);
    const name = cleanShortText(payload.name, SKILL_RULE_LIMITS.maxNameChars);
    const content = String(payload.content || '').trim().slice(0, SKILL_RULE_LIMITS.maxContentChars);
    if (!name) throw new Error('Vui lòng nhập tên Skill.');
    if (!content) throw new Error('Vui lòng nhập nội dung hướng dẫn cho Skill.');

    const existingIdx = cleanId ? this.state.skills.findIndex((s) => s.id === cleanId) : -1;
    if (existingIdx === -1 && this.state.skills.length >= SKILL_RULE_LIMITS.maxSkills) {
      throw new Error(`Đã đạt giới hạn tối đa ${SKILL_RULE_LIMITS.maxSkills} Skill.`);
    }

    const { scope, projectKey } = normalizeScope(payload.scope, payload.projectKey);
    const now = new Date().toISOString();
    const prev = existingIdx >= 0 ? this.state.skills[existingIdx] : null;
    const id = prev?.id || (cleanId || `skill-${crypto.randomBytes(5).toString('hex')}`);

    const entry = {
      id,
      name,
      slug: slugifySkillName(payload.slug || name),
      icon: cleanShortText(payload.icon || prev?.icon || '⚡', 8) || '⚡',
      description: cleanShortText(payload.description ?? prev?.description ?? '', SKILL_RULE_LIMITS.maxDescChars),
      triggerKeywords: normalizeTriggerKeywords(payload.triggerKeywords ?? payload.triggers ?? prev?.triggerKeywords ?? []),
      content,
      scope,
      projectKey,
      enabled: payload.enabled !== undefined ? Boolean(payload.enabled) : (prev ? Boolean(prev.enabled) : true),
      builtinTemplateId: cleanShortText(payload.builtinTemplateId ?? prev?.builtinTemplateId ?? '', 80),
      sourceType: cleanShortText(payload.sourceType ?? prev?.sourceType ?? (payload.builtinTemplateId ? 'builtin' : 'custom'), 24) || 'custom',
      sourceRepo: cleanShortText(payload.sourceRepo ?? prev?.sourceRepo ?? '', 120),
      sourceRawUrl: cleanShortText(payload.sourceRawUrl ?? prev?.sourceRawUrl ?? '', 300),
      version: cleanShortText(payload.version ?? prev?.version ?? '1.0.0', 32),
      contentHash: cleanShortText(payload.contentHash || computeContentHash(content), 32),
      lastCheckedAt: payload.lastCheckedAt !== undefined ? payload.lastCheckedAt : (prev?.lastCheckedAt || null),
      lastSyncedAt: payload.lastSyncedAt !== undefined ? payload.lastSyncedAt : (prev?.lastSyncedAt || null),
      updateAvailable: payload.updateAvailable !== undefined ? Boolean(payload.updateAvailable) : Boolean(prev?.updateAvailable),
      createdAt: prev?.createdAt || now,
      updatedAt: now
    };

    if (existingIdx >= 0) this.state.skills[existingIdx] = entry;
    else this.state.skills.unshift(entry);
    this._saveState();
    return entry;
  }

  toggleSkill(id, enabled) {
    const cleanId = cleanShortText(id, 80);
    const item = this.state.skills.find((s) => s.id === cleanId);
    if (!item) throw new Error('Không tìm thấy Skill.');
    item.enabled = enabled !== undefined ? Boolean(enabled) : !item.enabled;
    item.updatedAt = new Date().toISOString();
    this._saveState();
    return item;
  }

  deleteSkill(id) {
    const cleanId = cleanShortText(id, 80);
    const before = this.state.skills.length;
    this.state.skills = this.state.skills.filter((s) => s.id !== cleanId);
    if (this.state.skills.length === before) throw new Error('Không tìm thấy Skill để xóa.');
    this._saveState();
    return { ok: true, id: cleanId };
  }

  upsertRule(payload = {}) {
    const cleanId = cleanShortText(payload.id, 80);
    const name = cleanShortText(payload.name, SKILL_RULE_LIMITS.maxNameChars);
    const content = String(payload.content || '').trim().slice(0, SKILL_RULE_LIMITS.maxContentChars);
    if (!name) throw new Error('Vui lòng nhập tên Rule.');
    if (!content) throw new Error('Vui lòng nhập nội dung quy tắc (Rule).');

    const existingIdx = cleanId ? this.state.rules.findIndex((r) => r.id === cleanId) : -1;
    if (existingIdx === -1 && this.state.rules.length >= SKILL_RULE_LIMITS.maxRules) {
      throw new Error(`Đã đạt giới hạn tối đa ${SKILL_RULE_LIMITS.maxRules} Rule.`);
    }

    const { scope, projectKey } = normalizeScope(payload.scope, payload.projectKey);
    const now = new Date().toISOString();
    const prev = existingIdx >= 0 ? this.state.rules[existingIdx] : null;
    const id = prev?.id || (cleanId || `rule-${crypto.randomBytes(5).toString('hex')}`);

    const entry = {
      id,
      name,
      icon: cleanShortText(payload.icon || prev?.icon || '🛡️', 8) || '🛡️',
      priority: normalizePriority(payload.priority ?? prev?.priority ?? 'high'),
      content,
      scope,
      projectKey,
      enabled: payload.enabled !== undefined ? Boolean(payload.enabled) : (prev ? Boolean(prev.enabled) : true),
      builtinTemplateId: cleanShortText(payload.builtinTemplateId ?? prev?.builtinTemplateId ?? '', 80),
      createdAt: prev?.createdAt || now,
      updatedAt: now
    };

    if (existingIdx >= 0) this.state.rules[existingIdx] = entry;
    else this.state.rules.unshift(entry);
    this._saveState();
    return entry;
  }

  toggleRule(id, enabled) {
    const cleanId = cleanShortText(id, 80);
    const item = this.state.rules.find((r) => r.id === cleanId);
    if (!item) throw new Error('Không tìm thấy Rule.');
    item.enabled = enabled !== undefined ? Boolean(enabled) : !item.enabled;
    item.updatedAt = new Date().toISOString();
    this._saveState();
    return item;
  }

  deleteRule(id) {
    const cleanId = cleanShortText(id, 80);
    const before = this.state.rules.length;
    this.state.rules = this.state.rules.filter((r) => r.id !== cleanId);
    if (this.state.rules.length === before) throw new Error('Không tìm thấy Rule để xóa.');
    this._saveState();
    return { ok: true, id: cleanId };
  }

  installTemplate(kind, templateId, { scope = 'global', projectKey = '' } = {}) {
    const cleanKind = String(kind || '').toLowerCase() === 'rule' ? 'rule' : 'skill';
    const normScope = normalizeScope(scope, projectKey);
    if (cleanKind === 'rule') {
      const tpl = [...BUILTIN_RULE_TEMPLATES, ...EXECUTION_GUARD_RULE_TEMPLATES].find((t) => t.id === templateId);
      if (!tpl) throw new Error(`Không tìm thấy mẫu Rule "${templateId}".`);
      const existing = this.state.rules.find(
        (r) => r.builtinTemplateId === tpl.id && r.scope === normScope.scope && r.projectKey === normScope.projectKey
      );
      return this.upsertRule({
        id: existing?.id || '',
        name: tpl.name,
        icon: tpl.icon,
        priority: tpl.priority,
        content: tpl.content,
        scope: normScope.scope,
        projectKey: normScope.projectKey,
        builtinTemplateId: tpl.id,
        enabled: true
      });
    }

    const tpl = [...BUILTIN_SKILL_TEMPLATES, ...EXECUTION_GUARD_SKILL_TEMPLATES].find((t) => t.id === templateId);
    if (!tpl) throw new Error(`Không tìm thấy mẫu Skill "${templateId}".`);
    const existing = this.state.skills.find(
      (s) => s.builtinTemplateId === tpl.id && s.scope === normScope.scope && s.projectKey === normScope.projectKey
    );
    return this.upsertSkill({
      id: existing?.id || '',
      name: tpl.name,
      icon: tpl.icon,
      description: tpl.description,
      triggerKeywords: tpl.triggerKeywords,
      content: tpl.content,
      scope: normScope.scope,
      projectKey: normScope.projectKey,
      builtinTemplateId: tpl.id,
      sourceType: tpl.sourceRepo ? 'github' : 'builtin',
      sourceRepo: tpl.sourceRepo || '',
      sourceRawUrl: tpl.sourceRawUrl || '',
      version: tpl.version || '1.0.0',
      contentHash: computeContentHash(tpl.content),
      lastSyncedAt: new Date().toISOString(),
      updateAvailable: false,
      enabled: true
    });
  }

  ensureDefaultCommunitySkills({
    packId = 'community-pack-v1',
    templateIds = DEFAULT_COMMUNITY_SKILL_IDS
  } = {}) {
    if (!Array.isArray(this.state.seededPacks)) this.state.seededPacks = [];
    if (this.state.seededPacks.includes(packId)) {
      return { ok: true, alreadySeeded: true, installedCount: 0, items: [] };
    }
    const items = [];
    for (const tplId of templateIds) {
      const exists = this.state.skills.some((s) => s.builtinTemplateId === tplId && s.scope === 'global');
      if (!exists && BUILTIN_SKILL_TEMPLATES.some((t) => t.id === tplId)) {
        items.push(this.installTemplate('skill', tplId, { scope: 'global' }));
      }
    }
    this.state.seededPacks.push(packId);
    this._saveState();
    return { ok: true, alreadySeeded: false, installedCount: items.length, items };
  }

  ensureDefaultExecutionSkillsAndRules({ packId = 'execution-guard-pack-v1' } = {}) {
    if (!Array.isArray(this.state.seededPacks)) this.state.seededPacks = [];
    if (this.state.seededPacks.includes(packId)) {
      return { ok: true, alreadySeeded: true, installedSkills: 0, installedRules: 0, items: [] };
    }
    const items = [];
    let installedSkills = 0;
    let installedRules = 0;
    for (const tpl of EXECUTION_GUARD_SKILL_TEMPLATES) {
      const exists = this.state.skills.some((s) => s.builtinTemplateId === tpl.id && s.scope === 'global');
      if (!exists) {
        items.push(this.installTemplate('skill', tpl.id, { scope: 'global' }));
        installedSkills += 1;
      }
    }
    for (const tpl of EXECUTION_GUARD_RULE_TEMPLATES) {
      const exists = this.state.rules.some((r) => r.builtinTemplateId === tpl.id && r.scope === 'global');
      if (!exists) {
        items.push(this.installTemplate('rule', tpl.id, { scope: 'global' }));
        installedRules += 1;
      }
    }
    this.state.seededPacks.push(packId);
    this._saveState();
    return { ok: true, alreadySeeded: false, installedSkills, installedRules, items };
  }

  installPack(templateIds = DEFAULT_COMMUNITY_SKILL_IDS, { scope = 'global', projectKey = '' } = {}) {
    const ids = Array.isArray(templateIds) && templateIds.length > 0 ? templateIds : DEFAULT_COMMUNITY_SKILL_IDS;
    const items = [];
    for (const tplId of ids) {
      if (BUILTIN_SKILL_TEMPLATES.some((t) => t.id === tplId)) {
        items.push(this.installTemplate('skill', tplId, { scope, projectKey }));
      }
    }
    return { ok: true, installedCount: items.length, items };
  }

  _isCatalogItemInstalled(item) {
    const raw = String(item?.sourceRawUrl || '').trim();
    const id = String(item?.id || '').trim();
    const repo = String(item?.sourceRepo || '').toLowerCase();
    return this.state.skills.some((s) =>
      (id && s.builtinTemplateId === id)
      || (raw && s.sourceRawUrl === raw)
      || (repo && !raw && String(s.sourceRepo || '').toLowerCase() === repo)
    );
  }

  async discoverSkills({ query = '', category = 'all', includeGithub = true, fetchFn = fetch } = {}) {
    const q = cleanShortText(query, 100).toLowerCase();
    const cat = cleanShortText(category || 'all', 32).toLowerCase();

    const mergedCatalog = [];
    const seenIds = new Set();
    for (const item of COMMUNITY_SKILL_CATALOG) {
      seenIds.add(item.id);
      mergedCatalog.push({ ...item, source: 'curated' });
    }
    for (const tpl of BUILTIN_SKILL_TEMPLATES) {
      if (seenIds.has(tpl.id)) continue;
      seenIds.add(tpl.id);
      mergedCatalog.push({ ...tpl, category: tpl.category || 'core', tags: tpl.triggerKeywords || [], source: 'builtin' });
    }

    const catalogItems = mergedCatalog
      .filter((item) => {
        if (cat && cat !== 'all' && String(item.category || '').toLowerCase() !== cat) return false;
        if (!q) return true;
        const hay = [
          item.name,
          item.description,
          item.category,
          item.sourceRepo,
          ...(item.triggerKeywords || []),
          ...(item.tags || [])
        ].join(' ').toLowerCase();
        return hay.includes(q);
      })
      .map((item) => ({
        id: item.id,
        name: item.name,
        icon: item.icon || '⚡',
        category: item.category || 'general',
        description: item.description || '',
        triggerKeywords: item.triggerKeywords || [],
        sourceRepo: item.sourceRepo || '',
        sourceRawUrl: item.sourceRawUrl || '',
        version: item.version || '1.0.0',
        tags: item.tags || [],
        source: item.source,
        installed: this._isCatalogItemInstalled(item)
      }));

    const githubItems = [];
    let githubError = '';
    if (includeGithub && q.length >= 2 && typeof fetchFn === 'function') {
      try {
        const searchUrl = `https://api.github.com/search/repositories?q=${encodeURIComponent(`${q} SKILL.md`)}&sort=stars&per_page=8`;
        const res = await fetchFn(searchUrl, {
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'TunLink-SkillForge' },
          signal: AbortSignal.timeout(4500)
        });
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          const knownRepos = new Set(catalogItems.map((c) => String(c.sourceRepo || '').toLowerCase()).filter(Boolean));
          for (const repo of (Array.isArray(data?.items) ? data.items : [])) {
            const fullName = cleanShortText(repo?.full_name || '', 120);
            if (!fullName || knownRepos.has(fullName.toLowerCase())) continue;
            knownRepos.add(fullName.toLowerCase());
            const branch = cleanShortText(repo?.default_branch || 'main', 60) || 'main';
            const repoName = fullName.split('/')[1] || fullName;
            githubItems.push({
              id: `gh-${slugifySkillName(fullName)}`,
              name: fullName,
              icon: '🐙',
              category: 'github',
              description: cleanShortText(repo?.description || 'Skill trên GitHub repository', SKILL_RULE_LIMITS.maxDescChars),
              triggerKeywords: Array.isArray(repo?.topics) ? repo.topics.slice(0, 6) : [],
              sourceRepo: fullName,
              sourceRawUrl: `https://raw.githubusercontent.com/${fullName}/${branch}/SKILL.md`,
              version: branch,
              tags: ['github', ...(Array.isArray(repo?.topics) ? repo.topics.slice(0, 3) : [])],
              stars: Number(repo?.stargazers_count) || 0,
              htmlUrl: repo?.html_url || `https://github.com/${fullName}`,
              source: 'github',
              installed: this._isCatalogItemInstalled({ sourceRepo: fullName })
            });
          }
        } else {
          githubError = `GitHub HTTP ${res.status}`;
        }
      } catch (err) {
        githubError = err?.message || 'Không kết nối được GitHub Search API';
      }
    }

    return {
      ok: true,
      query: q,
      category: cat,
      items: [...catalogItems, ...githubItems],
      catalogCount: catalogItems.length,
      githubCount: githubItems.length,
      ...(githubError ? { githubError } : {})
    };
  }

  async _fetchRawSkillText(candidateUrls = [], { repo = '', fetchFn = fetch } = {}) {
    const tried = [];
    for (const url of candidateUrls) {
      tried.push(url);
      try {
        const res = await fetchFn(url, {
          headers: { 'User-Agent': 'TunLink-SkillForge' },
          signal: AbortSignal.timeout(8000)
        });
        if (!res.ok) continue;
        const text = await res.text();
        if (text && text.trim().length > 0) {
          return { text: text.slice(0, 128 * 1024), resolvedUrl: url };
        }
      } catch {}
    }

    // If bare owner/repo didn't match root paths, inspect repo git tree API for any SKILL.md
    if (repo && typeof fetchFn === 'function') {
      for (const branch of ['main', 'master']) {
        try {
          const treeRes = await fetchFn(`https://api.github.com/repos/${repo}/git/trees/${branch}?recursive=1`, {
            headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'TunLink-SkillForge' },
            signal: AbortSignal.timeout(5000)
          });
          if (!treeRes.ok) continue;
          const treeData = await treeRes.json().catch(() => ({}));
          const skillEntry = (treeData?.tree || []).find((n) => n?.type === 'blob' && /(?:^|\/)SKILL\.md$/i.test(n.path));
          if (skillEntry?.path) {
            const rawUrl = `https://raw.githubusercontent.com/${repo}/${branch}/${skillEntry.path}`;
            const rawRes = await fetchFn(rawUrl, {
              headers: { 'User-Agent': 'TunLink-SkillForge' },
              signal: AbortSignal.timeout(8000)
            });
            if (rawRes.ok) {
              const text = await rawRes.text();
              if (text && text.trim().length > 0) {
                return { text: text.slice(0, 128 * 1024), resolvedUrl: rawUrl };
              }
            }
          }
        } catch {}
      }
    }

    const err = new Error(`Không tải được SKILL.md từ nguồn (${tried[0] || repo || 'remote'}).`);
    err.tried = tried;
    throw err;
  }

  async installRemoteSkill(payload = {}, { fetchFn = fetch } = {}) {
    const catalogId = cleanShortText(payload.catalogId || payload.templateId || '', 80);
    const catItem = catalogId
      ? (COMMUNITY_SKILL_CATALOG.find((c) => c.id === catalogId) || BUILTIN_SKILL_TEMPLATES.find((t) => t.id === catalogId))
      : null;

    const inputTarget = String(payload.url || payload.sourceRawUrl || payload.repo || catItem?.sourceRawUrl || '').trim();
    if (!inputTarget && catItem) {
      const item = this.installTemplate('skill', catItem.id, {
        scope: payload.scope || 'global',
        projectKey: payload.projectKey || ''
      });
      return { ok: true, item, fetchedLive: false };
    }

    const norm = normalizeRemoteSkillUrl(inputTarget);
    const candidateUrls = catItem?.sourceRawUrl ? [catItem.sourceRawUrl] : norm.candidateRawUrls;

    let rawText = '';
    let resolvedUrl = norm.rawUrl;
    let fetchedLive = false;
    try {
      const fetched = await this._fetchRawSkillText(candidateUrls, {
        repo: payload.url || payload.repo ? norm.repo : '',
        fetchFn
      });
      rawText = fetched.text;
      resolvedUrl = fetched.resolvedUrl;
      fetchedLive = true;
    } catch (err) {
      if (catItem?.content) {
        rawText = catItem.content;
      } else {
        throw err;
      }
    }

    const parsed = parseMarkdownSkillOrRule(rawText, { kind: 'skill', filename: resolvedUrl });
    const content = parsed.content || String(rawText || '').trim().slice(0, SKILL_RULE_LIMITS.maxContentChars);
    if (!content) throw new Error('File SKILL.md không có nội dung.');

    const normScope = normalizeScope(payload.scope || 'global', payload.projectKey || '');
    const existing = this.state.skills.find((s) =>
      ((catItem?.id && s.builtinTemplateId === catItem.id)
      || (resolvedUrl && s.sourceRawUrl === resolvedUrl))
      && s.scope === normScope.scope
      && s.projectKey === normScope.projectKey
    );

    const now = new Date().toISOString();
    const item = this.upsertSkill({
      id: existing?.id || '',
      name: payload.name || catItem?.name || parsed.name || norm.repo || 'Remote Skill',
      icon: payload.icon || catItem?.icon || parsed.icon || '⚡',
      description: catItem?.description || parsed.description || (norm.repo ? `Cài từ GitHub (${norm.repo})` : ''),
      triggerKeywords: (parsed.triggerKeywords?.length ? parsed.triggerKeywords : null) || catItem?.triggerKeywords || [],
      content,
      scope: normScope.scope,
      projectKey: normScope.projectKey,
      builtinTemplateId: catItem?.id || existing?.builtinTemplateId || '',
      sourceType: 'github',
      sourceRepo: catItem?.sourceRepo || norm.repo || '',
      sourceRawUrl: resolvedUrl,
      version: payload.version || catItem?.version || 'latest',
      contentHash: computeContentHash(content),
      lastCheckedAt: now,
      lastSyncedAt: now,
      updateAvailable: false,
      enabled: existing ? existing.enabled : true
    });

    return { ok: true, item, fetchedLive, resolvedUrl };
  }

  async checkSkillUpdates({ fetchFn = fetch } = {}) {
    const now = new Date().toISOString();
    let checkedCount = 0;
    let updatesAvailable = 0;
    const items = [];

    for (const skill of this.state.skills) {
      const localHash = skill.contentHash || computeContentHash(skill.content);
      if (skill.sourceRawUrl && typeof fetchFn === 'function') {
        checkedCount += 1;
        try {
          const norm = normalizeRemoteSkillUrl(skill.sourceRawUrl);
          const { text, resolvedUrl } = await this._fetchRawSkillText([norm.rawUrl], { fetchFn });
          const parsed = parseMarkdownSkillOrRule(text, { kind: 'skill', filename: resolvedUrl });
          const remoteContent = parsed.content || text.trim().slice(0, SKILL_RULE_LIMITS.maxContentChars);
          const remoteHash = computeContentHash(remoteContent);
          const hasUpdate = Boolean(remoteHash && remoteHash !== localHash);
          skill.contentHash = localHash;
          skill.lastCheckedAt = now;
          skill.updateAvailable = hasUpdate;
          if (hasUpdate) updatesAvailable += 1;
          items.push({
            id: skill.id,
            name: skill.name,
            status: hasUpdate ? 'update_available' : 'up_to_date',
            updateAvailable: hasUpdate,
            sourceRepo: skill.sourceRepo || '',
            localHash,
            remoteHash
          });
        } catch (err) {
          skill.lastCheckedAt = now;
          items.push({
            id: skill.id,
            name: skill.name,
            status: 'check_failed',
            updateAvailable: Boolean(skill.updateAvailable),
            error: err?.message || 'Lỗi kiểm tra nguồn GitHub'
          });
        }
      } else if (skill.builtinTemplateId) {
        checkedCount += 1;
        const tpl = BUILTIN_SKILL_TEMPLATES.find((t) => t.id === skill.builtinTemplateId);
        const remoteHash = tpl ? computeContentHash(tpl.content) : localHash;
        const hasUpdate = Boolean(tpl && remoteHash !== localHash);
        skill.contentHash = localHash;
        skill.lastCheckedAt = now;
        skill.updateAvailable = hasUpdate;
        if (hasUpdate) updatesAvailable += 1;
        items.push({
          id: skill.id,
          name: skill.name,
          status: hasUpdate ? 'update_available' : 'up_to_date',
          updateAvailable: hasUpdate,
          localHash,
          remoteHash
        });
      } else {
        items.push({
          id: skill.id,
          name: skill.name,
          status: 'local_only',
          updateAvailable: false
        });
      }
    }

    this._saveState();
    return {
      ok: true,
      checkedAt: now,
      checkedCount,
      updatesAvailable,
      items
    };
  }

  async updateSkill(id, { fetchFn = fetch } = {}) {
    const cleanId = cleanShortText(id, 80);
    const existing = this.state.skills.find((s) => s.id === cleanId);
    if (!existing) throw new Error('Không tìm thấy Skill để cập nhật.');

    const now = new Date().toISOString();
    const prevHash = existing.contentHash || computeContentHash(existing.content);

    if (existing.sourceRawUrl) {
      const norm = normalizeRemoteSkillUrl(existing.sourceRawUrl);
      const { text, resolvedUrl } = await this._fetchRawSkillText([norm.rawUrl], { fetchFn });
      const parsed = parseMarkdownSkillOrRule(text, { kind: 'skill', filename: resolvedUrl });
      const nextContent = parsed.content || text.trim().slice(0, SKILL_RULE_LIMITS.maxContentChars);
      const nextHash = computeContentHash(nextContent);
      const changed = nextHash !== prevHash;
      const item = this.upsertSkill({
        id: existing.id,
        name: existing.name,
        icon: existing.icon,
        description: parsed.description || existing.description,
        triggerKeywords: existing.triggerKeywords?.length ? existing.triggerKeywords : parsed.triggerKeywords,
        content: nextContent,
        scope: existing.scope,
        projectKey: existing.projectKey,
        enabled: existing.enabled,
        builtinTemplateId: existing.builtinTemplateId,
        sourceType: existing.sourceType || 'github',
        sourceRepo: existing.sourceRepo || norm.repo || '',
        sourceRawUrl: resolvedUrl,
        version: existing.version || 'latest',
        contentHash: nextHash,
        lastCheckedAt: now,
        lastSyncedAt: now,
        updateAvailable: false
      });
      return { ok: true, id: item.id, changed, item };
    }

    if (existing.builtinTemplateId) {
      const tpl = BUILTIN_SKILL_TEMPLATES.find((t) => t.id === existing.builtinTemplateId);
      if (!tpl) throw new Error('Không tìm thấy mẫu nội bộ để cập nhật.');
      const nextHash = computeContentHash(tpl.content);
      const changed = nextHash !== prevHash;
      const item = this.upsertSkill({
        id: existing.id,
        name: tpl.name,
        icon: tpl.icon,
        description: tpl.description,
        triggerKeywords: existing.triggerKeywords?.length ? existing.triggerKeywords : tpl.triggerKeywords,
        content: tpl.content,
        scope: existing.scope,
        projectKey: existing.projectKey,
        enabled: existing.enabled,
        builtinTemplateId: tpl.id,
        sourceType: tpl.sourceRepo ? 'github' : 'builtin',
        sourceRepo: tpl.sourceRepo || '',
        sourceRawUrl: tpl.sourceRawUrl || '',
        version: tpl.version || '1.0.0',
        contentHash: nextHash,
        lastCheckedAt: now,
        lastSyncedAt: now,
        updateAvailable: false
      });
      return { ok: true, id: item.id, changed, item };
    }

    return { ok: true, id: existing.id, changed: false, skipped: true, item: existing };
  }

  async updateAllSkills({ fetchFn = fetch } = {}) {
    let updatedCount = 0;
    let upToDateCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    const results = [];

    const ids = this.state.skills.map((s) => s.id);
    for (const id of ids) {
      const skill = this.state.skills.find((s) => s.id === id);
      if (!skill) continue;
      if (!skill.sourceRawUrl && !skill.builtinTemplateId) {
        skippedCount += 1;
        results.push({ id: skill.id, name: skill.name, status: 'skipped' });
        continue;
      }
      try {
        const res = await this.updateSkill(id, { fetchFn });
        if (res.changed) {
          updatedCount += 1;
          results.push({ id, name: skill.name, status: 'updated' });
        } else {
          upToDateCount += 1;
          results.push({ id, name: skill.name, status: 'up_to_date' });
        }
      } catch (err) {
        failedCount += 1;
        results.push({ id, name: skill.name, status: 'failed', error: err?.message || 'Lỗi cập nhật' });
      }
    }

    return {
      ok: true,
      updatedCount,
      upToDateCount,
      skippedCount,
      failedCount,
      results
    };
  }

  importMarkdown({ kind = 'skill', filename = '', content = '', scope = 'global', projectKey = '' } = {}) {
    const parsed = parseMarkdownSkillOrRule(content, { kind, filename });
    if (!parsed.content) {
      throw new Error('Nội dung file Markdown trống.');
    }
    if (String(kind || '').toLowerCase() === 'rule') {
      return this.upsertRule({
        name: parsed.name,
        icon: parsed.icon,
        priority: parsed.priority,
        content: parsed.content,
        scope,
        projectKey,
        enabled: true
      });
    }
    return this.upsertSkill({
      name: parsed.name,
      icon: parsed.icon,
      description: parsed.description,
      triggerKeywords: parsed.triggerKeywords,
      content: parsed.content,
      scope,
      projectKey,
      enabled: true
    });
  }

  getEffectiveHarness(workspaceKey = '') {
    const normKey = this._normalizeProfileKey(workspaceKey);
    const globalProfile = this.getProjectProfile('__global__');
    const projProfile = normKey !== '__global__' ? this.getProjectProfile(normKey) : null;
    const ph = projProfile?.harness || {};
    const gh = globalProfile.harness || {};
    const mergedProtected = Array.from(new Set([
      ...(Array.isArray(gh.protectedPaths) ? gh.protectedPaths : []),
      ...(Array.isArray(ph.protectedPaths) ? ph.protectedPaths : [])
    ]));
    return {
      stackLabel: ph.stackLabel || gh.stackLabel || '',
      testCommand: ph.testCommand || gh.testCommand || '',
      buildCommand: ph.buildCommand || gh.buildCommand || '',
      lintCommand: ph.lintCommand || gh.lintCommand || '',
      verifyChecklist: [gh.verifyChecklist, ph.verifyChecklist].filter(Boolean).join('\n'),
      autoVerify: projProfile ? ph.autoVerify !== false : gh.autoVerify !== false,
      worktreeIsolation: projProfile ? ph.worktreeIsolation !== false : gh.worktreeIsolation !== false,
      seedUpstreamPatches: projProfile ? ph.seedUpstreamPatches !== false : gh.seedUpstreamPatches !== false,
      maxRepairRounds: ph.maxRepairRounds ?? gh.maxRepairRounds ?? 2,
      protectedPaths: mergedProtected,
      preferredEngine: ph.preferredEngine && ph.preferredEngine !== 'auto' ? ph.preferredEngine : (gh.preferredEngine || 'auto'),
      preferredModel: ph.preferredModel || gh.preferredModel || '',
      preferredNumCtx: ph.preferredNumCtx || gh.preferredNumCtx || 0,
      obsidianSync: projProfile ? ph.obsidianSync !== false : gh.obsidianSync !== false
    };
  }

  buildPromptContext({ instruction = '', workspaceKey = '', maxChars = 7600, matrixSummary = '' } = {}) {
    const cap = Math.max(400, Number(maxChars) || 7600);
    const lowInst = String(instruction || '').toLowerCase();

    const priorityRank = { always: 0, high: 1, normal: 2 };
    const matchedRules = this.state.rules
      .filter((r) => this._matchesScope(r, workspaceKey))
      .sort((a, b) => (priorityRank[a.priority] ?? 2) - (priorityRank[b.priority] ?? 2));

    const matchedSkills = this.state.skills.filter((s) => {
      if (!this._matchesScope(s, workspaceKey)) return false;
      const kws = Array.isArray(s.triggerKeywords) ? s.triggerKeywords : [];
      if (kws.length === 0) return true;
      if (s.slug && new RegExp(`(?:^|\\s)\\/${s.slug}(?:$|\\s|[.,!?])`, 'i').test(lowInst)) return true;
      return kws.some((kw) => kw && lowInst.includes(String(kw).toLowerCase()));
    });

    const normKey = this._normalizeProfileKey(workspaceKey);
    const globalProfile = this.getProjectProfile('__global__');
    const projProfile = normKey !== '__global__' ? this.getProjectProfile(normKey) : null;

    const notesParts = [
      globalProfile.userNotes ? `[Toàn cục]\n${globalProfile.userNotes}` : '',
      projProfile?.userNotes ? `[Dự án hiện tại]\n${projProfile.userNotes}` : ''
    ].filter(Boolean);

    const activeHarness = this.getEffectiveHarness(workspaceKey);
    const harnessLines = [
      activeHarness.stackLabel ? `- Stack dự án: ${activeHarness.stackLabel}` : '',
      activeHarness.testCommand ? `- Lệnh Test: \`${activeHarness.testCommand}\`` : '',
      activeHarness.buildCommand ? `- Lệnh Build / Check: \`${activeHarness.buildCommand}\`` : '',
      activeHarness.lintCommand ? `- Lệnh Lint: \`${activeHarness.lintCommand}\`` : '',
      activeHarness.preferredEngine && activeHarness.preferredEngine !== 'auto'
        ? `- Engine ưu tiên: \`${activeHarness.preferredEngine}\`${activeHarness.preferredModel ? ` (${activeHarness.preferredModel})` : ''} • maxRepairRounds=${activeHarness.maxRepairRounds}`
        : '',
      Array.isArray(activeHarness.protectedPaths) && activeHarness.protectedPaths.length > 0
        ? `- Vùng cấm sửa bừa: ${activeHarness.protectedPaths.map((p) => `\`${p}\``).join(', ')}`
        : '',
      activeHarness.verifyChecklist ? `- Checklist kiểm chứng:\n${activeHarness.verifyChecklist}` : '',
      (activeHarness.testCommand || activeHarness.buildCommand || activeHarness.lintCommand || activeHarness.verifyChecklist) && activeHarness.autoVerify
        ? '- Yêu cầu: Luôn đối chiếu/kiểm chứng đầy đủ theo Harness trên (áp dụng đồng nhất cho Local AI, API và CLI) trước khi kết luận xong.'
        : ''
    ].filter(Boolean);

    const effectiveMatrix = (projProfile ? projProfile.includeMatrixInPrompt : globalProfile.includeMatrixInPrompt)
      ? String(matrixSummary || projProfile?.cachedMatrixSummary || '').trim()
      : '';

    if (matchedRules.length === 0 && matchedSkills.length === 0 && notesParts.length === 0 && harnessLines.length === 0 && !effectiveMatrix) {
      return '';
    }

    const sections = [];
    if (notesParts.length > 0) {
      sections.push(`## 📝 LƯU Ý QUAN TRỌNG TỪ NGƯỜI DÙNG (USER NOTES)\n${notesParts.join('\n\n')}`);
    }
    if (harnessLines.length > 0) {
      sections.push(`## 🧪 HARNESS & QUY TRÌNH KIỂM CHỨNG\n${harnessLines.join('\n')}`);
    }
    if (matchedRules.length > 0) {
      const ruleLines = matchedRules.map((r) => `- [${r.priority.toUpperCase()}] ${r.name}: ${r.content}`);
      sections.push(`## 🛡️ QUY TẮC BẮT BUỘC (RULES)\n${ruleLines.join('\n')}`);
    }
    if (matchedSkills.length > 0) {
      const skillLines = matchedSkills.map((s) => `### ${s.icon || '⚡'} ${s.name}\n${s.content}`);
      sections.push(`## ⚡ KỸ NĂNG ĐANG KÍCH HOẠT (SKILLS)\n${skillLines.join('\n\n')}`);
    }
    if (effectiveMatrix) {
      sections.push(`## 🕸️ MA TRẬN LIÊN KẾT FILE DỰ ÁN\n${effectiveMatrix}`);
    }

    const joined = sections.join('\n\n');
    if (joined.length <= cap) return joined;
    return `${joined.slice(0, cap - 24).trimEnd()}\n... (đã rút gọn theo giới hạn ngữ cảnh)`;
  }
}
