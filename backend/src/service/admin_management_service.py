from uuid import UUID

from fastapi import HTTPException
from sqlalchemy.exc import DBAPIError, IntegrityError, OperationalError

from src.repository.admin_management_repository import AdminManagementRepository
from src.service.admin_service import AdminService
from src.repository.admin_repository import AdminRepository
from src.service.access_service import require_manager
from src.utils.supabase_auth import VerifiedIdentity, delete_auth_user


class AdminManagementService:
    def __init__(self, repository: AdminManagementRepository, session):
        self.repository = repository
        self.auth_service = AdminService(AdminRepository(session))

    async def application(self, identity: VerifiedIdentity, full_name: str):
        if not identity.email or not identity.email_verified:
            raise HTTPException(403, 'A verified email address is required')
        previous = await self.repository.application_by_auth_user(identity.user_id)
        if previous:
            raise HTTPException(409, 'An admin application already exists')
        try:
            created = await self.repository.create_application(
                identity.user_id, identity.email, full_name.strip(),
            )
        except IntegrityError as exc:
            raise HTTPException(409, 'An admin application already exists') from exc
        if created is None:
            raise HTTPException(409, 'An admin application already exists')
        return dict(created)

    async def application_status(self, identity: VerifiedIdentity):
        row = await self.repository.application_by_auth_user(identity.user_id)
        return dict(row) if row else {'approval_status': 'NOT_APPLIED'}

    async def manager(self, identity: VerifiedIdentity):
        admin = await self.auth_service.approved_admin(identity.user_id)
        require_manager({'role': admin.role})
        return admin

    @staticmethod
    def _can_manage(actor, target):
        if actor.id == target['id']:
            return False
        if actor.role == 'HR_MANAGER':
            return target['role'] in {'ADMIN', 'SUPER_ADMIN'}
        if actor.role == 'SUPER_ADMIN':
            return target['role'] == 'ADMIN'
        return False

    @classmethod
    def _require_target_management(cls, actor, target, *, allow_deleted=False):
        if target is None:
            raise HTTPException(404, 'Administrator not found')
        if not cls._can_manage(actor, target):
            raise HTTPException(403, 'Administrator cannot manage this account')
        if target['account_status'] == 'DELETED' and not allow_deleted:
            raise HTTPException(409, 'Deleted administrator cannot be modified')

    @staticmethod
    def _lifecycle_result(value, action: str, target_id: UUID):
        if not isinstance(value, dict) or value.get('success') is not True:
            raise HTTPException(502, 'Account lifecycle result could not be verified')
        if value.get('action') != action:
            raise HTTPException(502, 'Account lifecycle action could not be verified')
        try:
            returned_target = UUID(str(value.get('target_admin_id')))
        except (TypeError, ValueError) as exc:
            raise HTTPException(502, 'Account lifecycle target could not be verified') from exc
        if returned_target != target_id:
            raise HTTPException(502, 'Account lifecycle target could not be verified')
        auth_user_id = value.get('auth_user_id')
        if auth_user_id is not None:
            try:
                auth_user_id = UUID(str(auth_user_id))
            except (TypeError, ValueError) as exc:
                raise HTTPException(502, 'Account lifecycle identity could not be verified') from exc
        return value, auth_user_id

    async def _run_lifecycle(self, identity: VerifiedIdentity, target_id: UUID,
                             action: str, reason: str | None):
        try:
            value = await self.repository.lifecycle(
                identity.user_id,
                target_id,
                action,
                reason,
            )
        except OperationalError as exc:
            raise HTTPException(503, 'Account lifecycle service unavailable') from exc
        except DBAPIError as exc:
            message = getattr(getattr(exc.orig, 'diag', None), 'message_primary', None)
            raise HTTPException(409, message or 'Account lifecycle operation rejected') from exc
        return self._lifecycle_result(value, action, target_id)

    @staticmethod
    def _account_response(target):
        return {
            'id': str(target['id']),
            'role': target['role'],
            'approval_status': target['approval_status'],
            'account_status': target['account_status'],
            'account_status_changed_at': target['account_status_changed_at'],
            'account_status_changed_by': target['account_status_changed_by'],
            'deleted_at': target['deleted_at'],
            'deleted_by': target['deleted_by'],
            'deletion_reason': target['deletion_reason'],
        }

    async def accounts(self, identity: VerifiedIdentity, role: str | None,
                       approval_status: str | None, account_status: str | None,
                       limit: int, offset: int):
        await self.manager(identity)
        return await self.repository.accounts(
            role, approval_status, account_status, limit, offset,
        )

    async def pending(self, identity: VerifiedIdentity):
        await self.manager(identity)
        return await self.repository.pending_applications()

    async def decision(self, identity: VerifiedIdentity, target_id: UUID,
                       decision: str, reason: str | None):
        actor = await self.manager(identity)
        target = await self.repository.account_by_id(target_id)
        self._require_target_management(actor, target)
        result = await self.repository.decide(actor.id, target_id, decision, reason)
        errors = {
            'NOT_FOUND': (404, 'Admin application not found'),
            'PROTECTED': (403, 'Protected administrator cannot be changed'),
            'NO_CHANGE': (409, 'No status change'),
            'INVALID_TRANSITION': (409, 'Unsupported approval transition'),
        }
        if result in errors:
            status, message = errors[result]
            raise HTTPException(status, message)
        return {'id': str(target_id), 'approval_status': decision}

    async def permission(self, identity: VerifiedIdentity, target_id: UUID,
                         key: str, is_granted: bool):
        actor = await self.manager(identity)
        target = await self.repository.account_by_id(target_id)
        self._require_target_management(actor, target)
        result = await self.repository.set_permission(actor.id, target_id, key, is_granted)
        errors = {
            'NOT_FOUND': (404, 'Admin not found'),
            'TARGET_NOT_APPROVED_ADMIN': (403, 'Target must be an approved regular Admin'),
            'NOT_ASSIGNABLE': (403, 'Permission cannot be assigned to a regular Admin'),
            'NO_CHANGE': (409, 'Permission is already in that state'),
        }
        if result in errors:
            status, message = errors[result]
            raise HTTPException(status, message)
        return {'admin_id': str(target_id), 'permission_key': key, 'is_granted': is_granted}

    async def save_access(self, identity: VerifiedIdentity, target_id: UUID,
                          permission_keys: list[str]):
        actor = await self.manager(identity)
        target = await self.repository.account_by_id(target_id)
        self._require_target_management(actor, target)
        result = await self.repository.save_access(
            actor.id, target_id, permission_keys,
        )
        errors = {
            'NOT_FOUND': (404, 'Admin not found'),
            'PROTECTED': (403, 'Protected administrator cannot be changed'),
            'INVALID_PERMISSIONS': (422, 'Invalid or unavailable permissions'),
        }
        if result in errors:
            status, message = errors[result]
            raise HTTPException(status, message)
        return {'admin_id': str(target_id), 'role': target['role'],
                'permissions_saved': len(set(permission_keys))}

    async def update_account_status(self, identity: VerifiedIdentity,
                                    target_id: UUID, account_status: str,
                                    reason: str | None):
        actor = await self.manager(identity)
        target = await self.repository.account_by_id(target_id)
        self._require_target_management(actor, target)
        if account_status != 'ACTIVE' and not reason:
            raise HTTPException(422, 'A reason is required for this account status')
        action = {
            'ACTIVE': 'REACTIVATE',
            'SUSPENDED': 'SUSPEND',
            'DEACTIVATED': 'DEACTIVATE',
        }[account_status]
        result, _ = await self._run_lifecycle(
            identity, target_id, action, reason,
        )
        if result.get('new_status') != account_status:
            raise HTTPException(502, 'Account lifecycle status could not be verified')
        updated = await self.repository.account_by_id(target_id)
        if updated is None or updated['account_status'] != account_status:
            raise HTTPException(503, 'Account lifecycle result could not be verified')
        return self._account_response(updated)

    async def delete_account(self, identity: VerifiedIdentity, target_id: UUID,
                             reason: str):
        actor = await self.manager(identity)
        target = await self.repository.account_by_id(target_id)
        self._require_target_management(actor, target, allow_deleted=True)

        if target['account_status'] == 'DELETED':
            auth_user_id = target['auth_user_id']
            if auth_user_id is not None:
                await delete_auth_user(auth_user_id)
            return self._account_response(target)

        result, auth_user_id = await self._run_lifecycle(
            identity, target_id, 'DELETE', reason,
        )
        if result.get('new_status') != 'DELETED':
            raise HTTPException(502, 'Account deletion result could not be verified')
        updated = await self.repository.account_by_id(target_id)
        if updated is None or updated['account_status'] != 'DELETED':
            raise HTTPException(503, 'Account deletion result could not be verified')
        if auth_user_id is not None:
            await delete_auth_user(auth_user_id)
        return self._account_response(updated)
