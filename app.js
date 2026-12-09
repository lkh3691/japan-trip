import { firebaseConfig, TRIP_ID } from "./config.js";
const FB = "https://www.gstatic.com/firebasejs/10.12.2/";
let initializeApp, initializeFirestore, persistentLocalCache, collection, doc, setDoc, deleteDoc, onSnapshot;

const CATS = [
  {k:"교통", e:"🚃", c:"#0A84FF"}, {k:"숙박", e:"🏨", c:"#5E5CE6"}, {k:"식비", e:"🍜", c:"#30B158"},
  {k:"카페", e:"☕", c:"#A2845E"}, {k:"관광", e:"⛩️", c:"#FF375F"}, {k:"쇼핑", e:"🛍️", c:"#FF9F0A"},
  {k:"기타", e:"📦", c:"#8E8E93"}
];
// min: 이 금액 이상이어야 혜택, max: 이 금액까지 혜택
const TRIP_DAYS = ["2026-12-09","2026-12-10","2026-12-11","2026-12-12"];
const CARDS = [
  {id:"npay_money", name:"네이버페이머니카드",  min:null,   max:100000, benefit:"1만원"},
  {id:"npay_qr",    name:"네이버페이 QR 결제",  min:null,   max:100000, benefit:"1만원"},
  {id:"kakao_qr",   name:"카카오페이 QR 결제",  min:13000,  max:null,   benefit:"", perPayment:true},
  {id:"unionpay",   name:"경훈 유니온페이 카드", min:100000, max:500000, benefit:"10%"},
  {id:"cash",       name:"현금",               min:null,   max:null,   benefit:""},
  {id:"etc",        name:"기타",               min:null,   max:null,   benefit:""}
];
const DEFAULTS = () => ({ title:"일본여행", people:["동생","친구"], rate:930, usd:1335, cards: Object.fromEntries(CARDS.map(c => [c.id, {min:c.min, max:c.max, benefit:c.benefit}])) });
const normalize = v => { const d = DEFAULTS(); v = v || {}; return {
  title: v.title || d.title,
  people: Array.isArray(v.people) && v.people.length === 2 ? v.people : d.people,
  rate: Number(v.rate) > 0 ? Number(v.rate) : d.rate,
  usd: Number(v.usd) > 0 ? Number(v.usd) : d.usd,
  cards: {...d.cards, ...(v.cards || {})}
}; };

const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
const num = n => Math.round(n).toLocaleString("ko-KR");
const catOf = k => CATS.find(c => c.k === k) || CATS[CATS.length-1];
const cardOf = id => CARDS.find(c => c.id === id) || CARDS[CARDS.length-1];
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; };
const dayLabel = (s, week=true) => { const [y,m,d] = s.split("-").map(Number); return `${m}월 ${d}일` + (week ? ` ${"일월화수목금토"[new Date(y,m-1,d).getDay()]}요일` : ""); };
const shareName = s => s === "p0" ? `${state.settings.people[0]} 개인` : s === "p1" ? `${state.settings.people[1]} 개인` : "공동";

const state = { settings: DEFAULTS(), expenses: [], mode: "loading", day: "all", error: "" };
let db = null;

// 마지막으로 받은 값을 기억해 두고, 다음에 열 때 기본값 대신 바로 보여줘요
const CKEY = `japan-trip-cache-${TRIP_ID}`;
const cache = (() => { try { return JSON.parse(localStorage.getItem(CKEY)) || {}; } catch { return {}; } })();
const remember = () => { try { localStorage.setItem(CKEY, JSON.stringify(cache)); } catch {} };
if (cache.settings) state.settings = normalize(cache.settings);
if (cache.expenses) state.expenses = cache.expenses;
// 첫 방문이면 값을 받을 때까지 화면을 비워 둬요
const reveal = () => document.body.classList.remove("booting");
if (cache.settings || cache.expenses) reveal();

function compute() {
  const s = { total:0, yen:0, share:{common:0, p0:0, p1:0}, byCard:{}, byCat:{} };
  for (const e of state.expenses) {
    const k = Number(e.krw) || 0;
    s.total += k; s.yen += Number(e.yen) || 0;
    s.share[e.share in s.share ? e.share : "common"] += k;
    const c = cardOf(e.card).id;
    s.byCard[c] = (s.byCard[c] || 0) + k;
    s.byCat[e.cat] = (s.byCat[e.cat] || 0) + k;
  }
  return s;
}

