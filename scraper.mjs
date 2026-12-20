// 党建标准工作驾驶舱 · 每日资讯抓取脚本
// 运行环境：Node.js 20+（GitHub Actions ubuntu-latest 自带 Node 20，无需 npm 依赖）
// 作用：抓取六个官方党建资讯站的最新文章，去重、分类后写入 data/latest.json
// 说明：网页端内置数据截至 2026-12-01，本脚本只收集该日期之后的新增文章，页面打开时自动合并

import fs from 'node:fs/promises';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const BASE_DATE = '2026-12-01'; // 内嵌数据截至日
const KEEP_DAYS = 60; // 在线数据保留最近多少天
const DATA_PATH = new URL('./data/latest.json', import.meta.url);
const TZ_OFFSET = 8 * 3600 * 1000; // 北京时间

// ---------- 工具函数 ----------
function bjDateStr(ms = Date.now()) {
  return new Date(ms + TZ_OFFSET).toISOString().slice(0, 10);
}
function shiftDate(dateStr, days) {
  const t = Date.parse(dateStr + 'T00:00:00Z') + days * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

async function fetchText(url, timeoutMs = 25000) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  const head = new TextDecoder('latin1').decode(buf.slice(0, 2000)).toLowerCase();
  let enc = 'utf-8';
  const m = head.match(/charset=["']?\s*([\w-]+)/);
  if (m && /^gb|^gbk|^gb2312/.test(m[1])) enc = 'gbk';
  return new TextDecoder(enc).decode(buf);
}

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&ldquo;/g, '“')
    .replace(/&rdquo;/g, '”')
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}
function cleanTitle(t) {
  return decodeEntities(String(t).replace(/<[^>]*>/g, ''))
    .replace(/[\s\u3000]+/g, ' ')
    .trim();
}

function isValidDate(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const [y, m, dd] = d.split('-').map(Number);
  return y >= 2025 && y <= 2028 && m >= 1 && m <= 12 && dd >= 1 && dd <= 31;
}

