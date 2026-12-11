import { test, expect } from '@playwright/test';

test('header Register scrolls to the section, other register actions open the modal and validation preserves form data', async ({ page }) => {
  const edition = {
    id: 'edition-1',
    edition_code: 'MIIH_UPCOMING',
    title: 'Made in India Hackathon',
    status: 'OPEN',
    min_team_size: 1,
    max_team_size: 2,
  };
  const savedTeams: Record<string, unknown>[] = [];
  const submissionCalls: string[] = [];
  let uploadCount = 0;
  let validationCount = 0;
  let evidenceCount = 0;
  let evidencePayload: Record<string, unknown> | undefined;
  const recordedEvidence: string[] = [];
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/public/editions')) return route.fulfill({ json: [edition] });
    if (path.endsWith('/public/editions/MIIH_UPCOMING/content') || path.endsWith('/public/site-content/REGISTER')) {
      return route.fulfill({ json: [] });
    }
    if (path.endsWith('/public/problem-statement-tracks') || path.endsWith('/public/challenge-domains')) {
      return route.fulfill({ json: [] });
    }
    if (path.endsWith('/public/problem-statements')) return route.fulfill({ json: { items: [], total: 0 } });
    if (path.endsWith('/public/editions/MIIH_UPCOMING/registration-config')) {
      return route.fulfill({ json: {
        edition,
        domains: [{ id: 'domain-1', domain_name: 'AI' }],
        form: { id: 'form-1', version_number: 1, name: 'Registration' },
        sections: [{
          id: 'section-1',
          section_key: 'participant_category',
          title: 'Team questions',
          display_order: 1,
          questions: [
            {
              id: 'question-removed',
              field_key: 'travel_to_chennai',
              question_label: 'Will you be travelling to Chennai for the Final Arena?',
              input_type: 'BOOLEAN',
              answer_scope: 'TEAM',
              is_required: true,
              is_active: true,
              display_order: 1,
              options: [],
            },
            {
              id: 'question-required',
              field_key: 'solution_description',
              question_label: 'Describe your solution',
              input_type: 'TEXTAREA',
              answer_scope: 'TEAM',
              is_required: true,
              is_active: true,
              display_order: 2,
              options: [],
            },
            {
              id: '4a9eaac2-8ab3-4f6c-a91a-3ca08b6de23d',
              field_key: 'travelling_to_bengaluru',
              question_label: 'Will you travel to Bengaluru?',
              input_type: 'BOOLEAN',
              answer_scope: 'TEAM',
              is_required: false,
              is_active: true,
              display_order: 3,
              options: [],
            },
          ],
        }],
        payment: {
          button_label: 'Pay',
          payment_url: 'https://rzp.io/rzp/five',
          payment_enabled: true,
          payment_required: true,
          fee_amount: 5000,
          team_size_pricing: [
            { min_members: 1, fee_amount: 1000, razorpay_payment_url: 'https://rzp.io/rzp/one' },
            { min_members: 3, fee_amount: 3000, razorpay_payment_url: 'https://rzp.io/rzp/three' },
            { min_members: 5, fee_amount: 5000, razorpay_payment_url: 'https://rzp.io/rzp/five' },
          ],
        },
        registration_enabled: true,
      } });
    }
    if (path.endsWith('/registrations/MIIH_UPCOMING/start')) {
      return route.fulfill({ json: { id: 'draft-1', edit_token: 'token-1' } });
    }
    if (path.endsWith('/registrations/draft-1/team')) {
      savedTeams.push(request.postDataJSON() as Record<string, unknown>);
      return route.fulfill({ json: {} });
    }
    if (path.endsWith('/registrations/draft-1/upload')) {
      uploadCount += 1;
      submissionCalls.push('upload');
      if (uploadCount === 1) return route.fulfill({ status: 503, json: { detail: 'Upload temporarily unavailable.' } });
      return route.fulfill({ json: { id: '2d6a11b9-370b-4b1f-9234-680a568f3197' } });
    }
    if (path.endsWith('/registrations/draft-1/validation')) {
      submissionCalls.push('validation');
      validationCount += 1;
      return route.fulfill({ json: validationCount === 1 ? {
        can_submit: false,
        errors: ['travelling_to_bengaluru:4a9eaac2-8ab3-4f6c-a91a-3ca08b6de23d'],
      } : { can_submit: true, errors: [] } });
    }
    if (path.endsWith('/registrations/draft-1/payment-evidence')) {
      submissionCalls.push('payment-evidence');
      evidenceCount += 1;
      evidencePayload = request.postDataJSON() as Record<string, unknown>;
      const serialized = JSON.stringify(evidencePayload);
      if (!recordedEvidence.includes(serialized)) recordedEvidence.push(serialized);
      await new Promise(resolve => setTimeout(resolve, 300));
      if (evidenceCount === 1) {
        return route.fulfill({ status: 503, json: { detail: 'Evidence temporarily unavailable.' } });
      }
      return route.fulfill({ json: { status: 'PENDING', message: 'Payment evidence saved.' } });
    }
    if (path.endsWith('/registrations/draft-1/submit')) {
      submissionCalls.push('submit');
      return route.fulfill({ json: {
        team_id: 'MIIH2027-001',
        registration_code: 'REG-001',
        submitted_at: '2026-12-02T12:00:00Z',
        payment_status: 'DETAILS_RECEIVED',
      } });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/');
  const menu = page.getByRole('button', { name: 'Open navigation' });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Register', exact: true }).click();
  await expect(page).toHaveURL(/#register$/);
  await expect(page.locator('#register')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('link', { name: /Unlock your 2027 journey/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Register your team.' });
  await expect(dialog).toBeVisible();
  await expect(dialog).not.toContainText('Will you be travelling to Chennai for the Final Arena?');
  const pageUrl = page.url();

  await dialog.getByRole('button', { name: 'Save & continue →' }).click();
  await expect(dialog.locator('[data-validation-key="team-name"]').getByRole('alert')).toHaveText('Enter a team name with at least two characters.');
  await expect(dialog.locator('[data-validation-key="team-domain"]').getByRole('alert')).toHaveText('Select a domain for your team.');
  await expect(dialog.locator('[data-validation-key="member-0-full_name"]').getByRole('alert')).toHaveText('Enter this member’s full name.');
  await expect(dialog.locator('[data-validation-key="member-0-email"]').getByRole('alert')).toHaveText('Enter a valid email address.');
  await expect(dialog.locator('[data-validation-key="member-0-mobile"]').getByRole('alert')).toHaveText('Enter a valid mobile number.');
  await expect(dialog.locator('[data-validation-key="pitch-interest"]').getByRole('alert')).toHaveText('Choose Yes or No for the investor pitch question.');
  await expect(dialog.locator('.miih-modal-body > p.miih-error')).toHaveCount(0);
  await expect.poll(() => dialog.evaluate(modal => {
    const target = modal.querySelector<HTMLElement>('[data-validation-key="team-name"]');
    const body = modal.querySelector<HTMLElement>('.miih-modal-body');
    if (!target || !body) return false;
    const bodyBounds = body.getBoundingClientRect();
    const targetBounds = target.getBoundingClientRect();
    return targetBounds.top > bodyBounds.top && targetBounds.bottom < bodyBounds.bottom;
  })).toBe(true);
  const firstInvalidPosition = await dialog.evaluate(modal => {
    const target = modal.querySelector<HTMLElement>('[data-validation-key="team-name"]');
    const body = modal.querySelector<HTMLElement>('.miih-modal-body');
    if (!target || !body) return null;
    const bodyBounds = body.getBoundingClientRect();
    const targetBounds = target.getBoundingClientRect();
    return { top: targetBounds.top - bodyBounds.top, bottom: bodyBounds.bottom - targetBounds.bottom };
  });
  expect(firstInvalidPosition?.top).toBeGreaterThan(0);
  expect(firstInvalidPosition?.bottom).toBeGreaterThan(0);
  await dialog.locator('[data-validation-key="team-name"] input').fill('ZeAI Team');
  await dialog.getByRole('button', { name: 'Save & continue →' }).click();
  await expect(dialog.locator('[data-validation-key="team-domain"]').getByRole('alert')).toHaveText('Select a domain for your team.');
  await expect(dialog.locator('[data-validation-key="member-0-full_name"] .miih-error')).toHaveCount(1);
  await expect(dialog.locator('.miih-modal-body > p.miih-error')).toHaveCount(0);
  await expect(dialog.locator('[data-validation-key="team-name"] input')).toHaveValue('ZeAI Team');
  expect(page.url()).toBe(pageUrl);

  await dialog.locator('[data-validation-key="team-domain"] select').selectOption('domain-1');
  await dialog.locator('[data-validation-key="member-0-full_name"] input').fill('Test Leader');
  await dialog.locator('[data-validation-key="member-0-email"] input').fill('leader@example.com');
  await dialog.locator('[data-validation-key="member-0-mobile"] input').fill('9876543210');
  await dialog.getByRole('button', { name: /Add Member 2/ }).click();
  await dialog.locator('[data-validation-key="member-1-full_name"] input').fill('Test Member');
  await dialog.locator('[data-validation-key="member-1-email"] input').fill('member@example.com');
  await dialog.locator('[data-validation-key="member-1-mobile"] input').fill('+91 98765-43210');
  await dialog.getByRole('radio', { name: 'No' }).check();
  await dialog.getByRole('button', { name: 'Save & continue →' }).click();
  await expect(dialog.locator('[data-validation-key="member-1-mobile"]').getByRole('alert')).toHaveText('Each team member must have a different mobile number.');
  await expect(dialog.locator('[data-validation-key="member-0-mobile"]').getByRole('alert')).toHaveText('Each team member must have a different mobile number.');
  await expect(dialog.locator('.miih-member-heading .miih-error')).toHaveCount(0);
  await dialog.locator('[data-validation-key="member-1-mobile"] input').fill('9123456780');
  await expect(dialog.locator('[data-validation-key="member-0-mobile"] .miih-error')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Save & continue →' }).click();
  await expect(dialog.getByRole('heading', { name: 'Personal Details' })).toBeVisible();
  await expect(dialog.getByRole('navigation', { name: 'Registration progress' })).toContainText('Personal Details');
  expect(savedTeams.at(-1)?.members).toEqual([
    { full_name: 'Test Leader', email: 'leader@example.com', mobile: '9876543210' },
    { full_name: 'Test Member', email: 'member@example.com', mobile: '9123456780' },
  ]);
  await dialog.getByRole('button', { name: 'Save & continue →' }).click();
  await expect(dialog.locator('[data-validation-key^="question-question-required"]').getByRole('alert')).toBeVisible();
  await expect(dialog.locator('[data-validation-key^="question-question-required"] textarea')).toHaveAttribute('aria-invalid', 'true');

  await dialog.locator('[data-validation-key^="question-question-required"] textarea').fill('A team collaboration platform.');
  await dialog.getByRole('button', { name: 'Save & continue →' }).click();
  await expect(dialog.locator('.miih-payment-card strong')).toHaveText('₹1,000');
  await expect(dialog.locator('.miih-payment-card').getByRole('link')).toHaveAttribute('href', 'https://rzp.io/rzp/one');
  await dialog.getByRole('button', { name: 'I have paid — enter payment details →' }).click();
  await dialog.getByRole('button', { name: 'Submit team registration →' }).click();
  await expect(dialog.locator('[data-validation-key="payment-transaction"]').getByRole('alert')).toHaveText('Enter the payment or transaction ID (at least four characters).');
  await dialog.locator('#miih-transaction-id').fill('txn-12345');
  await dialog.getByRole('button', { name: 'Submit team registration →' }).click();
  await expect(dialog.locator('[data-validation-key="payment-proof"]').getByRole('alert')).toHaveText('Upload your payment screenshot before submitting.');
  await expect(dialog.locator('.miih-modal-body > p.miih-error')).toHaveCount(0);
  await dialog.getByLabel('Choose payment screenshot').setInputFiles({
    name: 'proof.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lWQAAAAASUVORK5CYII=', 'base64'),
  });
  await expect(dialog.getByRole('region', { name: 'Payment details and proof' }).locator('.miih-upload-error')).toHaveText('Upload temporarily unavailable.');
  await expect(dialog.locator('[data-validation-key="payment-proof"] .miih-upload-error')).toHaveCount(1);
  await expect(dialog.locator('.miih-modal-body > p.miih-error')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Retry' }).click();
  await expect(dialog.getByText('✓ Upload successful')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Save transaction ID & screenshot' })).toHaveCount(0);
  const submitButton = dialog.locator('button[type="submit"]');
  await submitButton.click();
  await expect(submitButton).toBeDisabled();
  await dialog.locator('form').evaluate(form =>
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  await expect(dialog.getByRole('alert').filter({ hasText: 'Evidence temporarily unavailable.' }).first()).toBeVisible();
  await expect(dialog.locator('.miih-action-error')).toHaveText('Evidence temporarily unavailable.');
  await expect(dialog.locator('.miih-modal-body > p.miih-error')).toHaveCount(0);
  await dialog.locator('button[type="submit"]').click();
  await expect(dialog.getByRole('heading', { name: 'Personal Details' })).toBeVisible();
  const travelQuestion = dialog.locator('[data-question="travelling_to_bengaluru"]');
  await expect(travelQuestion).toHaveAttribute('data-invalid', 'true');
  await expect(travelQuestion.getByRole('alert')).toContainText('The registration service requires this answer.');
  await expect(dialog.getByText('The registration service requires this answer.', { exact: true })).toHaveCount(1);
  await expect(dialog.locator('.miih-modal-body > p.miih-error')).toHaveCount(0);
  await travelQuestion.getByRole('radio', { name: 'Yes' }).check();
  await dialog.getByRole('button', { name: 'Save & continue →' }).click();
  await dialog.getByRole('button', { name: 'Submit team registration →' }).click();
  await expect(dialog.getByRole('heading', { name: 'Team registration submitted!' })).toBeVisible();
  expect(evidenceCount).toBe(2);
  expect(recordedEvidence).toHaveLength(1);
  expect(evidencePayload).toEqual({
    transaction_id: 'txn-12345',
    proof_file_id: '2d6a11b9-370b-4b1f-9234-680a568f3197',
  });
  expect(submissionCalls).toEqual([
    'upload',
    'upload',
    'payment-evidence',
    'payment-evidence',
    'validation',
    'validation',
    'submit',
  ]);
  expect(page.url()).toBe(pageUrl);
});

test('team-section questions render on Step 1 and retain answers through submission', async ({ page }) => {
  const edition = {
    id: 'edition-1',
    edition_code: 'MIIH_UPCOMING',
    title: 'Made in India Hackathon',
    status: 'OPEN',
    min_team_size: 1,
    max_team_size: 1,
  };
  let savedAnswers: Record<string, unknown>[] = [];
  let submitted = false;
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/public/editions')) return route.fulfill({ json: [edition] });
    if (path.endsWith('/public/editions/MIIH_UPCOMING/content') || path.endsWith('/public/site-content/REGISTER')) {
      return route.fulfill({ json: [] });
    }
    if (path.endsWith('/public/problem-statement-tracks') || path.endsWith('/public/challenge-domains')) {
      return route.fulfill({ json: [] });
    }
    if (path.endsWith('/public/problem-statements')) return route.fulfill({ json: { items: [], total: 0 } });
    if (path.endsWith('/public/editions/MIIH_UPCOMING/registration-config')) {
      return route.fulfill({ json: {
        edition,
        domains: [{ id: 'domain-1', domain_name: 'AI' }],
        form: { id: 'form-1', version_number: 17, name: 'Registration' },
        sections: [{
          id: 'team-section',
          section_key: 'team',
          title: 'Team questions',
          description: 'Additional team information',
          display_order: 1,
          questions: [{
            id: 'existing-referral-question-id',
            field_key: 'have_any_referral_code_2',
            question_label: 'Have Any Referral Code ?',
            description: 'Enter a referral code if you have one.',
            input_type: 'TEXT',
            answer_scope: 'TEAM',
            is_required: false,
            is_active: true,
            display_order: 9,
            options: [],
          }],
        }, {
          id: 'questions-section',
          section_key: 'participant_category',
          title: 'Questions',
          display_order: 2,
          questions: [{
            id: 'other-question-id',
            field_key: 'other_optional_question',
            question_label: 'Anything else?',
            input_type: 'TEXT',
            answer_scope: 'TEAM',
            is_required: false,
            is_active: true,
            display_order: 1,
            options: [],
          }],
        }],
        payment: {
          button_label: 'Confirm',
          payment_url: null,
          payment_enabled: false,
          payment_required: false,
          proof_required: false,
          fee_amount: 0,
          team_size_pricing: [],
        },
        registration_enabled: true,
      } });
    }
    if (path.endsWith('/registrations/MIIH_UPCOMING/start')) {
      return route.fulfill({ json: { id: 'draft-1', edit_token: 'token-1' } });
    }
    if (path.endsWith('/registrations/draft-1/validation')) {
      return route.fulfill({ json: { can_submit: true, errors: [] } });
    }
    if (path.endsWith('/registrations/draft-1/answers')) {
      savedAnswers = (request.postDataJSON() as { answers: Record<string, unknown>[] }).answers;
      return route.fulfill({ json: { saved: savedAnswers.length } });
    }
    if (path.endsWith('/registrations/draft-1/submit')) {
      submitted = savedAnswers.some(answer =>
        answer.question_id === 'existing-referral-question-id' && answer.value === 'REF-2027',
      );
      return route.fulfill({ json: {
        team_id: 'MIH-TEST-1',
        registration_code: 'MIIH-REG-1',
        submitted_at: '2026-12-02T12:00:00Z',
        payment_status: 'NOT_REQUIRED',
      } });
    }
    if (path.endsWith('/registrations/draft-1/team')) return route.fulfill({ json: {} });
    return route.fulfill({ json: {} });
  });

  await page.goto('/');
  const menu = page.getByRole('button', { name: 'Open navigation' });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Register', exact: true }).click();
  await page.getByRole('link', { name: /Unlock your 2027 journey/ }).click();

  const dialog = page.getByRole('dialog', { name: 'Register your team.' });
  const referral = dialog.locator('[data-question="have_any_referral_code_2"]');
  await dialog.locator('[data-validation-key="team-name"] input').fill('Referral Team');
  await dialog.locator('[data-validation-key="team-domain"] select').selectOption('domain-1');
  await dialog.locator('[data-validation-key="member-0-full_name"] input').fill('Test Leader');
  await dialog.locator('[data-validation-key="member-0-email"] input').fill('leader@example.com');
  await dialog.locator('[data-validation-key="member-0-mobile"] input').fill('9876543210');
  await dialog.getByRole('radio', { name: 'No' }).check();

  await expect(referral).toBeVisible();
  await expect(referral.locator('label')).toHaveText('Have Any Referral Code ?');
  await expect(referral.locator('label')).not.toContainText('*');
  await referral.locator('input').fill('REF-2027');
  await dialog.getByRole('button', { name: 'Save & continue →' }).click();
  await expect(dialog.getByRole('heading', { name: 'Personal Details' })).toBeVisible();
  await expect(dialog.getByRole('navigation', { name: 'Registration progress' })).toContainText('Personal Details');
  await expect(dialog.locator('[data-question="have_any_referral_code_2"]')).toHaveCount(0);

  await dialog.getByRole('button', { name: '← Back to team' }).click();
  await expect(referral.locator('input')).toHaveValue('REF-2027');
  await dialog.getByRole('button', { name: 'Save & continue →' }).click();
  await expect(dialog.locator('[data-question="have_any_referral_code_2"]')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Save & continue →' }).click();
  expect(savedAnswers).toContainEqual({
    question_id: 'existing-referral-question-id',
    value: 'REF-2027',
  });
  await dialog.getByRole('button', { name: '← Back to Personal Details' }).click();
  await expect(dialog.getByRole('heading', { name: 'Personal Details' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Save & continue →' }).click();
  await dialog.getByRole('button', { name: 'Submit team registration →' }).click();
  await expect(dialog.getByRole('heading', { name: 'Team registration submitted!' })).toBeVisible();
  expect(submitted).toBe(true);
});
