'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
    ClipboardCheck, BookOpen, Link as LinkIcon, Star, FileText, Lock, Unlock,
    AlertTriangle, CheckCircle2, Clock, Sparkles, X, UserCheck, FileX
} from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { academicYear } from '@/lib/academic-year';
import { safeExternalUrl } from '@/lib/url';

import type { AssessmentCategory, RubricDimension, RubricIndicator, ProjectData, ToastType } from '@/lib/types';
import { parseAbstract, subjectLabel } from '@/lib/abstract';
import { summarizeAssessors, type AssessorSummary } from '@/lib/assessor';
import {
    effectiveWeights, hasCustomWeights, weightedScore, formatScore, formatWeight,
    maxScaleOf, rubricLock, groupRubrics, isSteamPhase, STEAM_PHASE_CODES,
    rubricInGrade, rubricsForGrade,
} from '@/lib/rubric';

/**
 * Where a group stands on one assessment category.
 *   not_submitted - no project at all, so there is nothing to mark
 *   pending       - submitted and waiting to be marked
 *   assessed      - marked (for C1, also decided)
 */
export type GroupAssessStatus = 'not_submitted' | 'pending' | 'assessed';

/**
 * Where one group stands on one category. Pure, so the rule can be read and
 * tested on its own rather than inferred from a fetch.
 *
 * @param projectStatus status of the group's latest project iteration, or null
 *                      when they have never submitted
 * @param hasScores     any saved score for this group in this category
 * @param isC1          C1 also requires an approval decision: scores alone
 *                      leave it outstanding, because the teacher has graded the
 *                      abstract but not yet said what happens to it
 */
export function deriveGroupStatus(
    projectStatus: string | null | undefined,
    hasScores: boolean,
    isC1: boolean,
): GroupAssessStatus {
    if (projectStatus == null) return 'not_submitted';
    if (!hasScores) return 'pending';
    if (isC1 && projectStatus === 'pending') return 'pending';
    return 'assessed';
}

const STATUS_BADGE: Record<GroupAssessStatus, { label: string; className: string }> = {
    not_submitted: {
        label: 'Not Submitted',
        className: 'bg-red-500/10 text-red-400 border-red-500/30 group-hover:bg-red-500/20',
    },
    pending: {
        label: 'Pending',
        className: 'bg-amber-500/10 text-amber-400 border-amber-500/30 group-hover:bg-amber-500/20',
    },
    assessed: {
        label: 'Assessed',
        className: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30 group-hover:bg-emerald-500/20',
    },
};
import { jsPDF } from 'jspdf';
import { Radar, RadarChart, PolarGrid, PolarAngleAxis, PolarRadiusAxis, ResponsiveContainer } from 'recharts';

interface AssessTabProps {
    allStudents: any[];
    assessmentCategories: AssessmentCategory[];
    rubricDimensions: RubricDimension[];
    rubricIndicators: RubricIndicator[];
    showToast: (message: string, type: ToastType) => void;
    onAssessmentSaved: (scores: any[], assessClass: string, assessGroup: number, assessCategory: string) => void;
    teacherProfile: any;
}

