# Database scripts — run order

The files in this folder are not numbered and several overlap. This is the
order that produces a correct database. Everything here is idempotent unless
noted, so re-running in this order is safe.

## Fresh Supabase project

| # | File | What it does |
|---|---|---|
| 1 | `full_schema.sql` | Tables, base RLS, auth trigger, rubric seed data |
| 2 | `peer_assessments.sql` | Peer & self assessment table |
| 3 | `project_votes_and_leaderboard.sql` | Voting + the leaderboard view |
| 4 | `02_ai_precheck_usage.sql` | AI pre-check counter |
| 5 | `add_project_classification.sql` | Teacher expertise + recommendations |
| 6 | `add_logbook_photo.sql`, `add_presentation_url.sql`, `add_project_documents_jsonb.sql`, `add_c5_questions_languages.sql`, `add_ai_plagiarism_*.sql` | Column additions |
| 7 | `rls_and_triggers.sql` | Hardened RLS for the ten core tables |
| 8 | `fix_security_issues.sql` | `security_invoker` on the leaderboard view, fixed `search_path` |
| 9 | `add_admin_role.sql` | Admin flag, `is_admin()`, audit log — **edit Section 7 first** |
| 10 | `harden_security.sql` | Audit fixes: scoped policies, `app_settings` |
| 11 | `fix_silent_rls_failures.sql` | Missing peer-assessment UPDATE policy, C1 reset trigger, re-runnable storage policies |
| 12 | `harden_links_and_storage.sql` | Rejects non-http(s) links at write time; scopes logbook photos to the owning group |
| 13 | `teacher_expertise_and_assignments.sql` | Admin-editable teacher subjects, `project_assignments`, teacher-only recommendation policies |
| 14 | `fix_missing_themes_2026_2027.sql` | Themes for the **current** academic year — without this no grade can submit a project |
| 15 | `teacher_profile_1_columns.sql` -> `_2_triggers` -> `_3_save_rpc` -> `_4_policy_check` | Teacher self-service profile (subjects, grades, WhatsApp) + the assessor's name on every mark. **Four files, run in order.** |
| 16 | `teacher_role_1_column.sql` -> `_2_save_rpc` -> `_3_check` | A teaching / non-teaching flag, so staff who do not teach are not asked for subjects or grade levels. **Three files, run in order.** |
| 17 | `group_activity_1_table.sql` -> `_2_project_triggers` -> `_3_logbook_triggers` | The group activity log: who in each group did what. **Three files, run in order.** |
| 18 | `subject_rubrics_1_weights.sql` -> `_2_english` -> `_3_indonesian` -> `_4_check` | Criterion weights (admin-only) and the English / Bahasa Indonesia rubrics. **Four files, run in order.** |
| 19 | `science_rubrics_1_seed.sql` -> `_2_check` | The Science rubrics (Writing, Presentation). Needs **18**. **Two files, run in order.** |
| 20 | `science_additional_1_rubrics.sql` -> `_2_check` | A second Science team's copies, `SCI-ADD-WRT` and `SCI-ADD-PRS`, for grades 7-9 only. Needs **19**. **Two files, run in order.** |

## Existing database

Run **9**, **10**, **11**, **12**, **13**, **14**, **15**'s four parts, then
**16**'s and **17**'s three parts, then **18**'s four parts, then **19**'s and
**20**'s two parts, in order. All are safe to re-run.

**20 adds a second set of Science rubrics for grades 7-9.** Another team of
teachers scores the same grade 7-9 groups with the Science rubrics, separately
from the first team, so their marks go in copies of their own: Science Writing
(Additional) (`SCI-ADD-WRT`) and Science Presentation (Additional)
(`SCI-ADD-PRS`). Each copy has the same indikator, level texts and weights as
`SCI-WRT` / `SCI-PRS` had when part 1 ran; after that the two are separate, and
a weight changed on one does not change the other. AI auto-assess treats them
exactly like the originals. Part 1 also adds `assessment_categories.grade_levels`:
the copies are set to grades 7, 8, 9, so the Assess, Student Score and Analytics
screens and the students' own results only offer them in those grades, and the
database refuses a mark for them from any other grade. Every other rubric has no
grade_levels and shows in every grade, as before. `SCI-WRT` and `SCI-PRS` are
only read, never changed: their criteria, weights and marks stay as they are.
Part 2 checks the copies match their originals and are limited to grades 7-9;
you should see `ADDITIONAL SCIENCE RUBRICS READY`.

