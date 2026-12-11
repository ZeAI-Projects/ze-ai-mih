from dataclasses import dataclass
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException

from src.repository.admin_management_repository import AdminManagementRepository
from src.service.admin_management_service import AdminManagementService
from src.service.admin_service import AdminService
from src.utils import supabase_auth
from src.utils.supabase_auth import VerifiedIdentity


ACTOR_ID = uuid4()
TARGET_ID = uuid4()
AUTH_USER_ID = uuid4()


@dataclass
class FakeAdmin:
    id: object
    role: str
    approval_status: str = 'APPROVED'
    account_status: str = 'ACTIVE'


class LifecycleRepository:
    def __init__(self, target, actor_role='HR_MANAGER'):
        self.target = target
        self.actor_role = actor_role
        self.lifecycle_calls = []

    async def account_by_id(self, target_id):
        return self.target

    async def lifecycle(self, actor_auth_user_id, target_id, action, reason):
        self.lifecycle_calls.append(
            (actor_auth_user_id, target_id, action, reason),
        )
        if action == 'DELETE':
            self.target['account_status'] = 'DELETED'
            return {
                'success': True,
                'action': action,
                'target_admin_id': str(target_id),
                'previous_status': 'ACTIVE',
                'new_status': 'DELETED',
                'auth_user_id': str(AUTH_USER_ID),
            }
        self.target['account_status'] = {
            'SUSPEND': 'SUSPENDED',
            'DEACTIVATE': 'DEACTIVATED',
            'REACTIVATE': 'ACTIVE',
        }[action]
        return {
            'success': True,
            'action': action,
            'target_admin_id': str(target_id),
            'previous_status': 'ACTIVE',
            'new_status': self.target['account_status'],
            'auth_user_id': None,
        }


def make_target(role='SUPER_ADMIN', status='ACTIVE', auth_user_id=AUTH_USER_ID):
    return {
        'id': TARGET_ID,
        'auth_user_id': auth_user_id,
        'role': role,
        'approval_status': 'APPROVED',
        'account_status': status,
        'account_status_changed_at': None,
        'account_status_changed_by': None,
        'deleted_at': None,
        'deleted_by': None,
        'deletion_reason': None,
    }


def make_service(monkeypatch, repository, actor_role='HR_MANAGER'):
    async def approved_admin(self, auth_user_id):
        assert auth_user_id == AUTH_USER_ID
        return FakeAdmin(ACTOR_ID, actor_role)

    monkeypatch.setattr(AdminService, 'approved_admin', approved_admin)
    return AdminManagementService(repository, object())


def identity():
    return VerifiedIdentity(
        user_id=AUTH_USER_ID,
        email='manager@example.test',
        email_verified=True,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ('requested', 'action'),
    [
        ('SUSPENDED', 'SUSPEND'),
        ('DEACTIVATED', 'DEACTIVATE'),
        ('ACTIVE', 'REACTIVATE'),
    ],
)
async def test_status_updates_use_confirmed_rpc_actions(
        monkeypatch, requested, action):
    repository = LifecycleRepository(make_target())
    service = make_service(monkeypatch, repository)
    result = await service.update_account_status(
        identity(), TARGET_ID, requested, 'Review outcome',
    )
    assert repository.lifecycle_calls == [
        (AUTH_USER_ID, TARGET_ID, action, 'Review outcome'),
    ]
    assert result['account_status'] == requested


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ('actor_role', 'target_role'),
    [
        ('HR_MANAGER', 'ADMIN'),
        ('HR_MANAGER', 'SUPER_ADMIN'),
        ('SUPER_ADMIN', 'ADMIN'),
    ],
)
async def test_allowed_hierarchy_can_manage_account_status(
        monkeypatch, actor_role, target_role):
    repository = LifecycleRepository(make_target(role=target_role))
    service = make_service(monkeypatch, repository, actor_role=actor_role)
    result = await service.update_account_status(
        identity(), TARGET_ID, 'SUSPENDED', 'Access review',
    )
    assert result['account_status'] == 'SUSPENDED'
    assert repository.lifecycle_calls == [
        (AUTH_USER_ID, TARGET_ID, 'SUSPEND', 'Access review'),
    ]


