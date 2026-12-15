// Localised keyword recommendations: an English keyword -> what buyers in a given country actually type, in their own language.
// With GROQ_API_KEY set the suggestions come from Groq (broad, region-aware). Without it, a small built-in glossary of TRITORC's product terms
// answers the common ones. Either way nothing is saved from here: a person picks a term and an admin approves it (see fixes/api.js).
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';

// [country code, country, language code, language]
export const MARKETS = [
  ['ES', 'Spain', 'es', 'Spanish'], ['MX', 'Mexico', 'es', 'Spanish'], ['CO', 'Colombia', 'es', 'Spanish'], ['US', 'United States (Spanish)', 'es', 'Spanish'],
  ['DE', 'Germany', 'de', 'German'], ['AT', 'Austria', 'de', 'German'], ['FR', 'France', 'fr', 'French'], ['IT', 'Italy', 'it', 'Italian'],
  ['PT', 'Portugal', 'pt', 'Portuguese'], ['BR', 'Brazil', 'pt', 'Portuguese'], ['NL', 'Netherlands', 'nl', 'Dutch'], ['PL', 'Poland', 'pl', 'Polish'],
  ['TR', 'Turkey', 'tr', 'Turkish'], ['RU', 'Russia', 'ru', 'Russian'], ['AE', 'United Arab Emirates', 'ar', 'Arabic'], ['SA', 'Saudi Arabia', 'ar', 'Arabic'],
  ['EG', 'Egypt', 'ar', 'Arabic'], ['ID', 'Indonesia', 'id', 'Indonesian'], ['MY', 'Malaysia', 'ms', 'Malay'], ['TH', 'Thailand', 'th', 'Thai'],
  ['VN', 'Vietnam', 'vi', 'Vietnamese'], ['JP', 'Japan', 'ja', 'Japanese'], ['KR', 'South Korea', 'ko', 'Korean'], ['CN', 'China', 'zh', 'Chinese'],
  ['IN', 'India (Hindi)', 'hi', 'Hindi'], ['GB', 'United Kingdom', 'en', 'English'], ['US', 'United States', 'en', 'English'], ['AU', 'Australia', 'en', 'English']
];
export const findMarket = (country, language) => {
  const c = String(country || '').toUpperCase(), l = String(language || '').toLowerCase();
  const list = MARKETS.filter((m) => m[0] === c);
  return list.find((m) => m[2] === l) || (l ? null : list[0]) || null;
};