**19 adds the Science rubrics.** Two rubrics from the school's Science content
rubrics (kelas 7-9), for science teachers: Science Writing (`SCI-WRT`, semester
1: poster in grade 7, infografis in grade 8, scientific paper in grade 9) and
Science Presentation (`SCI-PRS`, semester 2: presentation, with the
product/prototype in grades 8 and 9). Each has ten indikator scored 1-4, with
the documents' text in Bahasa Indonesia and the English name in brackets. They
score the science content and scientific reasoning only, not how the product
looks or how it is engineered. Like the English and Bahasa Indonesia rubrics
they open once C1 is approved, can be used in any order, any teacher can use
them, and they show for every grade.

Both documents score as `(total / 40) x 100`, so the ten indikator count 10%
each and no weights are stored; an admin can still set some in **Admin ->
Rubric Weights**. AI auto-assess has a Science prompt of its own that writes its
feedback in Bahasa Indonesia, follows the documents' rules (count first; between
two levels take the lower) and leaves the Presentation's *Pertahanan Ilmiah &
Tanya Jawab* for the teacher, as well as anything the project document does not
show. Part 1 refuses to run before **18**, and never touches a rubric that
already has criteria. Part 2 checks both rubrics landed with their ten
indikator; you should see `SCIENCE RUBRICS READY`.

**18 adds the subject rubrics and rubric weights.** Four rubrics for subjects
outside STEAM: English Infographic (`ENG-INF`), English Presentation
(`ENG-PRS`), Bahasa Indonesia Infografis (`IND-INF`) and Bahasa Indonesia
Presentasi (`IND-PRS`), each scored per group on a 1-4 scale, with the text of
the school's rubric documents. They are not part of the C1-C5 sequence: like
BCM, each opens once the group's C1 is scored and the project approved, and
they can then be used in any order.

Each criterion can carry a weight, its share of the rubric's score in percent
(`rubric_indicators.weight`). Empty means equal share, and a rubric uses its
weights only when every criterion has one, so C1-C5, BCM and any rubric nobody
has weighted score exactly as before. The English rubrics and BI Presentasi
come with the weights from their documents; the BI Infografis document lists
none, so its five criteria count 20% each. A score is
`sum(score / 4 x weight)`: English Infographic levels 3, 4, 3, 3, 2 give 76.25.

Weights are changed in **Admin -> Rubric Weights**, which saves through
`set_rubric_weights()` (admin-only, must total 100, audited). Every teacher can
write the rubric tables, so a trigger also refuses a weight change from anyone
but an admin; the SQL editor is not affected. Parts 2 and 3 never touch a
rubric that already has criteria, so re-running them cannot undo an admin's
weights. The old empty `ENG` and `IND` categories from `full_schema.sql` are
turned into `ENG-INF` and `IND-INF` rather than left beside them. Part 4 checks
everything landed and lists every rubric with its weights; you should see
`ALL 4 PARTS COMPLETE`.

**17 records who in a group did what.** Every member can submit the project,
write logbook entries and change the document links, and nothing recorded which
of them did it. `group_activity_log` gets one row per action, readable by that
group and by any teacher.

It is written by database triggers rather than from the browser, and that is
deliberate: a trigger cannot be forgotten when a new write site is added or
skipped by a client, and because the table has **no INSERT, UPDATE or DELETE
policy at all**, nobody can forge an entry or erase one -- the trigger functions
are `SECURITY DEFINER` and bypass RLS. The log is append-only even for admins
through the app.

