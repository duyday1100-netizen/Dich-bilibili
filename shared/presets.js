// Shared defaults, 1.1.8_0 provider presets, genre style guides, and glossaries.
// Loaded in background (importScripts), content scripts, offscreen, and popup.

var HVLS_GATEWAY = 'https://vidub-gw.bosst.workers.dev';
var HVLS_BATCH_SIZE = 150;

var HVLS_PROVIDERS = [
  { id: 'gemini', label: 'Gemini AI (API Key riêng - khuyên dùng)' },
  { id: 'vietdub', label: 'VietDub AI Gateway (Key VietDub)' },
  { id: 'claude', label: 'Claude AI (Anthropic API Key)' },
  { id: 'youtube', label: 'YouTube tự dịch (Miễn phí - YouTube CC)' },
  { id: 'google', label: 'Google Dịch (Miễn phí, dự phòng)' }
];

var HVLS_VIETDUB_MODELS = [
  { id: 'fast', label: 'Nhanh (VietDub Fast)' },
  { id: 'normal', label: 'Bình thường (VietDub Normal)' }
];

var HVLS_MODELS = [
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Siêu nhanh, tiết kiệm)' },
  { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite (Nhanh, nhẹ)' },
  { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash (Cân bằng, ổn định)' },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (Mạnh, nhanh)' },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Chuẩn nghĩa, ngữ cảnh sâu)' },
  { id: 'gemini-4-argon', label: 'Gemini 4 Argon (Suy luận nhanh)' },
  { id: 'gemma-4-31b-it', label: 'Gemma 4 31B (Dự phòng ít quá tải)' },
  { id: 'gemma-4-26b-a4b-it', label: 'Gemma 4 26B MoE (Dự phòng nhanh)' }
];

var HVLS_CLAUDE_MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
  { id: 'claude-opus-4-6', label: 'Claude Opus 4.6' },
  { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' }
];

