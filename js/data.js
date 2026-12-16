// ชั้นข้อมูล Firestore ทั้งหมดอยู่ที่นี่ — ออกแบบให้ใช้ Read/Write น้อยที่สุด
//
//  meta/summary        1 เอกสาร เก็บยอดทั้ง 100 สาขา (ฟิลด์ระดับบนสุด = รหัสสาขา "001".."100")
//  branches/{id}       สำเนายอดของสาขาเดียว (พนักงานสาขาอ่านเฉพาะของตัวเอง) + ตัวนับเลขที่เอกสาร
//  requests/{id}       ใบเบิก (ไม่มีรูป เพื่อให้ Listener ของฝ่ายบัญชีเบา)
//  receipts/{id__i_n}  ไฟล์แนบ (รูป Base64 ≤40KB / PDF ≤600KB) หลายไฟล์ต่อรายการ (โหลดเฉพาะตอนเปิดดูรายละเอียด)
//  replenishments/{id} ประวัติการโอนเงินชดเชย
//  users/{uid}         โปรไฟล์ + สิทธิ์ (role, branchId, region, active)
import {
  db, doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, onSnapshot,
  query, where, orderBy, limit, increment, serverTimestamp, writeBatch, runTransaction, arrayUnion,
} from "./fb.js?v=20261216a";
import { makeDocNo, monthKey, round2, STATUS } from "./utils.js?v=20261216a";
import { LEGACY_DOCS } from "./migrate-data.js?v=20261216a";
import { APP_SETTINGS } from "./firebase-config.js?v=20261216a";
import { uploadToCloudinary, cloudinaryEnabled } from "./image.js?v=20261216a";

export const summaryRef = () => doc(db, "meta", "summary");
export const branchRef = (id) => doc(db, "branches", id);
export const requestRef = (id) => doc(db, "requests", id);

const pad3 = (n) => String(n).padStart(3, "0");

// ------------------------------------------------------------------
//  Subscriptions (คืนค่า unsubscribe)
// ------------------------------------------------------------------
export const subSummary = (cb, err) =>
  onSnapshot(summaryRef(), (s) => cb(s.exists() ? s.data() : {}), err);

export const subBranch = (id, cb, err) =>
  onSnapshot(branchRef(id), (s) => cb(s.exists() ? { id, ...s.data() } : null), err);

export const subRegionBranches = (region, cb, err) =>
  onSnapshot(query(collection(db, "branches"), where("region", "==", region)),
    (s) => cb(s.docs.map((d) => ({ id: d.id, ...d.data() }))), err);

// ใบเบิกของสาขา เฉพาะเดือนที่เลือก (จำกัด 100 รายการ)
export const subBranchMonth = (branchId, month, cb, err) =>
  onSnapshot(query(collection(db, "requests"), where("branchId", "==", branchId), where("month", "==", month), limit(100)),
    (s) => cb(s.docs.map((d) => ({ id: d.id, ...d.data() }))), err);

// งานค้างของสาขาไม่ว่าเดือนไหน (รออนุมัติ/ถูกส่งกลับ)
export const subBranchOpen = (branchId, cb, err) =>
  onSnapshot(query(collection(db, "requests"), where("branchId", "==", branchId), where("status", "in", ["pending", "returned"]), limit(50)),
    (s) => cb(s.docs.map((d) => ({ id: d.id, ...d.data() }))), err);

// คิวรออนุมัติ (ฝ่ายบัญชี = ทุกสาขา, ผู้อนุมัติ = เฉพาะเขต) — ใช้ตรวจจับ "ใบใหม่" แบบ Real-time
export const subPending = (region, cb, err) => {
  const cons = [where("status", "==", "pending")];
  if (region) cons.unshift(where("region", "==", region));
  return onSnapshot(query(collection(db, "requests"), ...cons, limit(200)), (s) => {
    cb(s.docs.map((d) => ({ id: d.id, ...d.data() })), s.docChanges().filter((c) => c.type === "added").map((c) => ({ id: c.doc.id, ...c.doc.data() })), s.metadata.hasPendingWrites);
  }, err);
};

// กิจกรรมล่าสุดทั้งระบบ (ฝ่ายบัญชี) 30 รายการ
export const subLatest = (cb, err, n = 30) =>
  onSnapshot(query(collection(db, "requests"), orderBy("createdAt", "desc"), limit(n)),
    (s) => cb(s.docs.map((d) => ({ id: d.id, ...d.data() }))), err);

export const subRequest = (id, cb, err) =>
  onSnapshot(requestRef(id), (s) => cb(s.exists() ? { id, ...s.data() } : null), err);

// ------------------------------------------------------------------
//  Seed / จัดการสาขา
// ------------------------------------------------------------------
/** สร้างสาขา 001..N (ข้ามสาขาที่มีอยู่แล้ว) — เขียน 1 summary + N branches ด้วย batch
 *  openFirst = เปิดใช้งานกี่สาขาแรก (สาขาที่ยังไม่เปิดจะเบิกไม่ได้/คนอื่นมองไม่เห็นจนกว่าบัญชีจะเปิด) */
export async function seedBranches({ count = 100, floatAmt = 5000, openFirst = 10, namePattern = "สาขา {n}" }) {
  const snap = await getDoc(summaryRef());
  const existing = snap.exists() ? snap.data() : {};
  const toAdd = {};
  for (let i = 1; i <= count; i++) {
    const id = pad3(i);
    if (existing[id]) continue;
    toAdd[id] = {
      id, name: namePattern.replace("{n}", id), abbr: "B" + id, region: "-",
      float: Number(floatAmt), balance: Number(floatAmt), pendingAmt: 0, pendingCnt: 0, open: i <= openFirst,
    };
  }
  const ids = Object.keys(toAdd);
  if (!ids.length) return { added: 0, skipped: count };
  const batch = writeBatch(db);
  batch.set(summaryRef(), toAdd, { merge: true });
  ids.forEach((id) => batch.set(branchRef(id), { ...toAdd[id], seq: {} }));
  await batch.commit();
  return { added: ids.length, skipped: count - ids.length };
}