// 네이버페이머니카드 해외 결제 수수료: 건당 $0.5 + 국제브랜드 1.1%.
// 환급되는 돈이라 10만원 한도 계산에만 더하고, 총 지출과 내역에는 넣지 않아요.
const feeOf = e => e.card === "npay_money" && e.yen ? Math.round(e.krw * 0.011 + 0.5 * state.settings.usd) : 0;

function cardHTML(card, paid) {
  const fee = state.expenses.filter(e => e.card === card.id).reduce((a,e) => a + feeOf(e), 0);
  const spent = paid + fee;
  const {min, max, benefit} = state.settings.cards[card.id];
  const head = `<div class="row"><span class="name">${esc(card.name)}${benefit ? `<span class="benefit">${esc(benefit)}</span>` : ""}</span><span class="spent num">${num(spent)}원</span></div>`;
  const goal = max || min;
  const feeNote = fee ? `<div class="sub num" style="margin-top:2px">결제 ${num(paid)}원 + 수수료 ${num(fee)}원</div>` : "";
  // 한 번에 min원 이상 결제해야 하는 카드: 누적이 아니라 결제 건별로 판단
  if (card.perPayment && min) {
    const hits = state.expenses.filter(e => e.card === card.id && e.krw >= min).length;
    return `<li>${head}<div class="bar ${hits ? "done" : ""}"><i style="width:${hits ? 100 : 0}%"></i></div><div class="sub"><span class="${hits ? "done" : ""}">${hits ? `조건 달성 결제 ${hits}건` : "아직 조건을 채운 결제가 없어요"}</span><span class="num">1회 ${num(min)}원 이상</span></div></li>`;
  }
  if (!goal) return `<li>${head}</li>`;
  let cls = "", msg, range;
  if (min && spent < min) msg = `${num(min - spent)}원 더 쓰면 혜택 조건 달성`;
  else if (max && spent > max) { cls = "over"; msg = `한도를 ${num(spent - max)}원 넘었어요`; }
  else if (max && spent === max) { cls = "done"; msg = "한도를 다 채웠어요"; }
  else if (max) { cls = min ? "done" : ""; msg = (min ? "조건 달성 · " : "") + `${num(max - spent)}원 더 쓸 수 있어요`; }
  else { cls = "done"; msg = "조건 달성"; }
  range = min && max ? `${num(min)}~${num(max)}원` : max ? `${num(max)}원까지` : `${num(min)}원 이상`;
  const mark = min && max ? `<s style="left:${Math.min(100, min/max*100)}%"></s>` : "";
  return `<li>${head}<div class="bar ${cls}" role="progressbar" aria-label="${esc(card.name)}" aria-valuemin="0" aria-valuemax="${goal}" aria-valuenow="${Math.min(spent,goal)}"><i style="width:${Math.min(100, spent/goal*100)}%"></i>${mark}</div><div class="sub"><span class="${cls}">${msg}</span><span class="num">${range}</span></div>${feeNote}</li>`;
}

