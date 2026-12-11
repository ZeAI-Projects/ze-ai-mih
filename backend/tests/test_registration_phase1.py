"""Regression checks for the October registration fix. No external DB access."""
import hashlib
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from src.service.registration_documents import _make_pdf
from src.service import registration_service
from src.service.registration_service import validate_unique_member_contacts
from src.routes import public_routes, registration_routes


def test_team_member_contacts_must_be_unique():
    members=[
        SimpleNamespace(email='one@example.com',mobile='+1 (415) 555-0100'),
        SimpleNamespace(email='two@example.com',mobile='14155550100'),
    ]
    with pytest.raises(HTTPException,match='mobile numbers must be unique'):
        validate_unique_member_contacts(members)

def test_team_member_mobile_duplicate_detects_indian_country_prefix():
    members=[
        SimpleNamespace(email='one@example.com',mobile='9876543210'),
        SimpleNamespace(email='two@example.com',mobile='+91 98765-43210'),
    ]
    with pytest.raises(HTTPException,match='mobile numbers must be unique'):
        validate_unique_member_contacts(members)

def test_payment_evidence_proof_is_optional_in_request_model():
    from src.models.registration_requests import PaymentEvidence
    evidence=PaymentEvidence(transaction_id='pay_test_123')
    assert evidence.proof_file_id is None

@pytest.mark.asyncio
async def test_payment_evidence_saves_team_size_fee_and_registration_associations(monkeypatch):
    registration={
        'edition_id':'edition-id',
        'payment_setting_id':'payment-setting-id',
        'edition_code':'MIIH_UPCOMING',
        'form_version_id':'form-version-id',
    }
    payment={
        'id':'payment-setting-id',
        'payment_required':True,
        'proof_required':True,
        'fee_amount':5000,
        'currency':'INR',
        'razorpay_payment_url':'https://rzp.io/rzp/default',
        'team_size_pricing':[
            {'min_members':1,'fee_amount':1000,'razorpay_payment_url':'https://rzp.io/rzp/one'},
            {'min_members':3,'fee_amount':3000,'razorpay_payment_url':'https://rzp.io/rzp/three'},
        ],
    }
    proof_id=uuid4()
    monkeypatch.setattr(registration_service,'authorized_draft',AsyncMock(return_value=registration))
    monkeypatch.setattr(registration_service,'scalar',AsyncMock(return_value=3))
    monkeypatch.setattr(registration_service,'one',AsyncMock(side_effect=[
        None,
        None,
        payment,
        {'id':proof_id},
        None,
        None,
    ]))
    db=SimpleNamespace(execute=AsyncMock(),commit=AsyncMock())
    payload=SimpleNamespace(transaction_id='pay_test_1234',proof_file_id=proof_id)

    result=await registration_service.record_payment(db,'registration-id','token',payload)

    assert result['status']=='PENDING'
    insert_params=db.execute.call_args_list[0].args[1]
    assert insert_params['rid']=='registration-id'
    assert insert_params['config']=='payment-setting-id'
    assert insert_params['txn']=='pay_test_1234'
    assert insert_params['file']==proof_id
    assert insert_params['fee']==3000
    db.commit.assert_awaited_once()

@pytest.mark.asyncio
async def test_payment_evidence_retry_reuses_existing_submission(monkeypatch):
    registration={
        'edition_id':'edition-id',
        'payment_setting_id':'payment-setting-id',
        'edition_code':'MIIH_UPCOMING',
        'form_version_id':'form-version-id',
    }
    payment={
        'id':'payment-setting-id',
        'payment_required':True,
        'proof_required':True,
        'fee_amount':3000,
        'currency':'INR',
        'razorpay_payment_url':'https://rzp.io/rzp/default',
        'team_size_pricing':[],
    }
    proof_id=uuid4()
    existing={'proof_file_id':proof_id,'status':'PENDING'}
    duplicate_checks=0
    conflict_checks=0
    async def fake_one(db,query,params):
        nonlocal duplicate_checks, conflict_checks
        statement=str(query)
        if 'FROM public.payment_submissions' in statement:
            if 'proof_file_id IS NOT DISTINCT FROM' in statement:
                duplicate_checks+=1
                return None if duplicate_checks==1 else existing
            conflict_checks+=1
            return None
        if 'FROM public.payment_settings' in statement:return payment
        if 'FROM public.file_assets' in statement:return {'id':proof_id}
        return None

    authorized=AsyncMock(return_value=registration)
    monkeypatch.setattr(registration_service,'authorized_draft',authorized)
    monkeypatch.setattr(registration_service,'one',fake_one)
    monkeypatch.setattr(registration_service,'scalar',AsyncMock(return_value=1))
    db=SimpleNamespace(execute=AsyncMock(),commit=AsyncMock())
    payload=SimpleNamespace(transaction_id=' pay_test_1234 ',proof_file_id=proof_id)

    first=await registration_service.record_payment(db,'registration-id','token',payload)
    second=await registration_service.record_payment(db,'registration-id','token',payload)

    assert first['status']==second['status']=='PENDING'
    assert duplicate_checks==2
    assert conflict_checks==1
    assert sum('INSERT INTO public.payment_submissions' in str(call.args[0])
               for call in db.execute.await_args_list)==1
    assert [call.kwargs['lock'] for call in authorized.await_args_list]==[True,True]
    assert db.commit.await_count==2

