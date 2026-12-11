from enum import Enum
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class ApplyForAdmin(BaseModel):
    model_config = ConfigDict(extra='forbid')
    full_name: str = Field(min_length=2, max_length=200)


class ApprovalDecision(str, Enum):
    APPROVED = 'APPROVED'
    REJECTED = 'REJECTED'
    SUSPENDED = 'SUSPENDED'


class AdminRole(str, Enum):
    ADMIN = 'ADMIN'
    SUPER_ADMIN = 'SUPER_ADMIN'
    HR_MANAGER = 'HR_MANAGER'


class ApprovalStatus(str, Enum):
    PENDING = 'PENDING'
    APPROVED = 'APPROVED'
    REJECTED = 'REJECTED'
    SUSPENDED = 'SUSPENDED'


class AccountStatus(str, Enum):
    ACTIVE = 'ACTIVE'
    SUSPENDED = 'SUSPENDED'
    DEACTIVATED = 'DEACTIVATED'
    DELETED = 'DELETED'


class LifecycleAccountStatus(str, Enum):
    ACTIVE = 'ACTIVE'
    SUSPENDED = 'SUSPENDED'
    DEACTIVATED = 'DEACTIVATED'


class ReviewAdmin(BaseModel):
    model_config = ConfigDict(extra='forbid')
    decision: ApprovalDecision
    reason: str | None = Field(default=None, max_length=1000)


class SetPermission(BaseModel):
    model_config = ConfigDict(extra='forbid')
    is_granted: bool


class AdminApplicationResult(BaseModel):
    id: UUID
    full_name: str
    email: str
    role: AdminRole
    approval_status: ApprovalStatus
    account_status: AccountStatus


class SaveAdminAccess(BaseModel):
    model_config = ConfigDict(extra='forbid')
    permission_keys: list[str] = Field(max_length=150)


class AccountStatusUpdate(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    account_status: LifecycleAccountStatus
    reason: str | None = Field(default=None, min_length=1, max_length=1000)


class DeleteAdminAccount(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    reason: str = Field(min_length=1, max_length=1000)