function render() {
  const P = state.settings.people, s = compute();
  document.title = state.settings.title;
  $("tripTitle").textContent = state.settings.title;
  const dates = [...new Set([...TRIP_DAYS, ...state.expenses.map(e => e.date).filter(Boolean)])].sort();
  $("tripSub").innerHTML = `<span class="who"><span class="dot d0"></span>${esc(P[0])}</span><span class="who"><span class="dot d1"></span>${esc(P[1])}</span><span>12월 9일–12일</span><span class="num">100엔 = ${state.settings.rate.toLocaleString("ko-KR")}원</span>`;

  let n = "";
  if (state.mode === "local") n += `<div class="notice"><p>지금은 이 기기에만 저장돼요. 두 사람이 함께 보려면 Firebase 연결이 필요해요.</p></div>`;
  if (state.error) n += `<div class="notice"><p>${esc(state.error)}</p></div>`;
  $("notice").innerHTML = n;

  $("total").textContent = num(s.total) + "원";
  $("totalYen").textContent = s.yen ? `엔화 결제 합계 ${num(s.yen)}엔` : "";
  $("stats").innerHTML = [["공동", s.share.common], [`${P[0]} 개인`, s.share.p0], [`${P[1]} 개인`, s.share.p1]]
    .map(([l,v]) => `<div class="stat"><b class="num">${num(v)}</b><span>${esc(l)}</span></div>`).join("");
  $("cards").innerHTML = CARDS.map(c => cardHTML(c, s.byCard[c.id] || 0)).join("");

  const cats = CATS.filter(c => s.byCat[c.k]).map(c => ({...c, v:s.byCat[c.k]})).sort((a,b) => b.v - a.v);
  $("stack").innerHTML = cats.map(c => `<i style="width:${(c.v/s.total*100).toFixed(2)}%;background:${c.c}"></i>`).join("");
  $("legend").innerHTML = cats.length ? cats.map(c => `<li><span class="sw" style="background:${c.c}"></span><span>${c.k}</span><span class="num">${num(c.v)}</span></li>`).join("") : `<li style="color:var(--ink-2)">아직 기록된 지출이 없어요.</li>`;

  if (state.day !== "all" && !dates.includes(state.day)) state.day = "all";
  $("tabs").innerHTML = ["all", ...dates].map(d => `<button class="tab" data-d="${esc(d)}" aria-pressed="${state.day===d}">${d === "all" ? "전체" : dayLabel(d, false)}</button>`).join("");
  $("tabs").querySelectorAll(".tab").forEach(b => b.onclick = () => { state.day = b.dataset.d; render(); });
  updateTabFade();

  const shown = state.expenses.filter(e => state.day === "all" || e.date === state.day)
    .sort((a,b) => (b.date||"").localeCompare(a.date||"") || (b.createdAt||0) - (a.createdAt||0));
  if (!shown.length) {
    $("list").innerHTML = state.mode === "loading" ? `<div class="empty">불러오는 중이에요.</div>` : `<div class="items empty" style="margin-top:24px"><b>${state.day === "all" ? "첫 지출을 기록해 보세요" : "이 날은 기록이 없어요"}</b>아래 ‘지출 추가’를 누르면 돼요.</div>`;
  } else {
    const groups = {};
    shown.forEach(e => (groups[e.date] ||= []).push(e));
    $("list").innerHTML = Object.keys(groups).sort().reverse().map(d =>
      `<section class="day"><div class="day-h"><h3>${dayLabel(d)}</h3><span class="num">${num(groups[d].reduce((a,e) => a + (Number(e.krw)||0), 0))}원</span></div><div class="items">${groups[d].map(rowHTML).join("")}</div></section>`).join("");
    $("list").querySelectorAll(".item").forEach(b => b.onclick = () => { const e = state.expenses.find(x => x.id === b.dataset.id); if (e && state.mode !== "loading") openSheet(e); });
  }
  $("addBtn").hidden = state.mode === "loading";
}

function rowHTML(e) {
  const c = catOf(e.cat), tag = e.share === "p0" || e.share === "p1" ? `<span class="tag solo ${e.share === "p0" ? "o0" : ""}">${esc(shareName(e.share))}</span>` : "";
  return `<button class="item" data-id="${esc(e.id)}"><span class="ico" style="background:${c.c}26">${c.e}</span><span class="meta"><span class="t">${esc(e.title || c.k)}</span><span class="s"><span>${esc(cardOf(e.card).name)}</span>${tag}</span></span><span class="amt"><b class="num">${num(e.krw)}원</b>${e.yen ? `<small class="num">${num(e.yen)}엔</small>` : ""}</span></button>`;
}

function updateTabFade() {
  const tb = $("tabs"), w = $("tabsWrap");
  w.classList.toggle("more-l", tb.scrollLeft > 4);
  w.classList.toggle("more-r", tb.scrollLeft + tb.clientWidth < tb.scrollWidth - 4);
}
$("tabs").addEventListener("scroll", updateTabFade, {passive:true});
window.addEventListener("resize", updateTabFade);

/* ---------- 지출 입력 ---------- */
let draft = null, editingId = null, delArmed = false;
const sheet = $("sheet");
const convert = yen => yen == null ? null : Math.round(yen * draft.rate / 100);