var HVLS_GENRES = {
  auto: {
    id: 'auto',
    label: 'Tự động',
    shortLabel: 'Tự động',
    styleGuide: [
      'Tự phân tích ngữ cảnh từ tiêu đề video và các câu thoại trước đó để chọn văn phong chuẩn nhất:',
      '- Nếu là Hoạt hình Tu tiên / Cổ trang: dùng từ Hán-Việt chuẩn, xưng hô cổ trang (tại hạ, các hạ, sư huynh/tỷ/đệ/muội, tiền bối/vãn bối, đạo hữu, bản tọa...), giữ đúng tên cảnh giới, công pháp, pháp bảo.',
      '- Nếu là Hoạt hình Gấu (沙雕动画): giọng vui nhộn, lầy lội, đúng thuật ngữ hệ thống/tu tiên hài.',
      '- Nếu là Review phim/sản phẩm: mạch lạc, lôi cuốn, đúng nhịp người kể/đánh giá.',
      '- Nếu là Kĩ sư dạy AI / Lập trình: giữ nguyên thuật ngữ tiếng Anh chuyên ngành (model, prompt, token, agent, RAG, VRAM...).',
      '- Nếu là Đời sống / Vlog: dùng tiếng Việt tự nhiên như người Việt nói chuyện hằng ngày.'
    ].join('\n'),
    glossary: {}
  },
  xianxia: {
    id: 'xianxia',
    label: 'Hoạt hình Tu tiên',
    shortLabel: 'Tu tiên',
    styleGuide: [
      'Thể loại HOẠT HÌNH TU TIÊN / TIÊN HIỆP / HUYỀN HUYỄN Trung Quốc:',
      '- Xưng hô chuẩn tiên hiệp: 道友 = đạo hữu, 前辈 = tiền bối, 晚辈 = vãn bối, 在下 = tại hạ, 阁下 = các hạ, 本座 = bản tọa, 老夫 = lão phu, 师尊 = sư tôn, 师兄/师姐/师弟/师妹 = sư huynh/sư tỷ/sư đệ/sư muội, 宗主 = tông chủ, 长老 = trưởng lão, 弟子 = đệ tử, 道侣 = đạo lữ.',
      '- Dùng thuật ngữ tu luyện Hán-Việt chuẩn xác nhưng câu văn vẫn mượt mà, hào sảng, ngắn gọn dễ đọc.'
    ].join('\n'),
    glossary: {
      '炼气': 'Luyện Khí',
      '筑基': 'Trúc Cơ',
      '结丹': 'Kết Đan',
      '金丹': 'Kim Đan',
      '元婴': 'Nguyên Anh',
      '化神': 'Hóa Thần',
      '炼虚': 'Luyện Hư',
      '合体': 'Hợp Thể',
      '大乘': 'Đại Thừa',
      '渡劫': 'Độ Kiếp',
      '飞升': 'Phi Thăng',
      '灵气': 'linh khí',
      '灵石': 'linh thạch',
      '灵脉': 'linh mạch',
      '丹药': 'đan dược',
      '功法': 'công pháp',
      '神通': 'thần thông',
      '法宝': 'pháp bảo',
      '飞剑': 'phi kiếm',
      '本命': 'bổn mạng',
      '宗门': 'tông môn',
      '秘境': 'bí cảnh',
      '阵法': 'trận pháp',
      '神识': 'thần thức',
      '心魔': 'tâm ma',
      '夺舍': 'đoạt xá',
      '闭关': 'bế quan',
      '突破': 'đột phá',
      '陨落': 'vẫn lạc',
      '因果': 'nhân quả',
      '天劫': 'thiên kiếp',
      '道心': 'đạo tâm',
      '修士': 'tu sĩ',
      '散修': 'tán tu',
      '妖兽': 'yêu thú',
      '储物袋': 'túi trữ vật'
    }
  },
  bear_cartoon: {
    id: 'bear_cartoon',
    label: 'Hoạt hình Gấu (沙雕动画)',
    shortLabel: 'Gấu 沙雕',
    styleGuide: [
      'Thể loại HOẠT HÌNH ĐẦU GẤU TRÚC / 沙雕动画 (Shadiao Donghua — hoạt hình meme gấu trúc hài bựa, hệ thống, sảng văn, tu tiên tấu hài):',
      '- Văn phong hài hước, lầy lội, châm biếm, khẩu khí tự nhiên và bắt trend đúng chất hoạt hình meme Trung Quốc pha cổ trang/tu tiên.',
      '- Hiểu chuẩn từ lóng & thuật ngữ dòng phim 沙雕动画: 省流 = Tóm tắt nhanh / Nói thẳng là, 系统 = Hệ thống, 绑定 = Kích hoạt / Gắn kết, 开局 = Mới vào game / Mở màn, 逆袭 = Lật kèo, 打脸 = Vả mặt, 老登 = Lão già / Ông già, 卧槽/我靠 = Vãi chưởng / Trời ơi, 离谱 = Vô lý thật sự, 由不得他 = Không tới lượt hắn quyết.',
      '- Xưng hô linh hoạt theo thoại hài (sư phụ/đồ đệ, sư huynh/sư đệ, lão phu/tiểu tử, bổn thiếu gia, ta/ngươi hoặc tao/mày tùy độ bựa của câu thoại).'
    ].join('\n'),
    glossary: {
      '省流': 'Tóm tắt nhanh',
      '系统': 'Hệ thống',
      '绑定': 'kết nối / kích hoạt',
      '开局': 'mở màn',
      '逆袭': 'lật kèo',
      '打脸': 'vả mặt',
      '老登': 'lão già',
      '贷款': 'vay nợ',
      '好家伙': 'Trời đất ơi',
      '离谱': 'quá vô lý',
      '卧槽': 'vãi chưởng',
      '我靠': 'trời ơi',
      '由不得': 'không tới lượt... quyết',
      '师尊': 'sư tôn',
      '师父': 'sư phụ',
      '师兄': 'sư huynh',
      '师弟': 'sư đệ',
      '道友': 'đạo hữu',
      '小老弟': 'tiểu đệ / chú em',
      '灵石': 'linh thạch',
      '突破': 'đột phá'
    }
  },
  review: {
    id: 'review',
    label: 'Review (Phim / Sản phẩm)',
    shortLabel: 'Review',
    styleGuide: [
      'Thể loại REVIEW / TÓM TẮT PHIM / ĐÁNH GIÁ SẢN PHẨM:',
      '- Văn phong kể chuyện & đánh giá cuốn hút, gãy gọn, rõ ý, giữ đúng nhịp nhanh đặc trưng của video review.',
      '- Với review phim/truyện: dùng từ ngữ tự nhiên của reviewer Việt (nam chính / anh main, nữ chính, phản diện, tình tiết, cú twist, tập này, đoạn này...).',
      '- Với review công nghệ/sản phẩm: dịch chính xác trải nghiệm thực tế (hiệu năng, pin, màn hình, độ hoàn thiện, đáng tiền, điểm trừ, chốt lại...).',
      '- Cắt gọn từ thừa để người xem đọc kịp theo tốc độ nói.'
    ].join('\n'),
    glossary: {
      '男主': 'nam chính',
      '女主': 'nữ chính',
      '反派': 'phản diện',
      '主角': 'nhân vật chính',
      '剧情': 'cốt truyện',
      '反转': 'cú twist / bẻ lái',
      '伏笔': 'chi tiết cài cắm',
      '开箱': 'mở hộp',
      '性价比': 'hiệu năng trên giá thành (P/P)',
      '质感': 'chất lượng hoàn thiện',
      '续航': 'thời lượng pin',
      '测评': 'đánh giá chi tiết',
      '吐槽': 'cà khịa / chê',
      '推荐': 'đề xuất / khuyên dùng',
      '踩雷': 'dính bẫy / mua hớ'
    }
  },
  ai_tech: {
    id: 'ai_tech',
    label: 'Kĩ sư dạy AI / Lập trình',
    shortLabel: 'Kĩ sư AI',
    styleGuide: [
      'Thể loại KĨ SƯ DẠY VỀ AI / LẬP TRÌNH / CÔNG NGHỆ:',
      '- Dịch chính xác kiến thức kỹ thuật, giữ nguyên các thuật ngữ tiếng Anh chuyên ngành quen thuộc với giới lập trình & AI Việt Nam (model, LLM, token, prompt, context window, agent, tool calling, RAG, fine-tune, weights, quantization, inference, latency, GPU, VRAM, API, Docker, Git...).',
      '- KHÔNG dịch cứng các từ chuyên ngành sang Hán-Việt tối nghĩa (VD: "微调" = "fine-tune"; "推理" = "inference / suy luận"; "大模型" = "LLM / mô hình lớn"; "智能体" = "AI Agent"; "提示词" = "prompt"; "上下文" = "context"; "量化" = "quantization"; "开源" = "open-source"; "部署" = "deploy").',
      '- Giữ giọng điệu truyền đạt rõ ràng, mạch lạc kiểu kĩ sư hướng dẫn.'
    ].join('\n'),
    glossary: {
      '大模型': 'LLM (mô hình lớn)',
      '大语言模型': 'LLM',
      '智能体': 'AI Agent',
      '提示词': 'prompt',
      '微调': 'fine-tune',
      '推理': 'inference',
      '预训练': 'pre-train',
      '强化学习': 'reinforcement learning (RL)',
      '上下文': 'context',
      '上下文窗口': 'context window',
      '检索增强生成': 'RAG',
      '向量数据库': 'vector database',
      '词元': 'token',
      '权重': 'weights',
      '量化': 'quantization',
      '显存': 'VRAM',
      '算力': 'compute / hiệu năng GPU',
      '开源': 'open-source',
      '闭源': 'closed-source',
      '部署': 'deploy',
      '本地部署': 'chạy local',
      '幻觉': 'hallucination (ảo giác)',
      '基准测试': 'benchmark',
      '多模态': 'multimodal',
      '工作流': 'workflow',
      '工具调用': 'tool calling',
      '代码库': 'codebase / repo',
      '接口': 'API'
    }
  },
  daily: {
    id: 'daily',
    label: 'Đời sống / Vlog',
    shortLabel: 'Đời sống',
    styleGuide: [
      'Thể loại ĐỜI SỐNG / VLOG / GIAO TIẾP THƯỜNG NGÀY:',
      '- Dịch sang tiếng Việt tự nhiên, khẩu ngữ đời thường, mượt mà như người Việt nói chuyện.',
      '- Không dịch sượng theo từng chữ Hán. Hiểu đúng sắc thái tiếng lóng mạng và từ đệm Trung Quốc.'
    ].join('\n'),
    glossary: {
      '好家伙': 'Trời đất ơi',
      '离谱': 'Quá vô lý',
      '搞定': 'Xong xuôi',
      '没毛病': 'Chuẩn luôn',
      '说白了': 'Nói thẳng ra là',
      '破防': 'Chạm đúng nỗi đau / Vỡ trận',
      '社死': 'Ngượng chín mặt',
      '牛逼': 'Quá đỉnh',
      '绝绝子': 'Đỉnh chóp',
      '打卡': 'Check-in'
    }
  }
};

