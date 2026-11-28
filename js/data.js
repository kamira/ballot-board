/* =========================================================
 * Ballot Board — 資料層（Mock）
 * 之後以中選會 API adapter 取代 buildAll() / simulateAll()，
 * 只要輸出相同的 contest 結構即可。
 *
 * contest = {
 *   id, title, seats, voters,
 *   stationsTotal, stationsReported,   // 投開票所數
 *   issuedTotal, issuedReported,       // 領票數：全部投開票所 / 已開票投開票所
 *   candidates: [{ no, name, party, votes }]
 * }
 * ========================================================= */
"use strict";

const POLL_INTERVAL = 8; // 秒；正式環境依中選會 API 更新頻率調整

const PARTIES = {
  A: { name: "藍鵲黨", color: "#3b6fd8" },
  B: { name: "綠島黨", color: "#2fa36b" },
  C: { name: "白鷺黨", color: "#27b5c4" },
  D: { name: "無黨籍", color: "#9aa3b5" },
  Y: { name: "同意", color: "#29b38a" },
  N: { name: "不同意", color: "#e2694a" },
};
const CANDIDATE_PARTIES = ["A", "B", "C", "D"];

/* ---------- 即時資料來源 ----------
 * 預設讀 poller 推到 data 分支的 results.json；網址加 ?source=mock 改用模擬資料。 */
const SOURCE = new URLSearchParams(location.search).get("source") === "mock" ? "mock" : "live";
// 優先用 GitHub contents API（即時、每位觀眾每小時 60 次）；額度用完時改用 raw（CDN 快取約 5 分鐘）
const LIVE_API = "https://api.github.com/repos/kamira/ballot-board/contents/results.json?ref=data";
const LIVE_RAW = "https://raw.githubusercontent.com/kamira/ballot-board/data/results.json";
const LIVE_POLL_INTERVAL = 75; // 秒；48 次/小時，低於 API 額度；poller 每 60 秒更新一次

// 真實政黨顏色（未列出的政黨依名稱產生固定顏色）
const PARTY_COLORS = {
  "中國國民黨": "#2d5bd7",
  "民主進步黨": "#1b9431",
  "台灣民眾黨": "#28c8c8",
  "時代力量": "#f5c400",
  "台灣基進": "#a73f24",
  "社會民主黨": "#e5007f",
  "綠黨": "#73be00",
  "親民黨": "#ff6310",
  "新黨": "#ffd400",
  "無黨團結聯盟": "#c20f51",
  "無黨籍及未經政黨推薦": "#9aa3b5",
};

function partyInfo(p) {
  if (PARTIES[p]) return PARTIES[p];
  let color = PARTY_COLORS[p];
  if (!color) {
    let h = 0;
    for (const ch of p) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    color = `hsl(${h % 360}, 35%, 55%)`;
  }
  return { name: p === "無黨籍及未經政黨推薦" ? "無黨籍" : p, color };
}

/** results.json（poller 產出）→ DATA[view][county] = contest[]，欄位對齊模擬資料 */
function liveToData(json) {
  const DATA = {};
  for (const [view, byCounty] of Object.entries(json.views)) {
    DATA[view] = {};
    for (const [county, list] of Object.entries(byCounty)) {
      DATA[view][county] = list.map(c => {
        const scale = c.stationsReported ? c.stationsTotal / c.stationsReported : 0;
        return {
          ...c,
          town: null,
          // 選舉人數只有已完成投票所的數字，未開完前同樣依投開票所比例推估
          // 公投頁面有「投票權人總數」直接用；其他選舉只有已完成投票所的數字，依投開票所比例推估
          voters: c.votersTotal ?? (c.stationsReported >= c.stationsTotal ? c.electorsReported : Math.round(c.electorsReported * scale)),
          candidates: c.candidates.map(k => ({ ...k })),
          pred: c.towns ? stratifiedPrediction(c) : null,
        };
      });
    }
  }
  return DATA;
}

// 縣市選舉人數（約略值，僅供模擬比例）
const ELECTORATE = {
  "新北市": 3400000, "臺中市": 2300000, "高雄市": 2300000, "臺北市": 2100000,
  "桃園市": 1900000, "臺南市": 1600000, "彰化縣": 1000000, "屏東縣": 700000,
  "雲林縣": 560000, "苗栗縣": 450000, "新竹縣": 450000, "嘉義縣": 420000,
  "南投縣": 410000, "宜蘭縣": 380000, "新竹市": 350000, "基隆市": 310000,
  "花蓮縣": 270000, "嘉義市": 210000, "臺東縣": 180000, "金門縣": 120000,
  "澎湖縣": 90000, "連江縣": 12000,
};