Peer assessments record only that one was completed, never who it was about: the
tab promises students theirs are confidential, and naming the subject in a log
the whole group reads would break that. The log starts empty and fills from the
moment you run it; it cannot be backfilled, because the history of who did what
was never stored.

**16 makes subjects and grades conditional.** Not everyone with portal access
teaches: office staff, a librarian, a counsellor, a head who only reads the
dashboards. The onboarding form demanded subjects and grade levels from
everybody, which those people could not satisfy. `teaching_role` on
`teacher_emails` and `profiles` is `'teaching'` or `'non_teaching'`, and
`save_teacher_profile()` requires subjects and grades only for the former --
for the latter it stores both empty, so a non-teaching account cannot carry
subjects that contradict it. Every existing row defaults to `'teaching'`, so
nobody already set up is re-prompted. Part 2 drops the 4-argument
`save_teacher_profile` and replaces it with a 5-argument one whose new argument
defaults to `'teaching'`, so a browser still running the previous deployment
keeps working while the new one rolls out.

**Why 15 is split into four files.** It began as one 368-line script and would
not apply: the Supabase SQL Editor truncated the paste at exactly line 150 --
confirmed twice, on two different versions of the file, both cut after line 150
at different byte offsets. A paste cut off inside a function body fails with
`unterminated dollar-quoted string`, and the line it names is where that body
*opens*, not where the text ran out, which makes it look like a syntax error
hundreds of lines from the real problem. Each part is now under 110 lines.
Part 4 ends by asserting every column, trigger and function parts 1-3 should
have created, and names any that are missing, so a skipped or truncated part
cannot leave the migration quietly half-applied. You should see
`ALL 4 PARTS COMPLETE` when it is done.

**14 is not optional, and it is the one that was missing.** `full_schema.sql`
seeds themes for `2025/2026` only, but `ACADEMIC_YEAR` in `src/lib/constants.ts`
is `2026/2027`. The current year's themes came from two scripts that were never
listed here — `seed_themes_2026_2027.sql` (grades 7-12) and
`override_themes_grade_10_11_12.sql` (grades 10-12 only) — so running the
override without the base seed left grades 7, 8 and 9 with no themes at all.
A grade with no themes has an empty theme dropdown, and submission refuses a
project with no theme, so that whole grade could not submit. This is what a
grade 7 student hit. Script 14 fills in any grade that has none and leaves
grades that already have themes untouched, so it is safe on a live database and
safe to re-run. It also adds the unique index on
`(theme_name, grade, academic_year)` that the theme seeds never had.

**15 gates the teacher portal until each teacher fills in their own details,**
and records who gave each mark. Two things to know before running it:

- Every teacher is shown a one-off form on their next sign-in and cannot reach
  the portal until they complete it: full name, subjects, grade levels and a
  WhatsApp number. Admins are gated too — the form is self-service, so nobody
  can be locked out. A teacher whose row an admin has already filled in
  completely is not gated, because `profile_completed_at` comes across on first
  login. To let a teacher through without the form, set
  `profile_completed_at = NOW()` on their `teacher_emails` row.
- `assessment_scores.assessed_by_name` is backfilled from the existing
  `assessed_by` reference wherever it was recorded. Marks older than that
  column keep a NULL and the UI shows "Not Recorded" — an honest gap rather
  than a guess. The name is stored on the score row rather than joined from
  `profiles` because RLS lets a student read only their own `profiles` row, so
  the student dashboard cannot resolve `assessed_by` to a name.

Writes go through `save_teacher_profile()`, a `SECURITY DEFINER` function, not a
table grant: `teacher_emails` carries `is_admin`, and RLS cannot restrict an
UPDATE to a column list. The function touches four columns for the caller's own
email and never `is_admin`.

**11 is not optional.** Without it, a student editing a peer assessment they
already submitted sees "Assessment saved successfully" and nothing is written —
PostgREST does not report an UPDATE that RLS refuses, it just matches no rows.
Since individual marks are weighted by peer assessment, that silently feeds
stale ratings into grades.