@pytest.mark.asyncio
async def test_payment_evidence_rejects_reused_transaction_with_different_proof(monkeypatch):
    proof_id=uuid4()
    monkeypatch.setattr(registration_service,'authorized_draft',AsyncMock(return_value={}))
    async def fake_one(db,query,params):
        if 'proof_file_id IS NOT DISTINCT FROM' in str(query):return None
        return {'id':uuid4()}
    monkeypatch.setattr(registration_service,'one',fake_one)
    db=SimpleNamespace(execute=AsyncMock(),commit=AsyncMock())

    with pytest.raises(HTTPException,match='already exists for this transaction ID'):
        await registration_service.record_payment(
            db,'registration-id','token',
            SimpleNamespace(transaction_id='pay_test_1234',proof_file_id=proof_id),
        )

    db.execute.assert_not_awaited()
    db.commit.assert_not_awaited()

@pytest.mark.asyncio
async def test_payment_evidence_rejects_missing_or_foreign_proof(monkeypatch):
    registration={
        'edition_id':'edition-id',
        'payment_setting_id':'payment-setting-id',
        'edition_code':'MIIH_UPCOMING',
        'form_version_id':'form-version-id',
    }
    payment={
        'id':'payment-setting-id',
        'payment_required':True,
        'proof_required':True,
        'fee_amount':3000,
        'currency':'INR',
        'razorpay_payment_url':'https://rzp.io/rzp/default',
        'team_size_pricing':[],
    }
    monkeypatch.setattr(registration_service,'authorized_draft',AsyncMock(return_value=registration))
    monkeypatch.setattr(registration_service,'scalar',AsyncMock(return_value=3))
    db=SimpleNamespace(execute=AsyncMock(),commit=AsyncMock())

    monkeypatch.setattr(registration_service,'one',AsyncMock(side_effect=[None,None,payment]))
    with pytest.raises(HTTPException,match='screenshot is required'):
        await registration_service.record_payment(
            db,'registration-id','token',
            SimpleNamespace(transaction_id='pay_test_1234',proof_file_id=None),
        )

    monkeypatch.setattr(registration_service,'one',AsyncMock(side_effect=[None,None,payment,None]))
    with pytest.raises(HTTPException,match='must belong to this registration'):
        await registration_service.record_payment(
            db,'registration-id','token',
            SimpleNamespace(transaction_id='pay_test_1234',proof_file_id=uuid4()),
        )
    db.execute.assert_not_awaited()
    db.commit.assert_not_awaited()

@pytest.mark.asyncio
async def test_team_referral_answer_saves_against_existing_question_and_registration(monkeypatch):
    registration_id='registration-id'
    question_id=uuid4()
    registration={'id':registration_id,'form_version_id':'form-version-id','investor_pitch_interest':False}
    question={
        'id':question_id,
        'field_key':'have_any_referral_code_2',
        'input_type':'TEXT',
        'answer_scope':'TEAM',
        'validation_rules':{},
        'visibility_rules':{},
        'legacy_question_number':None,
    }
    monkeypatch.setattr(registration_service,'authorized_draft',AsyncMock(return_value=registration))
    monkeypatch.setattr(registration_service.RegistrationRepository,'questions',AsyncMock(return_value=[question]))
    monkeypatch.setattr(registration_service.RegistrationRepository,'members',AsyncMock(return_value=[
        {'id':'leader-id','member_order':1,'role':'LEADER'},
    ]))
    db=SimpleNamespace(execute=AsyncMock(),commit=AsyncMock())
    answer=SimpleNamespace(question_id=question_id,member_order=None,clear=False,file_id=None,value='MIH-REF-01')

    result=await registration_service.save_answers(db,registration_id,'token',SimpleNamespace(answers=[answer]))

    assert result=={'saved':1}
    insert_params=db.execute.call_args_list[0].args[1]
    assert insert_params['rid']==registration_id
    assert str(insert_params['qid'])==str(question_id)
    assert insert_params['value']=='"MIH-REF-01"'
    db.commit.assert_awaited_once()

@pytest.mark.asyncio
async def test_validation_ignores_questions_removed_from_latest_published_form(monkeypatch):
    token='registration-edit-token-that-is-long-enough'
    registration={
        'form_version_id':'legacy-version',
        'edition_id':'edition-id',
        'leader_edit_token_hash':hashlib.sha256(token.encode()).hexdigest(),
    }
    monkeypatch.setattr(
        registration_service.RegistrationRepository,
        'registration',
        AsyncMock(return_value=registration),
    )
    monkeypatch.setattr(
        registration_service,
        'scalar',
        AsyncMock(return_value=[
            'removed_question:member-id',
            'still_required',
            'made_optional',
            'Payment transaction and screenshot are required',
        ]),
    )
    monkeypatch.setattr(registration_service,'one',AsyncMock(return_value={'id':'live-version'}))
    monkeypatch.setattr(registration_service,'many',AsyncMock(side_effect=[
        [{'field_key':'removed_question'},{'field_key':'still_required'},{'field_key':'made_optional'}],
        [{'field_key':'still_required'}],
    ]))

    issues=await registration_service._submission_errors(None,'draft-id',registration)

    assert issues==[
        'still_required',
        'Payment transaction and screenshot are required',
    ]