const COUNCIL_TYPES = {
  regional: { label: "區域議員" },
  plain: {
    label: "平地原住民議員",
    counties: ["新北市", "臺北市", "桃園市", "臺中市", "臺南市", "高雄市", "基隆市", "宜蘭縣",
      "新竹縣", "苗栗縣", "南投縣", "屏東縣", "花蓮縣", "臺東縣"],
  },
  mountain: {
    label: "山地原住民議員",
    counties: ["新北市", "桃園市", "臺中市", "高雄市", "宜蘭縣", "新竹縣", "苗栗縣", "南投縣",
      "嘉義縣", "屏東縣", "花蓮縣", "臺東縣"],
  },
};

const REFERENDUMS = {
  r1: { no: 1, question: "你是否同意各級學校每學期應至少安排一週戶外教學？" },
  r2: { no: 2, question: "你是否同意訂定每年十一月第四個週六為全國淨灘日？" },
  r3: { no: 3, question: "你是否同意新建公有建築應設置屋頂綠化設施？" },
};

/** 導覽列結構：群組只有一個 view 時為直接按鈕，否則為可展開子選單 */
const NAV = [
  { group: "mayor", label: "縣市長", views: [["mayor", "縣市長"]] },
  {
    group: "council", label: "縣市議員",
    views: Object.entries(COUNCIL_TYPES).map(([k, t]) => [`council:${k}`, t.label]),
  },
  { group: "village", label: "村里長", views: [["village", "村里長"]] },
  {
    group: "referendum", label: "公投",
    views: Object.entries(REFERENDUMS).map(([k, r]) => [`referendum:${k}`, `第${r.no}案`, r.question]),
  },
];

// 即時模式：公投案次與主文以中選會資料為準，資料到之前選單先停用
if (SOURCE === "live") {
  for (const k of Object.keys(REFERENDUMS)) delete REFERENDUMS[k];
  NAV.find(n => n.group === "referendum").views = [];
}

/** 用 results.json 的 referendums 設定公投選單 */
function setLiveReferendums(refs) {
  if (!refs) return;
  for (const k of Object.keys(REFERENDUMS)) delete REFERENDUMS[k];
  Object.assign(REFERENDUMS, refs);
  NAV.find(n => n.group === "referendum").views =
    Object.entries(refs).map(([k, r]) => [`referendum:${k}`, `第${r.no}案`, r.question]);
  if (typeof renderNavMenu === "function") renderNavMenu();
}

function viewLabel(view) {
  for (const n of NAV) for (const [v, l] of n.views) if (v === view) return n.views.length > 1 ? `${n.label} › ${l}` : l;
  return view;
}
const groupOf = view => view.split(":")[0];

/* ---------- RNG / 名字 ---------- */
function seeded(str) {
  let h = 2166136261;
  for (const c of str) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909)) >>> 0) / 4294967296;
}
const pick = (rnd, arr) => arr[Math.floor(rnd() * arr.length)];
const between = (rnd, a, b) => a + rnd() * (b - a);

const SURNAMES = "陳林黃張李王吳劉蔡楊許鄭謝郭洪曾邱廖賴周徐蘇葉莊呂江何蕭羅高潘簡朱鍾彭游詹胡施沈余趙盧梁".split("");
const GIVEN = ("志明淑芬建宏雅婷俊傑怡君家豪美玲冠宇佳穎宗翰欣怡承恩思妤柏翰詩涵" +
  "文華秀英國峰麗珠信良素貞明德惠如正雄玉蘭宏達靜宜偉倫曉萍子軒品妍").match(/../g);
const VILLAGE_NAMES = ("中正中山民生民權仁愛和平光復復興忠孝信義大同文化中興永安福德新興成功" +
  "勝利自強建國長安東興西門南興北辰龍山泰安").match(/../g);

const personName = rnd => pick(rnd, SURNAMES) + pick(rnd, GIVEN);

function shuffleNumbers(rnd, list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  list.forEach((c, i) => (c.no = i + 1));
  return list;
}