function paintSheet() {
  $("sheetTitle").textContent = editingId ? "지출 수정" : "지출 추가";
  const chips = (el, items, val, pick) => {
    el.innerHTML = items.map(([v,l]) => `<button type="button" class="${el.classList.contains("seg") ? "" : "chip"}" data-v="${esc(v)}" aria-pressed="${val===v}">${esc(l)}</button>`).join("");
    el.querySelectorAll("button").forEach(b => b.onclick = () => { pick(b.dataset.v); paintSheet(); });
  };
  chips($("fCat"), CATS.map(c => [c.k, `${c.e} ${c.k}`]), draft.cat, v => draft.cat = v);
  chips($("fCard"), CARDS.map(c => [c.id, c.name]), draft.card, v => draft.card = v);
  chips($("fShare"), ["common","p0","p1"].map(v => [v, shareName(v)]), draft.share, v => draft.share = v);
  $("rateHint").textContent = `100엔 = ${draft.rate.toLocaleString("ko-KR")}원` + (draft.manual ? " · 원화 직접 입력" : "");
  const kakao = state.settings.cards.kakao_qr.min;
  if (draft.card === "kakao_qr" && kakao && draft.krw != null) $("rateHint").textContent += draft.krw >= kakao ? " · 카카오페이 조건 달성" : ` · 카카오페이 조건까지 ${num(kakao - draft.krw)}원 부족`;
  const fee = feeOf(draft);
  if (fee) $("rateHint").textContent += ` · 수수료 ${num(fee)}원 (한도에만 반영)`;
  $("recalc").hidden = !(draft.manual && draft.yen != null);
  $("delBtn").hidden = !editingId;
  $("delBtn").textContent = delArmed ? "정말 삭제" : "삭제";
}
function openSheet(e) {
  editingId = e ? e.id : null; delArmed = false;
  const last = state.expenses.slice().sort((a,b) => (b.createdAt||0) - (a.createdAt||0))[0];
  draft = e ? {...e} : {date:todayStr(), title:"", cat:"식비", yen:null, krw:null, manual:false, rate:state.settings.rate, card: last ? last.card : CARDS[0].id, share:"common"};
  $("fDate").value = draft.date; $("fTitle").value = draft.title || "";
  $("fYen").value = draft.yen != null ? num(draft.yen) : "";
  $("fKrw").value = draft.krw != null ? num(draft.krw) : "";
  $("formErr").textContent = "";
  paintSheet(); sheet.showModal();
}
const readNum = el => { const d = el.value.replace(/[^\d]/g, "").slice(0,9); el.value = d ? num(Number(d)) : ""; return d ? Number(d) : null; };
$("fDate").oninput = ev => draft.date = ev.target.value;
$("fTitle").oninput = ev => draft.title = ev.target.value;
$("fYen").oninput = ev => {
  draft.yen = readNum(ev.target);
  if (!draft.manual) { draft.krw = convert(draft.yen); $("fKrw").value = draft.krw != null ? num(draft.krw) : ""; }
  paintSheet();
};
$("fKrw").oninput = ev => { draft.krw = readNum(ev.target); draft.manual = draft.krw != null; paintSheet(); };
$("recalc").onclick = () => { draft.manual = false; draft.krw = convert(draft.yen); $("fKrw").value = draft.krw != null ? num(draft.krw) : ""; paintSheet(); };
$("cancelBtn").onclick = () => sheet.close();
sheet.addEventListener("click", ev => { if (ev.target === sheet) sheet.close(); });
$("form").onsubmit = ev => {
  ev.preventDefault();
  if (!draft.date) return $("formErr").textContent = "날짜를 골라 주세요.";
  if (!draft.title.trim()) return $("formErr").textContent = "어디서 쓴 돈인지 적어 주세요.";
  if (draft.krw == null) return $("formErr").textContent = "금액을 입력하세요.";
  saveExpense(editingId, { date:draft.date, title:draft.title.trim(), cat:draft.cat, yen:draft.yen, krw:draft.krw, manual:!!draft.manual, rate:draft.rate, card:draft.card, share:draft.share, createdAt:draft.createdAt || Date.now() });
  sheet.close(); toast(editingId ? "수정했어요" : "추가했어요");
};
$("delBtn").onclick = () => {
  if (!delArmed) { delArmed = true; $("delBtn").textContent = "정말 삭제"; return; }
  deleteExpense(editingId); sheet.close(); toast("삭제했어요");
};