@pytest.mark.asyncio
async def test_status_update_requires_reason(monkeypatch):
    repository = LifecycleRepository(make_target())
    service = make_service(monkeypatch, repository)
    with pytest.raises(HTTPException) as error:
        await service.update_account_status(
            identity(), TARGET_ID, 'SUSPENDED', None,
        )
    assert error.value.status_code == 422
    assert repository.lifecycle_calls == []


@pytest.mark.asyncio
async def test_delete_calls_rpc_then_deletes_auth_user(monkeypatch):
    repository = LifecycleRepository(make_target())
    service = make_service(monkeypatch, repository)
    deleted = []

    async def delete_user(user_id):
        deleted.append(user_id)

    monkeypatch.setattr(
        'src.service.admin_management_service.delete_auth_user',
        delete_user,
    )
    result = await service.delete_account(
        identity(), TARGET_ID, 'Account closed',
    )
    assert repository.lifecycle_calls == [
        (AUTH_USER_ID, TARGET_ID, 'DELETE', 'Account closed'),
    ]
    assert deleted == [AUTH_USER_ID]
    assert result['account_status'] == 'DELETED'


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ('actor_role', 'target_role'),
    [
        ('HR_MANAGER', 'ADMIN'),
        ('HR_MANAGER', 'SUPER_ADMIN'),
        ('SUPER_ADMIN', 'ADMIN'),
    ],
)
async def test_allowed_hierarchy_can_permanently_delete(
        monkeypatch, actor_role, target_role):
    repository = LifecycleRepository(make_target(role=target_role))
    service = make_service(monkeypatch, repository, actor_role=actor_role)
    deleted = []

    async def delete_user(user_id):
        deleted.append(user_id)

    monkeypatch.setattr(
        'src.service.admin_management_service.delete_auth_user',
        delete_user,
    )
    result = await service.delete_account(
        identity(), TARGET_ID, 'Account closure',
    )
    assert result['account_status'] == 'DELETED'
    assert repository.lifecycle_calls == [
        (AUTH_USER_ID, TARGET_ID, 'DELETE', 'Account closure'),
    ]
    assert deleted == [AUTH_USER_ID]


@pytest.mark.asyncio
async def test_auth_failure_does_not_report_success_after_database_delete(
        monkeypatch):
    repository = LifecycleRepository(make_target())
    service = make_service(monkeypatch, repository)

    async def delete_user(_user_id):
        raise HTTPException(503, 'Authentication administration unavailable')

    monkeypatch.setattr(
        'src.service.admin_management_service.delete_auth_user',
        delete_user,
    )
    with pytest.raises(HTTPException) as error:
        await service.delete_account(identity(), TARGET_ID, 'Account closed')
    assert error.value.status_code == 503
    assert repository.target['account_status'] == 'DELETED'


@pytest.mark.asyncio
async def test_deleted_account_retry_only_retries_auth_deletion(monkeypatch):
    repository = LifecycleRepository(make_target(status='DELETED'))
    service = make_service(monkeypatch, repository)
    deleted = []

    async def delete_user(user_id):
        deleted.append(user_id)

    monkeypatch.setattr(
        'src.service.admin_management_service.delete_auth_user',
        delete_user,
    )
    result = await service.delete_account(identity(), TARGET_ID, 'Retry')
    assert repository.lifecycle_calls == []
    assert deleted == [AUTH_USER_ID]
    assert result['account_status'] == 'DELETED'


@pytest.mark.asyncio
async def test_deleted_account_with_null_auth_identity_is_idempotent(monkeypatch):
    repository = LifecycleRepository(
        make_target(status='DELETED', auth_user_id=None),
    )
    service = make_service(monkeypatch, repository)

    async def unexpected_delete(_user_id):
        raise AssertionError('Auth deletion must not be called')

    monkeypatch.setattr(
        'src.service.admin_management_service.delete_auth_user',
        unexpected_delete,
    )
    result = await service.delete_account(identity(), TARGET_ID, 'Retry')
    assert repository.lifecycle_calls == []
    assert result['account_status'] == 'DELETED'


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ('actor_role', 'target_role'),
    [
        ('SUPER_ADMIN', 'SUPER_ADMIN'),
        ('SUPER_ADMIN', 'HR_MANAGER'),
        ('HR_MANAGER', 'HR_MANAGER'),
        ('ADMIN', 'ADMIN'),
    ],
)
async def test_management_hierarchy_rejects_unsupported_actor_target(
        monkeypatch, actor_role, target_role):
    repository = LifecycleRepository(make_target(role=target_role))
    service = make_service(monkeypatch, repository, actor_role=actor_role)
    with pytest.raises(HTTPException) as error:
        await service.delete_account(identity(), TARGET_ID, 'Account closed')
    assert error.value.status_code == 403
    assert repository.lifecycle_calls == []


