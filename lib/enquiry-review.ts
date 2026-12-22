import type { WorkbookRun } from './workbooks/model';
import { isVisible } from './workbooks/template';
import { inheritedAnswers, visibleAnswers, textValue, galleryValue } from './workbooks/validation';

export function surveyRows(run: WorkbookRun) {
  return run.template.sections.flatMap(section => {
    const inherited = inheritedAnswers(run, section.id);
    return (run.answers[section.id] ?? []).flatMap((row, index) => {
      const values = visibleAnswers(section.fields, row, inherited);
      const fields = section.fields.filter(f => isVisible(f, {...inherited, ...values})).map(f => {
        const value = values[f.id];
        const answer = f.type === 'photo' ? (galleryValue(value).length ? 'See photographs below' : '')
          : f.type === 'signature' ? (value ? 'Signature recorded' : '')
          : Array.isArray(value) ? value.map(textValue).join(', ') : textValue(value);
        return { id: f.id, label: f.label, answer, pending: answer === 'Check required' ||
          (f.options?.includes('Check required') && !answer) };
      });
      if (!fields.length) return [];
      const title = section.title + (section.repeatable ? ' · ' + (textValue(values['item-description']) || (index + 1)) : '');
      return [{ title, fields }];
    });
  });
}

export function unresolvedChecks(run: WorkbookRun) {
  return surveyRows(run).flatMap(row => row.fields.filter(f => f.pending)
    .map(f => run.template.name + ' · ' + row.title + ' · ' + f.label + (f.answer ? '' : ' (unanswered)')));
}
