import { esc, baht, money, round2, branchLabel, todayISO, dateRange, thDate, $ } from "../utils.js?v=20261215e";
import { openModal, toast, busy, friendlyError } from "../ui.js?v=20261215e";
import { replenish, getApprovedUnpaid, unpaidIdx } from "../data.js?v=20261215e";

/** Modal โอนเงินชดเชย: เติมวงเงินกลับให้เท่าวงเงินตั้งต้น (หรือจำนวนที่กำหนดเอง) */
export async function openReplenishModal(ctx, b) {
  const used = Math.max(0, (Number(b.float) || 0) - (Number(b.balance) || 0));
  let unpaid = [];
  try { unpaid = await getApprovedUnpaid(b.id); } catch (e) { toast(friendlyError(e), "err"); return; }
  unpaid.sort((x, y) => String(x.docNo || "").localeCompare(String(y.docNo || "")));
  // sel: เลขที่ใบ -> ชุดลำดับรายการย่อยที่เลือก (เริ่มต้น: ทุกรายการที่ยังไม่ได้โอน)
  const sel = new Map(unpaid.map((r) => [r.id, new Set(unpaidIdx(r))]));
  const amtOf = (r, idx) => round2([...idx].reduce((t, i) => t + (Number(r.items[i]?.amount) || 0), 0));
  const selSum = () => round2(unpaid.reduce((t, r) => t + amtOf(r, sel.get(r.id)), 0));
  const selDocs = () => unpaid.filter((r) => sel.get(r.id).size > 0);
  const itRow = (r, i) => { const it = r.items[i]; const paid = r.paidItems && r.paidItems[i];
    return `<tr style="${paid ? "opacity:.55" : ""}"><td class="c" style="width:34px"><input type="checkbox" data-i="${esc(r.id)}:${i}" ${paid ? "disabled" : "checked"} aria-label="เลือกรายการที่ ${i + 1}"></td><td>${esc(thDate(it.date))}</td><td>${esc([it.supplier, it.desc].filter(Boolean).join(" · ") || it.category || "")}${paid ? ' <span class="chip st-replenished">โอนแล้ว</span>' : ""}</td><td class="r num">${money(it.amount)}</td></tr>`; };
  const listHtml = unpaid.length ? `
      <div class="row between" style="flex-shrink:0;margin:.25rem 0 .35rem"><b>เลือกใบเบิกที่จะโอนชดเชยรอบนี้</b><span class="small muted" id="r-cnt"></span></div>
      <div class="tbl-wrap" style="flex-shrink:0;max-height:300px;overflow-y:auto;border:1px solid var(--line);border-radius:10px"><table class="tbl"><thead><tr>
        <th class="c" style="width:34px;background:#fff"><input type="checkbox" id="r-all" checked aria-label="เลือกทั้งหมด"></th><th style="background:#fff">เลขที่เอกสาร</th><th style="background:#fff">วันที่รายการ</th><th style="background:#fff">ผู้ขอเบิก</th><th class="r" style="background:#fff">ยอดที่เลือก</th></tr></thead><tbody>
        ${unpaid.map((r) => `<tr data-row="${esc(r.id)}"><td class="c"><input type="checkbox" data-r="${esc(r.id)}" checked aria-label="เลือก ${esc(r.docNo)}"></td><td><b>${esc(r.docNo)}</b> <button class="btn ghost" data-x="${esc(r.id)}" style="padding:.1rem .5rem;min-height:0;font-size:12px"><span class="material-symbols-outlined" style="font-size:16px">expand_more</span>เลือกรายการย่อย (${unpaidIdx(r).length})</button>${(r.paidItems && Object.values(r.paidItems).some(Boolean)) ? ' <span class="chip st-returned">โอนบางส่วนแล้ว</span>' : ""}</td><td>${dateRange(r)}</td><td>${esc(r.requesterName || "")}</td><td class="r num"><b data-sum="${esc(r.id)}"></b></td></tr>
          <tr data-sub="${esc(r.id)}" hidden><td></td><td colspan="4" style="background:#f8fafc"><table class="tbl"><tbody>${(r.items || []).map((_, i) => itRow(r, i)).join("")}</tbody></table></td></tr>`).join("")}
        </tbody></table></div>
      <div class="small muted" style="flex-shrink:0;margin:.35rem 0 .75rem">กด “เลือกรายการย่อย” เพื่อเลือกโอนเฉพาะบางรายการของใบ (เช่น ใบที่เบิกเกินวันที่จะโอน) — รายการที่ไม่ได้เลือกยังค้างเป็น “อนุมัติแล้ว” รอโอนรอบถัดไป ใบจะเป็น “โอนชดเชยแล้ว” เมื่อโอนครบทุกรายการ</div>`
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
      if (q("#r-cnt")) q("#r-cnt").textContent = `เลือก ${selDocs().length}/${unpaid.length} ใบ · รวม ${baht(ss)}`;
      if (diff !== 0) t += ` · ⚠ ยอดโอนต่างจากยอดใบที่เลือก ${diff > 0 ? "+" : "−"}${money(Math.abs(diff))}`;
    }
    q("#r-after").textContent = t;
  };
  const syncAmt = () => { q("#r-amt").value = selSum().toFixed(2); after(); };
  const refresh = () => { // ซิงก์ checkbox ใบ/รายการย่อย/ยอดต่อใบ แล้วอัปเดตยอดโอน
    unpaid.forEach((r) => {
      const st = sel.get(r.id), n = unpaidIdx(r).length; const c = q(`[data-r="${CSS.escape(r.id)}"]`);
      c.checked = st.size === n && n > 0; c.indeterminate = st.size > 0 && st.size < n;
      q(`[data-sum="${CSS.escape(r.id)}"]`).textContent = money(amtOf(r, st));
    });
    if (q("#r-all")) { const all = unpaid.every((r) => sel.get(r.id).size === unpaidIdx(r).length); q("#r-all").checked = all; q("#r-all").indeterminate = !all && selDocs().length > 0; }
    q("#r-amt").value = selSum().toFixed(2); after();
  };
  m.el.querySelectorAll("[data-r]").forEach((c) => (c.onchange = () => {
    const r = unpaid.find((x) => x.id === c.dataset.r);
    sel.set(r.id, new Set(c.checked ? unpaidIdx(r) : []));
    m.el.querySelectorAll(`[data-i^="${CSS.escape(r.id)}:"]:not(:disabled)`).forEach((x) => (x.checked = c.checked));
    refresh();
  }));
  m.el.querySelectorAll("[data-i]").forEach((c) => (c.onchange = () => {
    const [id, i] = c.dataset.i.split(":"); const st = sel.get(id); c.checked ? st.add(+i) : st.delete(+i); refresh();
  }));
  m.el.querySelectorAll("[data-x]").forEach((b) => (b.onclick = () => { const sub = q(`[data-sub="${CSS.escape(b.dataset.x)}"]`); sub.hidden = !sub.hidden; }));
  if (q("#r-all")) q("#r-all").onchange = (e) => {
    unpaid.forEach((r) => sel.set(r.id, new Set(e.target.checked ? unpaidIdx(r) : [])));
    m.el.querySelectorAll("[data-i]:not(:disabled)").forEach((c) => (c.checked = e.target.checked));
    refresh();
  };
  q("#r-amt").oninput = after; if (unpaid.length) refresh(); else after();
  q("#r-go").onclick = async () => {
    const amt = +q("#r-amt").value;
    if (!(amt > 0)) return toast("กรอกจำนวนเงินให้ถูกต้อง", "warn");
    if (unpaid.length && !selDocs().length) return toast("กรุณาเลือกใบเบิกที่จะโอนชดเชยอย่างน้อย 1 ใบ", "warn");
    if (!q("#r-date").value) { q("#r-date").classList.add("err"); return toast("กรุณาระบุวันที่โอนเงิน", "warn"); }
    try {
      const r = await busy(() => replenish(b.id, amt, q("#r-note").value.trim(), ctx.profile, q("#r-date").value, unpaid.length ? selDocs().map((r) => ({ id: r.id, idx: [...sel.get(r.id)].sort((a, b) => a - b) })) : null), "กำลังบันทึกการโอน…");
      toast(`โอนชดเชย ${esc(b.name)} ${baht(amt)} เรียบร้อย (ปิด ${r.count} ใบเบิก)`, "ok", 6000);
      m.close();
    } catch (e) { console.error(e); toast(friendlyError(e), "err", 7000); }
  };
}