/** แก้ข้อมูลสาขา — ถ้าเปลี่ยนวงเงินและติ๊ก adjustBalance จะปรับยอดคงเหลือตามส่วนต่างวงเงินด้วย */
export async function updateBranchInfo(id, { name, abbr, float, balance, open }, { adjustBalanceBy = 0 } = {}) {
  const patch = {};
  if (name !== undefined) patch.name = name;
  if (abbr !== undefined) patch.abbr = abbr;
  if (float !== undefined) patch.float = Number(float);
  if (open !== undefined) patch.open = !!open;
  if (balance !== undefined && balance !== null && balance !== "" && !isNaN(Number(balance))) patch.balance = Number(balance);
  else if (adjustBalanceBy) patch.balance = increment(adjustBalanceBy);
  const batch = writeBatch(db);
  batch.update(branchRef(id), patch);
  batch.update(summaryRef(), Object.fromEntries(Object.entries(patch).map(([k, v]) => [`${id}.${k}`, v])));
  await batch.commit();
}

/** เปิด/ปิดสาขาหลายแห่งพร้อมกัน */
export async function setBranchesOpen(ids, open) {
  for (let i = 0; i < ids.length; i += 200) {
    const batch = writeBatch(db);
    ids.slice(i, i + 200).forEach((id) => {
      batch.update(branchRef(id), { open: !!open });
      batch.update(summaryRef(), { [`${id}.open`]: !!open });
    });
    await batch.commit();
  }
}

/** กำหนดสาขาให้ ROM (region = รหัสกลุ่มของ ROM คนนั้น) — ย้ายใบเบิกที่ยังค้างอยู่ตามไปด้วย */
export async function assignBranchRegions(changes /* [{id, region}] */) {
  for (const { id, region } of changes) {
    const open = await getDocs(query(collection(db, "requests"), where("branchId", "==", id), where("status", "in", ["pending", "returned"]), limit(100)));
    const ops = [];
    ops.push((b) => { b.update(branchRef(id), { region }); b.update(summaryRef(), { [`${id}.region`]: region }); });
    open.docs.forEach((d) => {
      ops.push((b) => b.update(d.ref, { region }));
      (d.data().items || []).forEach((it, i) => receiptIds(d.id, it, i).forEach((rid) => ops.push((b) => b.update(doc(db, "receipts", rid), { region }))));
    });
    for (let i = 0; i < ops.length; i += 400) { const b = writeBatch(db); ops.slice(i, i + 400).forEach((f) => f(b)); await b.commit(); }
  }
}

// ----- ตั้งค่าระบบ (meta/settings) -----
export const subSettings = (cb, err) => onSnapshot(doc(db, "meta", "settings"), (s) => cb(s.exists() ? s.data() : {}), err);
export const saveSettings = (data) => setDoc(doc(db, "meta", "settings"), data, { merge: true });

// ------------------------------------------------------------------
//  ใบเบิก
// ------------------------------------------------------------------
const receiptId = (reqId, i, n = null) => (n == null ? `${reqId}__${i}` : `${reqId}__${i}_${n}`);
/** รหัสเอกสารไฟล์แนบทั้งหมดของรายการที่ i (รองรับใบเก่าที่มี 1 รูป และใบใหม่ที่มีหลายไฟล์) */
const receiptIds = (reqId, it, i) => (it.fileMeta && it.fileMeta.length ? it.fileMeta.map((_, n) => receiptId(reqId, i, n)) : it.hasReceipt ? [receiptId(reqId, i)] : []);

/** คืนค่า { [index]: [{src, kind, name}] } */
export async function loadReceipts(req) {
  const out = {};
  await Promise.all((req.items || []).map(async (it, i) => {
    const ids = receiptIds(req.id, it, i); if (!ids.length) return;
    const got = await Promise.all(ids.map((id) => getDoc(doc(db, "receipts", id))));
    out[i] = got.map((s, n) => (s.exists() ? { src: s.data().url || s.data().data, kind: s.data().kind || it.fileMeta?.[n]?.kind || "image", name: it.fileMeta?.[n]?.name || "" } : null)).filter(Boolean);
    if (!out[i].length) delete out[i];
  }));
  return out;
}

/**
 * ส่งใบเบิกใหม่ หรือ ส่งซ้ำหลังถูกตีกลับ (editReq)
 * form = { date, note, items:[{desc,category,qty,amount,receipt(dataURL|null)}] }
 */
