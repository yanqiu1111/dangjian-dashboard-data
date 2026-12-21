// 近期热词候选题生成器（Node 20+，零依赖，每天随要闻自动重算）
// 读取 data/latest.json 里最近 14 天的要闻标题，按「主题词表」统计本周高频主题，输出候选选题：
//   data/topic_candidates.json  —— 供网页「热点专题」页展示，也供人工确认后转正成正式专题
//   data/topic_candidates.md    —— 方便在 GitHub 上直接看的一份清单
// 只生成「候选题」，不会改动页面上的正式专题；口径确认后由人工决定是否加入。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const LATEST = process.env.LATEST_JSON || path.join(ROOT, 'data', 'latest.json');
const OUT_DIR = process.env.OUT_DIR || path.join(ROOT, 'data');
const WINDOW_DAYS = 14;              // 统计最近 14 天的要闻
const TOP_N = +(process.env.TOP_N || 12);  // 最多输出 12 个候选题
const MIN_COUNT = 2;                 // 至少命中 2 条标题才上榜

/* 当前页面已有的正式专题（命中这些词的主题不再重复推荐） */
const EXISTING_TOPICS = [
  { name: '党的二十一大代表选举工作', kw: ['二十一大', '代表选举', '二十大一'] },
  { name: '学习贯彻党的二十届五中全会精神', kw: ['五中全会', '二十届'] },
  { name: '持之以恒推进全面从严治党', kw: ['从严治党', '管党治党', '依规治党'] },
  { name: '习近平党建文选', kw: ['党建文选', '文选'] },
  { name: '树立和践行正确政绩观', kw: ['政绩观'] },
  { name: '纪念红军长征胜利90周年', kw: ['长征'] },
  { name: '党的知识学习词典', kw: ['词典', '党的知识'] },
  { name: '党章党规全文库', kw: ['党章', '党内法规', '准则', '条例'] },
  { name: '党务知识答疑', kw: [] }
];