**12 closes two holes the audit found.** Students can write the project document,
presentation and additional-document links, and the logbook photo URL; the only
check was `startsWith('http')` in the browser, which anyone can skip by calling
Supabase directly. It also scopes the `logbook_photos` bucket, which previously
let any signed-in user delete any group's photos.

**13 is what unblocks project classification.** Teacher expertise had no screen
that wrote to it, and lived on `profiles`, which does not exist until a teacher
first signs in — so "No teachers have their subject expertise configured" could
not be fixed from inside the app. Expertise moves to `teacher_emails`, where
Admin → Teacher Access can edit it before anyone logs in, and becomes a list of
subject ids rather than free text. It also closes a hole: every student could
insert and delete rows in `project_teacher_recommendations`.

**No new script is needed for the admin academic-year switch.** `app_settings`,
its policies and its `academic_year` row all come from script **10**, which is
already in the list above. The app now reads that row instead of the constant
that used to live in `src/lib/constants.ts`, and Admin -> Academic Year writes
it. If the row is somehow absent the app falls back to `FALLBACK_ACADEMIC_YEAR`
in `src/lib/academic-year.ts` -- the value the constant held -- so behaviour is
unchanged until an admin sets it, and the first switch creates the row. To check
what is stored:

```sql
SELECT key, value, updated_at, updated_by FROM app_settings WHERE key = 'academic_year';
```

Before running 10, run its Section 0 pre-flight query and keep the output — it
tells you which of the two conflicting policy sets was live, which is worth
knowing if you ever need to explain the gap.

### Admin editing a teacher's profile

`teacher_profile_admin_edit.sql` -- one short file, safe to re-run. Admin ->
Teacher Access gains a **Profile** button that opens the same form the teacher
fills in, writing `teacher_emails` directly (the `save_teacher_profile` RPC is
scoped to the caller's own email by design).

The phone number is optional there, because an admin often will not have it.
Without it the record is saved but not marked complete, so the teacher is still
shown the form at sign-in with everything the admin entered pre-filled. **A
teacher needs only subjects and grade levels to count for project
classification**, so an admin can unblock a grade that has no teacher without
waiting for anyone to sign in.

The script itself moves the `assessed_by_name` refresh out of
`save_teacher_profile()` and into the sync trigger, so an admin correcting a
name also fixes the marks that teacher already gave -- which previously only
happened when the teacher saved their own profile.

## Checking a live database

`health_check_1_schema.sql` then `health_check_2_data.sql`. Both are read-only
and safe to run any time.

Part 1 reads only the system catalogs, never the new tables or columns, so it
runs even on a database where a migration did not land -- which is when you need
it. Every row should say OK; anything else names the script to re-run. Part 2
then reports the data state that decides whether people can actually work:
themes per grade, who still owes a profile, whether classification has anyone to
assign to. Run it only once part 1 is clean, or it will fail on a missing column
instead of telling you anything.

## Notes

- `rls_and_triggers.sql` drops and rebuilds policies for ten named tables. Its
  drop loop used to cover the whole `public` schema, which silently removed the
  policies from every table added later. It is scoped now — if you add a table
  to that file, add it to the list at the top too.
- `add_logbook_photo.sql` is **not** safe to re-run on its own: it creates four
  storage policies with no `DROP POLICY IF EXISTS`, so a second run aborts on
  the first one and skips everything after it. `fix_silent_rls_failures.sql`
  replaces those policies with idempotent, bucket-scoped versions — run that
  instead of re-running `add_logbook_photo.sql`.
- `seed_test_data.sql` is test data. Never run it against production.
- Rubric seeds (`seed_c1_rubric.sql` … `seed_c5_rubric.sql`,
  `revise_c2_c5_rubrics.sql`) delete and recreate the dimensions for their
  category. Running one after teachers have graded will cascade-delete the
  scores attached to those indicators.