/* ---------- 설정 ---------- */
const setDlg = $("settings");
$("openSettings").onclick = () => {
  if (state.mode === "loading") return;
  const s = state.settings;
  $("sTitle").value = s.title; $("sP0").value = s.people[0]; $("sP1").value = s.people[1]; $("sRate").value = s.rate; $("sUsd").value = s.usd;
  $("sCards").innerHTML = CARDS.filter(c => c.id !== "cash" && c.id !== "etc").map(c => { const v = s.cards[c.id];
    return `<div class="set-card" data-id="${c.id}"><b>${esc(c.name)}</b><div class="three">
      <label>최소<input class="inp num" data-f="min" inputmode="numeric" value="${v.min ?? ""}"></label>
      <label>최대<input class="inp num" data-f="max" inputmode="numeric" value="${v.max ?? ""}"></label>
      <label>혜택<input class="inp" data-f="benefit" maxlength="12" value="${esc(v.benefit)}"></label></div></div>`; }).join("");
  $("setErr").textContent = ""; setDlg.showModal();
};
$("setCancel").onclick = () => setDlg.close();
setDlg.addEventListener("click", ev => { if (ev.target === setDlg) setDlg.close(); });
$("setForm").onsubmit = ev => {
  ev.preventDefault();
  const rate = parseFloat($("sRate").value);
  if (!(rate > 0)) return $("setErr").textContent = "환율을 숫자로 입력하세요.";
  const usd = parseFloat($("sUsd").value);
  if (!(usd > 0)) return $("setErr").textContent = "달러 환율을 숫자로 입력하세요.";
  const cards = {...state.settings.cards};
  const won = v => Number(v.replace(/[^\d]/g, "")) || null;
  $("sCards").querySelectorAll(".set-card").forEach(el => { const f = k => el.querySelector(`[data-f="${k}"]`).value; cards[el.dataset.id] = {min:won(f("min")), max:won(f("max")), benefit:f("benefit").trim()}; });
  saveSettings(normalize({ title:$("sTitle").value.trim(), people:[$("sP0").value.trim() || "동생", $("sP1").value.trim() || "친구"], rate, usd, cards }));
  setDlg.close(); toast("저장했어요");
};

/* ---------- 저장 ---------- */
const LKEY = "japan-trip-v1";
const base = `trips/${TRIP_ID}`;
const saveLocal = () => { try { localStorage.setItem(LKEY, JSON.stringify({settings:state.settings, expenses:state.expenses})); } catch { toast("저장 공간에 접근할 수 없어요"); } };
// 오프라인에서도 입력 화면이 멈추지 않도록 서버 응답을 기다리지 않아요
const failed = () => { state.error = "저장하지 못했어요. Firestore 보안 규칙(기간 포함)과 연결을 확인하세요."; render(); };
function saveExpense(id, data) {
  if (state.mode === "live") return setDoc(id ? doc(db, `${base}/expenses/${id}`) : doc(collection(db, `${base}/expenses`)), data).catch(failed);
  if (id) state.expenses = state.expenses.map(e => e.id === id ? {id, ...data} : e);
  else state.expenses.push({id:"l" + Date.now().toString(36), ...data});
  saveLocal(); render();
}
function deleteExpense(id) {
  if (state.mode === "live") return deleteDoc(doc(db, `${base}/expenses/${id}`)).catch(failed);
  state.expenses = state.expenses.filter(e => e.id !== id); saveLocal(); render();
}
function saveSettings(s) {
  if (state.mode === "live") return setDoc(doc(db, `${base}/meta/settings`), s).catch(failed);
  state.settings = s; saveLocal(); render();
}
function goLocal() {
  reveal();
  state.mode = "local"; state.settings = DEFAULTS(); state.expenses = [];
  try { const v = JSON.parse(localStorage.getItem(LKEY) || "null"); if (v) { state.settings = normalize(v.settings); state.expenses = v.expenses || []; } } catch {}
  render();
}
async function init() {
  render();
  if (!firebaseConfig?.projectId) return goLocal();
  try {
    ({ initializeApp } = await import(FB + "firebase-app.js"));
    ({ initializeFirestore, persistentLocalCache, collection, doc, setDoc, deleteDoc, onSnapshot } = await import(FB + "firebase-firestore.js"));
    db = initializeFirestore(initializeApp(firebaseConfig), { localCache: persistentLocalCache() });
  } catch { return goLocal(); }
  state.mode = "live"; render();
  const denied = () => { state.error = "불러오지 못했어요. Firestore 보안 규칙(기간 포함)을 확인하세요."; render(); };
  // 서버 응답 전의 빈 결과는 무시해서, 0원이나 기본값이 잠깐 보이지 않게 해요
  let gotSettings = false, gotExpenses = false;
  const done = () => { if (gotSettings && gotExpenses) reveal(); render(); };
  const meta = {includeMetadataChanges:true};
  setTimeout(reveal, 5000);
  onSnapshot(collection(db, `${base}/expenses`), meta, snap => {
    if (snap.empty && snap.metadata.fromCache) return;
    state.expenses = cache.expenses = snap.docs.map(x => ({id:x.id, ...x.data()}));
    gotExpenses = true; remember(); done();
  }, () => { reveal(); denied(); });
  onSnapshot(doc(db, `${base}/meta/settings`), meta, snap => {
    if (!snap.exists() && snap.metadata.fromCache) return;
    if (snap.exists()) { state.settings = normalize(snap.data()); cache.settings = state.settings; remember(); }
    gotSettings = true; done();
  }, () => { reveal(); denied(); });
}