@pytest.mark.asyncio
async def test_submit_allows_legacy_form_without_removed_question_answer(monkeypatch):
    registration={'form_version_id':'legacy-version','edition_id':'edition-id','edition_code':'MIIH_UPCOMING',
                  'status':'DRAFT'}
    monkeypatch.setattr(
        registration_service,
        'authorized_draft',
        AsyncMock(return_value=registration),
    )
    monkeypatch.setattr(
        registration_service,
        'scalar',
        AsyncMock(return_value=['removed_question:member-id']),
    )
    monkeypatch.setattr(
        registration_service,
        'one',
        AsyncMock(side_effect=[
            {'id':'live-version'},
            {
                'team_id':'MIIH2027-001',
                'registration_code':'REG-001',
                'team_name':'Test team',
                'submitted_at':'2026-11-11T00:00:00Z',
            },
        ]),
    )
    monkeypatch.setattr(registration_service,'many',AsyncMock(side_effect=[
        [{'field_key':'removed_question'}],
        [],
    ]))
    db=SimpleNamespace(execute=AsyncMock(),commit=AsyncMock())

    result=await registration_service.submit(db,'draft-id','token')

    assert result['status']=='SUBMITTED'
    assert result['team_id']=='MIIH2027-001'
    db.commit.assert_awaited_once()

@pytest.mark.asyncio
async def test_submit_retry_returns_existing_submission(monkeypatch):
    registration={
        'status':'APPROVED',
        'team_id':'MIIH2027-001',
        'registration_code':'REG-001',
        'team_name':'Test team',
        'submitted_at':'2026-11-11T00:00:00Z',
        'edition_code':'MIIH_UPCOMING',
    }
    authorized=AsyncMock(return_value=registration)
    monkeypatch.setattr(registration_service,'authorized_draft',authorized)
    db=SimpleNamespace(execute=AsyncMock(),commit=AsyncMock())

    result=await registration_service.submit(db,'draft-id','token')

    assert result=={
        'team_id':'MIIH2027-001',
        'registration_code':'REG-001',
        'team_name':'Test team',
        'submitted_at':'2026-11-11T00:00:00Z',
        'status':'SUBMITTED',
        'payment_status':'DETAILS_RECEIVED',
    }
    authorized.assert_awaited_once_with(db,'draft-id','token',lock=True,allow_submitted=True)
    db.execute.assert_not_awaited()
    db.commit.assert_awaited_once()

@pytest.mark.asyncio
async def test_validation_allows_retry_of_already_submitted_registration(monkeypatch):
    token='registration-edit-token-that-is-long-enough'
    registration={
        'status':'SUBMITTED',
        'team_id':'MIIH2027-001',
        'submitted_at':'2026-11-11T00:00:00Z',
        'leader_edit_token_hash':hashlib.sha256(token.encode()).hexdigest(),
    }
    monkeypatch.setattr(
        registration_service.RegistrationRepository,
        'registration',
        AsyncMock(return_value=registration),
    )

    assert await registration_service.errors(None,'draft-id',token)==[]


def test_registration_pdf_is_real_pdf():
    data=_make_pdf('Registration confirmation',[
        ('Team ID','MIIH2000'),('Status','SUBMITTED')],
        [{'full_name':'Test Leader','email':'test@example.com','mobile':'1234567890','role':'LEADER'}])
    assert data.startswith(b'%PDF-')
    assert len(data)>1200
    assert data.count(b'/Subtype /Image')>=2


@pytest.mark.asyncio
async def test_public_endpoint_blocks_test_edition():
    with pytest.raises(HTTPException) as exc:
        await public_routes.configuration('MIIH_TEST_48H',None)
    assert exc.value.status_code==404


@pytest.mark.asyncio
async def test_test_edition_requires_super_admin():
    with pytest.raises(HTTPException) as exc:
        await public_routes.internal_test_configuration('MIIH_TEST_48H',None,{'role':'ADMIN'})
    assert exc.value.status_code==403


@pytest.mark.asyncio
async def test_missing_super_admin_bearer_is_rejected():
    req=SimpleNamespace(headers={})
    with pytest.raises(HTTPException) as exc:
        await registration_routes._protect_test_edition(None,req,'MIIH_TEST_48H')
    assert exc.value.status_code==401


@pytest.mark.asyncio
async def test_normal_edition_does_not_need_admin_bearer():
    req=SimpleNamespace(headers={})
    assert await registration_routes._protect_test_edition(None,req,'MIIH_UPCOMING') is None
