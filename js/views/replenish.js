import { esc, baht, money, round2, branchLabel, todayISO, dateRange, $ } from "../utils.js";
import { openModal, toast, busy, friendlyError } from "../ui.js";
import { replenish, getApprovedUnpaid } from "../data.js";

/** Modal โอนเงินชดเชย: เติมวงเงินกลับให้เท่าวงเงินตั้งต้น (หรือจำนวนที่กำหนดเอง) */
export async function openReplenishModal(ctx, b) {
  const used = Math.max(0, (Number(b.float) || 0) - (Number(b.balance) || 0));
  let unpaid = [];
  try { unpaid = await getApprovedUnpaid(b.id); } catch (e) { toast(friendlyError(e), "err"); return; }
  unpaid.sort((x, y) => String(x.docNo || "").localeCompare(String(y.docNo || "")));
  const sel = new Set(unpaid.map((r) => r.id)); // เริ่มต้น: เลือกทุกใบ
  const selSum = () => round2(unpaid.filter((r) => sel.has(r.id)).reduce((t, r) => t + (Number(r.total) || 0), 0));
  const listHtml = unpaid.length ? `
      <div class="row between" style="flex-shrink:0;margin:.25rem 0 .35rem"><b>เลือกใบเบิกที่จะโอนชดเชยรอบนี้</b><span class="small muted" id="r-cnt"></span></div>
      <div class="tbl-wrap" style="flex-shrink:0;max-height:260px;overflow-y:auto;border:1px solid var(--line);border-radius:10px"><table class="tbl"><thead><tr>
        <th class="c" style="width:34px"><input type="checkbox" id="r-all" checked aria-label="เลือกทั้งหมด"></th><th>เลขที่เอกสาร</th><th>วันที่</th><th>ผู้ขอเบิก</th><th class="r">ยอดรวม</th></tr></thead><tbody>
        ${unpaid.map((r) => `<tr><td class="c"><input type="checkbox" data-r="${esc(r.id)}" checked aria-label="เลือก ${esc(r.docNo)}"></td><td><b>${esc(r.docNo)}</b></td><td>${dateRange(r)}</td><td>${esc(r.requesterName || "")}</td><td class="r num"><b>${money(r.total)}</b></td></tr>`).join("")}
        </tbody></table></div>
      <div class="small muted" style="flex-shrink:0;margin:.35rem 0 .75rem">ใบที่ไม่ได้ติ๊กจะยังเป็น “อนุมัติแล้ว” รอโอนในรอบถัดไป (ใช้เมื่อเติมเงินหลายรอบต่อเดือน)</div>`
    : `<div class="notice info"><span class="material-symbols-outlined">info</span><div>ไม่มีใบเบิกที่อนุมัติแล้วรอชดเชย</div></div>`;
  const m = openModal(`
    <div class="modal-body">
      <div class="row between"><h3 class="modal-title">โอนเงินชดเชย — ${esc(branchLabel(b))}</h3>
        <button class="icon-btn" data-close aria-label="ปิด"><span class="material-symbols-outlined">close</span></button></div>
      <div class="grid g2 keep" style="grid-template-columns:1fr 1fr;gap:.75rem">
        <div class="card kpi" style="padding:1rem;box-shadow:none;background:#f1f5f9"><div class="lbl">คงเหลือปัจจุบัน</div><div class="val num ${b.balance < 0 ? "neg" : ""}" style="font-size:20px">${baht(b.balance)}</div></div>
        <div class="card kpi" style="padding:1rem;box-shadow:none;background:#f1f5f9"><div class="lbl">วงเงินตั้งต้น</div><div class="val num" style="font-size:20px">${baht(b.float)}</div></div>
      </div>
      <div class="small muted" style="margin:.6rem 0">ยอดใช้ไป (วงเงิน − คงเหลือ) = ${baht(used)} (รวมใบที่ยังรออนุมัติ)</div>
      ${listHtml}
      <div class="field"><label for="r-amt">จำนวนเงินที่โอน (บาท) * <span class="small muted">— ปรับตามใบที่เลือกอัตโนมัติ แก้เองได้</span></label><input class="inp num" id="r-amt" type="number" min="0.01" step="0.01" value="${(unpaid.length ? selSum() : used).toFixed(2)}"></div>
      <div class="field"><label for="r-date">วันที่โอนเงินให้สาขา *</label><input class="inp" id="r-date" type="date" value="${todayISO()}" max="${todayISO()}"></div>
      <div class="field"><label for="r-note">อ้างอิง / หมายเหตุ (เช่น เลขที่รายการโอน)</label><input class="inp" id="r-note" maxlength="120"></div>
      <div class="small muted" id="r-after"></div>
    </div>
    <div class="modal-foot"><button class="btn ghost" data-close>ยกเลิก</button><button class="btn ok" id="r-go"><span class="material-symbols-outlined">payments</span>ยืนยันโอนชดเชย</button></div>`, { wide: true });
  const q = (s) => m.el.querySelector(s);
  const after = () => {
    const amt = +q("#r-amt").value || 0;
    let t = `คงเหลือหลังชดเชย: ${baht((Number(b.balance) || 0) + amt)}`;
    if (unpaid.length) {
      const ss = selSum(); const diff = round2(amt - ss);
      if (q("#r-cnt")) q("#r-cnt").textContent = `เลือก ${sel.size}/${unpaid.length} ใบ · รวม ${baht(ss)}`;
      if (diff !== 0) t += ` · ⚠ ยอดโอนต่างจากยอดใบที่เลือก ${diff > 0 ? "+" : "−"}${money(Math.abs(diff))}`;
    }
    q("#r-after").textContent = t;
  };
  const syncAmt = () => { q("#r-amt").value = selSum().toFixed(2); after(); };
  m.el.querySelectorAll("[data-r]").forEach((c) => (c.onchange = () => {
    c.checked ? sel.add(c.dataset.r) : sel.delete(c.dataset.r);
    if (q("#r-all")) q("#r-all").checked = sel.size === unpaid.length;
    syncAmt();
  }));
  if (q("#r-all")) q("#r-all").onchange = (e) => {
    sel.clear(); if (e.target.checked) unpaid.forEach((r) => sel.add(r.id));
    m.el.querySelectorAll("[data-r]").forEach((c) => (c.checked = e.target.checked));
    syncAmt();
  };
  q("#r-amt").oninput = after; after();
  q("#r-go").onclick = async () => {
    const amt = +q("#r-amt").value;
    if (!(amt > 0)) return toast("กรอกจำนวนเงินให้ถูกต้อง", "warn");
    if (unpaid.length && !sel.size) return toast("กรุณาเลือกใบเบิกที่จะโอนชดเชยอย่างน้อย 1 ใบ", "warn");
    if (!q("#r-date").value) { q("#r-date").classList.add("err"); return toast("กรุณาระบุวันที่โอนเงิน", "warn"); }
    try {
      const r = await busy(() => replenish(b.id, amt, q("#r-note").value.trim(), ctx.profile, q("#r-date").value, unpaid.length ? [...sel] : null), "กำลังบันทึกการโอน…");
      toast(`โอนชดเชย ${esc(b.name)} ${baht(amt)} เรียบร้อย (ปิด ${r.count} ใบเบิก)`, "ok", 6000);
      m.close();
    } catch (e) { console.error(e); toast(friendlyError(e), "err", 7000); }
  };
}
