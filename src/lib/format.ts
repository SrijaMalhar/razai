import type { Item } from '@razai/core/types';

export const ITEM_LABEL: Record<Item, string> = {
  BLANKET: 'Blankets',
  JACKET_ADULT: 'Adult jackets',
  JACKET_CHILD: "Children's jackets",
  THERMAL: 'Thermals',
};
export const ITEM_ONE: Record<Item, string> = {
  BLANKET: 'blanket',
  JACKET_ADULT: 'adult jacket',
  JACKET_CHILD: "children's jacket",
  THERMAL: 'thermal',
};
export const ITEMS: Item[] = ['BLANKET', 'JACKET_ADULT', 'JACKET_CHILD', 'THERMAL'];

export function qtyLabel(item: Item, qty: number): string {
  return `${qty} ${qty === 1 ? ITEM_ONE[item] : ITEM_LABEL[item].toLowerCase()}`;
}

export function ago(iso: string | undefined, now = Date.now()): string {
  if (!iso) return '';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60 ? `${m % 60} min ` : ''}ago`;
}

export function clock(iso: string | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
}

export function minutesLeft(iso: string | undefined, now = Date.now()): number {
  return iso ? Math.max(0, Math.ceil((Date.parse(iso) - now) / 60_000)) : 0;
}
