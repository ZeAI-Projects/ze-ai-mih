import { test, expect, type Page } from '@playwright/test';

type AdminAccount = {
  id: string;
  full_name: string;
  email: string;
  role: 'HR_MANAGER' | 'SUPER_ADMIN' | 'ADMIN';
  approval_status: string;
  account_status: string;
};

async function setupAdminApi(page: Page, role: AdminAccount['role'], accounts: AdminAccount[]) {
  await page.addInitScript(() => {
    sessionStorage.setItem('miih.admin.session', JSON.stringify({ access_token: 'ui-test-only' }));
  });
  const mutations: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/admin/me')) {
      return route.fulfill({ json: { id: 'actor-id', full_name: 'UI Manager', email: 'manager@example.test', role, approval_status: 'APPROVED' } });
    }
    if (path.endsWith('/admin/permissions')) {
      return route.fulfill({ json: { role, permissions: ['TEAMS_VIEW', 'HISTORY_VIEW', 'EXPORT_CREATE'] } });
    }
    if (path === '/api/v1/admin/admins') return route.fulfill({ json: accounts });
    if (path.endsWith('/admin/permission-catalog')) {
      return route.fulfill({ json: [{ permission_key: 'TEAMS_VIEW', display_name: 'Teams', assignable_to_admin: true }] });
    }
    if (path.endsWith('/admin/applications/pending')) return route.fulfill({ json: [] });
    if (path.endsWith('/grants')) return route.fulfill({ json: [] });
    if (['PATCH', 'DELETE', 'PUT'].includes(request.method())) {
      mutations.push({
        method: request.method(),
        path,
        body: request.postDataJSON() as Record<string, unknown> || {},
      });
      return route.fulfill({ json: { id: path.split('/').pop(), account_status: 'SUSPENDED' } });
    }
    return route.fulfill({ json: [] });
  });
  return mutations;
}

const accounts: AdminAccount[] = [
  { id: 'admin-id', full_name: 'Regular Admin', email: 'admin@example.test', role: 'ADMIN', approval_status: 'APPROVED', account_status: 'ACTIVE' },
  { id: 'super-id', full_name: 'Super Admin Target', email: 'super@example.test', role: 'SUPER_ADMIN', approval_status: 'APPROVED', account_status: 'ACTIVE' },
  { id: 'hr-id', full_name: 'HR Manager Target', email: 'hr@example.test', role: 'HR_MANAGER', approval_status: 'APPROVED', account_status: 'ACTIVE' },
];

test('HR Manager hierarchy controls Admin and Super Admin targets but not HR Managers', async ({ page }) => {
  await setupAdminApi(page, 'HR_MANAGER', accounts);
  await page.goto('/admin/admins');

  const regularAdmin = page.getByRole('row').filter({ hasText: 'Regular Admin' });
  const superAdmin = page.getByRole('row').filter({ hasText: 'Super Admin Target' });
  const hrManager = page.getByRole('row').filter({ hasText: 'HR Manager Target' });
  await expect(regularAdmin.getByRole('button', { name: 'Suspend' })).toBeVisible();
  await expect(superAdmin.getByRole('button', { name: 'Deactivate' })).toBeVisible();
  await expect(superAdmin.getByRole('button', { name: 'Permanently Delete' })).toBeVisible();
  await expect(hrManager.getByRole('button')).toHaveCount(0);
});

test('Super Admin hierarchy controls Admin targets only', async ({ page }) => {
  await setupAdminApi(page, 'SUPER_ADMIN', accounts);
  await page.goto('/admin/admins');

  const regularAdmin = page.getByRole('row').filter({ hasText: 'Regular Admin' });
  const superAdmin = page.getByRole('row').filter({ hasText: 'Super Admin Target' });
  const hrManager = page.getByRole('row').filter({ hasText: 'HR Manager Target' });
  await expect(regularAdmin.getByRole('button', { name: 'Suspend' })).toBeVisible();
  await expect(regularAdmin.getByRole('button', { name: 'Permanently Delete' })).toBeVisible();
  await expect(superAdmin.getByRole('button')).toHaveCount(0);
  await expect(hrManager.getByRole('button')).toHaveCount(0);
});

test('manager account suspension uses account lifecycle API and requires a reason', async ({ page }) => {
  const mutations = await setupAdminApi(page, 'HR_MANAGER', accounts);
  await page.goto('/admin/admins');
  await page.getByRole('row').filter({ hasText: 'Super Admin Target' }).getByRole('button', { name: 'Suspend' }).click();

  const reason = page.getByRole('dialog', { name: /Reason for suspended/ });
  await reason.getByLabel(/Reason for suspended/).fill('Access review');
  await reason.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('dialog', { name: 'Account status' }).getByRole('button', { name: 'Confirm' }).click();

  await expect.poll(() => mutations.length).toBe(1);
  expect(mutations[0]).toMatchObject({
    method: 'PATCH',
    path: '/api/v1/admin/accounts/super-id/status',
    body: { account_status: 'SUSPENDED', reason: 'Access review' },
  });
});