export async function submitRequest(profile, branch, form, editReq = null, settings = null) {
  const filesOf = (it) => it.files || (it.receipt ? [{ data: it.receipt, kind: "image", name: "" }] : []);
  const items = form.items.map((it) => ({
    date: it.date, docType: it.docType, category: it.category, supplier: (it.supplier || "").trim(), desc: (it.desc || "").trim(),
    requester: (it.requester || "").trim(), note: (it.note || "").trim(),
    amount: round2(it.amount), hasReceipt: filesOf(it).length > 0,
    fileMeta: filesOf(it).map((f) => ({ kind: f.kind || "image", name: (f.name || "").slice(0, 80) })),
    ...(it.wht && it.wht.rate ? { wht: { rate: Number(it.wht.rate), before: round2(it.wht.before), amount: round2(it.wht.amount) } } : {}),
  }));
  const total = round2(items.reduce((s, i) => s + i.amount, 0));
  if (!items.length || total <= 0) throw new Error("กรุณาเพิ่มรายการอย่างน้อย 1 รายการ และยอดรวมต้องมากกว่า 0");

  // เตรียมรูป (Cloudinary → เก็บ URL, ปกติเก็บ Base64) ก่อนเปิด Transaction
  const receiptPayload = []; // [itemIndex] -> [payload]
  for (let i = 0; i < form.items.length; i++) {
    const list = [];
    for (const f of filesOf(form.items[i])) {
      const r = f.data || f.src;
      if (!r) continue;
      const kind = f.kind || "image";
      if (r.startsWith("http")) list.push({ url: r, kind });
      else if (kind === "image" && cloudinaryEnabled()) list.push({ url: await uploadToCloudinary(r), kind });
      else list.push({ data: r, kind });
    }
    receiptPayload.push(list);
  }

  const bid = profile.branchId;
  const ym = monthKey(form.date); // แก้ไขวันที่ในเอกสารได้ → เดือน/เลขที่เอกสารจัดใหม่ตามวันที่
  const now = Date.now();

  const res = await runTransaction(db, async (tx) => {
    const bSnap = await tx.get(branchRef(bid));
    if (!bSnap.exists()) throw new Error("ยังไม่มีข้อมูลสาขานี้ในระบบ กรุณาแจ้งฝ่ายบัญชีให้ Seed สาขาก่อน");
    const b = bSnap.data();
    if (b.open !== true) throw new Error("สาขานี้ยังไม่เปิดใช้งาน กรุณาติดต่อฝ่ายบัญชี");
    // ยอดที่ต้องหักเพิ่มจากยอดคงเหลือ: ใบใหม่/ใบที่ถูกคืนยอดแล้ว = ทั้งใบ, ใบที่หักไปแล้ว (รออนุมัติ/อนุมัติแล้ว) = เฉพาะส่วนต่าง
    let cur = null;
    if (editReq) {
      const cs = await tx.get(requestRef(editReq.id));
      if (!cs.exists()) throw new Error("ไม่พบใบเบิกนี้");
      cur = cs.data();
      if (cur.paidItems && Object.values(cur.paidItems).some(Boolean)) throw new Error("ใบนี้มีรายการที่ฝ่ายบัญชีโอนชดเชยไปแล้วบางส่วน แก้ไขไม่ได้ กรุณาติดต่อฝ่ายบัญชี");
      if (!["pending", "returned", "approved"].includes(cur.status)) throw new Error("เอกสารนี้แก้ไขไม่ได้แล้ว (สถานะ: " + (STATUS[cur.status]?.label || cur.status) + ")");
    }
    const held = cur && cur.status !== "returned" ? cur.total : 0;
    const dDeduct = round2(total - held);
    if (settings && settings.allowNegative === false && dDeduct > 0 && (Number(b.balance) || 0) - dDeduct < 0) throw new Error("ยอดเบิกเกินยอดคงเหลือ และระบบตั้งค่าไม่อนุญาตให้ยอดติดลบ");

    let id, docNo;
    const dPend = cur ? (cur.status === "pending" ? total - cur.total : total) : total;
    const dCnt = cur && cur.status === "pending" ? 0 : 1;
    const bPatch = { pendingAmt: increment(dPend), pendingCnt: increment(dCnt), balance: increment(-dDeduct) }; // เบิก = หักยอดคงเหลือทันที
    if (editReq) {
      id = editReq.id; docNo = editReq.docNo;
    } else {
      const seq = ((b.seq || {})[ym] || 0) + 1;
      docNo = makeDocNo(b.abbr || "B" + bid, ym, seq);
      id = `${bid}_${ym.replace("-", "")}_${pad3(seq)}`;
      bPatch[`seq.${ym}`] = seq;
    }

    const history = [...(cur?.history || []), {
      action: editReq ? (cur.status === "returned" ? "resubmit" : "edited") : "submit", by: profile.name, role: "branch", at: now,
      comment: editReq ? form.editReason.trim() : "",
    }];
    const base = {
      docNo, branchId: bid, branchName: b.name, region: b.region, month: ym,
      date: form.date, note: (form.note || "").trim(),
      requesterUid: profile.uid, requesterName: profile.name,
      items, total, status: "pending", history, comment: "",
      createdAt: editReq ? editReq.createdAt : serverTimestamp(), updatedAt: now,
      requesterSig: profile.signature || "",
      ...(editReq ? { editCount: (cur.editCount || 0) + 1, lastEditReason: form.editReason.trim() } : {}),
    };
    tx.set(requestRef(id), base);

    const keep = new Set();
    receiptPayload.forEach((list, i) => list.forEach((p, n) => {
      const rid = receiptId(id, i, n); keep.add(rid);
      tx.set(doc(db, "receipts", rid), { requestId: id, branchId: bid, region: b.region, ...p });
    }));
    if (cur) { // ลบไฟล์แนบเดิมที่ไม่ได้ใช้แล้ว
      (cur.items || []).forEach((it, i) => receiptIds(id, it, i).forEach((rid) => { if (!keep.has(rid)) tx.delete(doc(db, "receipts", rid)); }));
    }

    tx.update(branchRef(bid), bPatch);
    tx.update(summaryRef(), { [`${bid}.pendingAmt`]: increment(dPend), [`${bid}.pendingCnt`]: increment(dCnt), [`${bid}.balance`]: increment(-dDeduct) });
    return { id, docNo, total };
  });
  // เลขที่เอกสารเรียงตามวันที่ในเอกสาร: ใบที่ลงวันที่ก่อนจะได้เลขก่อน (ใบหลังขยับเลขตาม)
  // ใบใหม่ → จัดเลขเดือนนั้น · แก้ไขแล้ววันที่เปลี่ยน → จัดเลขทั้งเดือนใหม่และเดือนเดิม (ถ้าข้ามเดือน)
  if (!editReq || editReq.date !== form.date || editReq.month !== ym) {
    try {
      const map = await renumberBranchMonth(bid, ym); if (map[res.id]) res.docNo = map[res.id];
      if (editReq && editReq.month !== ym) await renumberBranchMonth(bid, editReq.month);
    } catch (e) { console.warn("renumber", e); }
  }
  return res;
}

/**
 * จัดเลขที่เอกสารของสาขา+เดือน ใหม่ตาม (วันที่ในเอกสาร, ลำดับที่สร้าง) — รวมใบที่ยกเลิก (เลขที่ยังคงอยู่)
 * คืนค่า { [requestId]: docNo }
 */
export async function renumberBranchMonth(bid, ym) {
  const bs = await getDoc(branchRef(bid)); const abbr = bs.exists() ? bs.data().abbr || "B" + bid : "B" + bid;
  const s = await getDocs(query(collection(db, "requests"), where("branchId", "==", bid), where("month", "==", ym), limit(500)));
  const rows = s.docs.map((x) => ({ ref: x.ref, id: x.id, ...x.data() }))
    .sort((a, b) => (a.date || "").localeCompare(b.date || "") || a.id.localeCompare(b.id));
  const map = {}; const now = Date.now(); let b = writeBatch(db), n = 0;
  rows.forEach((r, i) => {
    const no = makeDocNo(abbr, ym, i + 1); map[r.id] = no;
    if (r.docNo !== no) { b.update(r.ref, { docNo: no, docNoHistory: arrayUnion({ from: r.docNo || "", to: no, at: now }) }); n++; }
  });
  if (n) await b.commit();
  return map;
}

/** ฝ่ายบัญชี: หาใบเบิกที่ "เดือนของเอกสาร" ไม่ตรงกับเดือนของวันที่รายการแรก (เช่น เบิกเดือน พ.ย. แต่เอกสารลงวันที่ ธ.ค.) */
export async function scanMonthMismatch() {
  const s = await getDocs(query(collection(db, "requests"), limit(3000)));
  const out = [];
  s.docs.forEach((x) => {
    const r = x.data();
    if (r.status === "cancelled") return;
    const dts = (r.items || []).map((i) => i.date).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d || "")).sort();
    if (dts.length && dts[0].slice(0, 7) !== r.month) out.push({ id: x.id, docNo: r.docNo, branchId: r.branchId, branchName: r.branchName, status: r.status, total: r.total, fromMonth: r.month, fromDate: r.date, toDate: dts[0], toMonth: dts[0].slice(0, 7) });
  });
  return { list: out.sort((a, b) => (a.branchId + a.toMonth).localeCompare(b.branchId + b.toMonth)), scanned: s.size };
}

