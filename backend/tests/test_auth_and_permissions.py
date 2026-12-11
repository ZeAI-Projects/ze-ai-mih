from dataclasses import dataclass
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from database import get_db_session
from main import app
from src.repository.admin_repository import AdminRepository
from src.service import access_service
from src.utils.supabase_auth import VerifiedIdentity, get_verified_identity

USER_ID = uuid4()
ADMIN_ID = uuid4()


@dataclass
class FakeAdmin:
    id: object = ADMIN_ID
    auth_user_id: object = USER_ID
    full_name: str = 'Test Admin'
    email: str = 'admin@example.test'
    role: str = 'SUPER_ADMIN'
    approval_status: str = 'APPROVED'
    account_status: str = 'ACTIVE'
    approved_at: object = None


async def fake_identity():
    return VerifiedIdentity(user_id=USER_ID, email='admin@example.test')


async def fake_session():
    yield object()


def configure(monkeypatch, *, role='SUPER_ADMIN', status='APPROVED',
              account_status='ACTIVE', permissions=None):
    admin = FakeAdmin(role=role, approval_status=status,
                      account_status=account_status)

    async def by_auth_user_id(self, auth_user_id):
        assert auth_user_id == USER_ID
        return admin

    async def permission_keys(self, found_admin):
        if found_admin.role in {'HR_MANAGER', 'SUPER_ADMIN'}:
            return ['SITE_PUBLISH', 'ADMIN_PERMISSIONS_MANAGE']
        return permissions or []

    monkeypatch.setattr(AdminRepository, 'by_auth_user_id', by_auth_user_id)
    monkeypatch.setattr(AdminRepository, 'permission_keys', permission_keys)
    app.dependency_overrides[get_verified_identity] = fake_identity
    app.dependency_overrides[get_db_session] = fake_session
    return TestClient(app)


def teardown_function():
    app.dependency_overrides.clear()


def test_super_admin_can_read_profile_and_effective_permissions(monkeypatch):
    client = configure(monkeypatch)
    response = client.get('/api/v1/admin/me')
    assert response.status_code == 200
    assert response.json()['data']['role'] == 'SUPER_ADMIN'
    response = client.get('/api/v1/admin/permissions')
    assert response.status_code == 200
    assert 'SITE_PUBLISH' in response.json()['data']['permissions']


def test_unapproved_admin_is_blocked(monkeypatch):
    client = configure(monkeypatch, role='ADMIN', status='PENDING')
    assert client.get('/api/v1/admin/me').status_code == 403
    assert client.get('/api/v1/admin/permissions').status_code == 403


@pytest.mark.parametrize('account_status', ['SUSPENDED', 'DEACTIVATED', 'DELETED'])
def test_inactive_admin_is_blocked(monkeypatch, account_status):
    client = configure(monkeypatch, account_status=account_status)
    assert client.get('/api/v1/admin/me').status_code == 403
    assert client.get('/api/v1/admin/permissions').status_code == 403


def test_hr_manager_has_implicit_full_permissions(monkeypatch):
    client = configure(monkeypatch, role='HR_MANAGER')
    response = client.get('/api/v1/admin/permissions')
    assert response.status_code == 200
    assert 'SITE_PUBLISH' in response.json()['data']['permissions']


@pytest.mark.parametrize('role', ['HR_MANAGER', 'SUPER_ADMIN'])
def test_both_manager_roles_pass_operational_manager_guard(role):
    assert access_service.require_manager({'role': role}) is None


def test_regular_admin_fails_operational_manager_guard():
    with pytest.raises(HTTPException) as error:
        access_service.require_manager({'role': 'ADMIN'})
    assert error.value.status_code == 403


@pytest.mark.asyncio
async def test_manager_roles_receive_identical_active_permissions(monkeypatch):
    active_permissions=['SITE_PUBLISH','ADMIN_PERMISSIONS_MANAGE','TEAMS_VIEW']
    queries=[]
    async def active_catalog(db,sql,params=None):
        queries.append(str(sql))
        return [{'permission_key':key} for key in active_permissions]
    monkeypatch.setattr(access_service,'many',active_catalog)
    role_permissions={}
    for role in ('HR_MANAGER','SUPER_ADMIN'):
        role_permissions[role]=await access_service.permissions(
            object(),{'role':role,'id':uuid4()},
        )
    assert role_permissions['HR_MANAGER']==role_permissions['SUPER_ADMIN']
    assert role_permissions['HR_MANAGER']==set(active_permissions)
    assert len(queries)==2
    assert all('admin_permission_assignments' not in query for query in queries)


def test_regular_admin_only_sees_granted_permissions(monkeypatch):
    client = configure(monkeypatch, role='ADMIN', permissions=['SITE_PREVIEW'])
    response = client.get('/api/v1/admin/permissions')
    assert response.status_code == 200
    assert response.json()['data']['permissions'] == ['SITE_PREVIEW']


def test_no_token_is_rejected():
    client = TestClient(app)
    response = client.get('/api/v1/admin/me')
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.parametrize('role', ['ADMIN', 'SUPER_ADMIN', 'HR_MANAGER'])
async def test_current_admin_accepts_approved_active_valid_roles(monkeypatch, role):
    async def found(db, sql, parameters):
        return {
            'id': ADMIN_ID,
            'auth_user_id': USER_ID,
            'email': 'admin@example.test',
            'full_name': 'Test Admin',
            'role': role,
            'approval_status': 'APPROVED',
            'account_status': 'ACTIVE',
            'account_status_changed_at': None,
            'account_status_changed_by': None,
            'deleted_at': None,
            'deleted_by': None,
            'deletion_reason': None,
        }

    monkeypatch.setattr(access_service, 'one', found)
    admin = await access_service.current_admin(
        VerifiedIdentity(USER_ID, 'admin@example.test', True),
        object(),
    )
    assert admin['role'] == role


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ('approval_status', 'account_status'),
    [
        ('PENDING', 'ACTIVE'),
        ('REJECTED', 'ACTIVE'),
        ('APPROVED', 'SUSPENDED'),
        ('APPROVED', 'DEACTIVATED'),
        ('APPROVED', 'DELETED'),
    ],
)
async def test_current_admin_rejects_inactive_or_unapproved_accounts(
        monkeypatch, approval_status, account_status):
    async def found(db, sql, parameters):
        return {
            'id': ADMIN_ID,
            'auth_user_id': USER_ID,
            'email': 'admin@example.test',
            'full_name': 'Test Admin',
            'role': 'ADMIN',
            'approval_status': approval_status,
            'account_status': account_status,
        }

    monkeypatch.setattr(access_service, 'one', found)
    with pytest.raises(HTTPException) as error:
        await access_service.current_admin(
            VerifiedIdentity(USER_ID, 'admin@example.test', True),
            object(),
        )
    assert error.value.status_code == 403
