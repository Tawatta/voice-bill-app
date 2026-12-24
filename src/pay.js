/* How a bill was settled, the same four choices as the shop's paper book. Meanings confirmed by the shop 2026-12-24:
   slip     ตั๋วกลับ      the slip came back but the customer has NOT paid; it is taken to them again to collect, so it still counts as owed
   cash     รับเงินสด     money received, cash
   transfer โอน          money received, bank transfer
   prepaid  จ่ายเงินแล้ว   the customer had already paid when ordering
   Bill fields: unpaid + paidAt decide owed or not (as before); payHow only says which choice was tapped. */
export const PAY_KINDS = [
  { k: 'slip', t: 'ตั๋วกลับ', paid: false },
  { k: 'cash', t: 'รับเงินสด', paid: true },
  { k: 'transfer', t: 'โอน', paid: true },
  { k: 'prepaid', t: 'จ่ายเงินแล้ว', paid: true },
];
const kind = k => PAY_KINDS.find(x => x.k === k);

/* The choice that applies now. '' = none: not collected yet, or paid without saying how (older bills, the LINE board).
   A choice that disagrees with unpaid is stale (paid/unpaid was changed somewhere else) and is ignored. */
export function payKind(b) {
  const x = kind(b.payHow);
  return x && !b.void && x.paid === !b.unpaid ? x.k : '';
}
export function payLabel(b) {
  if (b.void) return '';
  const x = kind(payKind(b));
  return x ? x.t : b.unpaid ? 'ยังไม่จ่าย' : 'จ่ายแล้ว';
}
/* Fields to save when a choice is tapped. k '' = back to not paid. Correcting cash <-> transfer keeps the day the money came in. */
export function payPatch(b, k, now) {
  const x = kind(k);
  if (!x || !x.paid) return { unpaid: true, paidAt: null, payHow: x ? x.k : null };
  return { unpaid: false, paidAt: (!b.unpaid && b.paidAt) || now, payHow: x.k };
}

/* What one customer still owes, as a message to paste in their LINE chat. Oldest bill first; bills without a price are named but not counted. */
export function oweText(name, bills, { shop, money, day, total, noPrice }) {
  const l = bills.filter(b => !b.void && b.unpaid).sort((a, b) => a.date - b.date), wait = l.filter(b => noPrice(b));
  const sum = l.reduce((a, b) => a + total(b), 0);
  return [`${shop ? shop + '\n' : ''}สรุปยอดค้างจ่าย: ${name}`, ...l.map(b => `${day(new Date(b.date))} บิล #${b.doc}  ${total(b) ? money(total(b)) : 'รอใส่ราคา'}${total(b) && noPrice(b) ? ' (ยังใส่ราคาไม่ครบ)' : ''}`),
    `รวม ${l.length} บิล ${money(sum)} บาท${wait.length ? ` (ยังไม่รวมของที่รอราคา ${wait.length} บิล)` : ''}`].join('\n');
}