/** ปรับวันที่/เดือนของเอกสารตามที่สแกนได้ แล้วจัดเลขที่เอกสารของเดือนที่เกี่ยวข้องใหม่ (ไม่แตะยอดเงินและสถานะ) */
export async function fixMonthMismatch(list, profile, onProgress) {
  const now = Date.now(); const touched = new Set();
  for (let i = 0; i < list.length; i += 200) {
    const b = writeBatch(db);
    list.slice(i, i + 200).forEach((d) => {
      b.update(requestRef(d.id), {
        date: d.toDate, month: d.toMonth, updatedAt: now,
        history: arrayUnion({ action: "edited", by: profile.name, role: "accounting", at: now, comment: `ฝ่ายบัญชีปรับวันที่ในเอกสาร ${d.fromDate || "-"} → ${d.toDate} (ให้ตรงเดือนที่เบิกจริง)` }),
      });
      touched.add(d.branchId + "|" + d.fromMonth); touched.add(d.branchId + "|" + d.toMonth);
    });
    await b.commit();
  }
  let n = 0;
  for (const k of touched) { const [bid, ym] = k.split("|"); await renumberBranchMonth(bid, ym); onProgress && onProgress(++n, touched.size); }
  return { fixed: list.length, renumbered: touched.size };
}

/** สาขายกเลิกเอกสาร (เลขที่เอกสารยังคงอยู่ ไม่ถูกนำกลับมาใช้) — ต้องระบุเหตุผล */
export async function cancelRequest(reqId, reason, profile) {
  if (!reason?.trim()) throw new Error("กรุณาระบุเหตุผลที่ยกเลิกเอกสาร");
  return runTransaction(db, async (tx) => {
    const s = await tx.get(requestRef(reqId));
    if (!s.exists()) throw new Error("ไม่พบใบเบิกนี้");
    const r = s.data();
    if (r.branchId !== profile.branchId) throw new Error("ยกเลิกได้เฉพาะเอกสารของสาขาตัวเอง");
    if (!["pending", "returned", "approved"].includes(r.status)) throw new Error("เอกสารนี้ยกเลิกไม่ได้แล้ว (สถานะ: " + (STATUS[r.status]?.label || r.status) + ")");
    const now = Date.now();
    const history = [...(r.history || []), { action: "cancelled", by: profile.name, role: "branch", at: now, comment: reason.trim() }];
    tx.update(requestRef(reqId), { status: "cancelled", history, comment: reason.trim(), cancelReason: reason.trim(), decidedByName: profile.name, updatedAt: now });
    if (r.status !== "returned") { // คืนยอดที่หักไปแล้ว
      const bp = { balance: increment(r.total) };
      if (r.status === "pending") { bp.pendingAmt = increment(-r.total); bp.pendingCnt = increment(-1); }
      tx.update(branchRef(r.branchId), bp);
      tx.update(summaryRef(), Object.fromEntries(Object.entries(bp).map(([k, v]) => [`${r.branchId}.${k}`, v])));
    }
    return r;
  });
}

/** อนุมัติ / ปฏิเสธ / ตีกลับ — ตรวจสถานะซ้ำใน Transaction กันกดชนกัน */
export async function decideRequest(reqId, action, comment, profile, itemReview) {
  if (!["approved", "rejected", "returned"].includes(action)) throw new Error("action ไม่ถูกต้อง");
  if (action !== "approved" && !comment?.trim()) throw new Error("กรุณาระบุเหตุผลเมื่อปฏิเสธหรือส่งกลับแก้ไข");
  return runTransaction(db, async (tx) => {
    const s = await tx.get(requestRef(reqId));
    if (!s.exists()) throw new Error("ไม่พบใบเบิกนี้");
    const r = s.data();
    if (r.status !== "pending") throw new Error("ใบเบิกนี้ถูกดำเนินการไปแล้ว (" + r.status + ")");
    const history = [...(r.history || []), { action, by: profile.name, role: profile.role, at: Date.now(), comment: comment || "" }];
    tx.update(requestRef(reqId), {
      status: action, history, comment: comment || "", decidedBy: profile.uid, decidedByName: profile.name,
      decidedAt: Date.now(), updatedAt: Date.now(),
      ...(action === "approved" ? { approverSig: profile.signature || "", approverName: profile.name } : {}),
      ...(itemReview ? { itemReview } : {}),
    });
    const dBal = action === "approved" ? 0 : r.total; // อนุมัติ: ยอดหักไปแล้วตอนเบิก / ปฏิเสธ-ตีกลับ: คืนยอด
    const bp = { pendingAmt: increment(-r.total), pendingCnt: increment(-1) };
    if (dBal) bp.balance = increment(dBal);
    tx.update(branchRef(r.branchId), bp);
    tx.update(summaryRef(), Object.fromEntries(Object.entries(bp).map(([k, v]) => [`${r.branchId}.${k}`, v])));
    return r;
  });
}

/**
 * พิจารณาทีละรายการ — marks: [{s:'approved'|'returned'|'rejected', note}] เรียงตาม items
 * ทุกรายการอนุมัติ → อนุมัติใบ · ทุกรายการปฏิเสธ → ปฏิเสธใบ · อย่างอื่น → ส่งกลับแก้ไขทั้งใบ (คืนยอด)
 */
export async function decideItems(reqId, marks, overall, profile) {
  const s = await getDoc(requestRef(reqId));
  if (!s.exists()) throw new Error("ไม่พบใบเบิกนี้");
  const n = (s.data().items || []).length;
  if (!Array.isArray(marks) || marks.length !== n || marks.some((m) => !m || !["approved", "returned", "rejected"].includes(m.s))) throw new Error("กรุณาเลือกผลการพิจารณาให้ครบทุกรายการ");
  if (marks.some((m) => m.s !== "approved" && !(m.note || "").trim())) throw new Error("ต้องระบุเหตุผลทุกรายการที่ส่งกลับหรือปฏิเสธ");
  const action = marks.every((m) => m.s === "approved") ? "approved" : marks.every((m) => m.s === "rejected") ? "rejected" : "returned";
  const review = Object.fromEntries(marks.map((m, i) => [String(i), { s: m.s, note: (m.note || "").trim() }]));
  const lines = marks.map((m, i) => (m.s === "approved" ? "" : `รายการที่ ${i + 1} ${m.s === "rejected" ? "ปฏิเสธ" : "แก้ไข"}: ${m.note.trim()}`)).filter(Boolean);
  const comment = [(overall || "").trim(), ...lines].filter(Boolean).join(" | ");
  return decideRequest(reqId, action, comment, profile, review);
}

