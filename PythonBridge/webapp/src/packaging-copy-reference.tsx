import type {Row} from './api';
import {packagingOrders, type PackagingOrder} from './packaging-orders';
import {objectValue} from './packaging-summary-model';
import type {CapturedDimension} from './response-dimensions';
import type {PricingCalculation, PricingResult} from './pkg-pricing';

export type CopiedSection = {
  values: Record<string, string>;
  input?: PricingCalculation | null;
  result?: PricingResult | null;
  materials: Row[];
  dimensions?: CapturedDimension[];
  warnings: string[];
  SourceItemID: number;
  calculation?: Row | null;
};
export type Reply = {sections: Record<string, CopiedSection>};
type Draft = {
  values: Record<string, string>;
  pricing: Record<string, PricingCalculation>;
  pricingResults: Record<string, PricingResult>;
};
export function clearCopiedSection(values: Record<string, string>, section: string) {
  const setup = objectValue(values.ReferenceSetupJSON);
  delete setup[section];
  return {...values, ReferenceSetupJSON: JSON.stringify(setup)};
}
export function applyReference(draft: Draft, reply: Reply, start: number): Draft {
  const values: Record<string, string> = {...draft.values, LoadPlanJSON: '', ContainerPlansJSON: '{}'},
    pricing = {...draft.pricing},
    pricingResults = {...draft.pricingResults};
  const setup = objectValue(values.ReferenceSetupJSON),
    tares = objectValue(values.LayerTareJSON);
  for (const [section, copied] of Object.entries(reply.sections)) {
    Object.assign(values, copied.values);
    setup[section] = {
      SourceItemID: copied.SourceItemID,
      input: copied.input,
      materials: copied.materials,
      dimensions: copied.dimensions,
      values: copied.values,
      calculation: copied.calculation
    };
    if (section === 'Palletization') continue;
    const order = packagingOrders[packagingOrders.indexOf(section as PackagingOrder) - start + 1];
    delete pricing[order];
    delete pricingResults[order];
    delete tares[order];
    if (copied.input && copied.result) {
      pricing[order] = copied.input;
      pricingResults[order] = copied.result;
    }
  }
  values.LayerTareJSON = JSON.stringify(tares);
  values.ReferenceSetupJSON = JSON.stringify(setup);
  return {values, pricing, pricingResults};
}
