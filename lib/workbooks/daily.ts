import type { Field } from './template';
import type { AnswerRow } from './validation';

export function dailyDefaults(site: AnswerRow = {}): AnswerRow {
  const access =
    site['vehicle-access'] === 'Yes'
      ? 'Direct vehicle access to all work items'
      : site['access-alternative'];
  return { dailyAccess: access, dailyHospital: site['nearest-ae'], dailyWelfare: site.welfare };
}

export const leadDeclaration =
  'I have reviewed today’s conditions and briefed the team on the work, risks, controls, welfare, rescue arrangements, RAMS and PPE.';
export const operatorDeclaration =
  'I understand today’s work, risks, controls, welfare, rescue arrangements, RAMS and PPE requirements.';

type DailyField = Field & { stop?: string };
export function dailyGroups(row: AnswerRow) {
  const groups: { title: string; fields: DailyField[] }[] = [];
  function group(title: string) {
    const fields: DailyField[] = [];
    groups.push({ title, fields });
    return (
      id: string,
      label: string,
      type: Field['type'] = 'text',
      options?: string[],
      stop?: string
    ) => {
      fields.push({ id, label, type, required: true, options, stop });
      return row[id];
    };
  }
  const site = group('Access and emergency arrangements');
  site('dailyAccess', 'Vehicle access today');
  site('dailyHospital', 'Nearest A&E today');
  site('dailyWelfare', 'Welfare arrangements today');
  site('confirmedSite', 'I have checked access, A&E and welfare for today', 'statement');
  site('firstAid', 'First aiders on site');
  if (site('meetSite', 'Will emergency vehicles meet you at the work site?', 'yesno') === 'No')
    site('meetPoint', 'Meeting point with postcode, grid reference or what3words');
  if (site('signal', 'Is there a phone signal on site?', 'yesno') === 'No')
    site('signalPoint', 'Nearest location with a signal');
  if (site('heightToday', 'Working at height today?', 'yesno') === 'Yes') {
    site('rescuer', 'Aerial rescuer');
    site('rescuePlan', 'Work at height and rescue arrangements', 'textarea');
  }
  site('riskDocs', 'Applicable generic risk assessments');
  site('coshh', 'Applicable COSHH assessments or none');

  const hazards = group('Site hazards');
  hazards('safeToday', 'Is it safe to proceed?', 'yesno', undefined, 'No');

  const rig = group('Rigging');
  const rigging = rig('rigging', 'Rigging today?', 'yesno') === 'Yes';
  if (rigging) {
    rig('weight', 'Estimated weight (kg)', 'number');
    rig('drop', 'Maximum drop (cm)', 'number');
    rig('anchor', 'Anchor point or crane assessment');
    rig('rope', 'Lowering rope safe working load checked?', 'yesno', undefined, 'No');
    rig('sling', 'Sling safe working load checked?', 'yesno', undefined, 'No');
    rig('weakest', 'Weakest component and safe working load');
    rig('wraps', 'Agreed wraps and lowering sequence');
    rig('briefed', 'Rigging sequence briefed to the team?', 'yesno', undefined, 'No');
  }
  const terrain = group('Terrain and water');
  if (
    terrain('terrain', 'Dangerous or uneven terrain?', 'yesno') === 'Yes' &&
    terrain('avoid', 'Can the difficult terrain be avoided?', 'yesno') === 'No' &&
    terrain('pedestrian', 'Is pedestrian access suitable?', 'yesno') === 'No'
  ) {
    if (terrain('ropeAccess', 'Is a suitable rope access anchor available?', 'yesno') === 'Yes')
      terrain('anchorDetails', 'Rope access anchor and arrangements');
    else if (row.ropeAccess === 'No')
      terrain('managerReview', 'Manager review and agreed access arrangements', 'textarea');
  }
  if (terrain('water', 'Working near water?', 'yesno') === 'Yes') {
    terrain('waterRescuer', 'Designated water rescuer');
    terrain('waterPlan', 'Water rescue plan', 'textarea');
  }
  const kit = group('Pre-start checks');
  for (const item of [
    'PPE',
    'Chainsaw',
    'Climbing equipment',
    ...(rigging ? ['Rigging equipment'] : []),
    'MEWP',
    'Chipper',
    'Hedge trimmer',
    'Ladders',
  ]) {
    kit(
      'check' + item.replaceAll(' ', ''),
      item + ' – checked and fit for use?',
      'choice',
      ['Yes', 'No', ...(item === 'PPE' || item === 'Rigging equipment' ? [] : ['Not in use'])],
      'No'
    );
  }
  const crew = group('Crew sign-off');
  crew('operators', 'Number of operators besides the visit lead', 'number');
  const count = typeof row.operators === 'number' ? row.operators : 0;
  if (Number.isInteger(count) && count <= 50)
    for (let i = 1; i <= count; i++) {
      const operator = group('Operator ' + i);
      operator('operatorName' + i, 'Operator ' + i + ' name');
      operator('operatorAck' + i, operatorDeclaration, 'statement');
      operator('operatorSign' + i, 'Operator ' + i + ' signature', 'signature');
    }
  return groups;
}

// Preserve the original numbered keys in signed records and incomplete legacy drafts.
const riskKey = /^(addRisk|hazard|control|riskPhoto|riskAction|riskId)([1-9]\d{0,5})$/;
export function riskNumbers(row: AnswerRow): number[] {
  const numbers = new Set<number>();
  for (const [key, value] of Object.entries(row)) {
    const match = riskKey.exec(key);
    if (match && (match[1] !== 'addRisk' || value === 'Yes')) numbers.add(Number(match[2]));
  }
  return Array.from(numbers).sort((a, b) => a - b);
}

export function arrangeRisks(row: AnswerRow, order: number[]): AnswerRow {
  const next = Object.fromEntries(Object.entries(row).filter(([key]) => !riskKey.test(key)));
  order.forEach((n, index) => {
    const suffix = index + 1;
    next['addRisk' + suffix] = 'Yes';
    for (const key of ['hazard', 'control', 'riskPhoto', 'riskAction', 'riskId']) {
      if (n && row[key + n] !== undefined) next[key + suffix] = row[key + n];
    }
    next['riskId' + suffix] ??= crypto.randomUUID();
  });
  return next;
}