// ------------------------------------------------------------------
//  โอนเงินชดเชย (Replenish)
// ------------------------------------------------------------------
export async function getApprovedUnpaid(branchId) {
  const s = await getDocs(query(collection(db, "requests"), where("branchId", "==", branchId), where("status", "==", "approved"), limit(400)));
  return s.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/** รายการย่อย (index) ของใบเบิกที่ยังไม่ได้โอนชดเชย — ใบเก่าที่ไม่มี paidItems = ทุกรายการ */
export const unpaidIdx = (r) => (r.items || []).map((_, i) => i).filter((i) => !(r.paidItems && r.paidItems[i]));

/** selection = รายการที่เลือกโอนชดเชยรอบนี้: [{id, idx:[ลำดับรายการย่อย]}] หรือ [id] (= ทุกรายการที่ยังไม่ได้โอนของใบนั้น); ไม่ส่ง = ทุกใบที่อนุมัติแล้ว
 *  เลือกบางรายการของใบได้ (เบิกถึงวันที่ 13 เป็นต้น) — ใบจะเป็น "โอนชดเชยแล้ว" ต่อเมื่อทุกรายการย่อยถูกโอนครบ */
export async function replenish(branchId, amount, note, profile, transferDate = "", selection = null) {
  amount = round2(amount);
  if (!(amount > 0)) throw new Error("จำนวนเงินต้องมากกว่า 0");
  if (!transferDate) throw new Error("กรุณาระบุวันที่โอนเงิน");
  const all = await getApprovedUnpaid(branchId);
  const byId = new Map(all.map((u) => [u.id, u]));
  const want = Array.isArray(selection) ? selection.map((x) => (typeof x === "string" ? { id: x } : x)) : all.map((u) => ({ id: u.id }));
  const parts = [];
  for (const w of want) {
    const r = byId.get(w.id);
    if (!r) throw new Error("ใบเบิกที่เลือกบางใบเปลี่ยนสถานะแล้ว (อาจถูกโอนชดเชย/ส่งกลับไปแล้ว) กรุณาปิดหน้าต่างแล้วเปิดใหม่");
    const un = unpaidIdx(r);
    const idx = Array.isArray(w.idx) ? w.idx : un;
    if (!idx.length || idx.some((i) => !un.includes(i))) throw new Error(`รายการย่อยของ ${r.docNo} บางรายการถูกโอนชดเชยไปแล้ว กรุณาปิดหน้าต่างแล้วเปิดใหม่`);
    parts.push({ r, idx, amt: round2(idx.reduce((t, i) => t + (r.items[i].amount || 0), 0)), full: idx.length === un.length });
  }
  const replRef = doc(collection(db, "replenishments"));
  const now = Date.now();
  const tAt = new Date(transferDate + "T12:00:00").getTime();
  const tTxt = transferDate.split("-").reverse().join("/");
  const batch = writeBatch(db);
  batch.set(replRef, {
    branchId, amount, note: note || "", by: profile.name, byUid: profile.uid, at: now, transferDate, transferAt: tAt,
    month: new Date(now).toISOString().slice(0, 7), requestIds: parts.map((p) => p.r.id),
    docNos: parts.map((p) => (p.full ? p.r.docNo : `${p.r.docNo} (บางรายการ ${p.idx.length}/${(p.r.items || []).length})`)),
    docTotal: round2(parts.reduce((t, p) => t + p.amt, 0)),
    parts: parts.map((p) => ({ id: p.r.id, docNo: p.r.docNo, idx: p.idx, amt: p.amt, full: p.full })),
  });
  batch.update(branchRef(branchId), { balance: increment(amount) });
  batch.update(summaryRef(), { [`${branchId}.balance`]: increment(amount), [`${branchId}.lastReplenishAt`]: tAt });
  parts.forEach((p) => {
    const paid = {}; p.idx.forEach((i) => { paid[`paidItems.${i}`] = replRef.id; paid[`paidDates.${i}`] = transferDate; });
    const hist = { action: "replenished", by: profile.name, role: "accounting", at: now, comment: `โอนชดเชย ${amount.toFixed(2)} บาท · วันที่โอน ${tTxt}${p.full ? "" : ` · เฉพาะบางรายการ (${p.idx.length}/${(p.r.items || []).length}) ยอด ${p.amt.toFixed(2)}`}` };
    batch.update(requestRef(p.r.id), p.full
      ? { ...paid, status: "replenished", replenishId: replRef.id, replenishedAt: tAt, transferDate, updatedAt: now, history: arrayUnion(hist) }
      : { ...paid, updatedAt: now, history: arrayUnion(hist) });
  });
  await batch.commit();
  return { count: parts.length };
}

/** ดูรอบการโอนชดเชย: ข้อมูลรอบ + ใบเบิกที่ถูกชดเชยในรอบนั้น */
export async function getReplenishRound(replenishId) {
  const rs = await getDoc(doc(db, "replenishments", replenishId));
  if (!rs.exists()) throw new Error("ไม่พบรอบการโอนชดเชยนี้");
  const voided = !(await getDocs(query(collection(db, "replenishments"), where("voidOf", "==", replenishId)))).empty;
  const rdata = rs.data();
  let reqs;
  if (Array.isArray(rdata.parts)) { // รอบใหม่ (รองรับโอนบางรายการ): อ่านตามใบที่ระบุ
    reqs = [];
    for (const p of rdata.parts) { const d = await getDoc(requestRef(p.id)); if (d.exists()) reqs.push({ id: p.id, ...d.data(), _idx: p.idx, _amt: p.amt, _full: p.full }); }
  } else {
    reqs = (await getDocs(query(collection(db, "requests"), where("replenishId", "==", replenishId)))).docs
      .map((d) => ({ id: d.id, ...d.data() })).filter((r) => r.status === "replenished");
  }
  reqs.sort((a, b) => (a.docNo || "").localeCompare(b.docNo || ""));
  return { id: replenishId, ...rs.data(), voided, reqs };
}

/** ยกเลิกการโอนชดเชยทั้งรอบ (ฝ่ายบัญชี): คืนยอดคงเหลือสาขาลดลงเท่ายอดที่เคยเติม + ใบเบิกในรอบกลับเป็น "อนุมัติแล้ว (รอชดเชย)"
 *  เพื่อให้เลือกใบแล้วโอนชดเชยใหม่ได้ — ทำใน batch เดียว (สำเร็จทั้งหมดหรือไม่เปลี่ยนเลย) */
export async function undoReplenish(replenishId, reason, profile) {
  const rd = await getReplenishRound(replenishId);
  if (rd.voided) throw new Error("รอบนี้ถูกยกเลิกไปแล้ว");
  if (rd.voidOf) throw new Error("รายการนี้เป็นรายการยกเลิก ไม่ใช่รอบโอน");
  if (!rd.reqs.length) throw new Error("ไม่พบใบเบิกที่อยู่ในรอบนี้ (อาจเป็นรอบเก่าที่ไม่ได้ผูกกับใบเบิก)");
  const now = Date.now(); const bid = rd.branchId; const amt = round2(rd.amount);
  const all = (await getDocs(query(collection(db, "replenishments"), where("branchId", "==", bid)))).docs.map((d) => ({ id: d.id, ...d.data() }));
  const voidedIds = new Set(all.filter((x) => x.voidOf).map((x) => x.voidOf)); voidedIds.add(replenishId);
  const others = all.filter((x) => !x.voidOf && !voidedIds.has(x.id)).map((x) => x.transferAt || x.at || 0);
  const prevAt = others.length ? Math.max(...others) : null;
  const batch = writeBatch(db);
  // บันทึกการยกเลิกเป็นรายการใหม่ (ไม่แก้รายการโอนเดิม — เก็บประวัติครบ ตรวจย้อนหลังได้)
  batch.set(doc(collection(db, "replenishments")), {
    branchId: bid, voidOf: replenishId, amount: -amt, note: reason || "", by: profile.name, byUid: profile.uid, at: now,
    transferDate: rd.transferDate || "", transferAt: rd.transferAt || 0, month: new Date(now).toISOString().slice(0, 7),
    requestIds: rd.reqs.map((r) => r.id), docNos: rd.reqs.map((r) => r.docNo),
  });
  batch.update(branchRef(bid), { balance: increment(-amt) });
  batch.update(summaryRef(), { [`${bid}.balance`]: increment(-amt), [`${bid}.lastReplenishAt`]: prevAt });
  rd.reqs.forEach((r) => batch.update(requestRef(r.id), {
    ...((r._idx || []).reduce((o, i) => ((o[`paidItems.${i}`] = null), (o[`paidDates.${i}`] = null), o), {})),
    status: "approved", ...(r.replenishId === replenishId || !r._idx ? { replenishId: null, replenishedAt: null, transferDate: null } : {}), updatedAt: now,
    history: arrayUnion({ action: "edited", by: profile.name, role: "accounting", at: now, comment: `ยกเลิกการโอนชดเชยรอบ ${amt.toFixed(2)} บาท (คืนสถานะรอชดเชย)${reason ? " · " + reason : ""}` }),
  }));
  await batch.commit();
  return { count: rd.reqs.length, amount: amt };
}

// ------------------------------------------------------------------
//  รายงาน / ล้างข้อมูลเก่า
// ------------------------------------------------------------------
/** ค้นหาใบเบิกด้วยตัวกรองแบบ equality (ไม่ต้องสร้าง Composite Index) — ไม่มีตัวกรอง = ล่าสุด N รายการ */
export async function queryRequests({ role, region, branchId, month, status, lim = 100 }) {
  const c = [];
  if (role === "branch") c.push(where("branchId", "==", branchId));
  else {
    if (role === "approver") c.push(where("region", "==", region));
    if (branchId) c.push(where("branchId", "==", branchId));
  }
  if (month) c.push(where("month", "==", month));
  if (status) c.push(where("status", "==", status));
  const q = c.length ? query(collection(db, "requests"), ...c, limit(lim)) : query(collection(db, "requests"), orderBy("createdAt", "desc"), limit(lim));
  return (await getDocs(q)).docs.map((d) => ({ id: d.id, ...d.data() }));
}

/** โหลดใบเบิกตามช่วงเดือน — ประหยัด Read: ถ้าเลือกสาขา/เขต ใช้ equality แล้วกรองเดือนฝั่งเบราว์เซอร์ */
export async function fetchReportRequests({ role, region, branchId, fromMonth, toMonth }) {
  let q;
  if (role === "branch") q = query(collection(db, "requests"), where("branchId", "==", branchId), limit(1000));
  else if (role === "approver") q = branchId
    ? query(collection(db, "requests"), where("branchId", "==", branchId), limit(1000))
    : query(collection(db, "requests"), where("region", "==", region), limit(1500));
  else if (branchId) q = query(collection(db, "requests"), where("branchId", "==", branchId), limit(1000));
  else q = query(collection(db, "requests"), where("month", ">=", fromMonth), where("month", "<=", toMonth), limit(3000));
  const s = await getDocs(q);
  return s.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => r.month >= fromMonth && r.month <= toMonth);
}