/* 主题词表：候选选题名 + 标题里出现即算命中的别名（可以是词组片段） */
const LEXICON = [
  { word: '中央经济工作会议', kw: ['中央经济工作会议', '经济工作会议'] },
  { word: '中央农村工作会议', kw: ['中央农村工作会议', '农村工作会议'] },
  { word: '三农工作与乡村振兴', kw: ['三农', '农业农村', '乡村振兴', '粮食安全', '耕地保护', '农民增收', '强农惠农'] },
  { word: '二十国集团领导人峰会', kw: ['二十国集团', 'G20峰会'] },
  { word: '人工智能发展与治理', kw: ['人工智能', 'AI合作', 'AI治理', '智能向善'] },
  { word: '生态环境法典', kw: ['生态环境法典'] },
  { word: '老旧小区改造与城市更新', kw: ['老旧小区', '老旧楼院', '城市更新', '自主更新'] },
  { word: '抗震救灾与灾后恢复', kw: ['抗震救灾', '救灾', '地震', '安置群众'] },
  { word: '中央八项规定精神', kw: ['中央八项规定', '八项规定'] },
  { word: '作风建设与基层减负', kw: ['作风', '形式主义', '官僚主义', '基层减负', '减负'] },
  { word: '纪律建设与政治生态', kw: ['党纪', '纪律规矩', '纪律自觉', '严明纪律', '政治生态', '纪律教育'] },
  { word: '民主集中制与“一把手”监督', kw: ['民主集中制', '一把手'] },
  { word: '干部队伍建设与担当作为', kw: ['干部队伍', '年轻干部', '担当作为', '干事创业', '容错纠错', '领导干部', '高素质干部'] },
  { word: '基层党组织建设', kw: ['基层党组织', '基层一线', '党建引领', '党旗在基层', '支部', '党员先锋'] },
  { word: '党员教育管理', kw: ['党员教育', '流动党员', '发展党员', '民主评议党员', '三会一课', '主题党日'] },
  { word: '巡视巡察与政治监督', kw: ['巡视', '巡察', '政治监督'] },
  { word: '正风肃纪反腐', kw: ['纪检监察', '派驻监督', '正风肃纪', '反腐败', '三不腐', '廉洁文化', '清廉'] },
  { word: '意识形态工作', kw: ['意识形态'] },
  { word: '统战工作与政党交流', kw: ['统战', '统一战线', '政党交流', '多党合作'] },
  { word: '民族宗教工作', kw: ['民族工作', '民族团结', '宗教', '铸牢中华民族共同体'] },
  { word: '党史学习教育', kw: ['党史', '红色基因', '红色文化', '红色资源'] },
  { word: '宣传思想文化工作', kw: ['宣传思想文化', '文化强国', '文艺', '网络文明', '文化自信', '文化产业'] },
  { word: '“十五五”规划', kw: ['十五五'] },
  { word: '中国式现代化', kw: ['中国式现代化'] },
  { word: '全过程人民民主', kw: ['全过程人民民主', '人民民主', '民主协商'] },
  { word: '共同富裕', kw: ['共同富裕'] },
  { word: '新质生产力', kw: ['新质生产力'] },
  { word: '高质量发展', kw: ['高质量发展', '高质量完成'] },
  { word: '科技自立自强', kw: ['科技自立自强', '科技创新', '关键核心技术', '科技强国', '国家战略科技力量'] },
  { word: '生态文明建设', kw: ['生态文明', '绿水青山', '生态环境', '双碳', '碳达峰', '碳中和', '美丽中国'] },
  { word: '全面深化改革与高水平开放', kw: ['改革开放', '全面深化改革', '高水平开放', '自主开放', '制度型开放'] },
  { word: '共建“一带一路”', kw: ['一带一路'] },
  { word: '全球治理与人类命运共同体', kw: ['人类命运共同体', '全球治理', '全球发展', '全球气候治理', '气候治理', '包容性增长'] },
  { word: '中美关系', kw: ['中美'] },
  { word: '元首外交与主场外交', kw: ['元首外交', '外交', '上合组织', '金砖', '亚太经合', 'APEC', '中非合作', '中欧'] },
  { word: '国防和军队现代化', kw: ['国防', '军队', '强军', '人民军队', '军事', '建军'] },
  { word: '全面依法治国', kw: ['依法治国', '法治', '宪法', '法典'] },
  { word: '人大政协工作', kw: ['全国两会', '人大代表', '政协', '人大'] },
  { word: '青年与共青团工作', kw: ['青年', '青春', '共青团', '少先队'] },
  { word: '妇女与妇联工作', kw: ['妇联', '妇女', '巾帼'] },
  { word: '志愿服务与公益慈善', kw: ['志愿', '公益', '慈善'] },
  { word: '基层治理创新', kw: ['基层治理', '社区治理', '网格化', '接诉即办', '枫桥经验', '社会治理', '社区'] },
  { word: '民生保障', kw: ['民生', '就业', '养老', '托育', '医保', '社保', '住房保障', '低保'] },
  { word: '教育与思政工作', kw: ['思政', '学校', '思政课', '立德树人', '双减', '教育强国', '高校', '中小学', '教师队伍', '师德师风'] },
  { word: '健康中国建设', kw: ['健康中国', '卫生健康', '医药', '医疗服务', '公共卫生'] },
  { word: '网络安全与数据治理', kw: ['网络安全', '网络治理', '数据安全', '个人信息保护', '网络生态'] },
  { word: '安全生产与应急管理', kw: ['安全生产', '应急管理', '防灾减灾', '隐患排查'] },
  { word: '能源电力保障', kw: ['能源', '电力', '用电', '石油', '天然气', '煤炭', '新能源'] },
  { word: '交通物流与重大工程', kw: ['交通', '铁路', '高铁', '航运', '港口', '运河', '民航', '航线', '物流', 'C919'] },
  { word: '航天与科技创新', kw: ['航天', '卫星', '探月', '空间站', '火箭', '遥感', '深海', '极地'] },
  { word: '营商环境与民营经济', kw: ['营商环境', '民营经济', '经营主体', '民营企业', '中小企业'] },
  { word: '扩大内需与提振消费', kw: ['扩大内需', '提振消费', '以旧换新', '消费市场', '冰雪经济', '银发经济'] },
  { word: '金融高质量发展', kw: ['金融', '银行', '保险', '资本市场', '普惠金融', '科技金融'] },
  { word: '移风易俗与乡风文明', kw: ['移风易俗', '殡葬改革', '高额彩礼', '乡风文明'] },
  { word: '数字政府与政务服务', kw: ['数字政府', '政务服务', '一网通办', '数据要素', '数字中国'] },
  { word: '年终总结与新年展望', kw: ['年终', '收官', '回眸', '盘点', '展望', '这一年'] }
];