function makeCandidates(rnd, parties, weightOf) {
  return shuffleNumbers(rnd, parties.map(p => ({
    party: p,
    name: personName(rnd),
    weight: weightOf(p),
    drift: (rnd() - 0.5) * 0.6, // 開票過程中得票率會隨進度漂移，讓預測與最終結果有落差
    votes: 0,
  })));
}

function makeContest(rnd, o) {
  return {
    id: o.id, title: o.title, town: o.town ?? null, seats: o.seats ?? 1,
    voters: o.voters,
    stationsTotal: o.stations, stationsReported: 0,
    issuedTotal: Math.round(o.voters * o.turnout), issuedReported: 0,
    invalidRate: 0.008 + rnd() * 0.015,
    speed: o.speed, startTick: o.startTick ?? 0,
    candidates: o.candidates,
  };
}

/* ---------- 各選舉類別產生器 ---------- */
function buildMayor(county) {
  const rnd = seeded("mayor" + county);
  const voters = ELECTORATE[county] ?? 300000;
  const parties = ["A", "B"];
  if (rnd() > 0.45) parties.push("C");
  if (rnd() > 0.55) parties.push("D");
  return [makeContest(rnd, {
    id: `mayor-${county}`, title: `${county}長`, voters,
    stations: Math.max(8, Math.round(voters / 1150)),
    turnout: between(rnd, 0.55, 0.7), speed: between(rnd, 0.03, 0.09),
    candidates: makeCandidates(rnd, parties, p => (p === "A" || p === "B") ? between(rnd, 0.6, 1.4) : between(rnd, 0.1, 0.45)),
  })];
}

function buildCouncil(county, type) {
  const def = COUNCIL_TYPES[type];
  if (def.counties && !def.counties.includes(county)) return [];
  const rnd = seeded(`council-${type}-${county}`);
  const countyVoters = ELECTORATE[county] ?? 300000;
  const weightOf = p => ({ A: between(rnd, 0.8, 1.4), B: between(rnd, 0.8, 1.4), C: between(rnd, 0.4, 0.9), D: between(rnd, 0.2, 0.8) })[p];

  if (type !== "regional") {
    const voters = Math.round(between(rnd, 3000, 45000));
    const seats = 1 + Math.floor(rnd() * 3);
    const parties = Array.from({ length: seats + 1 + Math.floor(rnd() * 3) }, () => pick(rnd, ["A", "A", "B", "D", "D"]));
    return [makeContest(rnd, {
      id: `council-${type}-${county}`, title: def.label, seats, voters,
      stations: Math.max(3, Math.round(voters / 600)),
      turnout: between(rnd, 0.5, 0.65), speed: between(rnd, 0.05, 0.12),
      candidates: makeCandidates(rnd, parties, weightOf),
    })];
  }

  const districts = Math.max(1, Math.min(12, Math.round(countyVoters / 260000)));
  const shares = Array.from({ length: districts }, () => between(rnd, 0.7, 1.3));
  const sum = shares.reduce((a, b) => a + b, 0);
  return shares.map((s, i) => {
    const voters = Math.round((countyVoters * s) / sum);
    const seats = Math.max(1, Math.min(8, Math.round(voters / 55000)));
    const n = seats + 1 + Math.floor(rnd() * 4);
    const parties = Array.from({ length: n }, () => pick(rnd, ["A", "A", "A", "B", "B", "B", "C", "D", "D"]));
    return makeContest(rnd, {
      id: `council-regional-${county}-${i + 1}`,
      title: `第${String(i + 1).padStart(2, "0")}選區`, seats, voters,
      stations: Math.max(4, Math.round(voters / 1150)),
      turnout: between(rnd, 0.55, 0.7), speed: between(rnd, 0.03, 0.09), startTick: Math.floor(rnd() * 2),
      candidates: makeCandidates(rnd, parties, weightOf),
    });
  });
}

function buildVillage(county, towns) {
  const rnd = seeded("village" + county);
  const out = [];
  for (const town of towns) {
    const suffix = town.endsWith("鄉") ? "村" : "里";
    const names = [...VILLAGE_NAMES].sort(() => rnd() - 0.5).slice(0, 3 + Math.floor(rnd() * 4));
    for (const nm of names) {
      const voters = Math.round(between(rnd, 800, 6000));
      const n = rnd() < 0.3 ? 1 : 2 + Math.floor(rnd() * 2); // 約三成同額競選
      const parties = Array.from({ length: n }, () => (rnd() < 0.8 ? "D" : pick(rnd, ["A", "B"])));
      out.push(makeContest(rnd, {
        id: `village-${county}-${town}-${nm}`, title: nm + suffix, town, voters,
        stations: Math.ceil(voters / 1500),
        turnout: between(rnd, 0.5, 0.72), speed: between(rnd, 0.3, 0.7), startTick: Math.floor(rnd() * 8),
        candidates: makeCandidates(rnd, parties, () => between(rnd, 0.5, 1.5)),
      }));
    }
  }
  return out;
}