/** ลบใบเบิก + รูปที่เกี่ยวข้อง (เฉพาะฝ่ายบัญชี) — แบ่ง batch ละ ≤ 450 operations */
export async function purgeRequests(reqs) {
  const refs = [];
  reqs.forEach((r) => {
    refs.push(requestRef(r.id));
    (r.items || []).forEach((it, i) => receiptIds(r.id, it, i).forEach((rid) => refs.push(doc(db, "receipts", rid))));
  });
  for (let i = 0; i < refs.length; i += 450) {
    const b = writeBatch(db);
    refs.slice(i, i + 450).forEach((ref) => b.delete(ref));
    await b.commit();
  }
  return refs.length;
}

// ------------------------------------------------------------------
//  ผู้ใช้
// ------------------------------------------------------------------
export const getProfile = async (uid) => {
  const s = await getDoc(doc(db, "users", uid));
  return s.exists() ? { uid, ...s.data() } : null;
};
export const listUsers = async () =>
  (await getDocs(query(collection(db, "users"), limit(300)))).docs.map((d) => ({ uid: d.id, ...d.data() }));
export const saveMySignature = (uid, signature) => setDoc(doc(db, "users", uid), { signature, signatureAt: Date.now() }, { merge: true });
export async function getUserSignature(uid) {
  if (!uid) return "";
  try { const s = await getDoc(doc(db, "users", uid)); return s.exists() ? s.data().signature || "" : ""; } catch { return ""; }
}
export const deleteUserProfile = (uid) => deleteDoc(doc(db, "users", uid));
export const saveProfile = (uid, data) => setDoc(doc(db, "users", uid), data, { merge: true });
export const bootstrapAvailable = async () => !(await getDoc(doc(db, "meta", "bootstrap"))).exists();
export async function bootstrapAdmin(uid, email, name) {
  const b = writeBatch(db);
  b.set(doc(db, "users", uid), { email, name, role: "accounting", active: true, createdAt: Date.now() });
  b.set(doc(db, "meta", "bootstrap"), { by: uid, at: Date.now() });
  await b.commit();
}
export { serverTimestamp };