test('deactivation and approved-account reactivation use lifecycle statuses', async ({ page }) => {
  const mutations = await setupAdminApi(page, 'HR_MANAGER', [
    { ...accounts[0], account_status: 'SUSPENDED' },
    accounts[1],
    accounts[2],
  ]);
  await page.goto('/admin/admins');
  const suspendedAdmin = page.getByRole('row').filter({ hasText: 'Regular Admin' });
  const activeSuperAdmin = page.getByRole('row').filter({ hasText: 'Super Admin Target' });

  await activeSuperAdmin.getByRole('button', { name: 'Deactivate' }).click();
  const reason = page.getByRole('dialog', { name: /Reason for deactivated/ });
  await reason.getByLabel(/Reason for deactivated/).fill('Account review');
  await reason.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('dialog', { name: 'Account status' }).getByRole('button', { name: 'Confirm' }).click();

  await suspendedAdmin.getByRole('button', { name: 'Reactivate' }).click();
  await page.getByRole('dialog', { name: 'Account status' }).getByRole('button', { name: 'Confirm' }).click();
  await expect.poll(() => mutations.length).toBe(2);
  expect(mutations.map(mutation => mutation.body.account_status)).toEqual(['DEACTIVATED', 'ACTIVE']);
  expect(mutations[1].body.reason).toBeNull();
});

test('permanent deletion requires exact email and reason, then calls existing account endpoint', async ({ page }) => {
  const mutations = await setupAdminApi(page, 'HR_MANAGER', accounts);
  await page.goto('/admin/admins');
  await page.getByRole('row').filter({ hasText: 'Super Admin Target' }).getByRole('button', { name: 'Permanently Delete' }).click();

  const dialog = page.getByRole('dialog', { name: 'Warning: Permanently Delete Administrator' });
  const email = dialog.getByLabel('Type the administrator email to confirm');
  const reason = dialog.getByLabel('Reason for permanent deletion');
  const confirm = dialog.getByRole('button', { name: 'Permanently Delete' });
  await expect(dialog.getByLabel('Administrator name')).toHaveAttribute('readonly', '');
  await expect(dialog.getByRole('textbox', { name: 'Administrator email', exact: true })).toHaveAttribute('readonly', '');
  await expect(dialog.getByLabel('Administrator role')).toHaveAttribute('readonly', '');
  await expect(confirm).toBeDisabled();
  await email.fill('wrong@example.test');
  await reason.fill('Account no longer required');
  await expect(confirm).toBeDisabled();
  await email.fill('super@example.test');
  await expect(confirm).toBeEnabled();
  await confirm.click();

  await expect.poll(() => mutations.length).toBe(1);
  expect(mutations[0]).toMatchObject({
    method: 'DELETE',
    path: '/api/v1/admin/accounts/super-id',
    body: { reason: 'Account no longer required' },
  });
});

test('permission assignment sends no role mutation', async ({ page }) => {
  const mutations = await setupAdminApi(page, 'HR_MANAGER', accounts);
  await page.goto('/admin/admins');
  await page.getByLabel('Regular Admin').selectOption('admin-id');
  await page.getByRole('button', { name: 'Select all' }).click();
  await page.getByRole('button', { name: 'Confirm access & save permissions' }).click();
  await page.getByRole('dialog', { name: 'Confirm admin access' }).getByRole('button', { name: 'Confirm' }).click();

  await expect.poll(() => mutations.length).toBe(1);
  expect(mutations[0]).toMatchObject({
    method: 'PUT',
    path: '/api/v1/admin/admin-id/access',
    body: { permission_keys: ['TEAMS_VIEW'] },
  });
  expect(mutations[0].body).not.toHaveProperty('role');
});

for (const role of ['HR_MANAGER', 'SUPER_ADMIN'] as const) {
  test(`${role} can access manager-only operational pages`, async ({ page }) => {
    await setupAdminApi(page, role, []);
    await page.goto('/admin/revenue');
    await expect(page.getByRole('heading', { name: 'Revenue' })).toBeVisible();
    await page.goto('/admin/audit-log');
    await expect(page.getByRole('heading', { name: 'Audit Log' })).toBeVisible();
    await page.goto('/admin/admins');
    await expect(page.getByRole('heading', { name: 'Admin Configuration' })).toBeVisible();
  });
}

test('regular Admin cannot open manager-only Revenue or Admin Configuration', async ({ page }) => {
  await setupAdminApi(page, 'ADMIN', accounts);
  await page.goto('/admin/revenue');
  await expect(page.getByRole('heading', { name: 'My Profile' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Revenue' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Admin Configuration' })).toHaveCount(0);
});

test('HR Manager role is identified correctly in profile', async ({ page }) => {
  await setupAdminApi(page, 'HR_MANAGER', []);
  await page.goto('/admin/profile');
  await expect(page.locator('.miih-profile-role')).toHaveText('HR Manager');
  await expect(page.locator('.miih-sidebar-account-details')).toContainText('HR Manager');
});
