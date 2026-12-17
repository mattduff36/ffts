export const fieldTypes = [
  'text',
  'textarea',
  'number',
  'cost',
  'date',
  'choice',
  'multi',
  'yesno',
  'statement',
  'photo',
  'signature',
] as const;
export type FieldType = (typeof fieldTypes)[number];
export type Audience = 'internal' | 'crew' | 'customer';
export interface Condition {
  fieldId: string;
  equals: string;
}
export interface Field {
  id: string;
  label: string;
  type: FieldType;
  required?: boolean;
  options?: string[];
  condition?: Condition;
  /** Additional routes which converge at the same question. */
  alternatives?: Condition[];
  audience?: Audience;
}
export interface Section {
  id: string;
  title: string;
  repeatable?: boolean;
  fields: Field[];
}
export interface WorkbookTemplate {
  id: string;
  name: string;
  version: number;
  sections: Section[];
}

export function choices(field: Field): string[] {
  if (field.type === 'yesno') return ['Yes', 'No'];
  if (field.type === 'choice' || field.type === 'multi') return field.options ?? [];
  return [];
}

export function isVisible(field: Field, answers: Record<string, unknown>): boolean {
  if (!field.condition) return true;
  return [field.condition, ...(field.alternatives ?? [])].some(({ fieldId, equals }) => {
    const answer = answers[fieldId];
    return Array.isArray(answer) ? answer.includes(equals) : answer === equals;
  });
}

