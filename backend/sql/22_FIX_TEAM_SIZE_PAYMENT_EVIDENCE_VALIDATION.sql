-- Align submission validation with payment_rule_for_team_size().
-- Requires 20_OPTIONAL_TEAM_SIZE_PAYMENT_PRICING.sql, which is already applied.
-- This is a complete replacement; migration 21 is not required.
-- This migration changes validation only; it does not edit pricing settings,
-- Razorpay links, payment records, or payment status.
BEGIN;

CREATE OR REPLACE FUNCTION public.miih_submission_errors(p_registration_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE
  r public.team_registrations%ROWTYPE;
  e public.hackathon_editions%ROWTYPE;
  ps public.payment_settings%ROWTYPE;
  v_question RECORD; v_member RECORD; v_answer RECORD;
  v_total INT; v_leaders INT; v_min INT; v_max INT;
  v_answered BOOLEAN; v_error JSONB := '[]'::jsonb;
  v_applicable_fee NUMERIC;
  v_pricing_invalid BOOLEAN;
  v_payment_record public.payment_submissions%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.team_registrations WHERE id=p_registration_id;
  IF NOT FOUND THEN RETURN jsonb_build_array('Registration not found'); END IF;
  SELECT * INTO e FROM public.hackathon_editions WHERE id=r.edition_id;
  IF e.status <> 'OPEN' OR NOT e.is_published THEN
    v_error := v_error || jsonb_build_array('Hackathon registration is not open');
  END IF;
  IF e.registration_opens_at IS NOT NULL AND now() < e.registration_opens_at OR
     e.registration_closes_at IS NOT NULL AND now() > e.registration_closes_at THEN
    v_error := v_error || jsonb_build_array('Registration is outside the available time window');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.form_versions f WHERE f.id=r.form_version_id AND f.edition_id=r.edition_id AND f.status='PUBLISHED') THEN
    v_error := v_error || jsonb_build_array('Form version is not published for this hackathon');
  END IF;
  SELECT count(*), count(*) FILTER (WHERE role='LEADER') INTO v_total, v_leaders
    FROM public.team_members WHERE registration_id=r.id;
  v_min := COALESCE((r.team_size_rules_snapshot->>'min_team_size')::INT,e.min_team_size);
  v_max := COALESCE((r.team_size_rules_snapshot->>'max_team_size')::INT,e.max_team_size);
  IF v_total NOT BETWEEN v_min AND v_max THEN
    v_error := v_error || jsonb_build_array(format('Team size must be between %s and %s',v_min,v_max));
  END IF;
  IF v_leaders<>1 THEN v_error:=v_error || jsonb_build_array('Exactly one team leader is required'); END IF;
  IF r.domain_id IS NULL AND EXISTS (
    SELECT 1 FROM public.form_questions q JOIN public.form_sections s ON s.id=q.section_id
    WHERE s.form_version_id=r.form_version_id AND q.field_key='team_domain' AND q.is_required AND q.is_active
  ) THEN v_error:=v_error || jsonb_build_array('Select a domain'); END IF;
  IF r.domain_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.edition_domains d JOIN public.domains dom ON dom.id=d.domain_id
    WHERE d.edition_id=r.edition_id AND d.domain_id=r.domain_id AND d.is_enabled AND dom.is_active
  ) THEN v_error:=v_error || jsonb_build_array('Selected domain is not enabled'); END IF;

  -- Canonical fields must agree with the answers captured in the versioned form.
  IF EXISTS (SELECT 1 FROM public.form_questions q JOIN public.form_sections s ON s.id=q.section_id
             WHERE s.form_version_id=r.form_version_id AND q.field_key='team_name' AND q.is_required AND q.is_active)
     AND nullif(trim(r.team_name),'') IS NULL THEN
    v_error:=v_error || jsonb_build_array('Team name is required');
  END IF;
  IF EXISTS (SELECT 1 FROM public.form_questions q JOIN public.form_sections s ON s.id=q.section_id
             WHERE s.form_version_id=r.form_version_id AND q.field_key='investor_pitch_interest' AND q.is_required AND q.is_active)
     AND r.investor_pitch_interest IS NULL THEN
    v_error:=v_error || jsonb_build_array('Investor pitch interest needs a Yes/No answer');
  END IF;

  -- payment_submissions is authoritative; legacy payment answers remain mirrors.
  FOR v_question IN SELECT fq.* FROM public.form_questions fq
    JOIN public.form_sections fs ON fs.id=fq.section_id
    WHERE fs.form_version_id=r.form_version_id AND fs.is_active AND fq.is_active AND fq.is_required
      AND fq.field_key NOT IN ('payment_transaction_id','payment_proof')
    ORDER BY fs.display_order,fq.display_order
  LOOP
    IF v_question.visibility_rules->>'only_if_pitch_interest' = 'true' AND r.investor_pitch_interest IS DISTINCT FROM TRUE THEN CONTINUE; END IF;
    IF v_question.input_type='DERIVED' THEN CONTINUE; END IF;
    IF v_question.answer_scope IN ('TEAM','PITCH') THEN
      SELECT fa.* INTO v_answer FROM public.form_answers fa WHERE fa.registration_id=r.id
        AND fa.question_id=v_question.id AND fa.team_member_id IS NULL;
      v_answered := FOUND AND (v_answer.uploaded_file_id IS NOT NULL OR
          (v_answer.answer_json IS NOT NULL AND v_answer.answer_json NOT IN ('null'::jsonb,'""'::jsonb,'[]'::jsonb)));
      IF NOT v_answered THEN v_error:=v_error || jsonb_build_array(v_question.field_key); END IF;
    ELSE
      FOR v_member IN SELECT id,role FROM public.team_members WHERE registration_id=r.id
        AND (v_question.answer_scope='MEMBER' OR role='LEADER')
      LOOP
        SELECT fa.* INTO v_answer FROM public.form_answers fa WHERE fa.registration_id=r.id
          AND fa.question_id=v_question.id AND fa.team_member_id=v_member.id;
        v_answered := FOUND AND (v_answer.uploaded_file_id IS NOT NULL OR
            (v_answer.answer_json IS NOT NULL AND v_answer.answer_json NOT IN ('null'::jsonb,'""'::jsonb,'[]'::jsonb)));
        IF NOT v_answered THEN v_error:=v_error || jsonb_build_array(v_question.field_key || ':' || v_member.id::text); END IF;
      END LOOP;
    END IF;
  END LOOP;

  -- A participant must accept the actual event terms; media and promotional communications
  -- may be declined, but when configured required the user must select yes OR no.
  IF EXISTS (SELECT 1 FROM public.form_questions q JOIN public.form_sections s ON s.id=q.section_id
    WHERE s.form_version_id=r.form_version_id AND q.field_key='terms_consent' AND q.is_active) THEN
    IF EXISTS (SELECT 1 FROM public.team_members tm WHERE tm.registration_id=r.id AND NOT EXISTS (
       SELECT 1 FROM public.participant_consents pc JOIN public.form_questions q ON q.id=pc.question_id
       WHERE pc.member_id=tm.id AND q.field_key='terms_consent' AND pc.response=TRUE
    )) THEN v_error:=v_error || jsonb_build_array('All members must accept participant terms'); END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.payment_settings cfg WHERE cfg.edition_id=r.edition_id AND cfg.is_active) THEN
    v_error:=v_error || jsonb_build_array('Admin has not activated payment configuration');
  END IF;
  IF r.payment_setting_id IS NOT NULL THEN
    SELECT * INTO ps FROM public.payment_settings WHERE id=r.payment_setting_id AND edition_id=r.edition_id;
    IF NOT FOUND THEN
      v_error:=v_error || jsonb_build_array('Invalid team payment setting');
    ELSIF ps.payment_required THEN
      v_applicable_fee := NULL;
      v_pricing_invalid := FALSE;

      IF ps.team_size_pricing IS NULL OR ps.team_size_pricing='[]'::jsonb THEN
        v_applicable_fee := ps.fee_amount;
      ELSIF jsonb_typeof(ps.team_size_pricing) IS DISTINCT FROM 'array' THEN
        v_pricing_invalid := TRUE;
      ELSE
        -- Match Python normalization: every configured rule must be valid and
        -- thresholds are lower bounds, with the highest matching threshold used.
        IF EXISTS (
          SELECT 1
          FROM jsonb_array_elements(ps.team_size_pricing) AS tier(value)
          WHERE jsonb_typeof(tier.value) IS DISTINCT FROM 'object'
             OR jsonb_typeof(tier.value->'min_members') IS DISTINCT FROM 'number'
             OR COALESCE(tier.value->>'min_members','') !~ '^[1-9][0-9]*$'
             OR jsonb_typeof(tier.value->'fee_amount') IS DISTINCT FROM 'number'
             OR COALESCE(tier.value->>'fee_amount','') !~ '^[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?$'
             OR CASE
                  WHEN COALESCE(tier.value->>'fee_amount','') ~ '^[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?$'
                  THEN (tier.value->>'fee_amount')::NUMERIC <= 0
                    OR (tier.value->>'fee_amount')::NUMERIC > 1.7976931348623157e308::NUMERIC
                  ELSE TRUE
                END
             OR jsonb_typeof(tier.value->'razorpay_payment_url') IS DISTINCT FROM 'string'
             OR btrim(COALESCE(tier.value->>'razorpay_payment_url',''))=''
        ) OR EXISTS (
          SELECT 1
          FROM jsonb_array_elements(ps.team_size_pricing) AS tier(value)
          GROUP BY tier.value->>'min_members'
          HAVING count(*)>1
        ) THEN
          v_pricing_invalid := TRUE;
        ELSE
          SELECT (tier.value->>'fee_amount')::NUMERIC INTO v_applicable_fee
          FROM jsonb_array_elements(ps.team_size_pricing) AS tier(value)
          WHERE (tier.value->>'min_members')::NUMERIC<=v_total
          ORDER BY (tier.value->>'min_members')::NUMERIC DESC
          LIMIT 1;
          IF NOT FOUND THEN
            v_error:=v_error || jsonb_build_array(
              format('Payment is not configured for a team of %s members',v_total));
          END IF;
        END IF;
      END IF;

      IF v_pricing_invalid THEN
        v_error:=v_error || jsonb_build_array('Payment pricing configuration is invalid');
      ELSIF v_applicable_fee IS NOT NULL AND v_applicable_fee<=0 THEN
        v_error:=v_error || jsonb_build_array('Payment pricing configuration is invalid');
      ELSIF v_applicable_fee IS NOT NULL THEN
        SELECT p.* INTO v_payment_record
        FROM public.payment_submissions p
        WHERE p.registration_id=r.id AND p.payment_setting_id=ps.id
        ORDER BY p.submitted_at DESC,p.created_at DESC,p.id DESC
        LIMIT 1;

        IF NOT FOUND
           OR (v_payment_record.status IS DISTINCT FROM 'PENDING'
               AND v_payment_record.status IS DISTINCT FROM 'VERIFIED')
           OR nullif(btrim(v_payment_record.transaction_id),'') IS NULL THEN
          v_error:=v_error || jsonb_build_array('Payment transaction and screenshot are required');
        ELSIF v_payment_record.claimed_amount IS DISTINCT FROM v_applicable_fee
           OR v_payment_record.currency IS DISTINCT FROM ps.currency THEN
          v_error:=v_error || jsonb_build_array('Payment amount does not match the configured team-size fee');
        ELSIF ps.proof_required AND NOT EXISTS (
          SELECT 1 FROM public.file_assets fa
          WHERE fa.id=v_payment_record.proof_file_id
            AND fa.registration_id=r.id
            AND fa.storage_bucket='miih-registration-private'
            AND fa.is_private IS TRUE
            AND fa.mime_type IN ('image/jpeg','image/png','image/webp')
        ) THEN
          v_error:=v_error || jsonb_build_array('Payment transaction and screenshot are required');
        END IF;
      END IF;
    END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM public.payment_settings p WHERE p.edition_id=r.edition_id AND p.is_active AND p.payment_required) THEN
      v_error:=v_error || jsonb_build_array('Payment setup missing');
    END IF;
  END IF;
  RETURN v_error;
END $function$;

DO $verify$
DECLARE
  v_definition TEXT;
BEGIN
  v_definition:=pg_get_functiondef(
    'public.miih_submission_errors(uuid)'::regprocedure);
  IF position('team_size_pricing' IN v_definition)=0
     OR position('min_members' IN v_definition)=0
     OR position('<=v_total' IN v_definition)=0
     OR position('v_payment_record.claimed_amount IS DISTINCT FROM v_applicable_fee' IN v_definition)=0
     OR position('v_applicable_fee := ps.fee_amount' IN v_definition)=0
     OR position('ORDER BY p.submitted_at DESC,p.created_at DESC,p.id DESC' IN v_definition)=0 THEN
    RAISE EXCEPTION 'Payment validator verification failed; migration 22 was not committed';
  END IF;
END
$verify$;

COMMIT;
