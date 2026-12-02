import type {Row} from './api';
import {packagingOrders} from './packaging-orders';

const roman = ['I', 'II', 'III', 'IV'];

/** "Primary → Tertiary" for the layers a config responds with (a Mix parent starts above its children). */
export function layerSummary(row: Row) {
  const start = Math.min(Math.max(Number(row.LayerStart) || 1, 1), 4),
    count = Math.min(Math.max(Number(row.LayerCount) || 1, 1), 5 - start);
  const first = packagingOrders[start - 1],
    last = packagingOrders[start + count - 2];
  return {
    label: count === 1 ? first : first + ' → ' + last,
    short: count === 1 ? roman[start - 1] : roman[start - 1] + '–' + roman[start + count - 2],
    count
  };
}
