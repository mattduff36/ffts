import { z } from 'zod';

const unique = (items: string[]) => new Set(items).size === items.length;
export const policySchema = z.object({
  revision: z.int().min(0),
  estimators: z.array(z.uuid()).max(500).refine(unique),
  types: z.array(z.object({
    name: z.string().trim().min(1).max(80),
    required: z.array(z.string().min(1).max(120)).max(100).refine(unique),
  }).strict()).max(50).refine(items => unique(items.map(t => t.name.toLowerCase()))),
}).strict();
export type Policy = z.infer<typeof policySchema>;
export type TypeRule = Policy['types'][number];

const minutes = z.int().min(0).max(600000).nullable();
export const estimateSchema = z.object({
  amount: z.int().min(0).max(999999999).nullable(),
  crew: z.int().min(1).max(999).nullable(),
  site: minutes,
  travel: minutes,
  plant: z.string().trim().max(1000),
}).strict();
export type Estimate = z.infer<typeof estimateSchema>;
export const blankEstimate: Estimate = { amount: null, crew: null, site: null, travel: null, plant: '' };
export function estimateAmount(text: string) {
  if (!text.trim()) return null;
  if (!/^\d+(?:\.\d{1,2})?$/.test(text.trim())) return NaN;
  return Math.round(Number(text) * 100);
}