// ------------------------------------------------------------------
//  ล้างข้อมูลทดสอบ: ลบใบเบิก/รูป/ประวัติโอนของสาขา แล้วรีเซ็ตยอด + ตัวนับเลขที่เอกสาร (บัญชีเท่านั้น)
// ------------------------------------------------------------------
export async function resetBranchData(branchIds, onProgress) {
  const out = { requests: 0, receipts: 0, replenishments: 0 };
  const sumSnap = await getDoc(summaryRef());
  const sum = sumSnap.exists() ? sumSnap.data() : {};
  for (const id of branchIds) {
    for (const [col, key] of [["requests", "requests"], ["receipts", "receipts"], ["replenishments", "replenishments"]]) {
      for (;;) {
        const s = await getDocs(query(collection(db, col), where("branchId", "==", id), limit(400)));
        if (s.empty) break;
        const b = writeBatch(db); s.docs.forEach((x) => b.delete(x.ref)); await b.commit();
        out[key] += s.size;
        if (s.size < 400) break;
      }
    }
    const fl = Number(sum[id]?.float) || 0;
    const b = writeBatch(db);
    b.update(branchRef(id), { balance: fl, pendingAmt: 0, pendingCnt: 0, seq: {} });
    b.update(summaryRef(), { [`${id}.balance`]: fl, [`${id}.pendingAmt`]: 0, [`${id}.pendingCnt`]: 0, [`${id}.lastReplenishAt`]: null });
    await b.commit();
    onProgress && onProgress(id);
  }
  return out;
}

// ------------------------------------------------------------------
//  นำเข้าข้อมูลย้ายระบบ + แนบไฟล์ภายหลัง (เฉพาะฝ่ายบัญชี)
// ------------------------------------------------------------------
export const legacyDocId = (d, bid = d.branchId) => `${bid}_${d.date.slice(0, 7).replace("-", "")}_i${d.date.slice(8)}${d.status[0]}`;

// รหัสสาขาตามระบบใหม่ (ใช้เมื่อหาชื่อไม่เจอ): อ่อนนุช 013 · ลาดพร้าว 016
const CODE_FALLBACK = { onnut: "013", ladprao: "016" };
const norm = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9ก-๙]/g, "");

/** จับคู่สาขาในไฟล์เดิมกับสาขาในระบบใหม่ด้วย "ชื่อ" (กันรหัสสาขาในไฟล์เดิมไม่ตรง) */
function resolveBranch(d, sums) {
  const want = norm(d.sheetName);
  const hit = sums.find((b) => norm(b.name) === want) || sums.find((b) => want && (norm(b.name).includes(want) || want.includes(norm(b.name)) && norm(b.name).length > 2));
  if (hit) return hit.id;
  return CODE_FALLBACK[want] || d.branchId;
}

/** ตรวจว่าใบไหนนำเข้าแล้ว (ใช้ id ตายตัว จึงนำเข้าซ้ำไม่ได้) */
export async function previewLegacy() {
  const ss = await getDoc(summaryRef());
  const sums = Object.values(ss.exists() ? ss.data() : {}).filter((b) => b && b.id);
  const out = [];
  for (const d of LEGACY_DOCS) {
    const bid = resolveBranch(d, sums), id = legacyDocId(d, bid);
    const [rs, bs] = await Promise.all([getDoc(requestRef(id)), getDoc(branchRef(bid))]);
    out.push({ ...d, bid, id, exists: rs.exists(), curStatus: rs.exists() ? rs.data().status : null, branch: bs.exists() ? bs.data() : null, total: round2(d.items.reduce((s, i) => s + i.amount, 0)) });
  }
  return out;
}

/**
 * นำเข้าใบเบิกย้อนหลัง — ทุกใบเข้าเป็น "รออนุมัติ" ให้ ROM ตรวจสอบก่อน (ไม่อนุมัติให้เอง)
 * หักยอดคงเหลือสาขาเหมือนการยื่นเบิกปกติ (ROM ปฏิเสธ/ส่งกลับ = คืนยอดอัตโนมัติ) · เลขที่เอกสารจัดตามวันที่ในเอกสาร
 */
export async function importLegacy(profile, onProgress = () => {}) {
  const list = (await previewLegacy()).filter((d) => !d.exists && d.branch);
  const months = new Set(); let n = 0;
  for (const d of list) {
    const b = d.branch, ym = d.date.slice(0, 7), now = Date.now();
    const who = d.items[0].requester || "สาขา";
    const history = [{ action: "submit", by: who, role: "branch", at: now, comment: "นำเข้าจากระบบเดิม (ให้ ROM ตรวจสอบ)" }];
    const batch = writeBatch(db);
    batch.set(requestRef(d.id), {
      docNo: makeDocNo(b.abbr || "B" + d.bid, ym, 1), branchId: d.bid, branchName: b.name, region: b.region, month: ym,
      date: d.date, note: "นำเข้าจากระบบเดิม", requesterUid: profile.uid, requesterName: who,
      items: d.items, total: d.total, status: "pending", history, comment: "", imported: true,
      createdAt: serverTimestamp(), updatedAt: now,
    });
    const bp = { balance: increment(-d.total), pendingAmt: increment(d.total), pendingCnt: increment(1) };
    batch.update(branchRef(d.bid), bp);
    batch.update(summaryRef(), Object.fromEntries(Object.entries(bp).map(([k, v]) => [`${d.bid}.${k}`, v])));
    await batch.commit(); n++; months.add(`${d.bid}|${ym}`); onProgress(n, list.length);
  }
  for (const k of months) { const [bid, ym] = k.split("|"); await renumberBranchMonth(bid, ym); }
  return { imported: n, skipped: LEGACY_DOCS.length - n };
}