// ---- built-in glossary (starter list: have a native speaker check a term before it goes live) --------------------------------
const G = {
  'hydraulic torque wrench': { es: ['llave dinamométrica hidráulica', 'llave de torque hidráulica'], 'es-MX': ['llave de torque hidráulica', 'torquímetro hidráulico'], de: ['Hydraulik-Drehmomentschrauber', 'hydraulischer Drehmomentschlüssel'], fr: ['clé dynamométrique hydraulique'], it: ['chiave dinamometrica idraulica'], pt: ['chave dinamométrica hidráulica', 'chave de torque hidráulica'], 'pt-BR': ['chave de torque hidráulica', 'torquímetro hidráulico'], ar: ['مفتاح عزم هيدروليكي', 'مفتاح ربط هيدروليكي'], ru: ['гидравлический динамометрический ключ', 'гидроключ'], tr: ['hidrolik tork anahtarı'] },
  'pneumatic torque wrench': { es: ['llave de torque neumática', 'llave dinamométrica neumática'], de: ['pneumatischer Drehmomentschrauber', 'Druckluft-Drehmomentschlüssel'], fr: ['clé dynamométrique pneumatique'], it: ['chiave dinamometrica pneumatica'], pt: ['chave de torque pneumática'], ar: ['مفتاح عزم هوائي'], ru: ['пневматический динамометрический ключ', 'пневмоключ'], tr: ['pnömatik tork anahtarı'] },
  'electric torque wrench': { es: ['llave dinamométrica eléctrica', 'llave de torque eléctrica'], de: ['elektrischer Drehmomentschrauber'], fr: ['clé dynamométrique électrique'], it: ['chiave dinamometrica elettrica'], pt: ['chave de torque elétrica'], ar: ['مفتاح عزم كهربائي'], ru: ['электрический динамометрический ключ'], tr: ['elektrikli tork anahtarı'] },
  'torque multiplier': { es: ['multiplicador de par', 'multiplicador de torque'], 'es-MX': ['multiplicador de torque'], de: ['Drehmomentvervielfacher'], fr: ['multiplicateur de couple'], it: ['moltiplicatore di coppia'], pt: ['multiplicador de torque'], ar: ['مضاعف عزم الدوران'], ru: ['мультипликатор крутящего момента'], tr: ['tork çoğaltıcı'] },
  'bolt tensioner': { es: ['tensor hidráulico de pernos', 'tensionador de pernos'], de: ['hydraulischer Schraubenspanner', 'Schraubenspannzylinder'], fr: ['tendeur de goujons hydraulique', 'tendeur de boulons'], it: ['tenditore idraulico per bulloni', 'tensionatore idraulico'], pt: ['tensionador hidráulico de parafusos'], ar: ['مشد مسامير هيدروليكي'], ru: ['гидравлический натяжитель шпилек'], tr: ['hidrolik cıvata germe cihazı'] },
  'tube expander': { es: ['expansor de tubos', 'mandrilado de tubos'], de: ['Rohraufweiter', 'Rohrwalze'], fr: ['expanseur de tubes', 'mandrin d’expansion'], it: ['espansore per tubi', 'mandrino per tubi'], pt: ['expansor de tubos'], ar: ['موسّع أنابيب'], ru: ['трубная вальцовка', 'вальцовка труб'], tr: ['boru genişletici'] },
  'hot tapping machine': { es: ['máquina de hot tapping', 'máquina de perforación en carga'], de: ['Hot-Tapping-Maschine', 'Anbohrmaschine unter Druck'], fr: ['machine de piquage en charge'], it: ['macchina per foratura in carico', 'hot tapping'], pt: ['máquina de hot tapping', 'máquina de perfuração em carga'], ar: ['ماكينة التثقيب على الساخن'], ru: ['установка для врезки под давлением'], tr: ['basınç altında delme makinesi'] },
  'flange facing machine': { es: ['máquina de refrentado de bridas'], de: ['Flanschbearbeitungsmaschine'], fr: ['machine de surfaçage de brides'], it: ['macchina per spianatura flange'], pt: ['máquina de faceamento de flanges'], ar: ['ماكينة تسوية أسطح الفلنجات'], ru: ['станок для обработки фланцев'], tr: ['flanş yüzey işleme makinesi'] },
  'on-site machining': { es: ['mecanizado in situ', 'mecanizado en sitio'], 'es-MX': ['maquinado en sitio', 'maquinado in situ'], de: ['Vor-Ort-Bearbeitung', 'mobile Zerspanung'], fr: ['usinage sur site', 'usinage in situ'], it: ['lavorazioni meccaniche in sito'], pt: ['usinagem in loco', 'usinagem em campo'], ar: ['التشغيل الميداني', 'تشغيل ميكانيكي في الموقع'], ru: ['выездная механическая обработка'], tr: ['yerinde talaşlı imalat'] },
  'hydraulic pump': { es: ['bomba hidráulica'], de: ['Hydraulikpumpe'], fr: ['pompe hydraulique'], it: ['pompa idraulica'], pt: ['bomba hidráulica'], ar: ['مضخة هيدروليكية'], ru: ['гидравлический насос', 'гидронасос'], tr: ['hidrolik pompa'] },
  'bolting services': { es: ['servicios de torqueado de bridas', 'servicios de apriete de pernos'], 'es-MX': ['servicio de torqueo de bridas'], de: ['Flanschverschraubung', 'Schraubdienstleistungen'], fr: ['service de boulonnage', 'boulonnage de brides'], it: ['servizi di serraggio flange', 'bullonatura'], pt: ['serviços de torque de flanges', 'serviços de aperto de parafusos'], ar: ['خدمات ربط الفلنجات'], ru: ['услуги по затяжке фланцевых соединений'], tr: ['flanş cıvata sıkma hizmetleri'] },
  'oil and gas': { es: ['petróleo y gas', 'industria del petróleo y gas'], 'es-MX': ['petróleo y gas', 'industria petrolera'], de: ['Öl und Gas', 'Öl- und Gasindustrie'], fr: ['pétrole et gaz', 'industrie pétrolière et gazière'], it: ['petrolio e gas', 'settore oil and gas'], pt: ['petróleo e gás', 'indústria de petróleo e gás'], ar: ['النفط والغاز', 'صناعة النفط والغاز'], ru: ['нефть и газ', 'нефтегазовая промышленность'], tr: ['petrol ve gaz', 'petrol ve doğalgaz sektörü'] },
  'power generation': { es: ['generación de energía', 'centrales eléctricas'], de: ['Stromerzeugung', 'Kraftwerke'], fr: ['production d’électricité', 'centrales électriques'], it: ['generazione di energia', 'centrali elettriche'], pt: ['geração de energia', 'usinas de energia'], ar: ['توليد الطاقة', 'محطات الطاقة'], ru: ['производство электроэнергии', 'электростанции'], tr: ['enerji üretimi', 'enerji santralleri'] },
  'wind turbine': { es: ['aerogenerador', 'turbina eólica'], de: ['Windkraftanlage', 'Windturbine'], fr: ['éolienne', 'turbine éolienne'], it: ['turbina eolica', 'aerogeneratore'], pt: ['turbina eólica', 'aerogerador'], ar: ['توربينات الرياح'], ru: ['ветрогенератор', 'ветротурбина'], tr: ['rüzgar türbini'] },
  flange: { es: ['brida', 'bridas'], de: ['Flansch'], fr: ['bride'], it: ['flangia'], pt: ['flange'], ar: ['فلنجة', 'وصلة فلنجة'], ru: ['фланец'], tr: ['flanş'] },
  pipeline: { es: ['oleoducto', 'tubería'], de: ['Rohrleitung', 'Pipeline'], fr: ['pipeline', 'canalisation'], it: ['oleodotto', 'tubazione'], pt: ['oleoduto', 'tubulação'], ar: ['خط أنابيب', 'خطوط الأنابيب'], ru: ['трубопровод'], tr: ['boru hattı'] },
  petrochemical: { es: ['petroquímica'], de: ['Petrochemie'], fr: ['pétrochimie'], it: ['petrolchimico'], pt: ['petroquímica'], ar: ['البتروكيماويات'], ru: ['нефтехимия'], tr: ['petrokimya'] },
  refinery: { es: ['refinería'], de: ['Raffinerie'], fr: ['raffinerie'], it: ['raffineria'], pt: ['refinaria'], ar: ['مصفاة'], ru: ['нефтеперерабатывающий завод'], tr: ['rafineri'] },
  'heat exchanger': { es: ['intercambiador de calor'], de: ['Wärmetauscher'], fr: ['échangeur de chaleur'], it: ['scambiatore di calore'], pt: ['trocador de calor'], ar: ['مبادل حراري'], ru: ['теплообменник'], tr: ['eşanjör', 'ısı eşanjörü'] }
};
const NOTE = {
  'es-ES': 'In Spain buyers say "llave dinamométrica" and "mecanizado"; "bomba hidráulica" is the standard word for a hydraulic pump.',
  'es-MX': 'In Mexico and most of Latin America "llave de torque", "torquímetro" and "maquinado" are used more than the Spanish-from-Spain words.',
  'pt-BR': 'In Brazil "usinagem" and "torquímetro" are common; Portugal uses "maquinagem" and "chave dinamométrica".',
  'de-DE': 'German buyers search long compound words. "Hydraulik-Drehmomentschrauber" is the trade term, "Drehmomentschlüssel" is what a general buyer types.',
  'ar-AE': 'In the Gulf many buyers search in English or mixed Arabic and English, so keep the English keyword as well as the Arabic one.',
  'ar-SA': 'Saudi buyers search in both Arabic and English; Arabic terms for tools differ slightly between Gulf and Egyptian usage.',
  'fr-FR': 'French buyers use "clé dynamométrique" for torque wrenches and "boulonnage" for bolting work.'
};
const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function glossary(keyword, m) {
  const k = norm(keyword), [cc, , lang] = m, out = [];
  for (const [en, byLang] of Object.entries(G)) {
    const e = norm(en);
    if (!(k.includes(e) || (k.length >= 5 && e.includes(k)))) continue;
    const list = byLang[lang + '-' + cc] || byLang[lang] || [];
    list.forEach((term, i) => out.push({ term, english: en, intent: /service/.test(en) ? 'commercial' : 'transactional', useIn: i === 0 ? 'title, H1 and URL' : 'body copy and meta description', note: i === 0 ? 'Most common trade term in this market.' : 'Alternative wording buyers also use.' }));
  }
  const seen = new Set();
  return out.filter((x) => !seen.has(x.term) && seen.add(x.term)).slice(0, 8);
}