function buildReferendum(county, key) {
  const caseRnd = seeded("ref-case" + key);
  const bias = between(caseRnd, 0.42, 0.68);
  const rnd = seeded(`ref-${key}-${county}`);
  const voters = ELECTORATE[county] ?? 300000;
  const yes = Math.min(0.85, Math.max(0.2, bias + (rnd() - 0.5) * 0.2));
  return [makeContest(rnd, {
    id: `ref-${key}-${county}`, title: `第${REFERENDUMS[key].no}案`, voters,
    stations: Math.max(8, Math.round(voters / 1150)),
    turnout: between(rnd, 0.36, 0.5), speed: between(rnd, 0.03, 0.09),
    candidates: [
      { no: 1, name: "同意", party: "Y", weight: yes, drift: (rnd() - 0.5) * 0.3, votes: 0 },
      { no: 2, name: "不同意", party: "N", weight: 1 - yes, drift: (rnd() - 0.5) * 0.3, votes: 0 },
    ],
  })];
}

/** 產生所有 view 的資料：DATA[view][county] = contest[] */
function buildAll(counties, townsByCounty) {
  const DATA = {};
  const put = (view, fn) => { DATA[view] = Object.fromEntries(counties.map(c => [c, fn(c)])); };
  put("mayor", buildMayor);
  for (const t of Object.keys(COUNCIL_TYPES)) put(`council:${t}`, c => buildCouncil(c, t));
  put("village", c => buildVillage(c, townsByCounty[c] ?? []));
  for (const k of Object.keys(REFERENDUMS)) put(`referendum:${k}`, c => buildReferendum(c, k));
  return DATA;
}

/* ---------- 模擬一次 API 回應 ---------- */
function simulateContest(c, tick) {
  if (tick < c.startTick || c.stationsReported >= c.stationsTotal) return;
  const remaining = c.stationsTotal - c.stationsReported;
  const n = Math.min(remaining, Math.max(1, Math.round(c.stationsTotal * c.speed * (0.4 + Math.random()))));
  c.stationsReported += n;

  let issued;
  if (c.stationsReported === c.stationsTotal) {
    issued = c.issuedTotal - c.issuedReported;
  } else {
    issued = Math.round((c.issuedTotal * n / c.stationsTotal) * (0.85 + Math.random() * 0.3));
    issued = Math.min(issued, c.issuedTotal - c.issuedReported - (c.stationsTotal - c.stationsReported));
  }
  issued = Math.max(0, issued);
  c.issuedReported += issued;

  const valid = Math.round(issued * (1 - c.invalidRate));
  const p = c.stationsReported / c.stationsTotal;
  const ws = c.candidates.map(k => Math.max(0.01, k.weight * (1 + k.drift * (p - 0.5))) * (0.9 + Math.random() * 0.2));
  const sum = ws.reduce((a, b) => a + b, 0);
  c.candidates.forEach((k, i) => (k.votes += Math.round((valid * ws[i]) / sum)));
}

function simulateAll(DATA, tick) {
  for (const byCounty of Object.values(DATA))
    for (const list of Object.values(byCounty))
      for (const c of list) simulateContest(c, tick);
}

/* =========================================================
 * 計算 / 預測
 * 預測規則：預測得票 = 目前得票 ÷ 已開票投開票所的領票數 × 全部投開票所總領票數
 * ========================================================= */
const validVotes = c => c.candidates.reduce((a, k) => a + k.votes, 0);
const progressOf = c => c.stationsReported / c.stationsTotal;
const isDone = c => c.stationsReported >= c.stationsTotal;
const isUnopposed = c => c.candidates.length === 1 && c.seats === 1;
const ranked = c => [...c.candidates].sort((a, b) => b.votes - a.votes || a.no - b.no);
const leaderOf = c => (validVotes(c) ? ranked(c)[0] : null);

