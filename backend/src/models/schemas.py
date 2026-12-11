from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict

from src.models.admin_requests import AccountStatus, AdminRole, ApprovalStatus


class AdminProfile(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    full_name: str
    email: str
    role: AdminRole
    approval_status: ApprovalStatus
    account_status: AccountStatus
    account_status_changed_at: datetime | None = None
    account_status_changed_by: UUID | None = None
    deleted_at: datetime | None = None
    deleted_by: UUID | None = None
    deletion_reason: str | None = None
    approved_at: datetime | None = None


class PermissionList(BaseModel):
    role: AdminRole
    permissions: list[str]
