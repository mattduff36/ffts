import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('mobile intake keeps the correct site and allows an immediate retry after a lost response', async ({ page }) => {
  const attempts: { request: string; input: { site: string } }[] = [];
  await page.route('**/api/enquiries**', async route => {
    const request = route.request();
    if (request.method() === 'POST') {
      attempts.push(request.postDataJSON());
      return route.abort();
    }
    if (!new URL(request.url()).searchParams.has('directory')) return route.continue();
    return route.fulfill({ json: {
      types: [], employees: [], templates: [],
      customers: [
        { id: 'east', name: 'Green Demo', contact: 'East Office',
          sites: [{ id: 'yard', name: 'Elm Yard' }, { id: 'cottage', name: 'Elm Cottage' }] },
        { id: 'west', name: 'Green Demo', contact: 'West Office', sites: [{ id: 'farm', name: 'West Farm' }] },
      ],
    } });
  });
  await page.goto('/enquiries');
  await page.getByRole('button', { name: 'New enquiry' }).tap();
  const customer = page.getByRole('combobox', { name: 'Customer', exact: true });
  const site = page.getByRole('combobox', { name: 'Site', exact: true });
  await customer.tap();
  await customer.pressSequentially('Gre');
  await expect(customer).toHaveValue('Green Demo');
  await page.getByRole('option', { name: /East Office/ }).tap();
  await expect(site).toHaveValue('');
  await site.tap();
  await page.getByRole('option', { name: 'Elm Cottage' }).tap();
  await expect(site).toHaveValue('Elm Cottage');
  await page.getByRole('button', { name: 'Show customer options' }).tap();
  await page.getByRole('option', { name: /West Office/ }).tap();
  await expect(site).toHaveValue('West Farm');
  await page.getByRole('combobox', { name: /Referral source/ }).selectOption('Unknown');
  const description = page.getByRole('textbox', { name: /Request \(may/ });
  await description.fill('Inspect oak');
  const save = page.getByRole('button', { name: 'Save enquiry' });
  await save.tap();
  await expect(page.getByRole('alert').filter({ hasText: 'Save not confirmed' })).toBeVisible();
  await expect(description).toHaveValue('Inspect oak');
  await save.tap({ timeout: 2000 });
  await expect.poll(() => attempts.length).toBe(2);
  expect(attempts[0].input.site).toBe('farm');
  expect(attempts[0].request).toBeTruthy();
  expect(attempts[1].request).toBe(attempts[0].request);
  await description.fill('Inspect oak and ash');
  await save.tap();
  await expect.poll(() => attempts.length).toBe(3);
  expect(attempts[2].request).not.toBe(attempts[0].request);
});
