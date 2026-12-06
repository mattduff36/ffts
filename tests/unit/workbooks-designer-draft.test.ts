import { describe, expect, it } from 'vitest';
import {
  recoverDesignerDraft,
  storeDesignerDraft,
  type DraftStorage,
} from '../../lib/workbooks/designer-draft';
import { joeTemplate } from '../../lib/workbooks/template';

function storage(): DraftStorage {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, val) => {
      data.set(key, val);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

describe('private designer draft recovery', () => {
  it('recovers partially edited labels and the exact publication base for the same actor', () => {
    const s = storage();
    const edited = { ...structuredClone(joeTemplate), name: '', version: 2 };
    storeDesignerDraft(s, 'surveyor', edited, 100);
    expect(recoverDesignerDraft(s, 'surveyor', 101)).toEqual(edited);
    expect(recoverDesignerDraft(s, 'someone-else', 101)).toBeNull();
  });
  it('clears a draft on publish and ignores expired or corrupt entries', () => {
    const s = storage();
    storeDesignerDraft(s, 'office', joeTemplate, 100);
    expect(recoverDesignerDraft(s, 'office', 100 + 8 * 86_400_000)).toBeNull();
    storeDesignerDraft(s, 'office', joeTemplate, 100);
    storeDesignerDraft(s, 'office', null, 100);
    expect(recoverDesignerDraft(s, 'office', 101)).toBeNull();
    const corrupt: DraftStorage = { ...s, getItem: () => '{bad' };
    expect(recoverDesignerDraft(corrupt, 'office', 101)).toBeNull();
  });
});