const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const INTENTS = ['informational', 'commercial', 'transactional', 'navigational'];

async function groq(keyword, m) {
  const [cc, country, lang, language] = m, g = cfg.groq;
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 30000);
  let r;
  try {
    r = await fetch(g.api.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + g.key },
      body: JSON.stringify({
        model: g.model, temperature: 0.3, max_tokens: 4000, response_format: { type: 'json_object' }, ...(/gpt-oss/.test(g.model) ? { reasoning_effort: 'low' } : {}),
        messages: [
          { role: 'system', content: 'You are a multilingual SEO specialist for TRITORC, a manufacturer of industrial bolting, torque, tensioning, hot tapping and on-site machining tools. You reply with one JSON object and nothing else.' },
          { role: 'user', content: `Base keyword (English): "${keyword}"\nTarget market: ${country} (${cc}), language: ${language} (${lang}).\n\nList up to 8 keywords that industrial buyers in this market really type into Google for this product or service. Use the local trade vocabulary and local spelling, not word-for-word translations, and include regional variants and a common English search term if buyers there often search in English. Return JSON exactly like:\n{"regionNote":"one or two sentences on how search behaviour or vocabulary differs in this market","keywords":[{"term":"keyword in the local language","english":"plain English meaning","intent":"informational|commercial|transactional|navigational","useIn":"title|H1|URL|meta description|body copy","note":"short reason or regional difference"}]}` }
        ]
      })
    });
  } catch (e) { throw Object.assign(new Error(e.name === 'AbortError' ? 'Groq did not answer in 30 seconds.' : 'Could not reach Groq.'), { own: true, status: 502 }); }
  finally { clearTimeout(timer); }
  if (r.status === 401 || r.status === 403) throw Object.assign(new Error('Groq rejected the API key. Check GROQ_API_KEY in backend/.env.'), { own: true, status: 502 });
  if (r.status === 429) throw Object.assign(new Error('Groq rate limit reached. Wait a minute and try again.'), { own: true, status: 429 });
  if (!r.ok) throw Object.assign(new Error('Groq returned an error (' + r.status + '). If it says the model is unavailable, change GROQ_MODEL in backend/.env.'), { own: true, status: 502 });
  const j = await r.json().catch(() => null);
  let o; try { o = JSON.parse(j.choices[0].message.content); } catch { throw Object.assign(new Error('Groq did not return valid suggestions. Try again.'), { own: true, status: 502 }); }
  const seen = new Set(), keywords = (Array.isArray(o.keywords) ? o.keywords : []).map((x) => ({
    term: clean(x && x.term, 80), english: clean(x && x.english, 100), intent: INTENTS.includes(String(x && x.intent).toLowerCase()) ? String(x.intent).toLowerCase() : 'commercial',
    useIn: clean(x && x.useIn, 60), note: clean(x && x.note, 200)
  })).filter((x) => x.term.length >= 2 && !seen.has(x.term.toLowerCase()) && seen.add(x.term.toLowerCase())).slice(0, 8);
  return { keywords, regionNote: clean(o.regionNote, 400) };
}