var HVLS_DEFAULTS = {
  provider: 'gemini',          // 'youtube' | 'google' | 'vietdub' | 'gemini' | 'claude'
  vietdubKey: '',
  vietdubModel: 'fast',        // 'fast' | 'normal'
  geminiKey: '',
  model: 'gemini-3.5-flash-lite',
  claudeKey: '',
  claudeModel: 'claude-opus-5-5',
  installId: '',
  sidecarUrl: 'http://127.0.0.1:8765',
  ocrBottomPct: 18,            // Strictly bottom 18% inside the <video> rect
  ocrOverlayPos: 'above_ocr',  // 'above_ocr' | 'top'
  genre: 'xianxia',
  customGlossary: '韩立=Hàn Lập\n王林=Vương Lâm\n石昊=Thạch Hạo\n萧炎=Tiêu Viêm',
  showZh: true,
  showPinyin: true,            // 3-line display (Hanzi + Pinyin + Vietnamese) on by default
  showVi: true,
  subSize: 'medium',           // 'small' | 'medium' | 'large' | 'xlarge'
  subColor: 'yellow',          // 'white' | 'yellow' | 'green' | 'blue'
  subBg: 'translucent',        // 'translucent' | 'black' | 'none'
  subBottomPct: 12,
  overlayOffsetX: 0,
  overlayOffsetY: 0
};