/**
 * 分層預測（縣市長）：各鄉鎮市區各自等比例放大後加總。
 *   已開票的鄉鎮市區：得票 × 該區總投開票所 ÷ 該區已開投開票所
 *     （= 得票 ÷ 該區已開領票數 × 該區推估總領票數，領票數依投開票所比例推估）
 *   尚未開票的鄉鎮市區：已開部分的預測得票率 × 該區投開票所數 × 每所平均有效票
 * 可避免「先開出的地區」左右整個縣市的預測。回傳 {號次: 預測票數}；沒有鄉鎮市區資料時回傳 null。
 */
function stratifiedPrediction(c) {
  const towns = Object.values(c.towns ?? {});
  if (!towns.some(t => t.st[0] > 0)) return null;
  const n = c.candidates.length;
  const pred = new Array(n).fill(0);
  let repStations = 0, repVotes = 0, missingStations = 0;
  for (const t of towns) {
    const [rep, tot] = t.st;
    if (!rep) { missingStations += tot; continue; }
    for (let i = 0; i < n; i++) pred[i] += (t.v[i] ?? 0) * tot / rep;
    repStations += rep;
    repVotes += t.v.reduce((a, b) => a + b, 0);
  }
  const sum = pred.reduce((a, b) => a + b, 0);
  const perStation = repStations ? repVotes / repStations : 0;
  if (sum) for (let i = 0; i < n; i++) pred[i] += (pred[i] / sum) * missingStations * perStation;
  return Object.fromEntries(c.candidates.map((k, i) => [k.no, Math.round(pred[i])]));
}

function predVotes(c, k) {
  if (isDone(c)) return k.votes;               // 開完票即為最終得票
  if (c.pred && c.pred[k.no] != null) return c.pred[k.no];
  // 沒有鄉鎮市區資料（議員各選區本身就是各自放大）：依領票數比例放大
  return c.issuedReported ? Math.round((k.votes * c.issuedTotal) / c.issuedReported) : 0;
}
const predValid = c => c.candidates.reduce((a, k) => a + predVotes(c, k), 0);

/** 預測當選者（開票完成時即為正式當選） */
function electedOf(c) {
  if (!validVotes(c)) return [];
  // 中選會已標註當選（◎ / ●）時以官方為準，婦女保障名額也會正確反映
  if (isDone(c) && c.candidates.some(k => k.elected)) return c.candidates.filter(k => k.elected);
  if (isUnopposed(c)) {
    // 同額競選：得票數須達選舉人總數 20%
    const k = c.candidates[0];
    return predVotes(c, k) >= c.voters * 0.2 ? [k] : [];
  }
  // 開票中：依預測得票排序（分區預測可能與目前領先者不同）
  return [...c.candidates].sort((a, b) => predVotes(c, b) - predVotes(c, a) || a.no - b.no).slice(0, c.seats);
}

function aggregate(list) {
  const a = { stTot: 0, stRep: 0, issTot: 0, issRep: 0, valid: 0, voters: 0, seats: 0, done: 0, n: list.length };
  for (const c of list) {
    a.stTot += c.stationsTotal; a.stRep += c.stationsReported;
    a.issTot += c.issuedTotal; a.issRep += c.issuedReported;
    a.valid += validVotes(c); a.voters += c.voters; a.seats += c.seats;
    if (isDone(c)) a.done++;
  }
  return a;
}

function seatsByParty(list) {
  const s = {};
  for (const c of list) for (const k of electedOf(c)) s[k.party] = (s[k.party] || 0) + 1;
  return s;
}

/** 公投全國結果：同意 > 不同意 且 同意 ≥ 選舉人總數 1/4 */
function referendumNational(byCounty) {
  const r = { yes: 0, no: 0, predYes: 0, predNo: 0, voters: 0 };
  for (const list of Object.values(byCounty)) for (const c of list) {
    const [y, n] = c.candidates;
    r.yes += y.votes; r.no += n.votes;
    r.predYes += predVotes(c, y); r.predNo += predVotes(c, n);
    r.voters += c.voters;
  }
  r.threshold = Math.ceil(r.voters / 4);
  r.pass = r.predYes > r.predNo && r.predYes >= r.threshold;
  return r;
}

const fmt = n => Math.round(n).toLocaleString("zh-TW");
const pct = (n, d) => (d ? (n / d) * 100 : 0);