// Safety cap on paid calls: repeated searches are answered from a cache, and Groq is called at most cfg.groq.limit times a day.
const cache = new Map();
let mem = { d: '', n: 0 };
const today = () => new Date().toISOString().slice(0, 10);
export const resetGroqUsage = () => { mem = { d: '', n: 0 }; cache.clear(); };
function used(g) {
  let n = mem.d === today() ? mem.n : 0;
  if (g.usageFile) { try { const j = JSON.parse(fs.readFileSync(g.usageFile, 'utf8')); if (j.day === today()) n = Math.max(n, j.n); } catch { /* no file yet */ } }
  return n;
}
function bump(g) {
  const n = used(g) + 1; mem = { d: today(), n };
  if (g.usageFile) { try { fs.mkdirSync(path.dirname(g.usageFile), { recursive: true }); fs.writeFileSync(g.usageFile, JSON.stringify({ day: today(), n })); } catch { /* counting still works in memory */ } }
  return n;
}

export async function suggestLocal({ keyword, country, language }) {
  const kw = clean(keyword, 80);
  if (!/^[\p{L}\p{N}][\p{L}\p{N} '&/.-]{1,79}$/u.test(kw)) throw Object.assign(new Error('Type the base keyword (letters and numbers, 2 to 80 characters).'), { own: true, status: 400 });
  const m = findMarket(country, language);
  if (!m) throw Object.assign(new Error('Pick one of the listed markets.'), { own: true, status: 400 });
  const [cc, countryName, lang, languageName] = m, base = { base: kw, country: cc, countryName, language: lang, languageName };
  const gl = glossary(kw, m), note = NOTE[lang + '-' + cc] || '';
  if (cfg.groq.key) {
    const g0 = cfg.groq, ck = [kw.toLowerCase(), cc, lang].join('|'), hit = g0.cacheMs && cache.get(ck);
    if (hit && Date.now() - hit.at < g0.cacheMs) return hit.v;
    if (used(g0) >= (g0.limit ?? Infinity)) {
      const w = 'Daily Groq limit reached (' + g0.limit + ' calls; change GROQ_DAILY_LIMIT in backend/.env). ';
      if (gl.length) return { ...base, source: 'glossary', regionNote: note, keywords: gl, warning: w + 'Showing the built-in glossary instead.' };
      throw Object.assign(new Error(w + 'Try again tomorrow, or use a keyword from the built-in glossary.'), { own: true, status: 429 });
    }
    try { bump(g0); const g = await groq(kw, m); if (g.keywords.length) { const v = { ...base, source: 'groq', regionNote: g.regionNote || note, keywords: g.keywords }; if (g0.cacheMs) cache.set(ck, { at: Date.now(), v }); return v; } }
    catch (e) { if (!gl.length) throw e; return { ...base, source: 'glossary', regionNote: note, keywords: gl, warning: e.message + ' Showing the built-in glossary instead.' }; }
  }
  if (gl.length) return { ...base, source: 'glossary', regionNote: note, keywords: gl, warning: cfg.groq.key ? '' : 'Groq is not set up (GROQ_API_KEY in backend/.env), so these come from the built-in glossary of TRITORC product terms. Set the key for suggestions on any keyword.' };
  return { ...base, source: 'none', regionNote: note, keywords: [], warning: cfg.groq.key ? 'No suggestions came back for this keyword. Try a more specific product or service name.' : 'This keyword is not in the built-in glossary and Groq is not set up. Add GROQ_API_KEY to backend/.env to get suggestions for any keyword.' };
}
