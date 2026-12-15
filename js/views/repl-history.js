// ประวัติการโอนเงินชดเชย (ฝ่ายบัญชี) — ดูย้อนหลังว่าโอนชดเชยรอบไหน ยอดเท่าไร ครอบคลุมเอกสารเลขที่ใด
import { esc, baht, money, thDate, branchLabel, isOpen, toCSV, downloadFile, $, $$ } from "../utils.js";
import { pageHeader, toast, busy, friendlyError } from "../ui.js";
import { listReplenishments, loadRoundDocNos } from "../data.js";

export default async function view(root, ctx) {
  const st = { rows: [], from: "", to: "", branchId: "", hideVoid: false, docs: {} };
  const branches = Object.values(ctx.summary || {}).filter((b) => b && b.id).filter(isOpen).sort((a, b) => (a.id > b.id ? 1 : -1));
  const bName = (id) => { const b = (ctx.summary || {})[id]; return b ? branchLabel(b) : id; };

  root.innerHTML = pageHeader({
    title: "ประวัติการโอนชดเชย", crumb: "บัญชี › รายงานการโอนเงินชดเชยสาขา", live: false,
    actions: `<button class="btn ghost" id="exp" disabled><span class="material-symbols-outlined">download</span>Export Excel (CSV)</button>`,
  }) + `
  <div class="card" style="margin-bottom:1.25rem"><div class="filters">
    <div class="field"><label>วันที่โอน ตั้งแต่</label><input class="inp" type="date" id="f-df"></div>
    <div class="field"><label>ถึง</label><input class="inp" type="date" id="f-dt"></div>
    <div class="field"><label>สาขา</label><select class="inp" id="f-br"><option value="">ทุกสาขา</option>${branches.map((b) => `<option value="${esc(b.id)}">${esc(branchLabel(b))}</option>`).join("")}</select></div>
    <label class="row" style="gap:.4rem;align-self:end;padding-bottom:.6rem"><input type="checkbox" id="f-hv"> ซ่อนรอบที่ยกเลิกแล้ว</label>
    <button class="btn sky" id="run"><span class="material-symbols-outlined">search</span>โหลดข้อมูล</button>
  </div><div class="small muted" style="margin-top:.5rem">💡 กด “โหลดข้อมูล” เพื่อเลือกสาขาจากฐานข้อมูล (ประหยัดโควต้า) · วันที่โอนกรองในเครื่องได้ทันที · กดแถวเพื่อดูเลขที่เอกสารที่ถูกชดเชยในรอบนั้น</div></div>
  <div id="out"><div class="card"><div class="empty"><span class="material-symbols-outlined">payments</span>กด “โหลดข้อมูล”</div></div></div>`;

  const view = () => st.rows.filter((r) => {
    const d = r.transferDate || new Date(r.transferAt || r.at).toISOString().slice(0, 10);
    return (!st.from || d >= st.from) && (!st.to || d <= st.to) && (!st.hideVoid || !r.voidedBy);
  });
  const dOf = (r) => r.transferDate || new Date(r.transferAt || r.at).toISOString().slice(0, 10);

  const paint = () => {
    const L = view(); const live = L.filter((r) => !r.voidedBy);
    const sum = live.reduce((t, r) => t + (r.amount || 0), 0);
    $("#exp").disabled = !L.length;
    $("#out").innerHTML = `<div class="card flat"><div class="tbl-wrap"><table class="tbl"><thead><tr><th>วันที่โอน</th><th>สาขา</th><th class="r">ยอดโอนชดเชย</th><th class="c">จำนวนใบ</th><th>เลขที่เอกสาร</th><th>บันทึกโดย</th><th>สถานะ</th></tr></thead><tbody>
      ${L.map((r) => `<tr class="click ${r.voidedBy ? "muted" : ""}" data-id="${r.id}" style="${r.voidedBy ? "text-decoration:line-through" : ""}"><td>${esc(thDate(dOf(r)))}</td><td>${esc(bName(r.branchId))}</td><td class="r num"><b>${money(r.amount)}</b></td><td class="c">${(r.requestIds || []).length}</td>
        <td class="small" id="dn-${r.id}">${r.docNos && r.docNos.length ? esc(r.docNos.join(", ")) : '<span class="muted">กดเพื่อดู</span>'}</td><td>${esc(r.by || "")}</td>
        <td style="text-decoration:none">${r.voidedBy ? `<span class="chip st-rejected" style="text-decoration:none">ยกเลิกแล้ว</span><div class="tiny muted">${esc(r.voidedBy.by || "")} · ${esc(thDate(new Date(r.voidedBy.at).toISOString().slice(0, 10)))}${r.voidedBy.note ? " · " + esc(r.voidedBy.note) : ""}</div>` : `<span class="chip st-replenished">โอนแล้ว</span>`}</td></tr>`).join("") || `<tr><td colspan="7" class="empty">ไม่พบรายการ</td></tr>`}
      </tbody>${L.length ? `<tfoot><tr><td colspan="2"><b>รวม (ไม่นับรอบที่ยกเลิก)</b></td><td class="r num"><b>${baht(sum)}</b></td><td class="c">${live.length} รอบ</td><td colspan="3"></td></tr></tfoot>` : ""}</table></div></div>`;
    $$("tr[data-id]", root).forEach((tr) => (tr.onclick = async () => {
      const r = st.rows.find((x) => x.id === tr.dataset.id); if (!r || (r.docNos && r.docNos.length)) return;
      try { r.docNos = await busy(() => loadRoundDocNos(r), "กำลังโหลดเลขที่เอกสาร…"); paint(); } catch (e) { toast(friendlyError(e), "err", 6000); }
    }));
  };

  const load = async () => {
    st.branchId = $("#f-br").value;
    try { st.rows = await busy(() => listReplenishments(st.branchId), "กำลังโหลดประวัติการโอน…"); paint(); toast(`โหลด ${st.rows.length} รอบ`, "info"); }
    catch (e) { console.error(e); toast(friendlyError(e), "err", 8000); }
  };
  $("#run").onclick = load;
  ["f-df", "f-dt"].forEach((id) => ($("#" + id).onchange = () => { st.from = $("#f-df").value; st.to = $("#f-dt").value; if (st.rows.length) paint(); }));
  $("#f-hv").onchange = () => { st.hideVoid = $("#f-hv").checked; if (st.rows.length) paint(); };

  $("#exp").onclick = async () => {
    const L = view();
    try {
      await busy(async () => { for (const r of L) if (!(r.docNos && r.docNos.length)) r.docNos = await loadRoundDocNos(r); }, "กำลังรวบรวมเลขที่เอกสาร…");
      const head = ["วันที่โอน", "รหัสสาขา", "ชื่อสาขา", "ยอดโอนชดเชย", "จำนวนใบ", "เลขที่เอกสาร", "หมายเหตุ", "บันทึกโดย", "สถานะ", "ยกเลิกโดย", "เหตุผลที่ยกเลิก"];
      const body = L.map((r) => [dOf(r), r.branchId, (ctx.summary?.[r.branchId]?.name) || "", (r.amount || 0).toFixed(2), (r.requestIds || []).length, (r.docNos || []).join(" | "), r.note || "", r.by || "", r.voidedBy ? "ยกเลิกแล้ว" : "โอนแล้ว", r.voidedBy ? r.voidedBy.by || "" : "", r.voidedBy ? r.voidedBy.note || "" : ""]);
      downloadFile(`replenish-history_${st.from || "all"}_${st.to || "all"}${st.branchId ? "_" + st.branchId : ""}.csv`, toCSV([head, ...body]));
      toast("ส่งออกประวัติการโอนชดเชยแล้ว", "ok", 5000); paint();
    } catch (e) { console.error(e); toast(friendlyError(e), "err", 8000); }
  };
}