function dateStr(d) {
  return (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) ? d : '';
}
function addDays(day, n) {
  const t = new Date(day + 'T00:00:00Z').getTime() + n * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

const latest = JSON.parse(fs.readFileSync(LATEST, 'utf8'));
const allNews = (latest.news || []).filter(n => n && typeof n.title === 'string' && dateStr(n.date));
const buildDate = dateStr(latest.meta && latest.meta.build_date) || (allNews[0] && allNews[0].date) || new Date().toISOString().slice(0, 10);
const maxNewsDate = allNews.reduce((m, n) => (n.date > m ? n.date : m), '');
const anchor = maxNewsDate && maxNewsDate > buildDate ? maxNewsDate : buildDate;
const startDate = addDays(anchor, -(WINDOW_DAYS - 1));

const news = allNews
  .filter(n => n.date >= startDate && n.date <= anchor)
  .sort((a, b) => String(b.date).localeCompare(String(a.date)));

const existingKws = EXISTING_TOPICS.flatMap(t => t.kw).filter(Boolean);
const hitsExisting = (text) => existingKws.some(k => text.includes(k));

/* 按主题词表统计；与已有专题撞词的整组跳过 */
const picked = [];
for (const item of LEXICON) {
  if (hitsExisting(item.word) || item.kw.some(k => hitsExisting(k))) continue;
  const matched = news.filter(n => item.kw.some(k => n.title.includes(k)));
  if (!matched.length) continue;
  const days = new Set(matched.map(n => n.date));
  picked.push({ word: item.word, count: matched.length, days: days.size, titles: matched });
}

picked.sort((a, b) => (b.count * b.days) - (a.count * a.days) || b.count - a.count || b.word.length - a.word.length);
const chosen = picked.filter(c => c.count >= MIN_COUNT).slice(0, TOP_N);

const candidates = chosen.map(c => {
  const samples = [];
  const seenT = new Set();
  for (const n of c.titles) {
    const k = n.title.trim();
    if (seenT.has(k)) continue;
    seenT.add(k);
    samples.push({ title: k, url: n.url || '', date: n.date, source: n.source || '' });
    if (samples.length >= 4) break;
  }
  return { word: c.word, count: c.count, days: c.days, samples };
});

const generatedAt = new Date().toISOString();
const out = {
  meta: {
    generated_at: generatedAt,
    period: { start: startDate, end: anchor },
    window_days: WINDOW_DAYS,
    news_count: news.length,
    note: '每天随要闻更新自动从最近 14 天要闻标题统计热词，只作选题参考；确认口径后再加入正式专题。'
  },
  existing_topics: EXISTING_TOPICS.map(t => t.name),
  candidates
};

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'topic_candidates.json'), JSON.stringify(out, null, 2) + '\n', 'utf8');

/* Markdown 清单 */
const md = [];
md.push('# 党建工作台 · 近期热词候选题');
md.push('');
md.push(`- 生成时间：${generatedAt}（UTC）`);
md.push(`- 统计范围：${startDate} ~ ${anchor}（最近 ${WINDOW_DAYS} 天，共 ${news.length} 条要闻）`);
md.push('- 说明：按主题词表统计标题命中情况，只作选题参考；不会自动改动页面上的正式专题，确认后由人工加入。');
md.push('');
md.push('| 序 | 候选主题 | 命中条数 | 覆盖天数 | 样例标题 |');
md.push('| --- | --- | --- | --- | --- |');
candidates.forEach((c, i) => {
  const sample = c.samples.slice(0, 2).map(s => s.title.replace(/\|/g, '｜')).join('<br>');
  md.push(`| ${i + 1} | **${c.word}** | ${c.count} | ${c.days} | ${sample} |`);
});
md.push('');
md.push('## 确认方式');
md.push('');
md.push('想转正哪个候选，把序号或主题名发我，确认口径后加入页面「热点专题」，并补上简介、怎么用、配套动作与原文链接；不确认就只留作参考，下次随要闻更新自动覆盖。');
md.push('');
fs.writeFileSync(path.join(OUT_DIR, 'topic_candidates.md'), md.join('\n'), 'utf8');

console.log(`[topic_candidates] window ${startDate}~${anchor}, news=${news.length}, candidates=${candidates.length}`);
candidates.forEach((c, i) => console.log(`${String(i + 1).padStart(2, ' ')}. ${c.word}  条数=${c.count} 天数=${c.days}`));