/** Resolve in template order so an obsolete answer on a hidden branch cannot open its descendants. */
export function activeAnswers(
  fields: Field[],
  answers: Record<string, unknown>,
  inherited: Record<string, unknown> = {}
) {
  const visible: Record<string, unknown> = { ...inherited };
  for (const field of fields) {
    if (isVisible(field, visible) && Object.hasOwn(answers, field.id))
      visible[field.id] = answers[field.id];
  }
  return visible;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const named = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && v.length <= 1200;
const validKey = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(v) &&
  !['constructor', 'prototype', '__proto__'].includes(v);

export interface TemplateIssue {
  message: string;
  sectionId?: string;
  fieldId?: string;
}
export function validateTemplate(input: unknown, issues: TemplateIssue[] = []): string[] {
  if (!isObject(input)) return ['Enter a workbook definition.'];
  const errors: string[] = [];
  let sectionId: string | undefined;
  let fieldId: string | undefined;
  const report = (message: string) => {
    errors.push(message);
    issues.push({ message, sectionId, fieldId });
  };
  if (!validKey(input.id)) report('Workbook identifier is invalid.');
  if (!named(input.name)) report('Enter a workbook name.');
  if (!Number.isSafeInteger(input.version) || Number(input.version) < 1)
    report('Enter a positive version number.');
  if (!Array.isArray(input.sections) || !input.sections.length || input.sections.length > 100) {
    report('Add between 1 and 100 worksheets.');
    return errors;
  }
  const sections = new Set<string>();
  const fields = new Map<string, { options: string[]; section: string; repeatable: boolean }>();
  for (const section of input.sections) {
    sectionId = isObject(section) && typeof section.id === 'string' ? section.id : undefined;
    fieldId = undefined;
    if (!isObject(section) || !validKey(section.id)) {
      report('A worksheet identifier is invalid.');
      continue;
    }
    if (sections.has(section.id)) report('Worksheet identifiers must be unique.');
    sections.add(section.id);
    if (!named(section.title)) report('Enter a title for every worksheet.');
    if (section.repeatable !== undefined && typeof section.repeatable !== 'boolean')
      report('Worksheet repeat setting is invalid.');
    if (!Array.isArray(section.fields) || !section.fields.length || section.fields.length > 200) {
      report('Each worksheet needs between 1 and 200 questions.');
      continue;
    }
    for (const field of section.fields) {
      fieldId = isObject(field) && typeof field.id === 'string' ? field.id : undefined;
      if (!isObject(field) || !validKey(field.id)) {
        report('A question identifier is invalid.');
        continue;
      }
      const name = named(field.label) ? field.label : 'Untitled question';
      if (!named(field.label)) report('Enter a label for every question.');
      if (fields.has(field.id)) report(name + ' has a duplicate identifier.');
      if (!fieldTypes.includes(field.type as FieldType))
        report(name + ' has an unsupported answer type.');
      if (field.required !== undefined && typeof field.required !== 'boolean')
        report(name + ' has an invalid required setting.');
      if (
        field.audience !== undefined &&
        !['internal', 'crew', 'customer'].includes(String(field.audience))
      )
        report(name + ' has an invalid audience.');
      const opt = field.options;
      if (opt !== undefined && !['choice', 'multi'].includes(String(field.type)))
        report(name + ' cannot have an answer list for this type.');
      if (
        opt !== undefined &&
        (!Array.isArray(opt) ||
          opt.length > 200 ||
          !opt.every(named) ||
          new Set(opt).size !== opt.length)
      )
        report(name + ' needs distinct, non-empty answer options.');
      if (['choice', 'multi'].includes(String(field.type)) && (!Array.isArray(opt) || !opt.length))
        report('Add at least one answer option to ' + name + '.');
      if (
        field.alternatives !== undefined &&
        (!Array.isArray(field.alternatives) || !field.condition || field.alternatives.length > 100)
      )
        report(name + ' has invalid alternative routes.');
      const rules: unknown[] = [
        ...(field.condition === undefined ? [] : [field.condition]),
        ...(Array.isArray(field.alternatives) ? field.alternatives : []),
      ];
      for (const rule of rules) {
        if (!isObject(rule) || !validKey(rule.fieldId) || !named(rule.equals)) {
          report('Complete the branch for ' + name + '.');
          continue;
        }
        const source = fields.get(rule.fieldId);
        if (!source || (source.repeatable && source.section !== section.id))
          report('The branch for ' + name + ' needs an earlier question in scope.');
        else if (!source.options.includes(rule.equals))
          report('Choose an existing source answer for ' + name + '.');
      }
      fields.set(field.id, {
        options:
          field.type === 'yesno'
            ? ['Yes', 'No']
            : ['choice', 'multi'].includes(String(field.type)) && Array.isArray(opt)
              ? opt.filter(named)
              : [],
        section: section.id,
        repeatable: section.repeatable === true,
      });
    }
  }
  return [...new Set(errors)];
}

function field(id: string, label: string, type: FieldType, settings: Partial<Field> = {}): Field {
  return { id, label, type, audience: 'crew', ...settings };
}
const required = { required: true };
const customer = { audience: 'customer' as const };
const internal = { audience: 'internal' as const };
const check = { options: ['Yes', 'No', 'Check required'], required: true };
const when = (fieldId: string, equals: string) => ({ condition: { fieldId, equals } });
const select = (id: string, label: string, options: string[]) =>
  field(id, label, 'multi', { options, ...required });

export const joeTemplate: WorkbookTemplate = {
  id: 'arboricultural-survey',
  name: 'Arboricultural site survey',
  version: 2,
  sections: [
    {
      id: 'work-items',
      title: 'Work items and timescales',
      repeatable: true,
      fields: [
        field('item-description', 'Tree or work item', 'text', { ...customer, ...required }),
        field('item-details', 'Description and proposed work', 'textarea', customer),
        field('item-cost', 'Estimated cost (£)', 'cost', internal),
        field('item-resource', 'Timescale and billable resources', 'textarea', internal),
        field('item-photos', 'Item photographs', 'photo', customer),
      ],
    },
    {
      id: 'site-assessment',
      title: 'Site and access assessment',
      fields: [
        field('nearest-ae', 'Nearest A&E', 'text'),
        field('welfare', 'Nearest welfare arrangements', 'text', required),
        field('vehicle-access', 'Can vehicles directly access every work item?', 'yesno', required),
        field(
          'access-alternative',
          'Nearest suitable vehicle access',
          'text',
          when('vehicle-access', 'No')
        ),
        field('arisings', 'Arrangements for arisings', 'textarea', required),
        field('height', 'Is work at height required?', 'yesno', required),
        field('machine', 'Is a machine required?', 'yesno', when('height', 'No')),
        field('machine-type', 'Which machine?', 'text', when('machine', 'Yes')),
        field(
          'access-method',
          'Access method (select MEWP only for entirely MEWP work)',
          'choice',
          {
            options: ['MEWP', 'Climbing', 'Ladder', 'Other'],
            ...when('height', 'Yes'),
            ...required,
          }
        ),
        field('other-access', 'Specify the access method', 'text', when('access-method', 'Other')),
        field(
          'ladder-statement',
          'Review the ladder method with the responsible lead',
          'statement',
          when('access-method', 'Ladder')
        ),
        field(
          'mewp-unsuitable',
          'Why is a MEWP unsuitable for all items?',
          'textarea',
          when('access-method', 'Climbing')
        ),
        field(
          'anchors',
          'Have the trees and anchors been assessed as suitable for climbing?',
          'yesno',
          when('access-method', 'Climbing')
        ),
        field(
          'adjacent-anchors',
          'Can the work area be accessed using adjacent anchor points?',
          'yesno',
          when('anchors', 'No')
        ),
        field(
          'alternative-controls',
          'Alternative measures for these items',
          'textarea',
          when('adjacent-anchors', 'No')
        ),
        field('partial-mewp', 'Will a MEWP be used for any items?', 'yesno', {
          ...when('access-method', 'Climbing'),
          alternatives: [
            { fieldId: 'access-method', equals: 'Other' },
            { fieldId: 'access-method', equals: 'Ladder' },
          ],
        }),
        field('mewp-items', 'Items requiring a MEWP', 'textarea', when('partial-mewp', 'Yes')),
        ...[
          field('ground', 'Ground conditions at the MEWP setup location', 'textarea'),
          field('overhead', 'Overhead obstructions', 'textarea'),
          field(
            'mewp-note',
            'Review overhead obstructions and document applicable controls',
            'statement'
          ),
          field('mewp-type', 'MEWP required on site', 'text'),
        ].map((f) => ({
          ...f,
          ...when('access-method', 'MEWP'),
          alternatives: [{ fieldId: 'partial-mewp', equals: 'Yes' }],
        })),
        field('method', 'Proposed working methodology', 'textarea', customer),
        field('site-risks', 'Are there obvious site risks?', 'yesno', required),
        field('conservation', 'Is the site within a conservation area?', 'choice', check),
        field('tpo', 'Are there tree preservation orders on site?', 'choice', check),
        field('felling', 'Do felling licence obligations apply?', 'choice', check),
        field(
          'wildlife-signs',
          'Are there signs of wildlife from ground level?',
          'yesno',
          required
        ),
        field(
          'wildlife-probability',
          'Likelihood of disturbing wildlife (1 high, 5 low)',
          'choice',
          { options: ['1', '2', '3', '4', '5'], ...required }
        ),
        field('ecologist', 'Will an ecologist be required?', 'yesno', required),
        field(
          'day-wildlife',
          'Will a wildlife assessment be required on the day?',
          'yesno',
          required
        ),
      ],
    },
    {
      id: 'risks',
      title: 'Risks and controls',
      repeatable: true,
      fields: [
        field('risk', 'Identified risk', 'textarea', { ...when('site-risks', 'Yes'), ...required }),
        field('controls', 'Control measures', 'textarea', {
          ...when('site-risks', 'Yes'),
          ...required,
        }),
      ],
    },
    {
      id: 'equipment',
      title: 'Equipment and hire',
      fields: [
        select('tools', 'Power and hand tools', [
          'Ground saws',
          'Climbing kits',
          'Blower',
          'Rigging kit',
          'Other',
        ]),
        field('other-tools', 'Additional power or hand tools', 'text', when('tools', 'Other')),
        select('signage', 'Fencing and signage', ['Men at work signs', 'Barriers', 'Other']),
        field('other-signage', 'Additional fencing or signage', 'text', when('signage', 'Other')),
        select('ppe', 'Safety equipment', [
          'First aid kit',
          'Fire extinguisher',
          'Spill kit',
          'Full PPE',
          'Other',
        ]),
        field('vehicles', 'Vehicle count and 4×4 requirements', 'text'),
        field('stump', 'Stump grinding requirements', 'text'),
        field('plant', 'Plant requirements', 'textarea'),
        field('hired-plant', 'Is hired-in plant required?', 'yesno', required),
        field('hire-details', 'Hire requirements and duration', 'textarea', {
          ...when('hired-plant', 'Yes'),
          ...required,
        }),
        field('other-equipment', 'Other equipment requirements', 'textarea'),
      ],
    },
  ],
};
