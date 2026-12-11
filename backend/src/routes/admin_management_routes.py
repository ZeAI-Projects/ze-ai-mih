from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from database import get_db_session
from src.controllers import admin_management_controller as controller
from src.models.admin_requests import (
    AccountStatus,
    AccountStatusUpdate,
    AdminRole,
    ApplyForAdmin,
    ApprovalStatus,
    DeleteAdminAccount,
    ReviewAdmin,
    SaveAdminAccess,
    SetPermission,
)
from src.utils.supabase_auth import VerifiedIdentity, get_verified_identity

router = APIRouter(prefix='/admin', tags=['Admin Applications & Permissions'])


@router.post('/apply')
async def apply_admin(payload: ApplyForAdmin,
                      identity: VerifiedIdentity = Depends(get_verified_identity),
                      session: AsyncSession = Depends(get_db_session)):
    return await controller.apply(identity, session, payload)


@router.get('/application-status')
async def get_application_status(
        identity: VerifiedIdentity = Depends(get_verified_identity),
        session: AsyncSession = Depends(get_db_session)):
    return await controller.status(identity, session)


@router.get('/applications/pending')
async def pending_applications(
        identity: VerifiedIdentity = Depends(get_verified_identity),
        session: AsyncSession = Depends(get_db_session)):
    return await controller.pending(identity, session)


@router.get('/accounts')
async def administrator_accounts(
        role: AdminRole | None = None,
        approval_status: ApprovalStatus | None = None,
        account_status: AccountStatus | None = None,
        limit: int = Query(100, ge=1, le=500),
        offset: int = Query(0, ge=0),
        identity: VerifiedIdentity = Depends(get_verified_identity),
        session: AsyncSession = Depends(get_db_session)):
    return await controller.accounts(
        identity, session, role, approval_status, account_status, limit, offset,
    )


@router.patch('/applications/{admin_id}')
async def review_admin_application(
        admin_id: UUID, payload: ReviewAdmin,
        identity: VerifiedIdentity = Depends(get_verified_identity),
        session: AsyncSession = Depends(get_db_session)):
    return await controller.decide(identity, session, admin_id, payload)


@router.put('/{admin_id}/permissions/{permission_key}')
async def update_admin_permission(
        admin_id: UUID, permission_key: str, payload: SetPermission,
        identity: VerifiedIdentity = Depends(get_verified_identity),
        session: AsyncSession = Depends(get_db_session)):
    return await controller.permission(identity, session, admin_id, permission_key, payload)


@router.put('/{admin_id}/access')
async def save_admin_access(
        admin_id: UUID, payload: SaveAdminAccess,
        identity: VerifiedIdentity = Depends(get_verified_identity),
        session: AsyncSession = Depends(get_db_session)):
    return await controller.save_access(identity, session, admin_id, payload)


@router.patch('/accounts/{admin_id}/status')
async def update_account_status(
        admin_id: UUID, payload: AccountStatusUpdate,
        identity: VerifiedIdentity = Depends(get_verified_identity),
        session: AsyncSession = Depends(get_db_session)):
    return await controller.update_account_status(
        identity, session, admin_id, payload,
    )


@router.delete('/accounts/{admin_id}')
async def delete_account(
        admin_id: UUID, payload: DeleteAdminAccount,
        identity: VerifiedIdentity = Depends(get_verified_identity),
        session: AsyncSession = Depends(get_db_session)):
    return await controller.delete_account(identity, session, admin_id, payload)