/** ใบที่เคยนำเข้าเป็น "อนุมัติแล้ว/โอนชดเชยแล้ว" → ตั้งกลับเป็น "รออนุมัติ" ให้ ROM ตรวจ (ปรับยอดสาขาให้ตรง) */
export async function resetImportedToPending(profile, onProgress = () => {}) {
  const s = await getDocs(query(collection(db, "requests"), where("imported", "==", true), limit(300)));
  const rows = s.docs.map((x) => ({ id: x.id, ...x.data() })).filter((r) => r.status === "approved" || r.status === "replenished");
  let n = 0;
  for (const r of rows) {
    const now = Date.now(), batch = writeBatch(db);
    batch.update(requestRef(r.id), {
      status: "pending", comment: "", decidedByName: "", decidedAt: null, replenishedAt: null, updatedAt: now,
      history: arrayUnion({ action: "edited", by: profile.name, role: "accounting", at: now, comment: "ตั้งกลับเป็นรออนุมัติ ให้ ROM ตรวจสอบข้อมูลนำเข้า" }),
    });
    const bp = { pendingAmt: increment(r.total), pendingCnt: increment(1) };
    if (r.status === "replenished") bp.balance = increment(-r.total); // เดิมไม่ได้หักยอด → หักตอนนี้
    batch.update(branchRef(r.branchId), bp);
    batch.update(summaryRef(), Object.fromEntries(Object.entries(bp).map(([k, v]) => [`${r.branchId}.${k}`, v])));
    await batch.commit(); n++; onProgress(n, rows.length);
  }
  return { fixed: n };
}

/** บัญชีแนบรูป/PDF เพิ่มให้รายการของใบเบิก (ไม่ต้องส่งอนุมัติใหม่) files = [{data, kind, name}] */
export async function attachReceipts(reqId, itemIndex, files, profile) {
  if (!files.length) return;
  const rs = await getDoc(requestRef(reqId));
  if (!rs.exists()) throw new Error("ไม่พบใบเบิกนี้");
  const r = rs.data(); const it = r.items[itemIndex]; if (!it) throw new Error("ไม่พบรายการ");
  const meta = [...(it.fileMeta || (it.hasReceipt ? [{ kind: "image", name: "" }] : []))];
  if (meta.length + files.length > APP_SETTINGS.maxFilesPerItem) throw new Error(`แนบได้สูงสุด ${APP_SETTINGS.maxFilesPerItem} ไฟล์ต่อรายการ`);
  const batch = writeBatch(db);
  files.forEach((f, k) => {
    batch.set(doc(db, "receipts", receiptId(reqId, itemIndex, meta.length + k)), { requestId: reqId, branchId: r.branchId, region: r.region, data: f.data, kind: f.kind || "image" });
  });
  const items = r.items.map((x, i) => (i === itemIndex ? { ...x, hasReceipt: true, fileMeta: [...meta, ...files.map((f) => ({ kind: f.kind || "image", name: (f.name || "").slice(0, 80) }))] } : x));
  batch.update(requestRef(reqId), {
    items, updatedAt: Date.now(),
    history: arrayUnion({ action: "attached", by: profile.name, role: "accounting", at: Date.now(), comment: `แนบไฟล์ ${files.length} ไฟล์ ที่รายการ ${itemIndex + 1}` }),
  });
  await batch.commit();
}

/**
 * บัญชีลบใบเบิก: คืนยอดที่หักไว้ (ใบรออนุมัติ/อนุมัติแล้ว) · ลบรูปแนบ · จัดเลขที่เอกสารของสาขา+เดือนนั้นใหม่ (เลขที่ถูกลบกลับมาใช้ได้)
 * ใบที่โอนชดเชยแล้วลบไม่ได้
 */
export async function deleteRequest(reqId, profile) {
  if (profile.role !== "accounting") throw new Error("เฉพาะฝ่ายบัญชีเท่านั้นที่ลบใบเบิกได้");
  const r = await runTransaction(db, async (tx) => {
    const s = await tx.get(requestRef(reqId));
    if (!s.exists()) throw new Error("ไม่พบใบเบิกนี้");
    const r = s.data();
    if (r.status === "replenished") throw new Error("ใบเบิกที่โอนชดเชยแล้วลบไม่ได้");
    const bp = {};
    if (r.status === "pending" || r.status === "approved") bp.balance = increment(r.total); // คืนยอดที่หักไว้ตอนเบิก
    if (r.status === "pending") { bp.pendingAmt = increment(-r.total); bp.pendingCnt = increment(-1); }
    if (Object.keys(bp).length) {
      tx.update(branchRef(r.branchId), bp);
      tx.update(summaryRef(), Object.fromEntries(Object.entries(bp).map(([k, v]) => [`${r.branchId}.${k}`, v])));
    }
    (r.items || []).forEach((it, i) => receiptIds(reqId, it, i).forEach((rid) => tx.delete(doc(db, "receipts", rid))));
    tx.delete(requestRef(reqId));
    return r;
  });
  try { await renumberBranchMonth(r.branchId, r.month); } catch (e) { console.warn("renumber", e); }
  return r;
}

/** ประวัติการโอนชดเชยทั้งหมด (ฝ่ายบัญชี) — รวมรายการยกเลิก; ตัวกรองเดือน/สาขาทำฝั่งหน้าจอ */
export async function listReplenishments(branchId = "") {
  const q = branchId ? query(collection(db, "replenishments"), where("branchId", "==", branchId), limit(1000)) : query(collection(db, "replenishments"), limit(2000));
  const rows = (await getDocs(q)).docs.map((d) => ({ id: d.id, ...d.data() }));
  const voidedBy = new Map(rows.filter((r) => r.voidOf).map((r) => [r.voidOf, r]));
  return rows.filter((r) => !r.voidOf).map((r) => ({ ...r, voidedBy: voidedBy.get(r.id) || null }))
    .sort((a, b) => (b.transferAt || b.at || 0) - (a.transferAt || a.at || 0));
}

/** เลขที่เอกสารของรอบที่ยังไม่มี docNos (รอบเก่า) — อ่านทีละใบ */
export async function loadRoundDocNos(r) {
  if (r.docNos && r.docNos.length) return r.docNos;
  const out = [];
  for (const id of r.requestIds || []) { const d = await getDoc(requestRef(id)); out.push(d.exists() ? d.data().docNo : "(ถูกลบแล้ว)"); }
  return out;
}

/** อ่านรอบการโอนชดเชยตามรหัส (ใช้ในใบสรุปที่พิมพ์) — อ่านไม่ได้/ไม่พบ = ข้าม */
export async function getReplenishmentsByIds(ids) {
  const out = {};
  await Promise.all([...new Set(ids)].map(async (id) => { try { const d = await getDoc(doc(db, "replenishments", id)); if (d.exists()) out[id] = { id, ...d.data() }; } catch { /* ไม่มีสิทธิ์อ่าน */ } }));
  return out;
}
