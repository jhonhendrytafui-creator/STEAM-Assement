-- Additional Science rubrics, part 2 of 2: check that part 1 landed. Read-only,
-- safe to re-run. If you do not see "ADDITIONAL SCIENCE RUBRICS READY", the
-- error says what is missing.

DO $do_additional_check$
DECLARE
    v_problems TEXT[] := '{}';
    v_pair     RECORD;
    v_src      UUID;
    v_new      UUID;
    v_levels   TEXT[];
    v_src_n    INT;
    v_new_n    INT;
    v_diff     INT;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_name = 'assessment_categories' AND column_name = 'grade_levels') THEN
        RAISE EXCEPTION 'Run sql/science_additional_1_rubrics.sql first.';
    END IF;

    FOR v_pair IN
        SELECT * FROM (VALUES ('SCI-WRT', 'SCI-ADD-WRT'), ('SCI-PRS', 'SCI-ADD-PRS')) AS p(src_code, new_code)
    LOOP
        SELECT id INTO v_src FROM assessment_categories WHERE code = v_pair.src_code;
        SELECT id, grade_levels INTO v_new, v_levels FROM assessment_categories WHERE code = v_pair.new_code;

        IF v_new IS NULL THEN
            v_problems := array_append(v_problems, format('%s does not exist', v_pair.new_code));
            CONTINUE;
        END IF;
        IF v_levels IS DISTINCT FROM ARRAY['7', '8', '9'] THEN
            v_problems := array_append(v_problems,
                format('%s is set to grades %s, not 7, 8, 9', v_pair.new_code, COALESCE(array_to_string(v_levels, ', '), 'all')));
        END IF;

        -- The originals stay in every grade.
        IF (SELECT grade_levels FROM assessment_categories WHERE id = v_src) IS NOT NULL THEN
            v_problems := array_append(v_problems, format('%s has been limited to some grades; it should show in every grade', v_pair.src_code));
        END IF;

        -- Same criteria, in the same order, with the same texts and weights.
        SELECT count(*) INTO v_src_n FROM rubric_indicators i JOIN rubric_dimensions d ON d.id = i.dimension_id WHERE d.category_id = v_src;
        SELECT count(*) INTO v_new_n FROM rubric_indicators i JOIN rubric_dimensions d ON d.id = i.dimension_id WHERE d.category_id = v_new;
        IF v_new_n = 0 THEN
            v_problems := array_append(v_problems, format('%s has no criteria', v_pair.new_code));
            CONTINUE;
        END IF;

        SELECT count(*) INTO v_diff FROM (
            (SELECT d.name, d.sort_order AS ds, i.description, i.criteria, i.weight, i.sort_order AS iso
               FROM rubric_indicators i JOIN rubric_dimensions d ON d.id = i.dimension_id WHERE d.category_id = v_src
             EXCEPT
             SELECT d.name, d.sort_order, i.description, i.criteria, i.weight, i.sort_order
               FROM rubric_indicators i JOIN rubric_dimensions d ON d.id = i.dimension_id WHERE d.category_id = v_new)
            UNION ALL
            (SELECT d.name, d.sort_order, i.description, i.criteria, i.weight, i.sort_order
               FROM rubric_indicators i JOIN rubric_dimensions d ON d.id = i.dimension_id WHERE d.category_id = v_new
             EXCEPT
             SELECT d.name, d.sort_order, i.description, i.criteria, i.weight, i.sort_order
               FROM rubric_indicators i JOIN rubric_dimensions d ON d.id = i.dimension_id WHERE d.category_id = v_src)
        ) x;
        IF v_src_n <> v_new_n OR v_diff > 0 THEN
            v_problems := array_append(v_problems,
                format('%s (%s criteria) differs from %s (%s criteria). If an admin changed a weight on purpose since the copy, this is expected.',
                       v_pair.new_code, v_new_n, v_pair.src_code, v_src_n));
        END IF;
    END LOOP;

    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'guard_score_grade' AND NOT tgisinternal) THEN
        v_problems := array_append(v_problems, 'the grade check on assessment_scores is missing');
    END IF;

    IF COALESCE(array_length(v_problems, 1), 0) > 0 THEN
        RAISE EXCEPTION 'Additional Science rubrics not ready -- %', array_to_string(v_problems, '; ');
    END IF;

    RAISE NOTICE '== ADDITIONAL SCIENCE RUBRICS READY ==';
    FOR v_pair IN
        SELECT c.code, c.name, COALESCE(array_to_string(c.grade_levels, ', '), 'all') AS grades,
               count(i.id) AS criteria,
               (SELECT count(*) FROM assessment_scores s WHERE s.category_id = c.id) AS marks
          FROM assessment_categories c
          LEFT JOIN rubric_dimensions d ON d.category_id = c.id
          LEFT JOIN rubric_indicators i ON i.dimension_id = d.id
         WHERE c.code IN ('SCI-WRT', 'SCI-PRS', 'SCI-ADD-WRT', 'SCI-ADD-PRS')
         GROUP BY c.id, c.code, c.name, c.grade_levels, c.sort_order
         ORDER BY c.sort_order
    LOOP
        RAISE NOTICE '%  %  (grades: %, % criteria, % marks)',
            rpad(v_pair.code, 12), rpad(v_pair.name, 34), v_pair.grades, v_pair.criteria, v_pair.marks;
    END LOOP;
END
$do_additional_check$;

-- END OF PART 2
