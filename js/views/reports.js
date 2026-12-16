import { getUserSignature } from "../data.js?v=20261216a";
import { itemPay, esc, baht, money, round2, branchLabel, isOpen, shortDate, thDate, thMonth, lastMonths, curMonth, statusChip, STATUS, toCSV, downloadFile, $, $$ } from "../utils.js?v=20261216a";
import { pageHeader, toast, busy, friendlyError, confirmDialog, openModal } from "../ui.js?v=20261216a";
import { fetchReportRequests, purgeRequests, getReplenishmentsByIds } from "../data.js?v=20261216a";
import { APP_SETTINGS } from "../firebase-config.js?v=20261216a";

const COLORS = ["#0ea5e9", "#0d9488", "#6366f1", "#f59e0b", "#e11d48", "#7c3aed", "#22c55e", "#64748b"];

export default async function view(root, ctx) {
  const role = ctx.role;
  const months = lastMonths(24);
  const st = { from: months[2], to: months[0], branchId: "", category: "", status: "ok", dFrom: "", dTo: "", data: null, exported: new Set() };
  const branches = () => (role === "accounting" ? Object.values(ctx.summary || {}).filter((b) => b && b.id)
    : role === "approver" ? (ctx.regionBranches || []) : []).filter(isOpen).sort((a, b) => (a.id > b.id ? 1 : -1));
  const monOpts = (sel) => months.map((m) => `<option value="${m}" ${m === sel ? "selected" : ""}>${thMonth(m)}</option>`).join("");

  root.innerHTML = pageHeader({
    title: "รายงานเงินสดย่อย", crumb: "รายงาน › สรุปและส่งออก", live: false,
    actions: `<button class="btn ghost" id="prt" disabled><span class="material-symbols-outlined">print</span>พิมพ์ใบสรุป</button>
      <button class="btn ghost" id="exp" disabled><span class="material-symbols-outlined">download</span>Export Excel (CSV)</button>
      ${role === "accounting" ? `<button class="btn danger" id="purge" disabled><span class="material-symbols-outlined">delete_sweep</span>ล้างข้อมูลที่ Export แล้ว</button>` : ""}`,
  }) + `
  <div class="card" style="margin-bottom:1.25rem"><div class="filters">
    <div class="field"><label>ตั้งแต่เดือน</label><select class="inp" id="f-from">${monOpts(st.from)}</select></div>
    <div class="field"><label>ถึงเดือน</label><select class="inp" id="f-to">${monOpts(st.to)}</select></div>
    <div class="field"><label>หรือเลือกช่วงวันที่ — ตั้งแต่</label><input class="inp" type="date" id="f-df"></div>
    <div class="field"><label>ถึงวันที่</label><input class="inp" type="date" id="f-dt"></div>
    ${role !== "branch" ? `<div class="field"><label>สาขา</label><select class="inp" id="f-br"><option value="">ทุกสาขา${role === "approver" ? "ในเขต" : ""}</option>${branches().map((b) => `<option value="${esc(b.id)}">${esc(branchLabel(b))}</option>`).join("")}</select></div>` : ""}
    <div class="field"><label>หมวดหมู่</label><select class="inp" id="f-cat"><option value="">ทุกหมวด</option>${APP_SETTINGS.categories.map((c) => `<option>${esc(c)}</option>`).join("")}</select></div>
    <div class="field"><label>สถานะ</label><select class="inp" id="f-st"><option value="ok">อนุมัติแล้ว + ชดเชยแล้ว</option><option value="all">ทุกสถานะ</option>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join("")}</select></div>
    <button class="btn sky" id="run"><span class="material-symbols-outlined">search</span>สร้างรายงาน</button>
  </div>
  <div class="small muted" style="margin-top:.75rem">💡 รายงานอ่านข้อมูลตามจำนวนใบเบิกที่ตรงเงื่อนไขเท่านั้น (ไม่ดึงรูปภาพ) — เลือกสาขาเพื่อประหยัดโควต้า</div></div>
  <div id="rep"><div class="card"><div class="empty"><span class="material-symbols-outlined">analytics</span>เลือกเงื่อนไข แล้วกด “สร้างรายงาน”</div></div></div>`;

  const filtered = () => {
    let L = st.data || [];
    // "โอนชดเชยแล้ว" นับระดับรายการ: ใบที่โอนบางส่วน (ยังเป็นอนุมัติแล้ว) ก็ต้องขึ้นเฉพาะรายการที่โอนไปแล้ว
    L = L.filter((r) => st.status === "all" ? true : st.status === "ok" ? ["approved", "replenished"].includes(r.status)
      : st.status === "replenished" ? (r.status === "replenished" || (r.status === "approved" && (r.items || []).some((_, i) => itemPay(r, i).paid))) : r.status === st.status);
    if (st.branchId && role !== "branch") L = L.filter((r) => r.branchId === st.branchId);
    return L;
  };
  // แตกเป็นระดับรายการย่อย + กรองหมวดหมู่
  // กรองตามวันที่ของ "รายการ" เสมอ: เลือกเดือน = ตั้งแต่วันที่ 1 ของเดือนแรก ถึงวันสิ้นเดือนของเดือนสุดท้าย (ใบที่เดือนของเอกสารไม่ตรงกับรายการก็ยังขึ้นถูกเดือน)
  const bounds = () => (st.dFrom || st.dTo) ? [st.dFrom || "0000-00-00", st.dTo || "9999-99-99"] : [st.from + "-01", st.to + "-31"];
  const inDates = (it, r) => { const d = it.date || r.date || ""; const [lo, hi] = bounds(); return d >= lo && d <= hi; };
  const lines = () => filtered().flatMap((r) => r.items.map((it, i) => ({ r, it, i }))).filter((x) => (!st.category || x.it.category === st.category) && inDates(x.it, x.r)
    && (st.status === "replenished" ? itemPay(x.r, x.i).paid : st.status === "approved" ? !itemPay(x.r, x.i).paid : true));
  // ถ้าเลือกช่วงวันที่ → ใช้วันที่ของ "รายการ" เป็นตัวกรอง; ดึงข้อมูลกว้างขึ้น ±1 เดือนเผื่อใบที่เดือนของเอกสารไม่ตรงกับรายการ
  const shiftM = (ym, n) => { const [y, m] = ym.split("-").map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
  const readDates = () => { st.dFrom = $("#f-df").value || ""; st.dTo = $("#f-dt").value || ""; if (st.dFrom && st.dTo && st.dFrom > st.dTo) [st.dFrom, st.dTo] = [st.dTo, st.dFrom]; };
  const loadRange = () => {
    if (!st.dFrom && !st.dTo) { let f = $("#f-from").value, t = $("#f-to").value; if (f > t) [f, t] = [t, f]; return { from: shiftM(f, -1), to: shiftM(t, 1) }; }
    const a = (st.dFrom || st.dTo).slice(0, 7), b = (st.dTo || st.dFrom).slice(0, 7);
    return { from: shiftM(a, -1), to: shiftM(b, 1) };
  };
  const periodLabel = () => (st.dFrom || st.dTo) ? `${st.dFrom ? thDate(st.dFrom) : "…"} – ${st.dTo ? thDate(st.dTo) : "…"}` : (st.from === st.to ? thMonth(st.from) : `${thMonth(st.from)} – ${thMonth(st.to)}`);

  const paint = () => {
    const L = lines(); const docs = new Set(L.map((x) => x.r.id));
    const total = round2(L.reduce((s, x) => s + x.it.amount, 0));
    const byMonth = {}, byCat = {}, byBr = {};
    L.forEach(({ r, it }) => {
      { const mk = String(it.date || r.date || r.month).slice(0, 7); byMonth[mk] = round2((byMonth[mk] || 0) + it.amount); }
      byCat[it.category] = round2((byCat[it.category] || 0) + it.amount);
      const b = (byBr[r.branchId] ||= { id: r.branchId, name: r.branchName, amt: 0, docs: new Set() });
      b.amt = round2(b.amt + it.amount); b.docs.add(r.id);
    });
    const mKeys = Object.keys(byMonth).sort(); const mMax = Math.max(1, ...Object.values(byMonth));
    const cats = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    let acc = 0; const grad = cats.map(([, v], i) => { const s = (acc / total) * 100; acc += v; return `${COLORS[i % 8]} ${s}% ${(acc / total) * 100}%`; }).join(",");
    const brs = Object.values(byBr).sort((a, b) => b.amt - a.amt);
    $("#exp").disabled = !L.length; $("#prt").disabled = !L.length;
    updatePurge();
    $("#rep").innerHTML = !L.length ? `<div class="card"><div class="empty"><span class="material-symbols-outlined">search_off</span>ไม่พบข้อมูลตามเงื่อนไข</div></div>` : `
    <div class="grid g4 keep2" style="margin-bottom:1.25rem">
      <div class="card kpi"><div class="lbl"><span class="material-symbols-outlined">payments</span>ยอดเบิกรวม</div><div class="val num">${baht(total)}</div></div>
      <div class="card kpi"><div class="lbl"><span class="material-symbols-outlined">receipt_long</span>จำนวนใบเบิก</div><div class="val num">${docs.size}</div><div class="sub">${L.length} รายการย่อย</div></div>
      <div class="card kpi"><div class="lbl"><span class="material-symbols-outlined">calculate</span>เฉลี่ย/ใบเบิก</div><div class="val num">${baht(total / docs.size)}</div></div>
      <div class="card kpi"><div class="lbl"><span class="material-symbols-outlined">store</span>จำนวนสาขา</div><div class="val num">${brs.length}</div></div>
    </div>
    <div class="grid g2" style="margin-bottom:1.25rem;grid-template-columns:3fr 2fr">
      <div class="card"><div class="card-h"><h3>แนวโน้มรายเดือน</h3></div><div class="bars">${mKeys.map((k) => `<div class="b"><em>${money(byMonth[k]).replace(/\.00$/, "")}</em><i style="height:${(byMonth[k] / mMax) * 100}%"></i><span>${thMonth(k).split(" ")[0].slice(0, 6)}</span></div>`).join("")}</div></div>
      <div class="card"><div class="card-h"><h3>สัดส่วนตามหมวดหมู่</h3></div><div class="row" style="align-items:center"><div class="donut" style="background:conic-gradient(${grad})"></div>
        <div class="legend">${cats.map(([c, v], i) => `<div><i style="background:${COLORS[i % 8]}"></i><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c)}</span><b>${((v / total) * 100).toFixed(0)}%</b></div>`).join("")}</div></div></div>
    </div>
    <div class="card flat" style="margin-bottom:1.25rem"><div class="card-h" style="padding:1.25rem 1.5rem 0"><h3>สรุปรายสาขา</h3></div><div class="tbl-wrap" style="max-height:420px;overflow:auto"><table class="tbl"><thead><tr><th>รหัส</th><th>สาขา</th><th class="c">ใบเบิก</th><th class="r">ยอดรวม</th><th class="r">สัดส่วน</th></tr></thead><tbody>
      ${brs.map((b) => `<tr><td><b>${esc(b.id)}</b></td><td>${esc(b.name)}</td><td class="c">${b.docs.size}</td><td class="r num"><b>${money(b.amt)}</b></td><td class="r num">${((b.amt / total) * 100).toFixed(1)}%</td></tr>`).join("")}</tbody></table></div></div>
    <div class="card flat"><div class="card-h" style="padding:1.25rem 1.5rem 0"><h3>รายละเอียดรายการ</h3><span class="small muted">แสดง ${Math.min(200, L.length)} จาก ${L.length} (ไฟล์ CSV มีครบทั้งหมด)</span></div><div class="tbl-wrap" style="max-height:480px;overflow:auto"><table class="tbl"><thead><tr><th>เลขที่ PC</th><th>วันที่</th><th>สาขา</th><th>Supplier</th><th>รูปแบบเอกสาร</th><th>หมวดหมู่</th><th>รายการ</th><th class="r">ยอด</th><th>สถานะ</th><th>โอนชดเชย</th></tr></thead><tbody>
      ${L.slice(0, 200).map(({ r, it, i }) => `<tr class="click" data-id="${r.id}"><td>${esc(r.docNo)}</td><td>${thDate(it.date || r.date)}</td><td>${esc(r.branchName)}</td><td>${esc(it.supplier || "-")}</td><td class="small">${esc(it.docType || "-")}</td><td><span class="cat-chip">${esc(it.category)}</span></td><td>${esc(it.desc || "-")}</td><td class="r num">${money(it.amount)}</td><td>${statusChip(r.status)}</td><td class="small">${(() => { const pm = itemPay(r, i); return pm.paid ? `<span class="chip st-replenished">โอนแล้ว</span> ${pm.date ? esc(thDate(pm.date)) : ""}` : r.status === "approved" ? `<span class="chip st-approved">ค้างโอน</span>` : "-"; })()}</td></tr>`).join("")}</tbody></table></div></div>`;
    $$("[data-id]", root).forEach((el) => (el.onclick = () => ctx.nav(`#/request/${el.dataset.id}`)));
  };

  const updatePurge = () => {
    const p = $("#purge"); if (!p) return;
    p.disabled = !purgeable().length;
  };
  // ล้างได้เฉพาะใบที่ Export แล้ว + ปิดงานแล้ว (โอนชดเชยแล้ว/ปฏิเสธ) + ไม่ได้กรองหมวดหมู่
  const purgeable = () => st.category ? [] : filtered().filter((r) => st.exported.has(r.id) && ["replenished", "rejected", "cancelled"].includes(r.status));

  const csvRows = () => {
    const head = ["เลขที่ PC", "วันที่ใบเบิก", "วันที่รายการ", "เดือน", "รหัสสาขา", "ชื่อสาขา", "ผู้ยื่นเบิก", "ผู้ขอเบิก", "ลำดับ", "Supplier/ผู้รับเงิน", "รูปแบบเอกสาร", "หมวดหมู่", "รายการ", "หมายเหตุ", "อัตรา WHT %", "ยอดก่อนหักภาษี", "ภาษีหัก ณ ที่จ่าย", "จำนวนเงิน", "ยอดรวมใบเบิก", "สถานะ", "ผู้พิจารณา", "ความเห็น", "มีใบเสร็จ", "สถานะโอนชดเชย", "วันที่โอนชดเชย"];
    const body = lines().map(({ r, it, i }) => [r.docNo, r.date, it.date || r.date, r.month, r.branchId, r.branchName, r.requesterName, it.requester || "", i + 1, it.supplier || "", it.docType || "", it.category, it.desc || "", it.note || "", it.wht?.rate ?? "", it.wht ? it.wht.before.toFixed(2) : "", it.wht ? it.wht.amount.toFixed(2) : "", it.amount.toFixed(2), r.total.toFixed(2), STATUS[r.status]?.label || r.status, r.decidedByName || "", r.comment || "", it.hasReceipt ? "มี" : "ไม่มี", itemPay(r, i).paid ? "โอนแล้ว" : (r.status === "approved" ? "ค้างโอน" : ""), itemPay(r, i).date || ""]);
    return [head, ...body];
  };

  const load = async (from, to, branchId) => {
    try {
      st.data = await busy(() => fetchReportRequests({ role, region: ctx.profile.region, branchId: role === "branch" ? ctx.profile.branchId : branchId, fromMonth: from, toMonth: to }), "กำลังสร้างรายงาน…");
      st.loaded = { from, to, branchId };
      st.exported = new Set(); paint();
      toast(`โหลด ${st.data.length} ใบเบิก`, "info");
    } catch (e) { console.error(e); toast(friendlyError(e), "err", 8000); }
  };
  $("#run").onclick = async () => {
    readDates(); { let f = $("#f-from").value, t = $("#f-to").value; if (f > t) [f, t] = [t, f]; st.from = f; st.to = t; }
    const rg = loadRange();
    st.branchId = $("#f-br") ? $("#f-br").value : ""; st.category = $("#f-cat").value; st.status = $("#f-st").value;
    await load(rg.from, rg.to, st.branchId);
  };
  // เปลี่ยนสาขาหลังสร้างรายงานแล้ว → แสดงผลอัตโนมัติ (เปลี่ยนเดือนต้องกดสร้างรายงานใหม่)
  if ($("#f-br")) $("#f-br").onchange = async () => {
    if (!st.data || !st.loaded) return;
    readDates(); const rg = loadRange();
    if (rg.from !== st.loaded.from || rg.to !== st.loaded.to) { toast("เปลี่ยนช่วงเดือน/วันที่แล้ว กรุณากด “สร้างรายงาน”", "info"); return; }
    st.branchId = $("#f-br").value; st.category = $("#f-cat").value; st.status = $("#f-st").value;
    if (st.loaded.branchId === "" || st.loaded.branchId === st.branchId) paint(); // มีข้อมูลครบแล้ว กรองในเครื่อง ไม่เสียโควต้า
    else await load(st.loaded.from, st.loaded.to, st.branchId);
  };
  ["f-df", "f-dt"].forEach((id) => ($("#" + id).onchange = () => {
    if (!st.data || !st.loaded) return;
    readDates(); const rg = loadRange();
    if (rg.from < st.loaded.from || rg.to > st.loaded.to) { toast("ช่วงวันที่อยู่นอกข้อมูลที่โหลดไว้ กรุณากด “สร้างรายงาน”", "info"); return; }
    st.category = $("#f-cat").value; st.status = $("#f-st").value; paint();
  }));
  ["f-cat", "f-st"].forEach((id) => ($("#" + id).onchange = () => { if (!st.data) return; st.category = $("#f-cat").value; st.status = $("#f-st").value; paint(); }));

  // ---------- พิมพ์ใบสรุปเงินสดย่อย (ต่อ 1 สาขา = 1 หน้า) ----------
  const printReport = async () => {
    const L = lines(); const groups = {};
    // ดึงลายเซ็นที่บันทึกไว้ของผู้ขอ/ผู้อนุมัติ (ใบที่ไม่มีสแนปช็อต) — บัญชีอ่านได้ทุกคน, คนอื่นอ่านได้เฉพาะของตัวเอง
    const live = { [ctx.profile.uid]: ctx.profile.signature || "" };
    const need = new Set(); L.forEach(({ r }) => { if (!r.requesterSig && r.requesterUid) need.add(r.requesterUid); if (!r.approverSig && r.decidedBy && ["approved", "replenished"].includes(r.status)) need.add(r.decidedBy); });
    await Promise.all([...need].filter((u) => !(u in live) && ctx.role === "accounting").map(async (u) => { live[u] = await getUserSignature(u); }));
    // รอบการโอนชดเชยที่เกี่ยวข้องกับรายการในใบสรุป → แสดง "ยอดโอนจริง" (อาจต่างจากยอดรายการ เพราะเลือกโอนบางรายการ/ปรับยอด)
    const ridOf = (r, i) => (r.paidItems && r.paidItems[i]) || (r.status === "replenished" && !(r.paidItems && Object.keys(r.paidItems).length) ? r.replenishId : "") || "";
    const rounds = await getReplenishmentsByIds(L.map(({ r, it, i }) => ridOf(r, i)).filter(Boolean));
    const reqSig = (r) => r.requesterSig || live[r.requesterUid] || "";
    const apprSig = (r) => r.approverSig || (["approved", "replenished"].includes(r.status) ? live[r.decidedBy] || "" : "");
    const dmy = (t) => { const x = new Date(t); return x.toLocaleDateString("en-GB").replace(/\/\d{4}$/, (y) => "/" + (+y.slice(1) + 543)); };
    L.forEach((x) => (groups[x.r.branchId] ||= { name: x.r.branchName, id: x.r.branchId, rows: [] }).rows.push(x));
    const monthLabel = periodLabel();
    const now = new Date(); const pr = `${shortDate(now.toISOString())} ${String(now.getHours()).padStart(2, "0")}.${String(now.getMinutes()).padStart(2, "0")} น.`;
    const names = (rows, pick) => [...new Set(rows.flatMap(pick).filter(Boolean))].join(", ");
    const pages = Object.values(groups).sort((a, b) => (a.id > b.id ? 1 : -1)).map((g) => {
      const rows = g.rows.slice().sort((a, b) => (a.it.date || a.r.date).localeCompare(b.it.date || b.r.date) || a.r.docNo.localeCompare(b.r.docNo));
      const sum = round2(rows.reduce((s, x) => s + x.it.amount, 0));
      const hist = (role2, acts) => rows.flatMap((x) => (x.r.history || []).filter((h) => h.role === role2 && acts.includes(h.action)).map((h) => h.by));
      const reqNames = names(rows, (x) => [x.it.requester || x.r.requesterName]);
      const romNames = [...new Set(hist("approver", ["approved"]))].join(", ");
      const accNames = [...new Set([...hist("accounting", ["approved", "replenished"])])].join(", ");
      const sigOf = (pick) => { const x = rows.find((y) => pick(y.r)); return x ? pick(x.r) : ""; };
      const sigs = [sigOf(reqSig), sigOf(apprSig), ctx.role === "accounting" ? (ctx.profile.signature || "") : ""];
      const rq = rows.find((y) => reqSig(y.r)); const ap = rows.find((y) => apprSig(y.r));
      const dates = [rq ? dmy((rq.r.history || []).find((h) => h.action === "submit" || h.action === "resubmit")?.at || rq.r.updatedAt) : "", ap ? dmy(ap.r.decidedAt || ap.r.updatedAt) : "", sigs[2] ? dmy(Date.now()) : ""];
      return `<section class="pg"><div class="hd"><div class="t1">บริษัท ทันตะทัตถ์ คลินิก จำกัด (TANTATAT CLINIC COMPANY LIMITED)</div>
        <div class="t2">ใบสรุปเงินสดย่อย · Petty Cash Summary Report</div><div class="t3">${st.dFrom || st.dTo ? "ช่วงวันที่" : "ประจำเดือน"} ${esc(monthLabel)} · สาขา: ${esc(branchLabel({ id: g.id, name: g.name }))}</div></div>
        <div class="meta"><span><b>สาขา:</b> ${esc(branchLabel({ id: g.id, name: g.name }))}</span><span><b>วันที่พิมพ์:</b> ${pr}</span><span><b>ผู้พิมพ์:</b> ${esc(ctx.profile.name)}</span></div>
        <table><thead><tr><th>ลำดับ</th><th>วันที่</th><th>ผู้ขอเบิก</th><th>Supplier</th><th>รูปแบบเอกสาร</th><th>หมวดหมู่</th><th>รายการ</th><th class="r">จำนวนเงิน (฿)</th><th>เลขที่ PC</th><th>หมายเหตุ</th></tr></thead><tbody>
        ${rows.map((x, i) => `<tr><td class="c">${i + 1}</td><td class="c">${shortDate(x.it.date || x.r.date)}</td><td>${esc(x.it.requester || x.r.requesterName)}</td><td>${esc(x.it.supplier || "-")}</td><td>${esc(x.it.docType || "-")}</td><td>${esc(x.it.category)}</td><td>${esc(x.it.desc || "")}</td><td class="r"><b>${money(x.it.amount)}</b></td><td class="c">${esc(x.r.docNo)}</td><td>${esc(x.it.note || "")}${x.it.wht ? ` (WHT ${x.it.wht.rate}%)` : ""}</td></tr>`).join("")}</tbody></table>
        <div class="tot"><span>รวมค่าใช้จ่ายทั้งหมด ${rows.length} รายการ</span><b>${money(sum)} บาท</b></div>
        ${(() => {
          const by = new Map(); let wait = 0;
          rows.forEach((x) => { const rid = ridOf(x.r, x.i), pm = itemPay(x.r, x.i);
            if (pm.paid) { const k = rid || "d:" + pm.date; const g = by.get(k) || { rid, date: pm.date, amt: 0, docs: new Set() }; g.amt += x.it.amount || 0; g.docs.add(x.r.docNo); by.set(k, g); }
            else if (x.r.status === "approved") wait += x.it.amount || 0; });
          if (!by.size && !wait) return "";
          const list = [...by.values()].sort((a, b) => (a.date || "").localeCompare(b.date || ""));
          const rd = (g) => rounds[g.rid];
          const tot = list.reduce((t, g) => t + (rd(g) ? rd(g).amount : g.amt), 0);
          return `<table class="xf"><thead><tr><th>โอนชดเชยวันที่</th><th>เลขที่เอกสาร</th><th class="r">ยอดตามรายการในใบสรุปนี้</th><th class="r">ยอดโอนจริงของรอบ</th></tr></thead><tbody>
            ${list.map((g) => `<tr><td class="c">${g.date ? esc(thDate(g.date)) : "-"}</td><td>${esc([...g.docs].join(", "))}</td><td class="r">${money(g.amt)}</td><td class="r"><b>${rd(g) ? money(rd(g).amount) : "-"}</b></td></tr>`).join("")}
            </tbody><tfoot><tr><td colspan="2" class="r">รวมโอนชดเชยแล้ว</td><td class="r">${money(list.reduce((t, g) => t + g.amt, 0))}</td><td class="r"><b>${money(tot)}</b></td></tr>${wait > 0 ? `<tr><td colspan="2" class="r">อนุมัติแล้ว ค้างโอน</td><td class="r">${money(wait)}</td><td></td></tr>` : ""}</tfoot></table>`;
        })()}
        <div class="sig">${[["ผู้ขอเบิก", "Requester", reqNames], ["ผู้อนุมัติ (ROM)", "Approver", romNames], ["ผู้รับเอกสาร (บัญชี)", "Accounting", accNames]].map(([a, b, n], si) => `<div><div class="ln">${sigs[si] ? `<img src="${sigs[si]}" alt="">` : ""}</div><div class="nm">${esc(n) || "&nbsp;"}</div><div class="rl">( ${a} / ${b} )</div><div class="dt">วันที่ ${dates[si] || "__ / __ / ____"}</div></div>`).join("")}</div>
        <div class="ft">ระบบเงินสดย่อยดิจิทัล | บริษัท ทันตะทัตถ์ คลินิก จำกัด</div></section>`;
    }).join("");
    const css = `<style>@page{size:A4 landscape;margin:10mm}*{box-sizing:border-box}body{font-family:'Prompt','Noto Sans Thai',sans-serif;color:#111;font-size:11px;margin:0}
      .pg{page-break-after:always;padding:2mm}.pg:last-child{page-break-after:auto}.hd{background:#2b2b2b;color:#fff;padding:3mm 5mm;-webkit-print-color-adjust:exact;print-color-adjust:exact}
      .t1{font-weight:700;font-size:14px}.t2{font-size:13px;margin-top:1mm;color:#ddd}.t3{font-size:11px;margin-top:1mm;color:#ccc}
      .meta{display:flex;gap:10mm;padding:2mm 0;border-bottom:1px solid #999;margin-bottom:2mm}
      table{width:100%;border-collapse:collapse}th{background:#555;color:#fff;padding:2mm;font-size:10px;-webkit-print-color-adjust:exact;print-color-adjust:exact;border:.5pt solid #999}
      td{padding:1.6mm 2mm;border:.5pt solid #bbb;vertical-align:top}tbody tr:nth-child(even){background:#f4f4f4;-webkit-print-color-adjust:exact;print-color-adjust:exact}
      .r{text-align:right}.c{text-align:center}.xf{width:100%;border-collapse:collapse;margin-top:3mm;font-size:11px}.xf th,.xf td{border:1px solid #999;padding:1.2mm 2mm}.xf th{background:#e5e5e5}.tot{display:flex;justify-content:space-between;background:#2b2b2b;color:#fff;padding:3mm 5mm;margin-top:2mm;font-size:13px;-webkit-print-color-adjust:exact;print-color-adjust:exact}
      .sig{display:flex;gap:10mm;margin-top:14mm;break-inside:avoid}.sig>div{flex:1;text-align:center}.ln{border-bottom:.75pt solid #333;height:14mm;display:flex;align-items:flex-end;justify-content:center}.ln img{max-height:13mm;max-width:90%}
      .nm{font-size:10px;margin-top:1mm;min-height:4mm}.rl{font-weight:700;font-size:10px;margin-top:1mm}.dt{font-size:9px;color:#555;margin-top:1mm}.ft{margin-top:6mm;font-size:8px;color:#999;border-top:1px solid #ddd;padding-top:2mm}</style>`;
    const fonts = `<link href="https://fonts.googleapis.com/css2?family=Prompt:wght@400;600;700&display=swap" rel="stylesheet">`;
    const ifr = document.createElement("iframe"); ifr.style.cssText = "position:fixed;top:-9999px;width:1px;height:1px;border:0";
    document.body.appendChild(ifr);
    const doc = ifr.contentDocument; doc.open(); doc.write(`<!DOCTYPE html><html lang="th"><head><meta charset="utf-8">${fonts}${css}</head><body>${pages}</body></html>`); doc.close();
    const go = () => { ifr.contentWindow.focus(); ifr.contentWindow.print(); setTimeout(() => ifr.remove(), 2000); };
    let printed = false; const once = () => { if (!printed) { printed = true; go(); } };
    ifr.contentWindow.onload = () => setTimeout(once, 400); setTimeout(once, 1500);
  };
  $("#prt").onclick = printReport;

  $("#exp").onclick = () => {
    const name = `petty-cash_${st.dFrom || st.dTo ? (st.dFrom || "") + "_" + (st.dTo || "") : st.from + "_" + st.to}${st.branchId ? "_" + st.branchId : ""}.csv`;
    downloadFile(name, toCSV(csvRows()));
    // ใบที่มีรายการนอกช่วงวันที่ (ยังไม่ได้ส่งออกครบ) จะไม่ถูกนับว่า Export แล้ว เพื่อกันลบข้อมูลที่ยังไม่ได้ส่งออก
    filtered().filter((r) => !(st.dFrom || st.dTo) || r.items.every((it) => inDates(it, r))).forEach((r) => st.exported.add(r.id));
    updatePurge();
    toast(`ส่งออก ${name} แล้ว — เปิดด้วย Excel ได้ทันที${role === "accounting" ? " (ปุ่ม “ล้างข้อมูลที่ Export แล้ว” พร้อมใช้งาน)" : ""}`, "ok", 6000);
  };

  if ($("#purge")) $("#purge").onclick = async () => {
    const T = purgeable(); if (!T.length) return;
    const imgs = T.reduce((s, r) => s + r.items.filter((i) => i.hasReceipt).length, 0);
    const m = openModal(`<div class="modal-body"><h3 class="modal-title" style="color:var(--bad)">ล้างข้อมูลที่ Export แล้ว</h3>
      <div class="notice bad"><span class="material-symbols-outlined">warning</span><div>จะ <b>ลบถาวร</b> ใบเบิก ${T.length} ใบ และรูปใบเสร็จ ${imgs} รูป ออกจากฐานข้อมูล (เฉพาะสถานะ “โอนชดเชยแล้ว/ปฏิเสธ”) — กู้คืนไม่ได้ ตรวจสอบว่าไฟล์ CSV ที่ดาวน์โหลดเปิดได้ครบถ้วนก่อน</div></div>
      <p class="small muted" style="margin:0">ตัวเลขยอดคงเหลือสาขาไม่ได้รับผลกระทบ (เก็บใน Summary แยกต่างหาก)</p>
      <div class="field"><label for="pt">พิมพ์คำว่า <b>ลบ</b> เพื่อยืนยัน</label><input class="inp" id="pt" autocomplete="off"></div></div>
      <div class="modal-foot"><button class="btn ghost" data-close>ยกเลิก</button><button class="btn danger" id="pg" disabled>ลบถาวร</button></div>`);
    const q = (s) => m.el.querySelector(s);
    q("#pt").oninput = () => (q("#pg").disabled = q("#pt").value.trim() !== "ลบ");
    q("#pg").onclick = async () => {
      try {
        const n = await busy(() => purgeRequests(T), "กำลังลบข้อมูล…");
        const gone = new Set(T.map((r) => r.id)); st.data = st.data.filter((r) => !gone.has(r.id)); T.forEach((r) => st.exported.delete(r.id));
        toast(`ลบเรียบร้อย (${n} เอกสาร) — ประหยัดพื้นที่ฐานข้อมูลแล้ว`, "ok", 6000); m.close(); paint();
      } catch (e) { console.error(e); toast(friendlyError(e), "err", 8000); }
    };
  };
}