function dateFromUrl(u) {
  let m = u.match(/\/n1\/(\d{4})\/(\d{2})(\d{2})\/c\d+/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = u.match(/\/(\d{4})\/(\d{2})\/(\d{2})\/ARTI/i);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = u.match(/qstheory\.cn\/(\d{4})(\d{2})(\d{2})\//);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return '';
}

function isJunkTitle(t) {
  if (!t || t.length < 6) return true;
  if (/^[|｜·•]/.test(t)) return true; // 栏目条 / 分隔符开头
  if (/^\d{4}年第\d+期/.test(t) || /^第?\d+期$/.test(t)) return true; // 期刊期次页
  if (/^(报刊导航|更多|专题|首页|下一页|上一页|返回|登录|注册|关于我们|联系我们|网站地图|版权声明)$/.test(t)) return true;
  return false;
}

function normalizeUrl(raw) {
  try {
    const u = new URL(raw);
    u.hash = '';
    // 原站数据中人民网各频道统一为 http://，保持一致以方便去重
    if (/(^|\.)people\.com\.cn$/.test(u.hostname)) u.protocol = 'http:';
    if (/(^|\.)dswxyjy\.org\.cn$/.test(u.hostname)) u.protocol = 'https:';
    if (/(^|\.)qstheory\.cn$/.test(u.hostname)) u.protocol = 'https:';
    if (/(^|\.)12371\.cn$/.test(u.hostname)) u.protocol = 'https:';
    return u.href;
  } catch {
    return '';
  }
}
const urlKey = (u) => normalizeUrl(u).replace(/^https?:\/\//, '').replace(/\/+$/, '');
const titleKey = (t) => String(t || '').replace(/[\s\u3000“”"'‘’（）()【】\[\]《》、，,。.：:；;！!？?·—\-_|]/g, '');

// ---------- 关键词分类（与原站标签体系保持一致） ----------
const TAG_RULES = [
  ['中央精神', /习近平|总书记|党中央|中央政治局|政治局|全会|重要讲话|重要指示|重要文章|重要贺信|回信|会见|会谈|致辞|主席令|中央经济工作会议|中央农村工作会议|全国.{0,8}会议|中央军委|国务院常务会议/g],
  ['理论学习', /理论|思想|学习|研讨|读本|阐释|研究|评论|署名|宣讲|辅导|百问|读原著|中国式现代化|高质量发展|规律|认识|思考|道理|学理|哲学|历史观|方法论/g],
  ['干部人事', /干部|任免|当选|省委书记|部长|主任|局长|厅长|市委书记|考察|考核|公务员|人才|录用|选拔|任职|免去|辞职|公示|履新|领导班子|国家工作人员|离退休|编制/g],
  ['基层组织', /基层|党支部|支部|社区|村|乡村|党组织|网格|治理|一线|街道|乡镇|机关党建|新兴领域|新业态|两新|党群|物业|村民|居民/g],
  ['党史学习', /党史|历史|纪念|诞辰|周年|长征|红色|革命|旧址|文物|文献|谱系|先驱|先烈|抗战|史册|岁月/g],
  ['先进典型', /典型|先进|模范|榜样|勋章|优秀|最美|表彰|先锋|好人|事迹|获得者|标兵|劳模|工匠/g],
  ['党风廉政', /廉政|纪律|纪检|反腐|作风|从严治党|八项规定|监督|问责|警示教育|廉洁|腐败|四风|整治|监察|执纪|巡察整改|警示教育/g],
  ['宣传文化', /宣传|文化|文艺|出版|媒体|新闻|舆论|网络|文明|非遗|网信|思想政治|作协|文联|创作|传播|短视频|新媒体/g],
  ['党规法纪', /条例|规定|办法|细则|法规|法治|宪法|章程|备案|修订|依法|守法|普法|党内法规|法律|执法|司法/g],
  ['党员教育', /党员教育|培训班|培训|示范班|教育片|远程教育|学习平台|党校|行政学院|轮训|集中学习/g],
  ['换届选举', /换届|选举|代表|党代会|人选|投票|提名/g],
  ['组织生活会', /组织生活会|民主生活会|对照检查|批评与自我批评|谈心谈话/g],
  ['三会一课', /三会一课|支委会|党员大会|党小组会|党课/g],
  ['国企党建', /国企|国有企业|央企|国有经济|国资/g],
  ['党费管理', /党费/g],
  ['发展党员', /发展党员|入党积极分子|预备党员|发展对象|入党/g],
  ['巡视巡察', /巡视|巡察/g],
  ['主题党日', /主题党日/g],
  ['支部工作', /支部工作|支部建设|支部标准|党支部工作|党务工作|党务干部/g],
];

function classify(title, defaultTag) {
  const scored = [];
  TAG_RULES.forEach(([tag, re], idx) => {
    const hits = title.match(re);
    if (hits && hits.length) scored.push({ tag, score: hits.length * 10 - idx });
  });
  scored.sort((a, b) => b.score - a.score);
  let tags = scored.slice(0, 2).map((s) => s.tag);
  if (!tags.length) tags = [defaultTag];
  tags = [...new Set(tags)];
  return { group: tags[0], tags };
}

// ---------- 各来源解析 ----------
const SOURCES = [
  {
    key: '12371',
    label: '共产党员网 · 最新发布',
    type: '12371',
    defaultTag: '中央精神',
    pages: ['https://www.12371.cn/zxfb/'],
  },
  {
    key: 'cpc',
    label: '人民网 · 中国共产党新闻网',
    type: 'html',
    defaultTag: '中央精神',
    pages: ['https://cpc.people.com.cn/'],
    allowed: ['cpc.people.com.cn'],
    pathTest: /\/n1\/\d{4}\/\d{4}\/c\d+-\d+\.html$/,
  },
  {
    key: 'dangjian',
    label: '人民网 · 党建频道',
    type: 'html',
    defaultTag: '基层组织',
    pages: ['http://dangjian.people.com.cn/'],
    allowed: ['dangjian.people.com.cn'],
    pathTest: /\/n1\/\d{4}\/\d{4}\/c\d+-\d+\.html$/,
  },
  {
    key: 'theory',
    label: '人民网 · 理论',
    type: 'html',
    defaultTag: '理论学习',
    pages: ['http://theory.people.com.cn/'],
    allowed: ['theory.people.com.cn'],
    pathTest: /\/n1\/\d{4}\/\d{4}\/c\d+-\d+\.html$/,
  },
  {
    key: 'qstheory',
    label: '求是网',
    type: 'html',
    defaultTag: '理论学习',
    pages: ['https://www.qstheory.cn/'],
    allowed: ['www.qstheory.cn', 'qstheory.cn'],
    pathTest: /\/\d{8}\/[0-9a-f]{16,}\/c\.html$/i,
  },
  {
    key: 'dswxyjy',
    label: '中央党史和文献研究院',
    type: 'html',
    defaultTag: '党史学习',
    pages: ['https://www.dswxyjy.org.cn/'],
    allowed: ['www.dswxyjy.org.cn', 'dswxyjy.org.cn'],
    pathTest: /\/n1\/\d{4}\/\d{4}\/c\d+-\d+\.html$/,
  },
];

function parse12371(html) {
  const out = [];
  // 页面内嵌 JS 数组：item=[{'link_add':'...','title':'...','brief':'2026-12-18 18:06:27'},...]
  const re = /\{'link_add':'([^']+)'\s*,\s*'title':'([^']+)'\s*,\s*'brief':'([^']+)'\}/g;
  let m;
  while ((m = re.exec(html))) {
    out.push({ url: m[1], title: m[2], brief: m[3] });
  }
  if (!out.length) {
    // 兜底：按普通锚点解析
    const are = /<a\b[^>]*?href\s*=\s*["']([^"']*ARTI\d+\.shtml[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
    while ((m = are.exec(html))) out.push({ url: m[1], title: cleanTitle(m[2]) });
  }
  return out;
}

function parseAnchors(html, pageUrl, source) {
  const out = [];
  const re = /<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const href = m[1].trim();
    if (!href || /^(javascript:|mailto:|tel:|#)/i.test(href)) continue;
    let u;
    try {
      u = new URL(href, pageUrl);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol)) continue;
    const host = u.hostname.replace(/^www\./, '');
    if (!source.allowed.some((h) => host === h.replace(/^www\./, ''))) continue;
    if (source.pathTest && !source.pathTest.test(u.pathname)) continue;
    const title = cleanTitle(m[2]);
    out.push({ url: u.href, title });
  }
  return out;
}

// 列表页标题被截断（带…）时，进文章页取完整标题
async function fetchArticleTitle(url) {
  try {
    const html = await fetchText(url, 12000);
    const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (!m) return '';
    let t = cleanTitle(m[1]);
    t = t
      .replace(/\s*[-—_|]\s*[^-—_|]{0,12}(人民网|共产党员网|求是网|中国政府网|中央党史和文献研究院).*$/, '')
      .replace(/--.*$/, '')
      .replace(/_[^_]{0,12}(网|院).*$/, '')
      .trim();
    return t.length >= 6 ? t : '';
  } catch {
    return '';
  }
}

// ---------- 主流程 ----------
async function main() {
  const today = bjDateStr();
  const cutoff = (() => {
    const c = shiftDate(today, -KEEP_DAYS);
    return c > BASE_DATE ? c : BASE_DATE;
  })();
  const upperBound = shiftDate(today, 1); // 允许文章链接日期最多比今天晚 1 天

  // 读取旧数据
  let prev = { meta: {}, news: [] };
  try {
    prev = JSON.parse(await fs.readFile(DATA_PATH, 'utf8'));
  } catch {
    prev = { meta: {}, news: [] };
  }
  const map = new Map(); // urlKey -> item
  const titleSet = new Set();
  for (const n of prev.news || []) {
    if (!n || !n.url || !n.title || isJunkTitle(n.title)) continue;
    map.set(urlKey(n.url), n);
    titleSet.add(titleKey(n.title));
  }
  const prevCount = map.size;

  let added = 0;
  const report = [];

  for (const src of SOURCES) {
    let rawItems = [];
    let pageErr = '';
    for (const pageUrl of src.pages) {
      try {
        const html = await fetchText(pageUrl);
        rawItems =
          src.type === '12371'
            ? parse12371(html).map((x) => ({ url: normalizeUrl(x.url), title: cleanTitle(x.title) }))
            : parseAnchors(html, pageUrl, src).map((x) => ({ url: normalizeUrl(x.url), title: x.title }));
        if (rawItems.length) break;
      } catch (e) {
        pageErr = String(e && e.message ? e.message : e);
      }
    }
    if (!rawItems.length) {
      report.push(`${src.label}: 抓取失败 ${pageErr || '页面无有效条目'}`);
      continue;
    }

    // 过滤 + 去重（同页重复、跨来源重复）
    const seenInPage = new Set();
    const fresh = [];
    for (const it of rawItems) {
      if (!it.url || !it.title) continue;
      const date = dateFromUrl(it.url);
      if (!isValidDate(date)) continue;
      if (date <= cutoff || date > upperBound) continue;
      if (isJunkTitle(it.title)) continue;
      let k = urlKey(it.url);
      if (!k || seenInPage.has(k) || map.has(k)) continue;
      seenInPage.add(k);
      fresh.push({ url: it.url, title: it.title, date });
    }

    // 截断标题补全（仅对带省略号的标题，控制请求量）
    let enrichBudget = 12;
    for (const it of fresh) {
      if (enrichBudget > 0 && /(…|\.\.\.)$/.test(it.title)) {
        enrichBudget -= 1;
        const full = await fetchArticleTitle(it.url);
        if (full) it.title = full;
      }
    }

    let srcAdded = 0;
    for (const it of fresh) {
      const tk = titleKey(it.title);
      // 标题去重：避免与原内嵌数据里 URL 协议/域名不同的同文重复
      if (tk && titleSet.has(tk)) continue;
      if (it.title.length < 6) continue;
      const { group, tags } = classify(it.title, src.defaultTag);
      const item = {
        title: it.title,
        url: it.url,
        date: it.date,
        source: src.label,
        group,
        tags,
        first_seen: today,
      };
      map.set(urlKey(it.url), item);
      if (tk) titleSet.add(tk);
      srcAdded += 1;
      added += 1;
    }
    report.push(`${src.label}: 页面候选 ${rawItems.length} 条，新增 ${srcAdded} 条`);
  }

  // 修剪过旧数据
  const kept = [...map.values()]
    .filter((n) => n.date && n.date > cutoff && n.date <= upperBound)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  const out = {
    meta: {
      build_date: today,
      generated_at: new Date().toISOString(),
      count: kept.length,
      base_date: BASE_DATE,
    },
    news: kept,
  };
  await fs.mkdir(new URL('./data/', import.meta.url), { recursive: true });
  await fs.writeFile(DATA_PATH, JSON.stringify(out), 'utf8');

  console.log(`[update] ${today} 原有在线 ${prevCount} 条 → 现有 ${kept.length} 条（本次新增 ${added} 条）`);
  for (const line of report) console.log('  - ' + line);
  if (map.size > kept.length) console.log(`  - 修剪过期 ${map.size - kept.length} 条`);
}

main().catch((e) => {
  console.error('[update] 运行失败：', e);
  process.exit(1);
});
