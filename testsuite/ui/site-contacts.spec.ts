import { randomUUID } from 'crypto';
import { writeFile } from 'fs/promises';
import pg from 'pg';
import { test, expect, type Locator } from '@playwright/test';
import type { Customer, CustomerSite } from '../../app/(dashboard)/customers/types';
import type { Quote } from '../../app/(dashboard)/quotes/types';
import { developmentPgOptions } from '../../lib/utils/development-pg-options';
import { siteContactFields } from '../../lib/quotes/site-contacts';
import { verifyDevelopmentAppTarget } from '../helpers/preflight';
import { getTestUser } from '../helpers/auth';
import { ensureSensitiveModuleAccess } from '../helpers/sensitive-access';
import { cleanupSiteContactFixture } from '../helpers/site-contacts';

test('site contacts remain independent through quote snapshots and manual overrides', async ({ page }, info) => {
  test.setTimeout(360_000);
  await verifyDevelopmentAppTarget();
  page.setDefaultTimeout(30_000);
  page.on('pageerror', error => console.error('Browser page error:', error.message));
  page.on('requestfailed', request => {
    if (request.failure()?.errorText !== 'net::ERR_ABORTED') console.error('Browser request failed:', new URL(request.url()).pathname, request.failure()?.errorText);
  });
  page.setDefaultNavigationTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 940 });
  const db = new pg.Client(developmentPgOptions(process.env));
  await db.connect();
  const account = getTestUser('admin');
  const tag = 'TESTSUITE-site-contacts-' + randomUUID();
  const primary = { name: 'Casey Customer', email: 'customer@ffts.test' };
  const a = { site_name: 'North Site', address_line_1: '11 North Lane',
    primary_contact_name: 'Alex North', primary_contact_email: 'north@ffts.test',
    billing_contact_name: 'Noel Accounts', billing_contact_email: 'north-accounts@ffts.test' };
  const b = { site_name: 'South Site', address_line_1: '22 South Lane',
    primary_contact_name: 'Sam South', primary_contact_email: 'south@ffts.test',
    billing_contact_name: 'Sage Accounts', billing_contact_email: 'south-accounts@ffts.test' };
  let customer: Customer;
  let siteA: CustomerSite, siteB: CustomerSite, quote: Quote;
  const form = () => page.getByRole('dialog', { name: /^(New|Edit) Quote$/ });
  async function readCustomer() {
    const response = await page.request.get('/api/customers/' + customer.id);
    expect(response.status()).toBe(200);
    customer = (await response.json()).customer;
    siteA = customer.sites!.find(s => s.site_name === a.site_name)!;
    siteB = customer.sites!.find(s => s.site_name === b.site_name)!;
  }
  async function readQuote() {
    const response = await page.request.get('/api/quotes/' + quote.id, { timeout: 45000 });
    expect(response.status()).toBe(200);
    quote = (await response.json()).quote;
  }
  async function selectSite(name: string) {
    await form().getByRole('combobox', { name: 'Saved site', exact: true }).click();
    await page.getByRole('option', { name: name === a.site_name ? a.site_name + ' (Default)' : name, exact: true }).click();
  }
  async function contacts(name: string, email: string) {
    await expect(form().getByLabel('For the attention of', { exact: true })).toHaveValue(name);
    await expect(form().getByRole('button', { name: email, exact: true })).toBeVisible();
  }
  async function newQuote() {
    await page.goto('/quotes', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'New Quote', exact: true }).click({ timeout: 60_000 });
    await form().getByRole('button', { name: 'Select customer', exact: true }).click();
    await form().getByPlaceholder('Search customers...').fill(tag);
    await form().getByRole('button', { name: new RegExp(tag) }).click();
    await contacts(primary.name, primary.email);
  }
  async function saveQuote() {
    const response = page.waitForResponse(r => /^\/api\/quotes(?:\/[^/]+)?$/.test(new URL(r.url()).pathname)
      && ['POST', 'PATCH'].includes(r.request().method()));
    await form().getByRole('button', { name: 'Save', exact: true }).click();
    const saved = await response;
    expect(saved.status(), await saved.text()).toBeLessThan(300);
    quote = (await saved.json()).quote;
    await expect(form()).toHaveCount(0, { timeout: 30_000 });
  }
  async function openQuote() {
    await page.goto('/quotes?quote_id=' + quote.id, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: 'Edit Quote', exact: true })).toBeVisible({ timeout: 30_000 });
  }
  async function editQuote() {
    await openQuote();
    await page.getByRole('button', { name: 'Edit Quote', exact: true }).click();
  }
  async function images(name: string, target: Locator) {
    for (const [mode, width, height] of [['desktop', 1440, 940], ['mobile', 390, 844], ['short', 844, 390]] as const) {
      await page.setViewportSize({ width, height });
      await target.scrollIntoViewIfNeeded();
      await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
      await page.screenshot({ path: info.outputPath(name + '-' + mode + '.png'), animations: 'disabled' });
      const overflow = await page.evaluate(() => ({
        width: document.documentElement.scrollWidth, viewport: innerWidth,
        elements: Array.from(document.querySelectorAll('body *')).filter(el => el.getBoundingClientRect().right > innerWidth + 1)
          .slice(0, 12).map(el => ({ tag: el.tagName, class: el.getAttribute('class'), right: el.getBoundingClientRect().right })),
      }));
      expect.soft(overflow.width, JSON.stringify(overflow)).toBeLessThanOrEqual(overflow.viewport);
      expect(await page.getByRole('dialog').last().evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      const submit = page.getByRole('dialog').last().locator('button[type="submit"]');
      if (mode !== 'desktop' && await submit.count() === 1) {
        await submit.scrollIntoViewIfNeeded();
        const bounds = (await submit.boundingBox())!;
        expect(bounds.y).toBeGreaterThanOrEqual(0);
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(height);
        await page.screenshot({ path: info.outputPath(name + '-' + mode + '-footer.png'), animations: 'disabled' });
      }
    }
    await page.setViewportSize({ width: 1440, height: 940 });
  }
  async function pdf(name: string, present: string[], absent: string[]) {
    const response = await page.request.get('/api/quotes/' + quote.id + '/pdf', { timeout: 60_000 });
    expect(response.status()).toBe(200);
    const bytes = await response.body();
    await writeFile(info.outputPath(name + '.pdf'), bytes);
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: true }).promise;
    const text: string[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const content = await (await doc.getPage(n)).getTextContent();
      text.push(content.items.map(item => 'str' in item ? item.str : '').join(' '));
    }
    await doc.destroy();
    const output = text.join('\n');
    await writeFile(info.outputPath(name + '.txt'), output);
    const normalized = output.replace(/\s+/g, ' ');
    for (const value of present) expect(normalized).toContain(value);
    for (const value of absent) expect(normalized).not.toContain(value);
  }
  try {
    expect((await page.request.post('/api/auth/login', { data: { email: account.email, password: account.password } })).status()).toBe(200);
    for (const moduleName of ['customers', 'quotes']) await ensureSensitiveModuleAccess(page, { moduleName });
    await test.step('create customer and first site in customer form', async () => {
      await page.goto('/customers', { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: 'Add Customer', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: /Customer/ });
      await dialog.locator('#company_name').fill(tag);
      await dialog.locator('#contact_name').fill(primary.name);
      await dialog.locator('#contact_email').fill(primary.email);
      await dialog.locator('#address_line_1').fill('100 Shared Billing Road');
      await dialog.locator('#city').fill('Testford');
      await dialog.locator('#postcode').fill('ZZ99 1AA');
      await dialog.getByRole('button', { name: 'Add Site', exact: true }).click();
      await dialog.locator('#site_name_0').fill(a.site_name);
      await dialog.locator('#site_address_line_1_0').fill(a.address_line_1);
      for (const key of siteContactFields) await dialog.locator('#customer-site-0-' + key).fill(a[key]);
      const saved = page.waitForResponse(r => new URL(r.url()).pathname === '/api/customers' && r.request().method() === 'POST');
      await dialog.getByRole('button', { name: 'Add Customer', exact: true }).click();
      const response = await saved;
      expect(response.status(), await response.text()).toBe(201);
      customer = (await response.json()).customer;
      await expect(dialog).toHaveCount(0);
      expect(customer.sites?.[0]).toMatchObject(a);
    });
    await test.step('create second site inline, recover validation error, switch without stale contacts', async () => {
      await newQuote();
      await selectSite('New site');
      const dialog = page.getByRole('dialog', { name: 'Add site', exact: true });
      await dialog.getByLabel('Site Name', { exact: false }).fill(b.site_name);
      await dialog.getByLabel('Address Line 1', { exact: false }).fill(b.address_line_1);
      await dialog.getByLabel('Primary contact name', { exact: true }).fill(b.primary_contact_name);
      await dialog.getByLabel('Primary contact email', { exact: true }).fill('invalid-email');
      await dialog.getByLabel('Billing contact name', { exact: true }).fill(b.billing_contact_name);
      await dialog.getByLabel('Billing contact email', { exact: true }).fill(b.billing_contact_email);
      const invalidSite = page.waitForResponse(r => new URL(r.url()).pathname === '/api/customers/' + customer.id + '/sites' && r.request().method() === 'POST');
      await dialog.getByRole('button', { name: 'Add site', exact: true }).click();
      expect((await invalidSite).status()).toBe(400);
      await expect(dialog.getByLabel('Primary contact email', { exact: true })).toHaveAttribute('aria-invalid', 'true');
      await expect(dialog.getByLabel('Billing contact name', { exact: true })).toHaveValue(b.billing_contact_name);
      await dialog.getByLabel('Primary contact email', { exact: true }).fill(b.primary_contact_email);
      await images('create-site', dialog.getByRole('group', { name: 'Site contacts', exact: true }));
      const siteSaved = page.waitForResponse(r => new URL(r.url()).pathname === '/api/customers/' + customer.id + '/sites' && r.request().method() === 'POST');
      await dialog.getByRole('button', { name: 'Add site', exact: true }).focus();
      await page.keyboard.press('Enter');
      const siteResponse = await siteSaved;
      expect(siteResponse.status(), await siteResponse.text()).toBe(201);
      await expect(dialog).toHaveCount(0, { timeout: 30_000 });
      await readCustomer();
      expect(siteA).toMatchObject(a); expect(siteB).toMatchObject(b);
      expect(customer.address_line_1).toBe('100 Shared Billing Road');
      await contacts(b.primary_contact_name, b.primary_contact_email);
      await selectSite(a.site_name);
      await contacts(a.primary_contact_name, a.primary_contact_email);
      await expect(form().getByLabel('Site address', { exact: true })).toHaveValue(a.address_line_1);
      await selectSite(b.site_name);
      await contacts(b.primary_contact_name, b.primary_contact_email);
      await selectSite('Custom / snapshot only');
      await contacts(primary.name, primary.email);
      await selectSite(a.site_name);
      await contacts(a.primary_contact_name, a.primary_contact_email);
      await images('quote-site', form().getByLabel('For the attention of', { exact: true }));
      const manager = form().getByRole('combobox').filter({ hasText: 'Select manager' });
      if (await manager.count()) {
        await manager.click();
        await page.getByRole('option').first().click();
      }
      await form().getByPlaceholder('e.g. Supply of Fence Panels & Accessories').fill('Site contact verification');
      await form().getByPlaceholder('Brief customer-facing summary').fill('Synthetic contact verification only');
      await form().getByPlaceholder('Describe the included scope of works').fill('Development fixture; no work to schedule');
      await form().getByPlaceholder('Item description').fill('Synthetic test item');
      await saveQuote();
      expect(quote).toMatchObject({ customer_site_id: siteA.id, attention_name: a.primary_contact_name, attention_email: a.primary_contact_email,
        salutation: 'Dear Alex,', site_address: a.address_line_1, status: 'draft' });
      await pdf('north-quote', [a.primary_contact_name, a.primary_contact_email, a.address_line_1], [b.primary_contact_email, a.billing_contact_email]);
    });
    await test.step('switch saved quote, edit both sites, preserve saved quote snapshots', async () => {
      await editQuote();
      await contacts(a.primary_contact_name, a.primary_contact_email);
      await selectSite(b.site_name); await contacts(b.primary_contact_name, b.primary_contact_email);
      await saveQuote();
      expect(quote).toMatchObject({ customer_site_id: siteB.id, attention_name: b.primary_contact_name, attention_email: b.primary_contact_email,
        salutation: 'Dear Sam,', site_address: b.address_line_1 });
      await page.goto('/customers/' + customer.id + '/history', { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Edit Customer', exact: true });
      const fields = dialog.getByRole('group', { name: 'Site contacts', exact: true });
      for (let n = 0; n < 2; n++) {
        const currentName = await fields.nth(n).getByLabel('Primary contact name', { exact: true }).inputValue();
        const site = currentName === a.primary_contact_name ? a : b;
        await fields.nth(n).getByLabel('Primary contact name', { exact: true }).fill(site.primary_contact_name + ' Updated');
        await fields.nth(n).getByLabel('Primary contact email', { exact: true }).fill('updated-' + site.primary_contact_email);
        await fields.nth(n).getByLabel('Billing contact name', { exact: true }).fill(site.billing_contact_name + ' Updated');
        await fields.nth(n).getByLabel('Billing contact email', { exact: true }).fill('updated-' + site.billing_contact_email);
        await dialog.locator('#site_address_line_1_' + n).fill(site.address_line_1 + ' Updated');
      }
      await images('edit-site', fields.last());
      const saved = page.waitForResponse(r => new URL(r.url()).pathname === '/api/customers/' + customer.id && r.request().method() === 'PATCH');
      await dialog.getByRole('button', { name: 'Update Customer', exact: true }).click();
      expect((await saved).status()).toBe(200);
      await expect(dialog).toHaveCount(0);
      await readCustomer();
      for (const [site, original] of [[siteA, a], [siteB, b]] as const) {
        expect(site.primary_contact_name).toBe(original.primary_contact_name + ' Updated');
        expect(site.billing_contact_email).toBe('updated-' + original.billing_contact_email);
        expect(site.address_line_1).toBe(original.address_line_1 + ' Updated');
      }
      await page.reload();
      await expect(page.getByText('100 Shared Billing Road', { exact: true })).toBeVisible();
      for (const [mode, width, height] of [['desktop', 1440, 940], ['mobile', 390, 844]] as const) {
        await page.setViewportSize({ width, height });
        await page.getByText('Quote History', { exact: true }).scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath('customer-history-' + mode + '.png'), animations: 'disabled' });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
      await page.setViewportSize({ width: 1440, height: 940 });
      await readQuote();
      expect(quote).toMatchObject({ attention_name: b.primary_contact_name, attention_email: b.primary_contact_email, site_address: b.address_line_1 });
      await openQuote();
      await expect(page.getByText('Quote recipient: ' + b.primary_contact_email, { exact: true })).toBeVisible();
      await page.getByRole('tab', { name: 'Invoices', exact: true }).click();
      const billing = page.getByText('Site billing contact', { exact: true }).locator('..');
      await expect(billing).toContainText('Sage Accounts Updated');
      await expect(billing).toContainText('updated-' + b.billing_contact_email);
      await expect(billing).not.toContainText(a.billing_contact_email);
      await images('billing-contact', billing);
      await pdf('south-snapshot', [b.primary_contact_name, b.primary_contact_email, b.address_line_1], ['Sam South Updated', a.primary_contact_email, b.billing_contact_email]);
    });
    await test.step('manual fields survive switching, saving, reopening and PDF rendering', async () => {
      await editQuote();
      await contacts(b.primary_contact_name, b.primary_contact_email);
      await form().getByLabel('For the attention of', { exact: true }).fill('Morgan Manual');
      await form().getByRole('button', { name: b.primary_contact_email, exact: true }).click();
      await page.getByLabel('Primary recipient', { exact: true }).fill('manual@ffts.test');
      await page.keyboard.press('Escape');
      await selectSite(a.site_name); await contacts('Morgan Manual', 'manual@ffts.test');
      await expect(form().getByLabel('Site address', { exact: true })).toHaveValue(a.address_line_1 + ' Updated');
      await selectSite(b.site_name); await contacts('Morgan Manual', 'manual@ffts.test');
      await form().getByLabel('Site address', { exact: true }).fill('Manual access gate, ' + b.address_line_1);
      await saveQuote();
      await editQuote(); await contacts('Morgan Manual', 'manual@ffts.test');
      await expect(form().getByLabel('Site address', { exact: true })).toHaveValue('Manual access gate, ' + b.address_line_1);
      await form().getByRole('button', { name: 'Cancel', exact: true }).click();
      await readQuote();
      expect(quote).toMatchObject({ attention_name: 'Morgan Manual', attention_email: 'manual@ffts.test', salutation: 'Dear Morgan,' });
      await pdf('manual-snapshot', ['Morgan Manual', 'manual@ffts.test', 'Manual access gate'], [a.primary_contact_email, b.primary_contact_email]);
      const legacyEdit = await page.request.patch('/api/quotes/' + quote.id, { data: { request_id: randomUUID(), attention_name: 'Morgan Manual', attention_email: 'manual@ffts.test' } });
      expect(legacyEdit.status()).toBe(200);
    });
    await test.step('legacy omitted fields preserve contacts; explicit blanks fall back independently', async () => {
      const { primary_contact_name: _name, primary_contact_email: _email, billing_contact_name: _billingName, billing_contact_email: _billingEmail, ...legacySite } = siteB;
      let response = await page.request.patch('/api/customers/' + customer.id, { data: { ...customer, sites: [siteA, legacySite] } });
      expect(response.status()).toBe(200); await readCustomer();
      expect(siteB.primary_contact_email).toBe('updated-' + b.primary_contact_email);
      response = await page.request.patch('/api/customers/' + customer.id, { data: { ...customer,
        sites: [siteA, { ...siteB, primary_contact_name: '', primary_contact_email: '', billing_contact_name: '', billing_contact_email: '' }] } });
      expect(response.status()).toBe(200); await readCustomer();
      expect(siteB.primary_contact_name).toBeNull(); expect(siteB.primary_contact_email).toBeNull();
      await newQuote();
      await selectSite(a.site_name);
      await contacts(a.primary_contact_name + ' Updated', 'updated-' + a.primary_contact_email);
      await selectSite(b.site_name); await contacts(primary.name, primary.email);
      await expect(form().getByLabel('Site address', { exact: true })).toHaveValue(b.address_line_1 + ' Updated');
      await form().getByRole('button', { name: 'Discard Changes', exact: true }).click();
      await readQuote();
      expect(quote).toMatchObject({ attention_name: 'Morgan Manual', attention_email: 'manual@ffts.test' });
      await openQuote();
      await page.getByRole('tab', { name: 'Invoices', exact: true }).click();
      await expect(page.getByText('Site billing contact', { exact: true })).toHaveCount(0);
    });
    await test.step('PO preview uses saved contact; no send or state transition', async () => {
      // Read-only UI projection enables the preview on our draft; the DB stays draft.
      const path = '/api/quotes/' + quote.id;
      await page.route('**' + path, async route => {
        if (route.request().method() !== 'GET') return route.abort();
        const response = await route.fetch();
        const data = await response.json();
        await route.fulfill({ response, json: { ...data, quote: { ...data.quote, status: 'sent', sent_at: '2026-01-01T12:00:00Z' } } });
      });
      await page.goto('/quotes?quote_id=' + quote.id, { waitUntil: 'domcontentloaded' });
      await page.getByRole('tab', { name: 'Workflow', exact: true }).click();
      await page.getByRole('button', { name: 'Request PO', exact: true }).click();
      const preview = page.getByRole('dialog', { name: 'Request purchase order', exact: true });
      await expect(preview).toContainText('Hello Morgan Manual,');
      await expect(preview).toContainText('manual@ffts.test');
      await expect(preview).not.toContainText(primary.email);
      await expect(preview).not.toContainText(b.billing_contact_email);
      await images('po-preview', preview.getByText('Email preview', { exact: true }));
      await preview.getByRole('button', { name: 'Cancel', exact: true }).click();
      await page.unroute('**' + path);
      await readQuote(); expect(quote.status).toBe('draft');
    });
  } finally {
    try { await cleanupSiteContactFixture(db, tag, account.userId!); }
    finally { await db.end(); }
  }
});
