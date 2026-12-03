// How offers change prices. The browser uses this to show prices and the server uses the very same code to
// charge them, so what a customer sees is what they pay.
// offers: [{ id, categoryId (null = every category), percent, left }]   left = discounted orders still allowed for this person
// items:  [{ id, categoryId, price, sale (price after an item deal, if any), label ('10% off' or 'KES 120 off') }]
// The most expensive items get the offer first; once an offer's count is used up, the rest pay the normal price.
export function priceWith(offers, items) {
  const left = new Map(offers.map((o) => [o.id, o.left]));
  const result = new Map();
  for (const item of [...items].sort((a, b) => b.price - a.price || a.id - b.id)) {
    let best = null;
    for (const o of offers) {
      if ((o.categoryId === null || o.categoryId === item.categoryId) && left.get(o.id) > 0
        && (!best || o.percent > best.percent || (o.percent === best.percent && o.id < best.id))) best = o;
    }
    const groupPrice = best ? Math.round(item.price * (100 - best.percent) / 100) : item.price;
    // A supervisor's deal on the item itself: the customer gets whichever is cheaper, never both, and then no group offer is used up.
    if (item.sale != null && item.sale < item.price && item.sale <= groupPrice) {
      result.set(item.id, { price: item.sale, list: item.price, percent: Math.round((item.price - item.sale) * 100 / item.price), offerId: null, deal: true, label: item.label || null });
      continue;
    }
    if (best) left.set(best.id, left.get(best.id) - 1);
    result.set(item.id, { price: groupPrice, list: item.price, percent: best ? best.percent : 0, offerId: best ? best.id : null });
  }
  return result;
}
