-- Additional Science rubrics, part 1 of 2. Safe to re-run.
-- Needs sql/science_rubrics_1_seed.sql (SCI-WRT and SCI-PRS must exist).
--
-- A second team of teachers scores the same grade 7-9 groups with the Science
-- rubrics, separately from the first team. Their marks need rubrics of their
-- own, so this makes a copy of each:
--   SCI-ADD-WRT  Science Writing (Additional)       copy of SCI-WRT
--   SCI-ADD-PRS  Science Presentation (Additional)  copy of SCI-PRS
-- Each copy has the same indikator, level texts and weights as the original
-- has right now. The copies are used in grades 7, 8 and 9 only; grades 10-12
-- never see them.
--
-- SCI-WRT and SCI-PRS are only read here, never changed: their criteria,
-- weights, grades and every mark already given stay exactly as they are.
-- Re-running never touches a copy that already has criteria.

-- 1. Which grades a rubric is used in. NULL means every grade, which is what
--    every existing rubric gets, so nothing else changes.
ALTER TABLE assessment_categories ADD COLUMN IF NOT EXISTS grade_levels TEXT[];

DO $do_grade_check$
BEGIN
    ALTER TABLE assessment_categories ADD CONSTRAINT assessment_categories_grade_levels_valid
        CHECK (grade_levels IS NULL OR grade_levels <@ ARRAY['7', '8', '9', '10', '11', '12']);
EXCEPTION WHEN duplicate_object THEN NULL;
END
$do_grade_check$;

COMMENT ON COLUMN assessment_categories.grade_levels IS
    'Grades the rubric is used in, e.g. {7,8,9}. NULL means every grade. See src/lib/rubric.ts rubricInGrade().';

-- 2. The copies.
DO $do_copy$
DECLARE
    v_pair   RECORD;
    v_src    assessment_categories%ROWTYPE;
    v_new    UUID;
    v_dim    RECORD;
    v_newdim UUID;
BEGIN
    FOR v_pair IN
        SELECT * FROM (VALUES
            (1, 'SCI-WRT', 'SCI-ADD-WRT', 'Science Writing (Additional)'),
            (2, 'SCI-PRS', 'SCI-ADD-PRS', 'Science Presentation (Additional)')
        ) AS p(n, src_code, new_code, new_name)
        ORDER BY n
    LOOP
        SELECT * INTO v_src FROM assessment_categories WHERE code = v_pair.src_code;
        IF NOT FOUND THEN
            RAISE EXCEPTION '% does not exist. Run sql/science_rubrics_1_seed.sql first.', v_pair.src_code;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM rubric_dimensions WHERE category_id = v_src.id) THEN
            RAISE EXCEPTION '% has no criteria to copy. Run sql/science_rubrics_1_seed.sql first.', v_pair.src_code;
        END IF;

        SELECT id INTO v_new FROM assessment_categories WHERE code = v_pair.new_code;
        IF v_new IS NULL THEN
            INSERT INTO assessment_categories (code, name, rubric_type, sort_order, grade_levels)
            VALUES (
                v_pair.new_code, v_pair.new_name, v_src.rubric_type,
                (SELECT COALESCE(max(sort_order), 0) + 1 FROM assessment_categories),
                ARRAY['7', '8', '9']
            )
            RETURNING id INTO v_new;
        ELSE
            -- Already made by an earlier run: keep it to grades 7-9.
            UPDATE assessment_categories SET grade_levels = ARRAY['7', '8', '9'] WHERE id = v_new;
        END IF;

        IF EXISTS (SELECT 1 FROM rubric_dimensions WHERE category_id = v_new) THEN
            RAISE NOTICE '%: already has criteria, left as it is', v_pair.new_code;
            CONTINUE;
        END IF;

        FOR v_dim IN
            SELECT * FROM rubric_dimensions WHERE category_id = v_src.id ORDER BY sort_order, created_at
        LOOP
            INSERT INTO rubric_dimensions (category_id, name, sort_order)
            VALUES (v_new, v_dim.name, v_dim.sort_order)
            RETURNING id INTO v_newdim;

            INSERT INTO rubric_indicators (dimension_id, description, criteria, weight, sort_order)
            SELECT v_newdim, i.description, i.criteria, i.weight, i.sort_order
              FROM rubric_indicators i
             WHERE i.dimension_id = v_dim.id
             ORDER BY i.sort_order, i.created_at;
        END LOOP;

        RAISE NOTICE '%: created from % (grades 7-9)', v_pair.new_code, v_pair.src_code;
    END LOOP;
END
$do_copy$;

-- 3. The app only offers a rubric in its grades. This makes the database
--    agree, so a mark for a grade a rubric is not used in is refused even if
--    it is sent some other way. Rubrics with no grade_levels are not checked.
CREATE OR REPLACE FUNCTION public.guard_score_grade()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn_guard_grade$
DECLARE
    v_levels TEXT[];
    v_code   TEXT;
    v_grade  TEXT;
BEGIN
    SELECT grade_levels, code INTO v_levels, v_code FROM assessment_categories WHERE id = NEW.category_id;
    IF v_levels IS NULL OR cardinality(v_levels) = 0 THEN
        RETURN NEW;
    END IF;

    -- Same rule as gradeOf() in src/lib/grade.ts: the digits before the dot.
    v_grade := regexp_replace(split_part(trim(NEW.class_name), '.', 1), '\D', '', 'g');
    IF v_grade = '' THEN
        RETURN NEW;
    END IF;
    v_grade := (v_grade::int)::text;

    IF NOT (v_grade = ANY (v_levels)) THEN
        RAISE EXCEPTION '% is used in grades % only, not grade %.',
            v_code, array_to_string(v_levels, ', '), v_grade
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END
$fn_guard_grade$;

DROP TRIGGER IF EXISTS guard_score_grade ON assessment_scores;
CREATE TRIGGER guard_score_grade
    BEFORE INSERT OR UPDATE OF class_name, category_id ON assessment_scores
    FOR EACH ROW EXECUTE FUNCTION public.guard_score_grade();

DO $do_done$ BEGIN RAISE NOTICE '== PART 1 OF 2 DONE: additional Science rubrics =='; END $do_done$;