export default function AssessTab({
    allStudents,
    assessmentCategories,
    rubricDimensions,
    rubricIndicators,
    showToast,
    onAssessmentSaved,
    teacherProfile
}: AssessTabProps) {
    // Memoized: these scan the whole roster, which is thousands of rows, and
    // a fresh array each render also made availableAssessGroups unusable as an
    // effect dependency.
    const availableGrades = useMemo(
        () => Array.from(new Set(allStudents.map(s => String(s.class_name).split('.')[0]))).sort(),
        [allStudents],
    );

    const [assessGrade, setAssessGrade] = useState<string>('');
    const [assessClass, setAssessClass] = useState<string>('');
    const [assessGroup, setAssessGroup] = useState<string>('');
    const [assessCategory, setAssessCategory] = useState<string>('');
    // Where each group stands for the selected category, for the Quick
    // Navigation panel. "Pending" used to cover both a group that had submitted
    // and was waiting to be marked and one that had never submitted at all --
    // two very different things to a teacher deciding what to do next.
    const [groupStatusMap, setGroupStatusMap] = useState<Record<number, GroupAssessStatus>>({});
    const [groupCompletedCategories, setGroupCompletedCategories] = useState<Set<string>>(new Set());

    const [assessProject, setAssessProject] = useState<any>(null);
    const [currentScores, setCurrentScores] = useState<Record<string, number>>({});
    const [assessStatus, setAssessStatus] = useState<string>('');
    const [assessComment, setAssessComment] = useState<string>('');
    const [assessLogbooks, setAssessLogbooks] = useState<any[]>([]);
    const [c5Questions, setC5Questions] = useState<string>('');
    const [isGeneratingC5, setIsGeneratingC5] = useState(false);
    const [c5Language, setC5Language] = useState<'en' | 'id'>('en');
    const c5QuestionsCache = useRef<{ en: string; id: string }>({ en: '', id: '' });
    const [isSubmittingScore, setIsSubmittingScore] = useState(false);
    const [isAutoAssessing, setIsAutoAssessing] = useState(false);
    const [indicatorComments, setIndicatorComments] = useState<Record<string, string>>({});
    const [isAssessmentLocked, setIsAssessmentLocked] = useState(false);
    // Who marked the selected category already, when anyone has.
    const [existingAssessor, setExistingAssessor] = useState<AssessorSummary | null>(null);
    const [showUnlockConfirm, setShowUnlockConfirm] = useState(false);

    const availableAssessClasses = useMemo(
        () => Array.from(new Set(allStudents
            .filter(s => String(s.class_name).split('.')[0] === assessGrade)
            .map(s => s.class_name))).sort(),
        [allStudents, assessGrade],
    );
    // Only the rubrics used in the chosen grade (SCI-ADD-* are grades 7-9).
    const gradeRubrics = useMemo(
        () => rubricsForGrade(assessmentCategories, assessGrade),
        [assessmentCategories, assessGrade],
    );
    const availableAssessGroups = useMemo<number[]>(
        () => Array.from(new Set(allStudents
            .filter(s => s.class_name === assessClass)
            .map(s => s.group_number))).sort((a: number, b: number) => a - b),
        [allStudents, assessClass],
    );

    // Auto-select first group when class changes
    useEffect(() => {
        if (assessClass && availableAssessGroups.length > 0) {
            setAssessGroup(availableAssessGroups[0].toString());
        } else {
            setAssessGroup('');
        }
    }, [assessClass]);

    // Where every group in the class stands, when a class and category are chosen.
    useEffect(() => {
        const fetchGroupStatuses = async () => {
            if (!assessClass || !assessCategory) {
                setGroupStatusMap({});
                return;
            }

            // The project list is read for every category, not only C1: it is
            // what separates a group that has not submitted from one that is
            // waiting to be marked.
            const [{ data: scores }, { data: projs }] = await Promise.all([
                supabase
                    .from('assessment_scores')
                    .select('group_number')
                    .eq('class_name', assessClass)
                    .eq('category_id', assessCategory)
                    .eq('academic_year', academicYear()),
                supabase
                    .from('projects')
                    .select('group_number, status')
                    .eq('class_name', assessClass)
                    .eq('academic_year', academicYear())
                    .order('iteration', { ascending: false }),
            ]);

            // Latest iteration per group; the query is ordered so the first
            // row seen for a group is its newest.
            const latestStatus = new Map<number, string>();
            (projs ?? []).forEach(p => {
                if (!latestStatus.has(p.group_number)) latestStatus.set(p.group_number, p.status);
            });

            const scored = new Set<number>((scores ?? []).map(s => s.group_number));
            const currentCat = assessmentCategories.find(c => c.id === assessCategory);
            const isC1Category = currentCat?.code === 'C1';

            const map: Record<number, GroupAssessStatus> = {};
            for (const g of availableAssessGroups) {
                map[g] = deriveGroupStatus(
                    latestStatus.has(g) ? (latestStatus.get(g) ?? '') : null,
                    scored.has(g),
                    Boolean(isC1Category),
                );
            }
            setGroupStatusMap(map);
        };
        fetchGroupStatuses();
    }, [assessClass, assessCategory, supabase, assessmentCategories, availableAssessGroups]);

    useEffect(() => {
        const loadAssessData = async () => {
            if (!assessClass || !assessGroup || !assessCategory) {
                setAssessProject(null);
                setCurrentScores({});
                setAssessComment('');
                setAssessStatus('');
                setC5Questions('');
                return;
            }

            setCurrentScores({});
            setAssessComment('');
            setAssessStatus('');
            setAssessLogbooks([]);
            setC5Questions('');
            setIndicatorComments({});

            const { data: projs } = await supabase
                .from('projects')
                .select('*')
                .eq('class_name', assessClass)
                .eq('group_number', parseInt(assessGroup))
                .eq('academic_year', academicYear())
                .order('iteration', { ascending: false })
                .limit(1);
            const proj = projs && projs.length > 0 ? projs[0] : null;
            setAssessProject(proj);

            const { data: scores } = await supabase
                .from('assessment_scores')
                .select('indicator_id, score, teacher_comment, assessed_by_name, assessed_at')
                .eq('class_name', assessClass)
                .eq('group_number', parseInt(assessGroup))
                .eq('category_id', assessCategory)
                .eq('academic_year', academicYear());

            const { data: allGroupScores } = await supabase
                .from('assessment_scores')
                .select('category_id')
                .eq('class_name', assessClass)
                .eq('group_number', parseInt(assessGroup))
                .eq('academic_year', academicYear());

            if (allGroupScores) {
                setGroupCompletedCategories(new Set(allGroupScores.map(s => s.category_id)));
            } else {
                setGroupCompletedCategories(new Set());
            }

            const currentCat = assessmentCategories.find(c => c.id === assessCategory);
            const isC1Category = currentCat?.code === 'C1';

            // Who already marked this category, so a teacher picking up a
            // colleague's assessment can see whose work they are editing.
            setExistingAssessor(scores && scores.length > 0 ? summarizeAssessors(scores) : null);

            if (scores && scores.length > 0) {
                const scoreMap: Record<string, number> = {};
                scores.forEach(s => scoreMap[s.indicator_id] = s.score);
                setCurrentScores(scoreMap);

                const savedComment = scores.find(s => s.teacher_comment)?.teacher_comment || '';
                setAssessComment(savedComment);
                
                if (isC1Category && proj && proj.status === 'pending') {
                    setIsAssessmentLocked(false);
                } else {
                    setIsAssessmentLocked(true);
                }
            } else {
                setCurrentScores({});
                setAssessComment('');
                setIsAssessmentLocked(false);
            }

            if (isC1Category) {
                setAssessStatus(proj?.status !== 'pending' ? proj?.status : '');
            } else {
                setAssessStatus('');
            }

            if (currentCat?.code === 'C4') {
                const { data: logs } = await supabase
                    .from('logbooks')
                    .select('*')
                    .eq('class_name', assessClass)
                    .eq('group_number', parseInt(assessGroup))
                    .eq('academic_year', academicYear())
                    .order('entry_date', { ascending: true });
                if (logs) {
                    setAssessLogbooks(logs);
                }
            }

            if (currentCat?.code === 'C5' && proj) {
                const enQ = proj.c5_generated_questions_en || proj.c5_generated_questions || '';
                const idQ = proj.c5_generated_questions_id || '';
                c5QuestionsCache.current = { en: enQ, id: idQ };
                // Always default to English when switching projects
                setC5Language('en');
                setC5Questions(enQ);
            }
        };
        loadAssessData();
    }, [assessClass, assessGroup, assessCategory, supabase]);

    const handleAutoAssess = async () => {
        if (!assessProject || !assessCategory) return;
        setIsAutoAssessing(true);
        showToast('Gemini AI is analyzing the project...', 'info');

        try {
            const cat = assessmentCategories.find(c => c.id === assessCategory);
            const dims = rubricDimensions.filter(d => d.category_id === assessCategory);
            const inds = rubricIndicators.filter(i => dims.some(d => d.id === i.dimension_id));
            // Each criterion's share of the score, so the AI weighs the
            // criteria the way the rubric does (and knows when they are equal).
            const shares = effectiveWeights(inds);

            const response = await fetch('/api/ai-assess', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    project: assessProject,
                    categoryName: cat?.name || 'Unknown Category',
                    categoryCode: cat?.code,
                    indicators: inds.map(i => ({
                        id: i.id,
                        description: i.description,
                        criteria: i.criteria || {},
                        weight: Math.round((shares.get(i.id) ?? 0) * 10000) / 100,
                    })),
                    googleDocUrl: assessProject?.google_doc_url || null,
                    assessLogbooks: cat?.code === 'C4' ? assessLogbooks : undefined
                })
            });

            const data = await response.json();
            if (!response.ok) {
                throw new Error(data.error || 'Failed to auto-assess');
            }

            if (data.scores) setCurrentScores(data.scores);
            if (data.teacher_comment) setAssessComment(data.teacher_comment);
            if (data.suggested_status) setAssessStatus(data.suggested_status);
            if (data.indicator_comments) setIndicatorComments(data.indicator_comments);

            // The AI leaves blank what it cannot judge from text, such as
            // pronunciation or answers in a live Q&A.
            const leftBlank = inds.filter(i => data.scores?.[i.id] === undefined).length;
            if (leftBlank > 0) {
                showToast(`AI Assessment complete. ${leftBlank} criteria need your score: the AI could not judge them from the text.`, 'info');
            } else {
                showToast('AI Assessment complete! Please review.', 'success');
            }
        } catch (error: any) {
            showToast(error.message, 'error');
        } finally {
            setIsAutoAssessing(false);
        }
    };

    const handleGenerateC5Questions = async () => {
        if (!assessProject) return;
        setIsGeneratingC5(true);
        showToast(`Generating questions in ${c5Language === 'id' ? 'Bahasa Indonesia' : 'English'}...`, 'info');

        try {
            const response = await fetch('/api/generate-c5-questions', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ projectData: assessProject, language: c5Language })
            });

            const data = await response.json();
            if (!response.ok) {
                throw new Error(data.error || 'Failed to generate C5 context questions');
            }

            if (data.generatedQuestions) {
                c5QuestionsCache.current[c5Language] = data.generatedQuestions;
                setC5Questions(data.generatedQuestions);
                const dbColumn = c5Language === 'id' ? 'c5_generated_questions_id' : 'c5_generated_questions_en';
                const { error: dbError } = await supabase
                    .from('projects')
                    .update({ [dbColumn]: data.generatedQuestions })
                    .eq('id', assessProject.id);

                if (dbError) throw dbError;
                showToast('Q&A context generated & saved successfully!', 'success');
            }
        } catch (error: any) {
            showToast(error.message, 'error');
        } finally {
            setIsGeneratingC5(false);
        }
    };

    const handleC5LanguageSwitch = (lang: 'en' | 'id') => {
        setC5Language(lang);
        setC5Questions(c5QuestionsCache.current[lang]);
    };

    const submitAssessment = async () => {
        if (!assessClass || !assessGroup || !assessCategory || !teacherProfile) return;
        const selectedCat = assessmentCategories.find(c => c.id === assessCategory);
        const isC1Category = selectedCat?.code === 'C1';

        if (isC1Category && !assessStatus) {
            showToast('Please select an approval status before saving.', 'warning');
            return;
        }
        const groupNum = parseInt(assessGroup);

        const scoreEntries = Object.entries(currentScores).map(([indicatorId, score]) => ({
            class_name: assessClass,
            group_number: groupNum,
            academic_year: academicYear(),
            category_id: assessCategory,
            indicator_id: indicatorId,
            score: score,
            teacher_comment: indicatorComments[indicatorId] || assessComment || null,
            // Record who graded this, so a disputed mark can be traced back.
            // The name is stored next to the reference, not looked up from it:
            // RLS lets a student read only their own profiles row, so the
            // student dashboard cannot resolve assessed_by to a name.
            assessed_by: teacherProfile.id,
            assessed_by_name: teacherProfile.full_name?.trim() || teacherProfile.email,
            assessed_at: new Date().toISOString(),
        }));

        // Refuse to save an empty rubric. This check used to come after the
        // delete, so clicking Save on a blank form wiped a completed assessment
        // while showing only "No scores provided".
        if (scoreEntries.length === 0) {
            showToast('No scores provided. Please fill out the rubric.', 'warning');
            return;
        }

        // On a scale rubric every criterion needs a level: a blank one would
        // count as zero and pull the score down without anyone choosing that.
        // (A checklist item left unticked is a real "not met".)
        if (selectedCat?.rubric_type !== 'checklist') {
            const catDims = rubricDimensions.filter(d => d.category_id === assessCategory);
            const unscored = rubricIndicators.filter(i =>
                catDims.some(d => d.id === i.dimension_id) && !(currentScores[i.id] >= 1));
            if (unscored.length > 0) {
                showToast(`Score every criterion before saving (${unscored.length} left).`, 'warning');
                return;
            }
        }

        setIsSubmittingScore(true);

        {
            // Upsert on the (class_name, group_number, academic_year, indicator_id)
            // unique constraint. The old code deleted every existing score first
            // and inserted afterwards with no transaction between the two, so a
            // failed insert left the teacher with nothing at all.
            const { error } = await supabase
                .from('assessment_scores')
                .upsert(scoreEntries, { onConflict: 'class_name,group_number,academic_year,indicator_id' });
            if (error) {
                showToast('Failed to save assessment: ' + error.message, 'error');
            } else {
                // Only once the new scores are safely stored, drop any indicator
                // rows left over from a previous, longer version of this rubric.
                const savedIndicatorIds = scoreEntries.map(e => e.indicator_id);
                await supabase
                    .from('assessment_scores')
                    .delete()
                    .eq('class_name', assessClass)
                    .eq('group_number', groupNum)
                    .eq('category_id', assessCategory)
                    .eq('academic_year', academicYear())
                    .not('indicator_id', 'in', `(${savedIndicatorIds.join(',')})`);

                showToast('Assessment saved successfully!', 'success');
                setIsAssessmentLocked(true);
                // Optimistic, so the Quick Navigation badge flips without a
                // refetch. C1 counts as assessed only once a decision is also
                // recorded, which the update just below writes.
                setGroupStatusMap(prev => ({
                    ...prev,
                    [groupNum]: (isC1Category && (!assessStatus || assessStatus === 'pending'))
                        ? 'pending'
                        : 'assessed',
                }));
                
                onAssessmentSaved(scoreEntries, assessClass, groupNum, assessCategory);

                if (assessProject && isC1Category) {
                    await supabase.from('projects')
                        .update({
                            status: assessStatus,
                            teacher_comment: assessComment
                        })
                        .eq('id', assessProject.id);
                    setAssessProject({ ...assessProject, status: assessStatus, teacher_comment: assessComment });
                    
                    // Trigger AI classification in the background if approved
                    if (assessStatus === 'approved') {
                        supabase.auth.getSession().then(({ data: { session } }) => {
                            fetch('/api/ai-classify-project', {
                                method: 'POST',
                                headers: {
                                    'Content-Type': 'application/json',
                                    ...(session?.access_token ? { 'Authorization': `Bearer ${session.access_token}` } : {})
                                },
                                body: JSON.stringify({ projectId: assessProject.id })
                            }).catch(err => console.error('Failed to trigger AI classification:', err));
                        });
                    }
                }
            }
        }
        setIsSubmittingScore(false);
    };

    return (
        <div className="relative">
            {isAutoAssessing && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 backdrop-blur-[2px]">
                    <div className="bg-[#1a1811] border border-indigo-500/30 rounded-2xl p-8 flex flex-col items-center max-w-sm w-full mx-4 shadow-2xl">
                        <div className="w-16 h-16 border-4 border-indigo-500/30 border-t-indigo-500 rounded-full animate-spin mb-6"></div>
                        <h3 className="text-xl font-bold text-white mb-2 text-center">AI Auto-Assessment</h3>
                        <p className="text-slate-400 text-sm text-center">Please wait while Gemini is evaluating the project against the rubrics. This may take a few seconds...</p>
                    </div>
                </div>
            )}

            <div className="bg-[#1a1811] border border-amber-900/20 rounded-2xl p-6 sm:p-8 shadow-2xl">
                <h2 className="text-2xl font-bold text-white mb-6 flex items-center gap-3">
                    <ClipboardCheck className="text-amber-500" />
                    Project Assessment
                </h2>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-8 bg-[#1c1b14] border border-slate-800 rounded-xl p-4">
                    <div>
                        <label htmlFor="assess-tab-grade" className="block text-xs font-semibold text-slate-400 mb-1.5 uppercase">Grade</label>
                        <select
                            id="assess-tab-grade"
                            value={assessGrade}
                            onChange={(e) => {
                                const grade = e.target.value;
                                setAssessGrade(grade);
                                setAssessClass('');
                                setAssessGroup('');
                                // Drop a rubric the new grade does not use.
                                setAssessCategory(prev => {
                                    const cat = assessmentCategories.find(c => c.id === prev);
                                    return cat && rubricInGrade(cat, grade) ? prev : '';
                                });
                            }}
                            className="w-full bg-[#1a1811] border border-slate-800 rounded-lg py-2.5 px-3 text-sm text-slate-200 focus:outline-none focus:border-amber-500"
                        >
                            <option value="">Select Grade</option>
                            {availableGrades.map(g => <option key={g} value={g}>Grade {g}</option>)}
                        </select>
                    </div>
                    <div>
                        <label htmlFor="assess-tab-class" className="block text-xs font-semibold text-slate-400 mb-1.5 uppercase">Class</label>
                        <select
                            id="assess-tab-class"
                            value={assessClass}
                            onChange={(e) => { setAssessClass(e.target.value); }}
                            disabled={!assessGrade}
                            className="w-full bg-[#1a1811] border border-slate-800 rounded-lg py-2.5 px-3 text-sm text-slate-200 focus:outline-none focus:border-amber-500 disabled:opacity-50"
                        >
                            <option value="">Select Class</option>
                            {availableAssessClasses.map(c => <option key={c} value={c}>{c}</option>)}
                        </select>
                    </div>
                    <div>
                        <label htmlFor="assess-tab-assessment" className="block text-xs font-semibold text-slate-400 mb-1.5 uppercase">Assessment</label>
                        <select
                            id="assess-tab-assessment"
                            value={assessCategory}
                            onChange={(e) => setAssessCategory(e.target.value)}
                            className="w-full bg-[#1a1811] border border-slate-800 rounded-lg py-2.5 px-3 text-sm text-slate-200 focus:outline-none focus:border-amber-500"
                        >
                            <option value="">Select Assessment</option>
                            {(() => {
                                const { phases, others } = groupRubrics(gradeRubrics);
                                return (
                                    <>
                                        {phases.length > 0 && (
                                            <optgroup label="STEAM phases (in order)">
                                                {phases.map(c => <option key={c.id} value={c.id}>{c.code} - {c.name}</option>)}
                                            </optgroup>
                                        )}
                                        {others.length > 0 && (
                                            <optgroup label="Other rubrics (after C1 is approved)">
                                                {others.map(c => <option key={c.id} value={c.id}>{c.code} - {c.name}</option>)}
                                            </optgroup>
                                        )}
                                    </>
                                );
                            })()}
                        </select>
                    </div>
                </div>

                {assessClass && assessGroup && assessCategory ? (
                    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
                        <div className="xl:col-span-4 space-y-6">
                            <div className="bg-[#1c1b14] border border-slate-800 rounded-xl p-5 sticky top-24">
                                {(() => {
                                    const currentCat = assessmentCategories.find(c => c.id === assessCategory);
                                    const isC4 = currentCat?.code === 'C4';

                                    if (isC4) {
                                        return (
                                            <>
                                                <h3 className="font-bold text-white mb-4 border-b border-slate-800 pb-3 flex items-center gap-2">
                                                    <BookOpen className="w-5 h-5 text-amber-500" />
                                                    Logbook Entries
                                                </h3>
                                                {assessLogbooks && assessLogbooks.length > 0 ? (
                                                    <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-2 custom-scrollbar">
                                                        {assessLogbooks.map((log: any, idx: number) => (
                                                            <div key={idx} className="bg-[#1a1811] p-4 rounded-xl border border-slate-800/50 space-y-3">
                                                                <div className="flex justify-between items-start border-b border-slate-800/50 pb-2">
                                                                    <span className="text-xs font-bold text-amber-500">{new Date(log.entry_date).toLocaleDateString()}</span>
                                                                    <span className="text-[10px] text-slate-500 uppercase">{allStudents.find(s => s.email === log.student_email)?.full_name || log.student_email?.split('@')[0]}</span>
                                                                </div>
                                                                <div>
                                                                    <span className="text-[10px] text-slate-500 uppercase tracking-wider block mb-1">Task/Focus</span>
                                                                    <p className="text-xs text-slate-300 whitespace-pre-wrap leading-relaxed">{log.task}</p>
                                                                </div>
                                                                <div>
                                                                    <span className="text-[10px] text-slate-500 uppercase tracking-wider block mb-1">Result</span>
                                                                    <p className="text-xs text-slate-300 whitespace-pre-wrap leading-relaxed">{log.result}</p>
                                                                </div>
                                                                {log.feedback && (
                                                                    <div>
                                                                        <span className="text-[10px] text-slate-500 uppercase tracking-wider block mb-1">Feedback</span>
                                                                        <p className="text-xs text-slate-400 whitespace-pre-wrap italic">{log.feedback}</p>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        ))}
                                                    </div>
                                                ) : (
                                                    <div className="text-center py-8">
                                                        <BookOpen className="w-8 h-8 text-slate-500 mx-auto mb-3 opacity-50" />
                                                        <p className="text-sm text-slate-400">No logbooks found for this group.</p>
                                                    </div>
                                                )}
                                            </>
                                        );
                                    }

                                    return (
                                        <>
                                            <h3 className="font-bold text-white mb-4 border-b border-slate-800 pb-3">Project Info</h3>
                                            {assessProject ? (
                                                <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-2 custom-scrollbar">
                                                    <div>
                                                        <span className="text-xs uppercase text-slate-500 font-bold tracking-wider mb-2 block">Project Title</span>
                                                        <h4 className="text-xl font-bold text-white mb-4">{assessProject.title}</h4>

                                                        {/* AI Plagiarism Score Info */}
                                                        {assessProject.ai_plagiarism_score !== null && assessProject.ai_plagiarism_score !== undefined && (
                                                            <div className="bg-[#1c1b14] border border-slate-800 p-4 rounded-xl flex flex-col gap-2 mb-6 shadow-sm">
                                                                <div className="flex items-center justify-between">
                                                                    <span className="text-xs uppercase text-slate-500 font-bold block">AI Plagiarism Check</span>
                                                                    <span className="text-[10px] text-slate-500 font-mono">
                                                                        {assessProject.ai_plagiarism_checked_at ? new Date(assessProject.ai_plagiarism_checked_at).toLocaleDateString() : 'Unknown Date'}
                                                                    </span>
                                                                </div>
                                                                <p className="text-sm font-semibold">
                                                                    Estimated <span className={assessProject.ai_plagiarism_score > 50 ? 'text-red-400' : 'text-emerald-400'}>{assessProject.ai_plagiarism_score}%</span> AI Generated
                                                                </p>
                                                            </div>
                                                        )}
                                                    </div>

                                                    {assessProject.abstract && (() => {
                                                        const absData = parseAbstract(assessProject.abstract);
                                                        return (
                                                            <div className="space-y-4">
                                                                <div>
                                                                    <span className="text-xs text-slate-500 uppercase tracking-wider block mb-1">Problem</span>
                                                                    <p className="text-sm text-slate-300 bg-[#1a1811] p-3 rounded-lg border border-slate-800/50 italic leading-relaxed">
                                                                        &quot;{absData.problem || 'No description.'}&quot;
                                                                    </p>
                                                                </div>
                                                                <div>
                                                                    <span className="text-xs text-slate-500 uppercase tracking-wider block mb-1">Solution</span>
                                                                    <p className="text-sm text-slate-300 bg-[#1a1811] p-3 rounded-lg border border-slate-800/50 italic leading-relaxed">
                                                                        &quot;{absData.solution || 'No description.'}&quot;
                                                                    </p>
                                                                </div>
                                                                {absData.keyConcepts && absData.keyConcepts.length > 0 && (
                                                                    <div>
                                                                        <span className="text-xs text-slate-500 uppercase tracking-wider block mb-2">Subject Key Concepts</span>
                                                                        <div className="grid grid-cols-1 gap-3">
                                                                            {absData.keyConcepts.map((item: any, idx: number) => {
                                                                                return (
                                                                                    <div key={idx} className="bg-[#1a1811] border border-slate-800/50 p-3 rounded-lg flex flex-col gap-1.5">
                                                                                        <span className="inline-block self-start bg-amber-500/10 text-amber-500 border border-amber-500/20 px-2 py-1 rounded text-[10px] font-bold uppercase tracking-wider">{item.subject}</span>
                                                                                        <span className="text-sm text-slate-300 leading-snug">{item.concept || 'No concept provided'}</span>
                                                                                    </div>
                                                                                );
                                                                            })}
                                                                        </div>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        )
                                                    })()}

                                                    <div className="mt-4 space-y-3">
                                                        {assessProject.google_doc_url && (
                                                            <a href={safeExternalUrl(assessProject.google_doc_url) ?? undefined} target="_blank" rel="noopener noreferrer" className="flex items-center justify-center gap-2 w-full bg-blue-500/10 text-blue-400 border border-blue-500/20 py-2.5 px-4 rounded-lg hover:bg-blue-500/20 transition-colors text-sm font-semibold">
                                                                <LinkIcon className="w-4 h-4" /> Open Google Doc
                                                            </a>
                                                        )}

                                                        {assessProject.presentation_url && (
                                                            <a href={safeExternalUrl(assessProject.presentation_url) ?? undefined} target="_blank" rel="noopener noreferrer" className="flex items-center justify-center gap-2 w-full bg-purple-500/10 text-purple-400 border border-purple-500/20 py-2.5 px-4 rounded-lg hover:bg-purple-500/20 transition-colors text-sm font-semibold">
                                                                <Star className="w-4 h-4" /> View Canva Presentation
                                                            </a>
                                                        )}

                                                        {assessProject.additional_documents && assessProject.additional_documents.map((doc: any, i: number) => (
                                                            <a key={i} href={safeExternalUrl(doc.url) ?? undefined} target="_blank" rel="noopener noreferrer" className="flex items-center justify-center gap-2 w-full bg-amber-500/10 text-amber-500 border border-amber-500/20 py-2.5 px-4 rounded-lg hover:bg-amber-500/20 transition-colors text-sm font-semibold">
                                                                <LinkIcon className="w-4 h-4" /> View {doc.type}
                                                            </a>
                                                        ))}
                                                    </div>
                                                </div>
                                            ) : (
                                                <div className="text-center py-8">
                                                    <AlertTriangle className="w-8 h-8 text-slate-500 mx-auto mb-3" />
                                                    <p className="text-sm text-slate-400">No project submitted by this group yet.</p>
                                                </div>
                                            )}
                                        </>
                                    );
                                })()}
                            </div>
                        </div>

                        <div className="xl:col-span-6 space-y-6">
                            {(() => {
                                const cat = assessmentCategories.find(c => c.id === assessCategory);
                                const dims = rubricDimensions.filter(d => d.category_id === assessCategory);

                                // C1 first; then C2-C5 in order, and every other
                                // rubric in any order. See rubricLock.
                                const lock = rubricLock(cat, assessmentCategories, groupCompletedCategories, assessProject);

                                if (lock) {
                                    return (
                                        <div className="bg-[#1c1b14] border border-red-500/20 rounded-xl p-10 text-center text-red-400 shadow-xl">
                                            <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center mx-auto mb-4">
                                                <Lock className="w-8 h-8 text-red-500 opacity-90" />
                                            </div>
                                            <h3 className="text-xl font-bold text-slate-200 mb-2">Assessment Blocked</h3>
                                            <p className="text-slate-400 text-sm max-w-sm mx-auto leading-relaxed">
                                                {lock === 'c1-not-approved' ? (
                                                    <>C1 comes first. {cat?.code} opens once this group&apos;s C1 is scored and the project is set to <strong>Approved</strong>.</>
                                                ) : (
                                                    <>The STEAM phases are assessed in order. Complete {STEAM_PHASE_CODES.slice(1, STEAM_PHASE_CODES.indexOf(cat?.code as typeof STEAM_PHASE_CODES[number])).join(', ')} before {cat?.code}.</>
                                                )}
                                            </p>
                                            {lock === 'c1-not-approved' && cat && !isSteamPhase(cat.code) && (
                                                <p className="text-slate-500 text-xs max-w-sm mx-auto mt-3">
                                                    This rubric is not part of the C1-C5 sequence, so once C1 is approved it can be used at any time.
                                                </p>
                                            )}
                                        </div>
                                    );
                                }

                                if (dims.length === 0) {
                                    return (
                                        <div className="bg-amber-900/10 border border-amber-500/20 rounded-xl p-8 text-center text-amber-400">
                                            <FileText className="w-8 h-8 mx-auto mb-3 opacity-80" />
                                            <p>No rubric dimensions defined for this assessment.</p>
                                        </div>
                                    );
                                }

                                const isChecklist = cat?.rubric_type === 'checklist';
                                const maxScale = maxScaleOf(cat?.rubric_type);
                                const allInds = dims.flatMap(d => rubricIndicators.filter(i => i.dimension_id === d.id));
                                const shares = effectiveWeights(allInds);
                                const showWeights = hasCustomWeights(allInds);
                                const liveScore = weightedScore(allInds, currentScores, maxScale);

                                return (
                                    <div className="space-y-6">
                                        {existingAssessor && (
                                            <div className="bg-[#1c1b14] border border-slate-800 rounded-xl px-4 py-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                                                <span className="inline-flex items-center gap-1.5 text-slate-500">
                                                    <UserCheck className="w-3.5 h-3.5" />
                                                    Assessed by
                                                </span>
                                                <span className={existingAssessor.unknown ? 'text-slate-500 italic' : 'text-slate-300 font-semibold'}>
                                                    {existingAssessor.label}
                                                </span>
                                                {existingAssessor.lastAssessedAt && (
                                                    <span className="text-slate-500">
                                                        on {new Date(existingAssessor.lastAssessedAt).toLocaleString()}
                                                    </span>
                                                )}
                                                {existingAssessor.partial && (
                                                    <span className="text-slate-600">(some rows predate this being recorded)</span>
                                                )}
                                            </div>
                                        )}

                                        {allInds.length > 0 && (
                                            <div className="bg-[#1c1b14] border border-slate-800 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                                                <span className="text-xs text-slate-500">
                                                    {showWeights ? 'Weighted score' : 'Score'}
                                                    <span className="text-slate-600"> · {liveScore.scoredCount} of {allInds.length} criteria scored</span>
                                                </span>
                                                <span className="text-sm font-bold text-amber-400">
                                                    {formatScore(liveScore.percentage)} / 100
                                                    {!showWeights && (
                                                        <span className="text-xs font-semibold text-slate-500"> ({liveScore.points}/{liveScore.maxPoints} pts)</span>
                                                    )}
                                                </span>
                                            </div>
                                        )}

                                        {isAssessmentLocked && (
                                            <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                                                <div className="flex items-center gap-3">
                                                    <Lock className="w-5 h-5 text-amber-500 shrink-0" />
                                                    <div>
                                                        <p className="text-sm font-bold text-amber-400">Assessment Locked</p>
                                                        <p className="text-xs text-amber-500/70">This group has already been assessed. Unlock to modify scores.</p>
                                                    </div>
                                                </div>
                                                <div className="flex items-center gap-3 w-full sm:w-auto">
                                                    <button
                                                        onClick={() => setShowUnlockConfirm(true)}
                                                        className="flex flex-1 sm:flex-none items-center justify-center gap-2 bg-amber-500/20 hover:bg-amber-500/30 text-amber-400 border border-amber-500/40 px-4 py-2 rounded-lg text-sm font-semibold transition-all shrink-0"
                                                    >
                                                        <Unlock className="w-4 h-4" />
                                                        Unlock
                                                    </button>
                                                </div>
                                            </div>
                                        )}

                                        {showUnlockConfirm && (
                                            <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={() => setShowUnlockConfirm(false)}>
                                                <div className="bg-[#1c1b14] border border-amber-500/30 rounded-2xl p-6 max-w-md w-full mx-4 shadow-2xl" onClick={e => e.stopPropagation()}>
                                                    <div className="flex items-center gap-3 mb-4">
                                                        <div className="w-10 h-10 bg-amber-500/20 rounded-full flex items-center justify-center">
                                                            <AlertTriangle className="w-5 h-5 text-amber-500" />
                                                        </div>
                                                        <h3 className="text-lg font-bold text-white">Unlock Assessment?</h3>
                                                    </div>
                                                    <p className="text-sm text-slate-400 mb-6 leading-relaxed">
                                                        This group has already been assessed. Are you sure you want to unlock and modify the scores? The existing scores will remain until you save new ones.
                                                    </p>
                                                    <div className="flex justify-end gap-3">
                                                        <button
                                                            onClick={() => setShowUnlockConfirm(false)}
                                                            className="px-4 py-2 rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white transition-colors text-sm font-medium"
                                                        >
                                                            Cancel
                                                        </button>
                                                        <button
                                                            onClick={() => { setIsAssessmentLocked(false); setShowUnlockConfirm(false); }}
                                                            className="flex items-center gap-2 bg-amber-500 hover:bg-amber-400 text-[#1a1811] px-5 py-2 rounded-lg text-sm font-bold transition-all"
                                                        >
                                                            <Unlock className="w-4 h-4" />
                                                            Yes, Unlock
                                                        </button>
                                                    </div>
                                                </div>
                                            </div>
                                        )}

                                        {dims.map(dim => {
                                            const inds = rubricIndicators.filter(i => i.dimension_id === dim.id);
                                            return (
                                                <div key={dim.id} className="bg-[#1c1b14] border border-slate-800 rounded-xl shadow-lg">
                                                    <div className="bg-[#1a1811] border-b border-slate-800 rounded-t-xl px-5 py-3">
                                                        <h3 className="font-bold text-slate-200">{dim.name}</h3>
                                                    </div>
                                                    <div className="divide-y divide-slate-800/50">
                                                        {inds.map(ind => (
                                                            <div key={ind.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-[#1a1811]/50 transition-colors last:rounded-b-xl">
                                                                <p className="text-sm text-slate-400 flex-1">
                                                                    {ind.description}
                                                                    {showWeights && (
                                                                        <span className="ml-2 inline-block align-middle text-[10px] font-bold text-sky-300 bg-sky-500/10 border border-sky-500/30 rounded px-1.5 py-0.5" title="This criterion's share of the rubric's score">
                                                                            {formatWeight(shares.get(ind.id) ?? 0)}
                                                                        </span>
                                                                    )}
                                                                </p>
                                                                <div className="shrink-0 flex items-center justify-end">
                                                                    {isChecklist ? (
                                                                        <button
                                                                            onClick={() => !isAssessmentLocked && setCurrentScores(prev => ({ ...prev, [ind.id]: prev[ind.id] === 1 ? 0 : 1 }))}
                                                                            aria-pressed={currentScores[ind.id] === 1}
                                                                            aria-label={`Mark as met: ${ind.description}`}
                                                                            className={`w-10 h-10 rounded-lg flex items-center justify-center border transition-all ${currentScores[ind.id] === 1 ? 'bg-emerald-500/20 border-emerald-500 text-emerald-400' : 'bg-[#1a1811] border-slate-700 text-slate-600 hover:border-slate-500'}`}
                                                                        >
                                                                            {currentScores[ind.id] === 1
                                                                                ? <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
                                                                                : <X className="w-5 h-5" aria-hidden="true" />}
                                                                        </button>
                                                                    ) : (
                                                                        <div className="flex gap-1.5 p-1.5 bg-[#1a1811] border border-slate-800 rounded-lg">
                                                                            {Array.from({ length: maxScale }).map((_, i) => {
                                                                                const val = i + 1;
                                                                                const isSelected = currentScores[ind.id] === val;
                                                                                const tooltipText = ind.criteria?.[val.toString()] || undefined;

                                                                                return (
                                                                                    <div key={val} className="relative group inline-block">
                                                                                        <button
                                                                                            onClick={() => !isAssessmentLocked && setCurrentScores(prev => ({ ...prev, [ind.id]: val }))}
                                                                                            className={`w-10 h-10 rounded-md flex items-center justify-center font-bold text-sm transition-all relative ${isAssessmentLocked ? 'cursor-not-allowed opacity-60' : ''} ${isSelected ? 'bg-amber-500 text-[#1a1811] shadow-lg shadow-amber-500/20 translate-y-[-2px]' : 'bg-[#1c1b14] text-slate-500 hover:text-amber-400 hover:bg-[#25221b]'}`}
                                                                                            disabled={isAssessmentLocked}
                                                                                        >
                                                                                            {val}
                                                                                            {tooltipText && (
                                                                                                <div className="absolute -top-1 -right-1 w-3.5 h-3.5 bg-sky-500/20 border border-sky-500/50 text-sky-400 rounded-full flex items-center justify-center text-[9px] font-black shadow-sm">!</div>
                                                                                            )}
                                                                                        </button>
                                                                                        {tooltipText && (
                                                                                            <div className="absolute bottom-full right-0 sm:left-1/2 sm:-translate-x-1/2 mb-3 w-64 p-3 bg-slate-800 border border-slate-700 text-slate-300 text-xs rounded-xl shadow-2xl opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all z-50 pointer-events-none">
                                                                                                <div className="font-bold text-amber-400 mb-1.5 pb-1.5 border-b border-slate-700/50">Score: {val}</div>
                                                                                                <div className="leading-relaxed">{tooltipText}</div>
                                                                                                <div className="absolute top-full right-4 sm:left-1/2 sm:-translate-x-1/2 border-[5px] border-transparent border-t-slate-700"></div>
                                                                                            </div>
                                                                                        )}
                                                                                    </div>
                                                                                );
                                                                            })}
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        ))}
                                                    </div>
                                                </div>
                                            );
                                        })}

                                        {(() => {
                                            const selectedCat = assessmentCategories.find(c => c.id === assessCategory);
                                            const isC1Category = selectedCat?.code === 'C1';
                                            const isNoStatusCat = !isC1Category;
                                            return (
                                                <div className="bg-[#1c1b14] border border-amber-900/50 rounded-xl p-6 shadow-lg mt-8">
                                                    <h3 className="font-bold text-white mb-4 border-b border-slate-800 pb-3">
                                                        {isNoStatusCat ? 'Feedback & Comments' : 'Final Decision & Feedback'}
                                                    </h3>
                                                    <div className="space-y-5">
                                                        {!isNoStatusCat && (
                                                            <div>
                                                                <span className="block text-sm font-semibold text-slate-300 mb-3" id="assess-project-status">Project Status</span>
                                                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3" role="group" aria-labelledby="assess-project-status">
                                                                    {[
                                                                        { val: 'approved', label: 'Approved', color: 'emerald' },
                                                                        { val: 'revision', label: 'Needs Revision', color: 'amber' },
                                                                        { val: 'disapproved', label: 'Disapproved', color: 'red' }
                                                                    ].map(st => (
                                                                        <button
                                                                            key={st.val}
                                                                            onClick={() => setAssessStatus(st.val)}
                                                                            className={`py-2 px-3 rounded-lg border flex items-center justify-center gap-2 text-sm font-semibold transition-all ${assessStatus === st.val
                                                                                ? (st.color === 'emerald' ? 'bg-emerald-500/20 border-emerald-500 text-emerald-400' : st.color === 'amber' ? 'bg-amber-500/20 border-amber-500 text-amber-400' : 'bg-red-500/20 border-red-500 text-red-400')
                                                                                : 'bg-[#1a1811] border-slate-700 text-slate-500 hover:border-slate-500 hover:text-slate-300'
                                                                                }`}
                                                                        >
                                                                            {assessStatus === st.val && <CheckCircle2 className="w-4 h-4" />}
                                                                            {st.label}
                                                                        </button>
                                                                    ))}
                                                                </div>
                                                            </div>
                                                        )}
                                                        <div>
                                                            <label htmlFor="assess-tab-teacher-comment-feedback" className="block text-sm font-semibold text-slate-300 mb-2">Teacher Comment / Feedback</label>
                                                            <textarea
                                                                id="assess-tab-teacher-comment-feedback"
                                                                value={assessComment}
                                                                onChange={e => setAssessComment(e.target.value)}
                                                                rows={12}
                                                                placeholder="Leave constructive feedback for the group..."
                                                                className="w-full bg-[#1a1811] border border-slate-800 rounded-lg py-3 px-4 text-sm text-slate-200 focus:outline-none focus:border-amber-500 resize-none whitespace-pre-wrap"
                                                                disabled={isAssessmentLocked}
                                                            />
                                                        </div>
                                                    </div>
                                                </div>
                                            );
                                        })()}

                                        {cat?.code === 'C5' && (
                                            <div className="mt-6">
                                                {/* Language toggle — always visible in C5 */}
                                                <div className="flex items-center justify-between mb-4 flex-wrap gap-3">
                                                    <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Q&amp;A Language</span>
                                                    <div className="bg-[#1c1b14] border border-slate-800 rounded-xl p-1 flex gap-1">
                                                        {(['en', 'id'] as const).map(lang => (
                                                            <button
                                                                key={lang}
                                                                onClick={() => handleC5LanguageSwitch(lang)}
                                                                className={`px-4 py-1.5 rounded-lg text-sm font-bold transition-all ${c5Language === lang ? 'bg-amber-500 text-[#1a1811]' : 'text-slate-400 hover:text-amber-400 hover:bg-amber-900/20'}`}
                                                            >
                                                                {lang === 'en' ? '🇬🇧 English' : '🇮🇩 Indonesia'}
                                                            </button>
                                                        ))}
                                                    </div>
                                                </div>
                                            </div>
                                        )}

                                        {cat?.code === 'C5' && (c5Questions || isGeneratingC5) && (
                                            <div className="bg-[#1c1b14] border border-amber-500/30 rounded-xl p-6 shadow-lg">
                                                <div className="flex items-center gap-3 mb-4 border-b border-slate-800 pb-3">
                                                    <FileText className="w-5 h-5 text-amber-500" />
                                                    <h3 className="font-bold text-white">Generated Q&amp;A Context</h3>
                                                    <span className={`ml-auto text-xs font-bold px-2 py-0.5 rounded border ${c5Language === 'id' ? 'bg-red-500/10 text-red-400 border-red-500/20' : 'bg-blue-500/10 text-blue-400 border-blue-500/20'}`}>
                                                        {c5Language === 'id' ? '🇮🇩 Bahasa Indonesia' : '🇬🇧 English'}
                                                    </span>
                                                </div>
                                                {isGeneratingC5 ? (
                                                    <div className="flex items-center justify-center py-8 text-amber-500/70 space-x-2">
                                                        <div className="w-4 h-4 rounded-full border-2 border-amber-500/30 border-t-amber-500 animate-spin"></div>
                                                        <span className="text-sm font-medium">Analyzing project data & generating questions...</span>
                                                    </div>
                                                ) : (
                                                    <div className="space-y-6 max-h-[60vh] overflow-y-auto pr-2 custom-scrollbar">
                                                        {(() => {
                                                            if (!c5Questions) return null;
                                                            const parts = c5Questions.split(/(?=\n1\.\s)/);
                                                            const summary = parts[0]?.trim();
                                                            const questions = parts.length > 1 ? parts.slice(1).join('').trim() : '';
                                                            const questionsList = questions ? questions.split(/\n(?=\d+\.\s)/).map(q => q.trim()).filter(Boolean) : [];

                                                            return (
                                                                <>
                                                                    {summary && (
                                                                        <div className="bg-[#1a1811] border border-slate-800/50 p-4 rounded-xl">
                                                                            <p className="text-sm text-slate-300 leading-relaxed italic">{summary}</p>
                                                                        </div>
                                                                    )}

                                                                    {questionsList.length > 0 ? (
                                                                        <div className="grid grid-cols-1 gap-3">
                                                                            {questionsList.map((q, idx) => {
                                                                                const match = q.match(/^(\d+)\.\s*([\s\S]*)/);
                                                                                const num = match ? match[1] : (idx + 1).toString();
                                                                                const text = match ? match[2] : q;
                                                                                let category = '';
                                                                                let cleanText = text;
                                                                                const catMatch = text.match(/^\*\*(.*?)\*\*\s*([\s\S]*)/);
                                                                                if (catMatch) {
                                                                                    category = catMatch[1].replace(':', '').trim();
                                                                                    cleanText = catMatch[2].trim();
                                                                                }

                                                                                return (
                                                                                    <div key={idx} className="bg-gradient-to-br from-[#1c1b14] to-[#1a1811] border border-amber-500/20 hover:border-amber-500/40 p-4 rounded-xl shadow-sm transition-colors group relative overflow-hidden">
                                                                                        <div className="absolute top-0 left-0 w-1 h-full bg-amber-500/50 group-hover:bg-amber-500 transition-colors"></div>
                                                                                        <div className="flex items-start gap-4">
                                                                                            <div className="w-8 h-8 rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-500 flex items-center justify-center font-bold text-sm shrink-0">
                                                                                                {num}
                                                                                            </div>
                                                                                            <div className="flex-1 pt-1">
                                                                                                {category && (
                                                                                                    <span className="inline-block text-[10px] font-bold uppercase tracking-wider text-amber-500/80 mb-1.5">
                                                                                                        {category}
                                                                                                    </span>
                                                                                                )}
                                                                                                <p className="text-sm text-slate-200 leading-relaxed font-medium">
                                                                                                    {cleanText.replace(/\*\*/g, '')}
                                                                                                </p>
                                                                                            </div>
                                                                                        </div>
                                                                                    </div>
                                                                                );
                                                                            })}
                                                                        </div>
                                                                    ) : (
                                                                        <div className="text-sm text-slate-300 leading-relaxed whitespace-pre-wrap">
                                                                            {c5Questions}
                                                                        </div>
                                                                    )}
                                                                </>
                                                            );
                                                        })()}
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                        <div className="flex justify-end gap-3 pt-4">
                                            {cat?.code === 'C5' ? (
                                                <div className="flex flex-col items-end gap-1.5">
                                                    {cat?.code === 'C5' && !c5Questions && !isGeneratingC5 && (
                                                        <p className="text-xs text-slate-500 italic">
                                                            No {c5Language === 'id' ? 'Indonesian' : 'English'} questions generated yet.
                                                        </p>
                                                    )}
                                                    <button
                                                        onClick={handleGenerateC5Questions}
                                                        disabled={isGeneratingC5 || isSubmittingScore || isAssessmentLocked}
                                                        className="flex items-center gap-2 bg-[#1c1b14] border border-amber-500/30 text-amber-400 px-6 py-3.5 rounded-xl font-bold hover:bg-amber-900/20 hover:text-amber-300 transition-all shadow-xl shadow-amber-900/10 disabled:opacity-50 disabled:cursor-not-allowed"
                                                    >
                                                        {isGeneratingC5
                                                            ? 'Generating...'
                                                            : c5Questions
                                                                ? `Regenerate in ${c5Language === 'id' ? 'Indonesia' : 'English'}`
                                                                : `Generate in ${c5Language === 'id' ? 'Indonesia' : 'English'}`
                                                        }
                                                        {!isGeneratingC5 && <Sparkles className="w-5 h-5" />}
                                                    </button>
                                                </div>
                                            ) : (
                                                <button
                                                    onClick={handleAutoAssess}
                                                    disabled={isAutoAssessing || isSubmittingScore || isAssessmentLocked}
                                                    className="flex items-center gap-2 bg-[#1c1b2e] border border-indigo-500/30 text-indigo-400 px-6 py-3.5 rounded-xl font-bold hover:bg-indigo-900/40 hover:text-indigo-300 transition-all shadow-xl shadow-indigo-900/10 disabled:opacity-50 disabled:cursor-not-allowed"
                                                >
                                                    {isAutoAssessing ? 'AI is Thinking...' : 'Auto-Assess with Gemini'}
                                                    {!isAutoAssessing && <Sparkles className="w-5 h-5" />}
                                                </button>
                                            )}

                                            <button
                                                onClick={submitAssessment}
                                                disabled={isSubmittingScore || isAutoAssessing || isGeneratingC5 || isAssessmentLocked}
                                                className="flex items-center gap-2 bg-gradient-to-r from-amber-600 to-amber-500 text-[#1a1811] px-8 py-3.5 rounded-xl font-bold hover:from-amber-500 hover:to-amber-400 transition-all shadow-xl shadow-amber-900/20 disabled:opacity-50 disabled:cursor-not-allowed"
                                            >
                                                {isSubmittingScore ? 'Saving Assessment...' : 'Save Assessment'}
                                                {!isSubmittingScore && <CheckCircle2 className="w-5 h-5" />}
                                            </button>
                                        </div>
                                    </div>
                                );
                            })()}
                        </div>

                        <div className="xl:col-span-2 space-y-6">
                            <div className="bg-[#1c1b14] border border-slate-800 rounded-xl p-4 sticky top-24">
                                <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-3">Quick Navigation</h4>
                                <p className="text-sm font-bold text-white mb-3">Class {assessClass}</p>
                                <div className="flex flex-wrap gap-1.5 mb-4">
                                    {(['assessed', 'pending', 'not_submitted'] as GroupAssessStatus[]).map(st => {
                                        const n = availableAssessGroups.filter(
                                            g => (groupStatusMap[g] ?? 'pending') === st).length;
                                        if (n === 0) return null;
                                        return (
                                            <span
                                                key={st}
                                                className={`text-[10px] uppercase tracking-wider font-bold px-2 py-1 rounded border ${STATUS_BADGE[st].className}`}
                                            >
                                                {n} {STATUS_BADGE[st].label}
                                            </span>
                                        );
                                    })}
                                </div>
                                <div className="space-y-2 max-h-[60vh] overflow-y-auto pr-1">
                                    {availableAssessGroups.map(g => {
                                        const status = groupStatusMap[g] ?? 'pending';
                                        const badge = STATUS_BADGE[status];
                                        return (
                                            <button
                                                key={g}
                                                onClick={() => setAssessGroup(g.toString())}
                                                title={`Group ${g} — ${badge.label}`}
                                                className={`w-full text-left px-4 py-2.5 rounded-lg border transition-all text-sm font-semibold flex items-center justify-between gap-2 group ${assessGroup === g.toString()
                                                    ? 'bg-amber-500/10 border-amber-500/50 text-amber-400 shadow-lg shadow-amber-900/10'
                                                    : 'bg-[#1a1811] border-slate-800/50 text-slate-400 hover:border-slate-600 hover:text-slate-200 hover:bg-[#25221b]'
                                                    }`}
                                            >
                                                <span className="shrink-0">Group {g}</span>
                                                <div className={`flex items-center gap-1.5 px-2 py-1 rounded text-[10px] uppercase tracking-wider font-bold border transition-colors shrink-0 ${badge.className}`}>
                                                    {status === 'assessed' && <CheckCircle2 className="w-3.5 h-3.5" />}
                                                    {status === 'pending' && <Clock className="w-3 h-3" />}
                                                    {status === 'not_submitted' && <FileX className="w-3 h-3" />}
                                                    <span>{badge.label}</span>
                                                </div>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>
                    </div>
                ) : (
                    <div className="text-center py-16 bg-[#1a1811]/50 border border-slate-800/50 rounded-2xl">
                        <ClipboardCheck className="w-12 h-12 text-slate-700 mx-auto mb-4" />
                        <h3 className="text-lg font-bold text-slate-300 mb-2">Select a Target</h3>
                        <p className="text-slate-500 max-w-sm mx-auto">Please choose Grade, Class, and Assessment to begin grading. Use the Quick Navigation sidebar to switch between groups.</p>
                    </div>
                )}
            </div>
        </div>
    );
}