/* ---------- 엑셀 ---------- */
$("exportBtn").onclick = () => {
  const X = window.XLSX;
  if (!X) return toast("엑셀 도구를 불러오지 못했어요");
  if (!state.expenses.length) return toast("내보낼 기록이 아직 없어요");
  const s = compute();
  const rows = state.expenses.slice().sort((a,b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt)
    .map(e => [e.date, e.title, e.cat, e.yen, e.krw, cardOf(e.card).name, shareName(e.share)]);
  const ws = X.utils.aoa_to_sheet([["날짜","항목","분류","엔화","원화","결제 수단","누구 몫"], ...rows]);
  ws["!cols"] = [12,22,8,10,11,20,12].map(wch => ({wch}));
  const ws2 = X.utils.aoa_to_sheet([["총 지출", s.total], ...["common","p0","p1"].map(k => [shareName(k), s.share[k]]), [], ["결제 수단","사용 금액"], ...CARDS.map(c => [c.name, s.byCard[c.id] || 0])]);
  ws2["!cols"] = [{wch:22},{wch:14}];
  const wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, ws, "지출 내역");
  X.utils.book_append_sheet(wb, ws2, "요약");
  X.writeFile(wb, `${state.settings.title} ${todayStr()}.xlsx`);
};

  /* ---------- 시트 끌어내려 닫기 ---------- */
  function enableSheetDrag(dlg) {
    const panel = dlg.querySelector(".sheet");
    const zones = [panel.querySelector(".grab"), panel.querySelector("h2")].filter(Boolean);
    const mobile = () => matchMedia("(max-width:639px)").matches;
    let startY = 0, dy = 0, lastY = 0, lastT = 0, vel = 0, dragging = false;
    const down = e => {
      if (!mobile() || e.button > 0) return;
      dragging = true; startY = lastY = e.clientY; lastT = performance.now(); dy = 0; vel = 0;
      panel.style.transition = "none";
      e.currentTarget.setPointerCapture(e.pointerId);
    };
    const move = e => {
      if (!dragging) return;
      const now = performance.now();
      vel = (e.clientY - lastY) / Math.max(1, now - lastT); lastY = e.clientY; lastT = now;
      dy = Math.max(0, e.clientY - startY);
      panel.style.transform = `translateY(${dy}px)`;
    };
    const up = () => {
      if (!dragging) return;
      dragging = false;
      if (performance.now() - lastT > 100) vel = 0;   // 멈췄다가 놓으면 튕김 없음
      panel.style.transition = "transform .24s cubic-bezier(.2,.8,.2,1)";
      if (dy > Math.min(140, panel.offsetHeight * 0.3) || vel > 0.6) {
        panel.style.transform = "translateY(100%)";
        setTimeout(() => { dlg.close(); panel.style.transition = ""; panel.style.transform = ""; }, 230);
      } else {
        panel.style.transform = "";
        setTimeout(() => { panel.style.transition = ""; }, 250);
      }
    };
    zones.forEach(z => {
      z.addEventListener("pointerdown", down);
      z.addEventListener("pointermove", move);
      z.addEventListener("pointerup", up);
      z.addEventListener("pointercancel", up);
    });
  }
  enableSheetDrag($("sheet"));
  enableSheetDrag($("settings"));


let tt;
function toast(t) { const el = $("toast"); el.textContent = t; el.classList.add("on"); clearTimeout(tt); tt = setTimeout(() => el.classList.remove("on"), 1800); }
$("addBtn").onclick = () => openSheet(null);
init();