function hvlsProvider(cfg, keyDead = false) {
  const p = cfg.provider || 'gemini';
  if (p === 'vietdub' && (!cfg.vietdubKey || keyDead)) return 'youtube';
  return p;
}

var hvlsKeyDead = (code) => code === 401 || code === 403 || code === 426;

function hvlsTooLong(vi, n) {
  return !!n && String(vi || '').length > n * 1.25;
}

function hvlsFitLines(ai, alt, n) {
  return ai.map((s, i) => (alt[i] && hvlsTooLong(s, n[i]) && alt[i].length < s.length ? alt[i] : s));
}

function hvlsPickEvict(entries, over) {
  const out = [];
  for (const e of [...entries].sort((a, b) => a.t - b.t)) {
    if (over <= 0) break;
    out.push(e.k);
    over -= e.size;
  }
  return out;
}

function hvlsParseGlossary(text) {
  const entries = {};
  const vocab = [];
  if (!text) return { entries, vocab };
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const sep = line.includes('=') ? '=' : line.includes(':') ? ':' : null;
    if (sep) {
      const idx = line.indexOf(sep);
      const src = line.slice(0, idx).trim();
      const dst = line.slice(idx + 1).trim();
      if (src) {
        if (dst) entries[src] = dst;
        vocab.push(src);
      }
    } else {
      vocab.push(line);
    }
  }
  return { entries, vocab };
}

function hvlsBuildGlossaryMap(genreId, customGlossaryText) {
  const genre = HVLS_GENRES[genreId] || HVLS_GENRES.auto;
  const custom = hvlsParseGlossary(customGlossaryText);
  return { ...(genre.glossary || {}), ...custom.entries };
}

function hvlsSubStyle(cfg) {
  return `${cfg.subSize || 'medium'} ${cfg.subColor || 'yellow'} bg-${cfg.subBg || 'translucent'}`;
}

if (typeof module !== 'undefined') {
  module.exports = {
    HVLS_GATEWAY,
    HVLS_BATCH_SIZE,
    HVLS_PROVIDERS,
    HVLS_VIETDUB_MODELS,
    HVLS_MODELS,
    HVLS_CLAUDE_MODELS,
    HVLS_GENRES,
    HVLS_DEFAULTS,
    hvlsProvider,
    hvlsKeyDead,
    hvlsTooLong,
    hvlsFitLines,
    hvlsPickEvict,
    hvlsParseGlossary,
    hvlsBuildGlossaryMap,
    hvlsSubStyle
  };
}
