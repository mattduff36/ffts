import { describe, expect, it } from 'vitest';
import { quoteContactDefaults } from '@/lib/quotes/site-contacts';

const customer = { contact_name: 'Casey Customer', contact_email: 'customer@ffts.test' };
describe('site contact precedence for quote defaults', () => {
  it('uses primary contacts while keeping billing contacts out of quote recipients', () => {
    expect(quoteContactDefaults(customer, {
      primary_contact_name: ' Alex North ', primary_contact_email: ' north@ffts.test ',
      billing_contact_name: 'North Accounts', billing_contact_email: 'accounts@ffts.test',
    })).toEqual({ attention_name: 'Alex North', attention_email: 'north@ffts.test', salutation: 'Dear Alex,' });
  });
  it.each([
    [{ primary_contact_name: 'Sam South' }, 'Sam South', customer.contact_email, 'Dear Sam,'],
    [{ primary_contact_email: 'south@ffts.test' }, customer.contact_name, 'south@ffts.test', 'Dear Casey,'],
    [{ primary_contact_name: ' ', primary_contact_email: null }, customer.contact_name, customer.contact_email, 'Dear Casey,'],
    [{ billing_contact_name: 'Accounts', billing_contact_email: 'accounts@ffts.test' }, customer.contact_name, customer.contact_email, 'Dear Casey,'],
  ])('falls back independently for legacy or incomplete contacts (%j)', (site, name, email, salutation) => {
    expect(quoteContactDefaults(customer, site)).toEqual({ attention_name: name, attention_email: email, salutation });
  });
  it('leaves missing names and emails blank rather than borrowing from another site', () => {
    quoteContactDefaults(customer, { primary_contact_name: 'Previous Site', primary_contact_email: 'previous@ffts.test' });
    expect(quoteContactDefaults(undefined, {})).toEqual({ attention_name: '', attention_email: '', salutation: '' });
  });
});
