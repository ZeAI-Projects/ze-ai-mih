-- Versioned fix for authoritative payment evidence validation.
-- Review and back up the database before applying. Do not run automatically.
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

  -- Legacy payment questions are compatibility mirrors only. Payment evidence is
  -- authoritative in payment_submissions and is validated separately below.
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
    ELSE
      IF ps.payment_required THEN
        IF jsonb_array_length(COALESCE(ps.team_size_pricing,'[]'::jsonb))>0 THEN
          SELECT COALESCE((tier.value->>'fee_amount')::NUMERIC,0) INTO v_applicable_fee
          FROM jsonb_array_elements(ps.team_size_pricing) AS tier(value)
          WHERE COALESCE((tier.value->>'min_members')::INT,1)<=v_total
          ORDER BY (tier.value->>'min_members')::INT DESC LIMIT 1;
        ELSE
          v_applicable_fee:=ps.fee_amount;
        END IF;

        SELECT * INTO v_payment_record FROM public.payment_submissions
        WHERE registration_id=r.id AND payment_setting_id=ps.id
          AND status IN ('PENDING','VERIFIED')
        ORDER BY submitted_at DESC LIMIT 1;

        IF NOT FOUND OR char_length(btrim(v_payment_record.transaction_id))<4 THEN
          v_error:=v_error || jsonb_build_array('Payment transaction and screenshot are required');
        ELSE
          IF v_applicable_fee IS NULL OR v_applicable_fee<=0
             OR v_payment_record.claimed_amount<>v_applicable_fee
             OR v_payment_record.currency<>ps.currency THEN
            v_error:=v_error || jsonb_build_array('Payment amount does not match the configured team-size fee');
          END IF;
          IF ps.proof_required THEN
            IF v_payment_record.proof_file_id IS NULL OR NOT EXISTS (
              SELECT 1 FROM public.file_assets fa
              WHERE fa.id=v_payment_record.proof_file_id
                AND fa.registration_id=r.id
                AND fa.storage_bucket='miih-registration-private'
                AND fa.mime_type IN ('image/jpeg','image/png','image/webp')
            ) THEN v_error:=v_error || jsonb_build_array('Payment transaction and screenshot are required'); END IF;
          END IF;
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

COMMIT;