@pytest.mark.parametrize(
    ('actor_role','target_role','allowed'),
    [
        ('HR_MANAGER','SUPER_ADMIN',True),
        ('HR_MANAGER','ADMIN',True),
        ('HR_MANAGER','HR_MANAGER',False),
        ('SUPER_ADMIN','ADMIN',True),
        ('SUPER_ADMIN','SUPER_ADMIN',False),
        ('SUPER_ADMIN','HR_MANAGER',False),
        ('ADMIN','ADMIN',False),
        ('ADMIN','SUPER_ADMIN',False),
        ('ADMIN','HR_MANAGER',False),
    ],
)
def test_admin_management_role_hierarchy(actor_role,target_role,allowed):
    actor=FakeAdmin(ACTOR_ID,actor_role)
    target={'id':TARGET_ID,'role':target_role}
    assert AdminManagementService._can_manage(actor,target) is allowed


@pytest.mark.asyncio
async def test_self_management_is_rejected(monkeypatch):
    repository = LifecycleRepository(make_target())
    service = make_service(monkeypatch, repository)
    repository.target['id'] = ACTOR_ID
    with pytest.raises(HTTPException) as error:
        await service.delete_account(identity(), ACTOR_ID, 'Account closed')
    assert error.value.status_code == 403


class _Result:
    def __init__(self, value):
        self.value = value

    def scalar_one_or_none(self):
        return self.value


class _Session:
    def __init__(self):
        self.statement = None
        self.parameters = None
        self.commits = 0

    async def execute(self, statement, parameters):
        self.statement = str(statement)
        self.parameters = parameters
        return _Result({'success': True})

    async def commit(self):
        self.commits += 1


@pytest.mark.asyncio
async def test_repository_calls_confirmed_lifecycle_rpc():
    session = _Session()
    result = await AdminManagementRepository(session).lifecycle(
        AUTH_USER_ID, TARGET_ID, 'DELETE', 'Account closed',
    )
    assert 'public.miih_manage_admin_account' in session.statement
    assert session.parameters == {
        'actor': AUTH_USER_ID,
        'target': TARGET_ID,
        'action': 'DELETE',
        'reason': 'Account closed',
    }
    assert result == {'success': True}
    assert session.commits == 1


class _Client:
    def __init__(self, status_code):
        self.status_code = status_code

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return False

    async def delete(self, *_args, **_kwargs):
        return SimpleNamespace(status_code=self.status_code)


@pytest.mark.asyncio
@pytest.mark.parametrize('status_code', [200, 204, 404])
async def test_auth_deletion_is_idempotent_for_success_and_missing_user(
        monkeypatch, status_code):
    monkeypatch.setattr(
        supabase_auth,
        'get_settings',
        lambda: SimpleNamespace(
            auth_admin_server_key='sb_secret_test',
            supabase_url='https://example.supabase.co',
        ),
    )
    monkeypatch.setattr(
        supabase_auth.httpx,
        'AsyncClient',
        lambda **_kwargs: _Client(status_code),
    )
    await supabase_auth.delete_auth_user(AUTH_USER_ID)


@pytest.mark.asyncio
async def test_auth_deletion_failure_is_generic_and_retryable(monkeypatch):
    monkeypatch.setattr(
        supabase_auth,
        'get_settings',
        lambda: SimpleNamespace(
            auth_admin_server_key='sb_secret_test',
            supabase_url='https://example.supabase.co',
        ),
    )
    monkeypatch.setattr(
        supabase_auth.httpx,
        'AsyncClient',
        lambda **_kwargs: _Client(500),
    )
    with pytest.raises(HTTPException) as error:
        await supabase_auth.delete_auth_user(AUTH_USER_ID)
    assert error.value.status_code == 503
    assert 'sb_secret' not in str(error.value.detail)
