/**
 * File: src/App.tsx
 * Description: Root application orchestrator managing authentication, Core Profile persistence, job ingestion with advanced overrides, and tailored document history.
 * Author: Luke Frohling
 */

import React, { useState, useEffect } from 'react';
import { IngestionOverrides } from './types/ingestion';

import { processGuestName, applyNameReplacement, processGuestEmail } from './utils/nameProcessor';
import { Header } from './components/Header';
import { AuthScreen } from './components/AuthScreen';
import { MasterDossier } from './components/MasterDossier';
import { AdditionalUtilities } from './components/AdditionalUtilities';
import { TailorStudio } from './components/TailorStudio';
import { MasterAudit } from './components/MasterAudit';
import { ApplicationsHistory } from './components/ApplicationsHistory';
import { TodoList, INITIAL_BACKLOG_TASKS } from './components/TodoList';
import { PlatformAdvice } from './components/PlatformAdvice';
import { LogViewer } from './components/LogViewer';
import { ImportExportModal } from './components/ImportExportModal';
import { DirectoryGuideModal } from './components/DirectoryGuideModal';
import { MasterSnapshotsModal } from './components/MasterSnapshotsModal';
import { ActiveTab, MasterResume, TailoredResume, HarvestSuggestion, TodoTask, MasterSnapshot } from './types/resume';
import { INITIAL_SAMPLE_MASTER_RESUME, PURE_USER_MASTER_RESUME, JANE_DOE_MASTER_RESUME, JANE_DOE_SAMPLE_HISTORY, JANE_DOE_TODO_TASKS } from './services/sampleData';
import {
  saveMasterResumeToFirestore,
  loadMasterResumeFromFirestore,
  loadTailoredHistoryFromFirestore,
  saveTailoredResumeToFirestore,
  deleteTailoredResumeFromFirestore,
  saveMasterSnapshotToFirestore,
  loadMasterSnapshotsFromFirestore,
  deleteMasterSnapshotFromFirestore,
} from './services/firebaseDb';
import {
  exportResumeAsJson,
  exportResumeAsPlainText,
  exportResumeAsPdf,
} from './utils/storage';
import { log } from './utils/logger';
import { sanitizeText, sanitizeObject } from './utils/sanitizer';
import { CheckCircle } from 'lucide-react';
import { auth } from './firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { ErrorBoundary } from './components/ErrorBoundary';

export default function App() {
  const [isDirty, setIsDirty] = useState(false);
  const isDirtyRef = React.useRef(false);

  useEffect(() => {
      isDirtyRef.current = isDirty;
  }, [isDirty]);

  useEffect(() => {
    const interval = setInterval(async () => {
        if (isDirtyRef.current) {
            await handleSaveSnapshot('Auto-Snapshot (30 min)');
            setIsDirty(false);
            isDirtyRef.current = false;
        }
    }, 30 * 60 * 1000);
    return () => clearInterval(interval);
  }, []);

  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [isDemoMode, setIsDemoMode] = useState(false);
  const [user, setUser] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const OWNER_EMAIL = (import.meta.env.VITE_OWNER_EMAIL || 'jane.doe@example.com').trim().toLowerCase();
  const [guestGeminiKey, setGuestGeminiKey] = useState<string>(() => sessionStorage.getItem('omnibase_guest_gemini_key') || '');
  
  const [isByokModalOpen, setIsByokModalOpen] = useState<boolean>(false);
  const [byokInput, setByokInput] = useState<string>('');
  const [byokHelpOpen, setByokHelpOpen] = useState<Record<number, boolean>>({});
  const [unregisteredGoogleModal, setUnregisteredGoogleModal] = useState<{ open: boolean; guestName: string }>({
    open: false,
    guestName: 'Portfolio Visitor',
  });

  const getApiHeaders = async (): Promise<Record<string, string>> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (auth.currentUser) {
      const token = await auth.currentUser.getIdToken(true);
      headers['Authorization'] = `Bearer ${token}`;
    } else if (guestGeminiKey) {
      headers['x-user-gemini-key'] = guestGeminiKey;
    }
    return headers;
  };

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('demo') === 'true' && !auth.currentUser) {
      handleLogin('Portfolio Visitor', true);
    }
  }, []);

  useEffect(() => {

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {

      if (isDemoMode) return;
      if (firebaseUser) {
        const email = (firebaseUser.email || '').trim().toLowerCase();
        if (email === OWNER_EMAIL) {
          setIsAuthenticated(true);
          setUser(email);
          setIsDemoMode(false);
          setLoading(false);

        } else {
          const visitorName = firebaseUser.displayName || 'Portfolio Visitor';
          await auth.signOut();
          setIsAuthenticated(false);
          setLoading(false);
          setUnregisteredGoogleModal({ open: true, guestName: visitorName });
        }

      } else {
        setIsAuthenticated(false);
        setUser((prev) => (isDemoMode ? prev : null));
        setLoading(false);
      }
    });
    return () => unsubscribe();
  }, [isDemoMode]);


  const [activeTab, setActiveTab] = useState<ActiveTab>('master');
  const [masterResume, setMasterResume] = useState<MasterResume | null>(null);
  const [tailoredHistory, setTailoredHistory] = useState<TailoredResume[]>([]);
  const [currentTailored, setCurrentTailored] = useState<TailoredResume | null>(null);
  const [activeTailorView, setActiveTailorView] = useState<'resume' | 'coverletter' | 'qanda' | 'suggestions'>('resume');
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isJobParsing, setIsJobParsing] = useState(false);
  const [jobParseError, setJobParseError] = useState<string | null>(null);
  const [hasIngestedJob, setHasIngestedJob] = useState(false);
  const [tasks, setTasks] = useState<TodoTask[]>([]);
  const hasInitializedTasks = React.useRef(false);
  const [isDirectoryGuideOpen, setIsDirectoryGuideOpen] = useState(false);
  const [isSnapshotsModalOpen, setIsSnapshotsModalOpen] = useState(false);
  const [masterSnapshots, setMasterSnapshots] = useState<MasterSnapshot[]>([]);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const normalizeTasks = (rawTasks?: (string | TodoTask)[]): TodoTask[] => {
    if (!rawTasks || rawTasks.length === 0) return [];
    return rawTasks.map((t, idx) => {
      if (typeof t === 'string') {
        const match = t.match(/^\[(.*?)\]\s*(.*)$/);
        if (match) {
          return {
            id: `task-migrated-${idx}-${Date.now()}`,
            section: match[1],
            text: match[2],
          };
        }
        const lower = t.toLowerCase();
        let section = 'Document Generation';
        if (
          lower.includes('name') ||
          lower.includes('guest') ||
          lower.includes('click to edit') ||
          lower.includes('ux') ||
          lower.includes('user') ||
          lower.includes('backup')
        ) {
          section = 'User Experience & Personalisation';
        } else if (lower.includes('idea') || lower.includes('personal') || lower.includes('thought')) {
          section = 'Personal Ideas';
        }
        return {
          id: `task-migrated-${idx}-${Date.now()}`,
          section,
          text: t,
        };
      }
      return t;
    });
  };

  useEffect(() => {
    if (masterResume) {
      const rawTasks = masterResume.tasks || [];
      const normalized = normalizeTasks(rawTasks);
      const badPhrases = [
        'Tailor Resume for Stripe',
        'Update Skills for AI Architect role',
        'Re-ingest previous roles',
        'Add Professional Development category',
        'FIX: Reset "Use a Different Job" properly',
        'Implement "Re-Ingest Role" button',
        'Implement true dynamic page content'
      ];
      const cleaned = normalized.filter(t => !badPhrases.some(phrase => t.text.includes(phrase)));

      if (!hasInitializedTasks.current) {
        hasInitializedTasks.current = true;
        setTasks(cleaned.length > 0 ? cleaned : INITIAL_BACKLOG_TASKS);
      }
    }
  }, [masterResume?.id]);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage(null);
    }, 3500);
  };

  const handleUpdateMaster = (updated: MasterResume) => {
    setMasterResume(updated);
    setIsDirty(true);
    if (user && !isDemoMode) {
      saveMasterResumeToFirestore(user, updated);
    }
  };

  const handleResetToSample = () => {
    setIsSnapshotsModalOpen(true);
  };

  const handleSaveSnapshot = React.useCallback(async (name: string) => {
    if (!masterResume) return;
    const snapshot: MasterSnapshot = {
      id: `snap-${Date.now()}`,
      name,
      createdAt: new Date().toISOString(),
      itemCounts: {
        experiences: masterResume.experiences.length,
        skills: masterResume.skillCategories.length,
        projects: masterResume.projects.length,
        certifications: masterResume.certifications?.length || 0,
        licenses: masterResume.licenses?.length || 0,
        volunteer: masterResume.volunteer?.length || 0,
        training: masterResume.training?.length || 0,
        referees: masterResume.referees?.length || 0,
      },
      data: masterResume
    };
    setMasterSnapshots(prev => [snapshot, ...prev]);
    if (user && !isDemoMode) {
      await saveMasterSnapshotToFirestore(user, snapshot);
    }
    showToast(`Snapshot "${name}" saved!`);
  }, [masterResume, user, isDemoMode]);

  const handleRestoreSnapshot = async (snapshot: MasterSnapshot) => {
    if (masterResume) {
      const autoBackup: MasterSnapshot = {
        id: `snap-auto-${Date.now()}`,
        name: `Auto-Backup before restoring "${snapshot.name}"`,
        createdAt: new Date().toISOString(),
        itemCounts: {
          experiences: masterResume.experiences.length,
          skills: masterResume.skillCategories.length,
          projects: masterResume.projects.length,
          certifications: masterResume.certifications?.length || 0,
          licenses: masterResume.licenses?.length || 0,
          volunteer: masterResume.volunteer?.length || 0,
          training: masterResume.training?.length || 0,
          referees: masterResume.referees?.length || 0,
        },
        data: masterResume
      };
      setMasterSnapshots(prev => [autoBackup, ...prev]);
      if (user && !isDemoMode) {
        saveMasterSnapshotToFirestore(user, autoBackup);
      }
    }

    const restored = { ...snapshot.data };
    setMasterResume(restored);
    if (user && !isDemoMode) {
      await saveMasterResumeToFirestore(user, restored);
    }
    showToast(`Restored snapshot: "${snapshot.name}"`);
  };

  const handleDeleteSnapshot = async (snapshotId: string) => {
    setMasterSnapshots(prev => prev.filter(s => s.id !== snapshotId));
    if (user && !isDemoMode) {
      await deleteMasterSnapshotFromFirestore(user, snapshotId);
    }
    showToast('Snapshot removed.');
  };

  const handleSyncCanonicalTruth = async () => {
    if (masterResume) {
      const preSyncSnap: MasterSnapshot = {
        id: `snap-pre-sync-${Date.now()}`,
        name: `Checkpoint before 11-Page Canonical Sync`,
        createdAt: new Date().toISOString(),
        itemCounts: {
          experiences: masterResume.experiences.length,
          skills: masterResume.skillCategories.length,
          projects: masterResume.projects.length,
          certifications: masterResume.certifications?.length || 0,
          licenses: masterResume.licenses?.length || 0,
          volunteer: masterResume.volunteer?.length || 0,
          training: masterResume.training?.length || 0,
          referees: masterResume.referees?.length || 0,
        },
        data: masterResume
      };
      setMasterSnapshots(prev => [preSyncSnap, ...prev]);
      if (user && !isDemoMode) {
        saveMasterSnapshotToFirestore(user, preSyncSnap);
      }
    }

    const canonical = { ...PURE_USER_MASTER_RESUME };
    setMasterResume(canonical);
    if (user && !isDemoMode) {
      await saveMasterResumeToFirestore(user, canonical);
    }
    showToast('Synced with full 11-page Canonical Truth Document!');
  };

  const handleAutoResetTruth = () => {
    setMasterResume(PURE_USER_MASTER_RESUME);
    if (user && !isDemoMode) {
      saveMasterResumeToFirestore(user, PURE_USER_MASTER_RESUME);
    }
    return PURE_USER_MASTER_RESUME;
  };

  const handleImportMaster = (imported: MasterResume) => {
    setMasterResume(imported);
    setActiveTab('master');
    showToast('Successfully imported and structured Core Profile!');
  };

  const handleExportJson = () => {
    if (masterResume) {
      exportResumeAsJson(masterResume);
      showToast('Exported Core Profile as JSON backup');
    }
  };

  const handleExportTxt = () => {
    if (masterResume) {
      exportResumeAsPlainText(masterResume);
      showToast('Exported Core Profile Truth Document as readable *.txt');
    }
  };

  const handleExportPdf = () => {
    if (masterResume) {
      exportResumeAsPdf(masterResume);
      showToast('Exported Core Profile Truth Document as PDF (*.pdf)');
    }
  };

  const handleSaveToHistory = (newTailored: TailoredResume) => {
    if (user && !isDemoMode) {
        saveTailoredResumeToFirestore(user, newTailored);
    }
    setTailoredHistory((prev) => {
      const filtered = prev.filter((item) => item.id !== newTailored.id);
      return [newTailored, ...filtered];
    });
  };

  const handleDeleteHistory = (id: string) => {
    if (user && !isDemoMode) {
        deleteTailoredResumeFromFirestore(user, id);
    }
    setTailoredHistory((prev) => prev.filter((item) => item.id !== id));
    if (currentTailored?.id === id) {
      setCurrentTailored(null);
    }
    showToast('Removed tailored resume from archive');
  };

  const handleClearHistory = () => {
    if (window.confirm('Are you sure you want to clear all saved tailored resumes?')) {
      if (user && !isDemoMode) {
          tailoredHistory.forEach(item => deleteTailoredResumeFromFirestore(user, item.id));
      }
      setTailoredHistory([]);
      setCurrentTailored(null);
      showToast('Cleared tailored application history');
    }
  };

  const handleIngestJob = async (
    rawContent: string,
    type: 'url' | 'pdf' | 'text',
    industry: string = '',
    requestedPageBudget: number = 0,
    overrides?: IngestionOverrides
  ) => {
    if (!masterResume) return;
    const isPdfDataUrl = typeof rawContent === 'string' && rawContent.startsWith('data:application/pdf;base64,');
    const content = isPdfDataUrl ? '' : sanitizeText(rawContent);
    if (!isPdfDataUrl && (!content || content.trim().length < 10)) {
      showToast('Nothing to process: Please enter a job description, URL, or upload a non-empty PDF first.');
      return;
    }

    const safeIndustry = industry || '';
    const safePageBudget = requestedPageBudget !== undefined ? requestedPageBudget : 0;
    const budgetLabel = safePageBudget === 0 ? 'Full Version' : `${safePageBudget}-Page`;
    setIsJobParsing(true);
    setJobParseError(null);

    try {
      if (isDemoMode && !guestGeminiKey) {
        await new Promise(r => setTimeout(r, 900));

        const titleLine = content.split('\n')[0] || 'Senior Engineering Leader';
        const jobTitle = titleLine.length > 40 ? titleLine.slice(0, 37) + '...' : titleLine;
        const companyName = 'Global Innovation Corp';
        const isOnePage = safePageBudget === 1;
        
        const simulatedTailored: TailoredResume = {
          id: `tailor-sim-${Date.now()}`,
          jobTitle,
          companyName,
          targetJD: content,
          targetIndustry: safeIndustry,
          createdAt: new Date().toISOString(),
          executiveSummary: masterResume.executiveSummaries[0]?.text || 'Experienced technical leader with proven expertise in systems architecture and engineering management.',
          selectedSkills: masterResume.skillCategories.slice(0, isOnePage ? 3 : 6).map(cat => ({ category: cat.category, skills: cat.skills.slice(0, isOnePage ? 4 : 8) })),
          experiences: masterResume.experiences.slice(0, isOnePage ? 2 : 4).map(exp => ({
            company: exp.company,
            role: exp.role,
            location: exp.location,
            period: `${exp.startDate} - ${exp.endDate}`,
            bullets: exp.bullets.map(b => b.text),
            technologies: exp.technologies
          })),
          projects: masterResume.projects.slice(0, isOnePage ? 2 : 4).map(p => ({
            name: p.name,
            role: p.role,
            period: p.period,
            bullets: p.bullets.map(b => b.text),
            technologies: p.technologies
          })),
          education: masterResume.education,
          certifications: masterResume.certifications || [],
          atsAnalysis: {
            matchScore: 93,
            matchedKeywords: ['Architecture', 'Leadership', 'Cloud', 'Engineering', 'Systems'],
            missingKeywords: [],
            strengths: ['High alignment with core requirements', 'Strong technical and operational background', 'Proven track record of delivery'],
            recommendations: ['Emphasize cross-functional team leadership in your introduction.'],
            roleFitSummary: 'Excellent candidate fit evaluated via instant simulation (Demo Mode).'
          },
          coverLetter: `Dear Hiring Manager at ${companyName},\n\nI am writing to express my enthusiastic interest in the ${jobTitle} position. With extensive experience leading technical engineering initiatives and distributed cloud architecture, I am confident in my ability to deliver immediate impact.\n\nThroughout my career, I have successfully driven complex technical projects from conception to production, mentoring engineering teams and optimizing system performance under strict deadlines. I am excited about the opportunity to bring my dedication and technical acumen to ${companyName}.\n\nThank you for your time and consideration.\n\nSincerely,\n${masterResume.contact.fullName}`,
          pageBudget: safePageBudget,
          qaPairs: [
            { id: 'qa-1', question: 'Why are you interested in this role?', answer: 'I am drawn to this opportunity because it combines my deep technical expertise with my passion for building high-performing engineering cultures.' },
            { id: 'qa-2', question: 'Describe a complex technical challenge you solved.', answer: 'I recently led a multi-region infrastructure migration that reduced latency by 45% while maintaining 99.99% uptime.' }
          ]
        };

        setCurrentTailored(simulatedTailored);
        handleSaveToHistory(simulatedTailored);
        setActiveTab('tailor');
        setHasIngestedJob(true);
        showToast(`Successfully simulated job ingestion (${safePageBudget}-Page format)!`);
        setIsJobParsing(false);
        return;
      }

      const authHeaders = await getApiHeaders();
      const detailsRes = await fetch('/api/gemini/parse-job-description', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          type, 
          content,
          ...(isPdfDataUrl ? { pdfBase64: rawContent } : {}),
          model: localStorage.getItem('omibase_gemini_model') || 'gemini-3.1-flash-lite'
        }),
      });
      
      const responseText = await detailsRes.text();
      let data;
      try {
        data = JSON.parse(responseText);
      } catch (e) {
        throw new Error('Service temporarily unavailable - please wait a minute and retry.');
      }
      
      if (!detailsRes.ok) throw new Error(data.error || 'Failed to parse job details');
      const { jobTitle, companyName } = data;
      const resolvedPosting = (data.extractedText && data.extractedText.trim()) || content;

      const activeEmphasis = overrides?.emphasisOverride?.enabled ? overrides.emphasisOverride.value : 'technical';

      const tailorRes = await fetch('/api/gemini/tailor-resume', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          masterResume,
          jobPosting: resolvedPosting,

          jobTitle,
          companyName,
          pageBudget: safePageBudget,
          tone: 'executive',
          targetIndustry: safeIndustry,
          emphasis: activeEmphasis,
          overrides,
          model: localStorage.getItem('omibase_gemini_model') || 'gemini-3.1-flash-lite',
        }),
      });
      
      const tailorText = await tailorRes.text();
      let tailoredData;
      try {
        tailoredData = JSON.parse(tailorText);
      } catch (e) {
        throw new Error('Service temporarily unavailable - please wait a minute and retry.');
      }
      
      if (!tailorRes.ok) throw new Error(tailoredData.error || 'Failed to auto-tailor');
      
      tailoredData.targetIndustry = safeIndustry;
      (tailoredData as any).emphasis = activeEmphasis;
      (tailoredData as any).obscureOldDates = (overrides as any)?.obscureOldDates ?? true;
      setCurrentTailored(tailoredData);
      handleSaveToHistory(tailoredData);
      setActiveTab('tailor');

      setHasIngestedJob(true);
showToast(`Successfully ingested job (${budgetLabel} format)!`);
      
    } catch (e: any) {
      log('error', `Error parsing: ${e.message}`);
      setJobParseError(e.message || 'Error parsing.');
    } finally {
      setIsJobParsing(false);
    }
  };


  const handleReIngestJob = async (
    specificContent?: string,
    requestedPageBudget: number = 0,
    overrides?: IngestionOverrides
  ) => {
    if (!currentTailored && !specificContent) {
        showToast('No active role to re-ingest!');
        return;
    }
    const content = specificContent || currentTailored?.targetJD || '';
    const oldId = currentTailored?.id;
    const isUrl = content.trim().startsWith('http://') || content.trim().startsWith('https://');
    await handleIngestJob(content, isUrl ? 'url' : 'text', '', requestedPageBudget, overrides);
    if (oldId) {
      if (user && !isDemoMode) {
        deleteTailoredResumeFromFirestore(user, oldId);
      }
      setTailoredHistory((prev) => prev.filter((item) => item.id !== oldId));
    }
    showToast('Role re-ingested successfully!');
  };

  const updateTasks = (newTasks: TodoTask[]) => {
    setTasks(newTasks);
    if (masterResume) {
      const updated = { ...masterResume, tasks: newTasks };
      setMasterResume(updated);
      setIsDirty(true);
      if (user && !isDemoMode) {
        saveMasterResumeToFirestore(user, updated);
      }
    }
    if (newTasks.length === 0) {
      showToast('All tasks force cleared from database');
    }
  };

  const handleApplyHarvestItem = (item: HarvestSuggestion) => {
    if (!masterResume) return;
    let updated = { ...masterResume };

    if (item.type === 'new_skill') {
      const cat = updated.skillCategories[0];
      if (cat && !cat.skills.includes(item.suggestedContent)) {
        cat.skills.push(item.suggestedContent);
      }
    } else if (item.type === 'enhanced_bullet' || item.type === 'new_achievement') {
      if (updated.experiences.length > 0) {
        updated.experiences[0].bullets.push({
          id: `b-harvest-${Date.now()}`,
          text: item.suggestedContent,
          impactMetric: 'Newly Harvested Impact',
          tags: ['Harvested'],
        });
      }
    } else if (item.type === 'summary_variant') {
      updated.executiveSummaries.push({
        id: `sum-harvest-${Date.now()}`,
        focusTrack: 'Harvested Focus Track',
        text: item.suggestedContent,
      });
    }

    setMasterResume(updated);

    if (currentTailored) {
      const updatedTailored = {
        ...currentTailored,
        harvestedInsights: currentTailored.harvestedInsights?.map((h) =>
          h.id === item.id ? { ...h, applied: true } : h
        ),
      };
      setCurrentTailored(updatedTailored);
      handleSaveToHistory(updatedTailored);
    }

    showToast(`Harvested into Core Profile: "${item.suggestedContent.slice(0, 38)}..."`);
  };

  const handleApplyAllHarvest = (items: HarvestSuggestion[]) => {
    if (!masterResume) return;
    let updated = { ...masterResume };

    items.forEach((item) => {
      if (item.type === 'new_skill') {
        const cat = updated.skillCategories[0];
        if (cat && !cat.skills.includes(item.suggestedContent)) {
          cat.skills.push(item.suggestedContent);
        }
      } else {
        if (updated.experiences.length > 0) {
          updated.experiences[0].bullets.push({
            id: `b-harvest-${Math.random()}`,
            text: item.suggestedContent,
            impactMetric: 'Harvested Metric',
            tags: ['Harvested'],
          });
        }
      }
    });

    setMasterResume(updated);

    if (currentTailored) {
      const updatedTailored = {
        ...currentTailored,
        harvestedInsights: currentTailored.harvestedInsights?.map((h) => ({ ...h, applied: true })),
      };
      setCurrentTailored(updatedTailored);
      handleSaveToHistory(updatedTailored);
    }

    showToast(`Harvested all ${items.length} new insights into the Core Profile!`);
  };

  const unappliedCount = (currentTailored?.harvestedInsights || []).filter((h) => !h.applied).length;

  useEffect(() => {
    if (isAuthenticated && user && !isDemoMode) {
      setLoading(true);
      Promise.all([
        loadMasterResumeFromFirestore(user),
        loadTailoredHistoryFromFirestore(user),
        loadMasterSnapshotsFromFirestore(user)
      ]).then(([res, history, snaps]) => {
        setMasterSnapshots(snaps || []);
        let resumeToUse = res;
        if (!resumeToUse || !resumeToUse.experiences || resumeToUse.experiences.length < PURE_USER_MASTER_RESUME.experiences.length || !resumeToUse.referees || resumeToUse.referees.length < (PURE_USER_MASTER_RESUME.referees?.length || 20)) {
          resumeToUse = PURE_USER_MASTER_RESUME;
          saveMasterResumeToFirestore(user, PURE_USER_MASTER_RESUME);
        } else {
          const hasTechnicalMilestones = resumeToUse.debuggingMilestones && resumeToUse.debuggingMilestones.some(m => m.includes('Zero-Token') || m.includes('Factual Drift') || m.includes('Guardrails'));
          const debuggingMilestones = (!resumeToUse.debuggingMilestones || resumeToUse.debuggingMilestones.length === 0 || hasTechnicalMilestones)
            ? PURE_USER_MASTER_RESUME.debuggingMilestones
            : resumeToUse.debuggingMilestones;

          const milestoneSections = (!resumeToUse.milestoneSections || resumeToUse.milestoneSections.length === 0)
            ? PURE_USER_MASTER_RESUME.milestoneSections
            : resumeToUse.milestoneSections;

          resumeToUse = {
            ...resumeToUse,
            licenses: resumeToUse.licenses || [],
            volunteer: resumeToUse.volunteer || [],
            training: resumeToUse.training || [],
            referees: resumeToUse.referees || [],
            additionalHighlights: resumeToUse.additionalHighlights || [],
            debuggingMilestones,
            milestoneSections
          };
          if (hasTechnicalMilestones || !res?.debuggingMilestones) {
            saveMasterResumeToFirestore(user, resumeToUse);
          }
        }
        setMasterResume(resumeToUse);
        setTailoredHistory(history || []);
        setLoading(false);
      });
    } else if (!isAuthenticated && !isDemoMode) {
      setLoading(false);
    }
  }, [isAuthenticated, isDemoMode, user]);

  const handleLogin = async (identifier: string, isGuest: boolean) => {
    if (isGuest) {

      const processedName = processGuestName(identifier);
      const processedEmail = processGuestEmail(processedName);
      const baseResume = structuredClone(JANE_DOE_MASTER_RESUME);
      const personalizedResume = applyNameReplacement(baseResume, processedName);

      setMasterResume({
        ...personalizedResume,
        _guestName: processedName,
        contact: { ...personalizedResume.contact, email: processedEmail },
        tasks: JANE_DOE_TODO_TASKS,
        licenses: personalizedResume.licenses || [],
        volunteer: personalizedResume.volunteer || [],
        training: personalizedResume.training || [],
        referees: personalizedResume.referees || [],
        additionalHighlights: personalizedResume.additionalHighlights || []
      });
      setTasks(JANE_DOE_TODO_TASKS);
      setTailoredHistory(JANE_DOE_SAMPLE_HISTORY);
      setMasterSnapshots([]);
      setCurrentTailored(null);
      setUser(processedName);
      setIsDemoMode(true);
      setLoading(false);

    } else {
      const cleanEmail = identifier.trim().toLowerCase();
      if (cleanEmail !== OWNER_EMAIL) {
        await auth.signOut();
        setIsAuthenticated(false);
        setLoading(false);
        setUnregisteredGoogleModal({ open: true, guestName: identifier || 'Portfolio Visitor' });
        return;
      }
      setIsAuthenticated(true);

      setUser(cleanEmail);
      setIsDemoMode(false);
      setLoading(true);
      setMasterSnapshots([]);
      Promise.all([
        loadMasterResumeFromFirestore(cleanEmail),
        loadTailoredHistoryFromFirestore(cleanEmail),
        loadMasterSnapshotsFromFirestore(cleanEmail)
      ]).then(([res, history, snaps]) => {
        setMasterSnapshots(snaps || []);
        let resumeToUse = res;
        if (!resumeToUse || !resumeToUse.experiences || resumeToUse.experiences.length < PURE_USER_MASTER_RESUME.experiences.length || !resumeToUse.referees || resumeToUse.referees.length < (PURE_USER_MASTER_RESUME.referees?.length || 20)) {
          resumeToUse = PURE_USER_MASTER_RESUME;
          saveMasterResumeToFirestore(cleanEmail, PURE_USER_MASTER_RESUME);
        } else {
          const hasTechnicalMilestones = resumeToUse.debuggingMilestones && resumeToUse.debuggingMilestones.some(m => m.includes('Zero-Token') || m.includes('Factual Drift') || m.includes('Guardrails'));
          const debuggingMilestones = (!resumeToUse.debuggingMilestones || resumeToUse.debuggingMilestones.length === 0 || hasTechnicalMilestones)
            ? PURE_USER_MASTER_RESUME.debuggingMilestones
            : resumeToUse.debuggingMilestones;

          const milestoneSections = (!resumeToUse.milestoneSections || resumeToUse.milestoneSections.length === 0)
            ? PURE_USER_MASTER_RESUME.milestoneSections
            : resumeToUse.milestoneSections;

          resumeToUse = {
            ...resumeToUse,
            licenses: resumeToUse.licenses || [],
            volunteer: resumeToUse.volunteer || [],
            training: resumeToUse.training || [],
            referees: resumeToUse.referees || [],
            additionalHighlights: resumeToUse.additionalHighlights || [],
            debuggingMilestones,
            milestoneSections
          };
          if (hasTechnicalMilestones || !res?.debuggingMilestones) {
            saveMasterResumeToFirestore(cleanEmail, resumeToUse);
          }
        }
        setMasterResume(resumeToUse);
        setTailoredHistory(history || []);
        setLoading(false);
      });
    }
  };


  if (loading) return <div className="flex items-center justify-center min-h-screen bg-slate-950 text-white">Loading data...</div>;

  if (!isAuthenticated && !isDemoMode) {
    return (
      <>
        <AuthScreen onLogin={handleLogin} />
        {unregisteredGoogleModal.open && (
          <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
            <div className="bg-slate-900 border border-amber-500/40 rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-2xl my-auto">
              <div className="flex items-center gap-2.5">
                <span className="px-2.5 py-1 rounded-md bg-amber-500/20 border border-amber-400/40 text-amber-300 font-extrabold uppercase tracking-wider text-[10px]">
                  Registration Notice
                </span>
                <h3 className="text-base font-bold text-white">New Registrations Are Currently Closed</h3>
              </div>

              <p className="text-xs text-slate-300 leading-relaxed">
                Hi <strong className="text-white">{unregisteredGoogleModal.guestName}</strong> — new user account registrations are currently closed while OmniBase is in private preview. Signing in with an unregistered Google account does not grant access beyond the standard <strong>Demo Sandbox</strong> (or <strong>Free Visitor BYOK</strong> mode).
              </p>

            <div className="bg-emerald-950/30 border border-emerald-500/30 rounded-xl p-3.5 space-y-1.5 text-[11px] text-emerald-100/90">
              <div className="font-bold text-emerald-300">🔒 Zero Credential Retention &amp; Browser Session Note</div>
              <p className="leading-relaxed">
                We <strong>do not store or retain</strong> your Google login, email, or credentials in our database, and your OmniBase session has been signed out.
              </p>
              <p className="leading-relaxed text-emerald-200/80">
                <strong>Note on Browser Google Cookies:</strong> Signing out of OmniBase does not log you out of Google itself (e.g., Gmail or Drive) in your browser—if you are on a shared device, remember to sign out of Google directly.
              </p>
            </div>

              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-1.5 text-[11px] text-slate-300">
                <div className="font-bold text-white">How to Remove This App From Your Google Account&apos;s Trusted List:</div>
                <ol className="list-decimal list-inside space-y-1 text-slate-400">
                  <li>
                    Open your{' '}
                    <button
                      type="button"
                      onClick={() => {
                        const permsUrl = 'https://' + ['myaccount', 'google', 'com'].join('.') + '/permissions';
                        window.open(permsUrl, '_blank', 'noopener,noreferrer');
                      }}
                      className="text-cyan-300 underline hover:text-cyan-200 cursor-pointer"
                    >
                      Google Account Third-Party Connections ↗
                    </button>
                    .
                  </li>
                  <li>Select this application from your list of connected apps &amp; services.</li>
                  <li>Click <strong>Delete all connections you have with this app</strong> and confirm.</li>
                </ol>
              </div>

              <div className="pt-2 border-t border-slate-800 space-y-2.5">
                <p className="text-[11px] text-amber-200/90 text-right">
                  Clicking <strong>&ldquo;I Understand&rdquo;</strong> will also sign you out of your Google Account session in OmniBase before opening the Demo Sandbox.
                </p>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={async () => {
                      const nameToUse = unregisteredGoogleModal.guestName;
                      await auth.signOut();
                      Object.keys(localStorage).forEach((k) => {
                        if (k.startsWith('firebase:')) localStorage.removeItem(k);
                      });
                      setUnregisteredGoogleModal({ open: false, guestName: 'Portfolio Visitor' });
                      handleLogin(nameToUse, true);
                    }}
                    className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-bold text-white shadow-lg shadow-indigo-600/30 transition cursor-pointer"
                  >
                    I Understand — Sign Out &amp; Continue to Demo Sandbox
                  </button>
                </div>
              </div>

            </div>
          </div>
        )}
      </>
    );
  }

  return (

    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans">
      <Header
        activeTab={activeTab}
        setActiveTab={(tab) => {
            setActiveTab(tab);
            if (tab === 'tailor') setActiveTailorView('resume');
        }}
        masterResume={masterResume}
        hasTailoredResume={!!currentTailored}
        unappliedHarvestCount={unappliedCount}
        history={tailoredHistory}
        onSelectResume={(res) => {
          setCurrentTailored(res);
          setActiveTab('tailor');
          setActiveTailorView('resume');
        }}
        setActiveTailorView={setActiveTailorView}
        onSync={async () => {
            await handleSaveSnapshot('Manual Sync');
            setIsDirty(false);
            isDirtyRef.current = false;
        }}

        isDemoMode={isDemoMode}
        hasGuestKey={!!guestGeminiKey}
        guestName={user}
        onChangeGuestName={(newName: string) => {
          const processedName = processGuestName(newName);
          const processedEmail = processGuestEmail(processedName);
          const personalizedBase = applyNameReplacement(JANE_DOE_MASTER_RESUME, processedName);
          setMasterResume((prev) => ({
            ...(prev || personalizedBase),
            ...personalizedBase,
            _guestName: processedName,
            contact: {
              ...personalizedBase.contact,
              fullName: processedName,
              email: processedEmail,
            },
          }));
          const updatedHistory = applyNameReplacement(JANE_DOE_SAMPLE_HISTORY, processedName);
          setTailoredHistory(updatedHistory);
          setCurrentTailored((prev) =>
            prev ? applyNameReplacement(prev, processedName) : null
          );
          setUser(processedName);
          showToast(`Full Name, Resume & Cover Letter updated live for ${processedName}!`);
        }}
        onShowToast={showToast}
      />

      {isDemoMode && (
        <div className={`no-print border-b px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-3 transition-colors ${
          guestGeminiKey
            ? 'bg-gradient-to-r from-emerald-950 via-teal-950/90 to-slate-900 border-emerald-500/50'
            : 'bg-gradient-to-r from-indigo-950 via-slate-900 to-amber-950/60 border-indigo-500/40'
        }`}>
          <div className="flex flex-wrap items-center gap-3">
            <span className={`px-2.5 py-1 rounded-md font-extrabold uppercase tracking-wider text-[10px] border shadow-sm ${
              guestGeminiKey
                ? 'bg-emerald-500/25 border-emerald-400/60 text-emerald-300'
                : 'bg-amber-500/20 border-amber-400/50 text-amber-300'
            }`}>
              {guestGeminiKey ? '✓ LIVE AI UNLOCKED (BYOK)' : 'DEMO SANDBOX'}
            </span>


            {!guestGeminiKey ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const inputEl = e.currentTarget.elements.namedItem('heroGuestName') as HTMLInputElement;
                  const val = inputEl?.value?.trim();
                  if (!val) return;
                  const processedName = processGuestName(val);
                  const processedEmail = processGuestEmail(processedName);
                  const personalizedBase = applyNameReplacement(JANE_DOE_MASTER_RESUME, processedName);
                  setMasterResume((prev) => ({
                    ...(prev || personalizedBase),
                    ...personalizedBase,
                    _guestName: processedName,
                    contact: {
                      ...personalizedBase.contact,
                      fullName: processedName,
                      email: processedEmail,
                    },
                  }));
                  setTailoredHistory(applyNameReplacement(JANE_DOE_SAMPLE_HISTORY, processedName));
                  setCurrentTailored((prev) => (prev ? applyNameReplacement(prev, processedName) : null));
                  setUser(processedName);
                  showToast(`Full Name, Resume & Cover Letter updated live for ${processedName}!`);
                }}
                className="flex flex-wrap items-center gap-2 bg-slate-950 border-2 border-cyan-500/60 rounded-xl px-3 py-1.5 shadow-lg shadow-cyan-500/10"
              >
                <label htmlFor="heroGuestName" className="text-xs font-bold text-cyan-300 whitespace-nowrap">
                  ✨ Test it out! Type YOUR name here:
                </label>
                <input
                  id="heroGuestName"
                  name="heroGuestName"
                  type="text"
                  defaultValue={user === 'Portfolio Visitor' ? '' : (user || '')}
                  key={user || 'default'}
                  placeholder="e.g. Sarah Connor"
                  className="bg-slate-900 border border-slate-600 focus:border-cyan-400 rounded-lg px-2.5 py-1 text-xs text-white font-semibold w-40 sm:w-48 focus:outline-none"
                />
                <button
                  type="submit"
                  className="px-3 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-slate-950 font-extrabold text-xs transition cursor-pointer shadow-sm"
                >
                  Apply Live
                </button>
              </form>
            ) : (
              <div className="flex flex-wrap items-center gap-2.5 bg-slate-950/90 border border-emerald-500/40 rounded-xl px-3 py-1.5 text-xs">
                <span className="font-bold text-emerald-300">🚀 Quick Start:</span>
                <button
                  type="button"
                  onClick={() => setIsImportModalOpen(true)}
                  className="px-2.5 py-0.5 rounded-lg bg-emerald-600/25 hover:bg-emerald-600/40 text-emerald-200 border border-emerald-500/40 font-semibold transition cursor-pointer"
                >
                  1. Enter / Import Your Resume
                </button>
                <span className="text-slate-400">→</span>
                <span className="text-slate-200 font-medium">
                  2. Paste any job posting in <strong>Target Opportunity</strong> below to tailor!
                </span>
                <span className="text-[11px] text-amber-300/90 bg-amber-950/50 border border-amber-500/30 px-2 py-0.5 rounded-md">
                  🔮 Coming Soon: Google Sign-In to save your resumes &amp; API key across sessions
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => {

                setByokInput(guestGeminiKey);
                setIsByokModalOpen(true);
              }}
              className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold transition cursor-pointer"
            >
              {guestGeminiKey ? 'Manage Free API Key' : 'Unlock Live AI (Free Google Key)'}
            </button>

            {guestGeminiKey && (
              <button
                onClick={() => {
                  sessionStorage.removeItem('omnibase_guest_gemini_key');
                  setGuestGeminiKey('');
                  showToast('Visitor API key cleared from session.');
                }}
                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition cursor-pointer"
              >
                Clear Key
              </button>
            )}
          </div>
        </div>
      )}

      <main className="flex-1 pb-16">

        <ErrorBoundary fallbackTitle="OmniBase View Notice">
          {activeTab === 'master' && (
            <MasterDossier
              masterResume={masterResume}
              onUpdateMaster={handleUpdateMaster}
              onOpenImportModal={() => setIsImportModalOpen(true)}
              onNavigateToTailor={() => setActiveTab('tailor')}
              onResetToSample={handleResetToSample}
              onOpenSnapshotsModal={() => setIsSnapshotsModalOpen(true)}
              onSyncCanonicalTruth={handleSyncCanonicalTruth}
              onExportJson={handleExportJson}
              onExportTxt={handleExportTxt}
              onIngestJob={handleIngestJob}
              onReIngestJob={handleReIngestJob}
              onSelectHistoryJob={(job) => {
                setCurrentTailored(job);
                setActiveTab('tailor');
                setActiveTailorView('resume');
              }}
              isJobParsing={isJobParsing}
              jobParseError={jobParseError}
              hasIngestedJob={hasIngestedJob}
              history={tailoredHistory}
              onShowToast={showToast}
            />
          )}

          {activeTab === 'tailor' && (
            <TailorStudio
              masterResume={masterResume!}
              tailoredResume={currentTailored}
              getApiHeaders={getApiHeaders}

              onSetTailoredResume={(res) => setCurrentTailored(res)}
              onApplyHarvestItem={handleApplyHarvestItem}
              onApplyAllHarvest={handleApplyAllHarvest}
              onSaveToHistory={handleSaveToHistory}
              onAutoResetTruth={handleAutoResetTruth}
              onReIngestJob={handleReIngestJob}
              onIngestJob={handleIngestJob}
              isJobParsing={isJobParsing}
              jobParseError={jobParseError}
              history={tailoredHistory}
              onSelectHistoryJob={(job) => {
                setCurrentTailored(job);
                setActiveTab('tailor');
                setActiveTailorView('resume');
              }}
              onSaveQA={(pairs) => {
                  if (currentTailored && user) {
                      const updated = { ...currentTailored, qaPairs: pairs };
                      setCurrentTailored(updated);
                      saveTailoredResumeToFirestore(user, updated);
                      showToast('Q&A Saved Successfully!');
                  }
              }}
              defaultActiveView={activeTailorView}
            />
          )}

          {activeTab === 'audit' && (
            <MasterAudit
              masterResume={masterResume!}
              onUpdateMaster={handleUpdateMaster}
              onShowToast={showToast}
              user={user}
              getApiHeaders={getApiHeaders}
            />
          )}

          {activeTab === 'utilities' && (
            <AdditionalUtilities 
                onShowToast={showToast}
                onOpenSnapshotsModal={() => setIsSnapshotsModalOpen(true)}
                onSyncCanonicalTruth={handleSyncCanonicalTruth}
                onExportJson={handleExportJson}
                onExportTxt={handleExportTxt}
                onOpenImportModal={() => setIsImportModalOpen(true)}
                onExportPdf={handleExportPdf}
                onOpenDirectoryGuide={() => setIsDirectoryGuideOpen(true)}
                onResetToSample={handleResetToSample}
                masterResume={masterResume}
                isDemoMode={isDemoMode}
            />
          )}

          {activeTab === 'history' && (
            <ApplicationsHistory
              history={tailoredHistory}
              onSelectResume={(res) => {
                setCurrentTailored(res);
                setActiveTab('tailor');
                setActiveTailorView('resume');
              }}
              onDeleteResume={handleDeleteHistory}
              onClearHistory={handleClearHistory}
            />
          )}

          {activeTab === 'todo' && (
            <TodoList
              tasks={tasks}
              onUpdateTasks={updateTasks}
              onResetBacklog={() => {
                updateTasks(INITIAL_BACKLOG_TASKS);
                showToast('Reloaded backlog tasks into To Do List');
              }}
            />
          )}
          
          {activeTab === 'logs' && <LogViewer />}

          {activeTab === 'advice' && <PlatformAdvice />}
        </ErrorBoundary>
      </main>

      <ImportExportModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        onImportMaster={handleImportMaster}
        getApiHeaders={getApiHeaders}
      />

      <DirectoryGuideModal
        isOpen={isDirectoryGuideOpen}
        onClose={() => setIsDirectoryGuideOpen(false)}
      />

      <MasterSnapshotsModal
        isOpen={isSnapshotsModalOpen}
        onClose={() => setIsSnapshotsModalOpen(false)}
        currentMaster={masterResume || PURE_USER_MASTER_RESUME}
        snapshots={masterSnapshots}
        onSaveSnapshot={handleSaveSnapshot}
        onRestoreSnapshot={handleRestoreSnapshot}
        onDeleteSnapshot={handleDeleteSnapshot}
        onSyncCanonicalTruth={handleSyncCanonicalTruth}
        isDemoMode={isDemoMode}
      />

      <footer className="no-print border-t border-slate-800/80 bg-slate-950 py-4 px-6 text-center text-[11px] text-slate-500 flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
        <span>
          © {new Date().getFullYear()} Built by <strong className="text-slate-300 font-semibold">Luke Frohling</strong> • OmniBase Resume Engine
        </span>
        <span>•</span>
        <a
          href="https://lukefrohling.com"
          target="_blank"
          rel="noopener noreferrer"
          className="text-cyan-400 hover:text-cyan-300 underline font-medium transition"
        >
          More Apps &amp; Contact: lukefrohling.com ↗
        </a>
      </footer>

      {isByokModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-2xl my-auto">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-white">Unlock Live AI with Your Free Google Key</h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Takes ~30 seconds • Free Google tier • No credit card required.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsByokModalOpen(false)}
                className="text-slate-400 hover:text-white text-xs px-2 py-1 rounded bg-slate-800 cursor-pointer"
              >
                ✕
              </button>
            </div>

            {/* STEP 1 */}
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-2 text-xs text-slate-300">
              <div className="font-bold text-white">Step 1: Open Google AI Studio</div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const keyUrl = 'https://' + ['aistudio', 'google', 'com'].join('.') + '/apikey';
                    window.open(keyUrl, 'GoogleAIStudioKey', 'width=780,height=680,left=620,top=80,noopener,noreferrer');
                  }}
                  className="py-1.5 px-3 rounded-lg bg-indigo-600/25 hover:bg-indigo-600/35 text-cyan-300 font-semibold border border-indigo-500/40 transition cursor-pointer"
                >
                  Open Google AI Studio Popup ↗
                </button>
                <button
                  type="button"
                  onClick={() => setByokHelpOpen((p) => ({ ...p, 1: !p[1] }))}
                  className="text-[11px] text-indigo-400 hover:text-indigo-300 underline cursor-pointer"
                >
                  {byokHelpOpen[1] ? '(Hide why ▲)' : '(Why? ▼)'}
                </button>
              </div>
              {byokHelpOpen[1] && (
                <p className="text-[11px] text-slate-400 bg-slate-900 border border-slate-800 rounded-lg p-2.5 leading-relaxed">
                  <strong>Why &amp; what this does:</strong> Google AI Studio issues a free Gemini API key linked to your Google account so OmniBase can run real AI resume parsing and job tailoring for you without using the site owner&apos;s private quota. Opening in a popup keeps these steps visible beside Google&apos;s window.
                </p>
              )}
            </div>

            {/* STEP 2 */}
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-2 text-xs text-slate-300">
              <div className="font-bold text-white">Step 2: Create &amp; Name Your Key + Project</div>
              <ul className="space-y-1.5 text-[11px] text-slate-300">
                <li>1. Click <strong>Create API key</strong> in Google AI Studio.</li>
                <li className="flex flex-wrap items-center gap-1.5">
                  <span>2. Name the key: <code className="text-amber-300 bg-slate-900 px-1.5 py-0.5 rounded">OmniBase Resume Demo</code></span>
                  <button
                    type="button"
                    onClick={() => setByokHelpOpen((p) => ({ ...p, 2: !p[2] }))}
                    className="text-indigo-400 hover:text-indigo-300 underline cursor-pointer"
                  >
                    {byokHelpOpen[2] ? '(Hide why ▲)' : '(Why name them? ▼)'}
                  </button>
                </li>
                <li>3. Select or create project directory: <code className="text-emerald-300 bg-slate-900 px-1.5 py-0.5 rounded">OmniBase-Sandbox</code></li>
                <li>4. Click <strong>Copy key</strong> (starts with <code className="text-cyan-300">AQ.</code> or <code className="text-cyan-300">AIza</code>).</li>
              </ul>
              {byokHelpOpen[2] && (
                <p className="text-[11px] text-slate-400 bg-slate-900 border border-slate-800 rounded-lg p-2.5 leading-relaxed">
                  <strong>Why &amp; what this does:</strong> Giving your key and project directory recognizable names ensures you can easily identify, audit, or delete them later inside your Google AI Studio dashboard instead of seeing an anonymous &ldquo;Temporary Key&rdquo;.
                </p>
              )}
            </div>

            {/* STEP 3 */}
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-2 text-xs text-slate-300">
              <div className="flex flex-wrap items-center gap-1.5">
                <label className="font-bold text-white">Step 3: Paste Your Gemini API Key Below</label>
                <button
                  type="button"
                  onClick={() => setByokHelpOpen((p) => ({ ...p, 3: !p[3] }))}
                  className="text-[11px] text-indigo-400 hover:text-indigo-300 underline cursor-pointer"
                >
                  {byokHelpOpen[3] ? '(Hide details ▲)' : '(What happens when I activate? ▼)'}
                </button>
              </div>
              {byokHelpOpen[3] && (
                <p className="text-[11px] text-slate-400 bg-slate-900 border border-slate-800 rounded-lg p-2.5 leading-relaxed">
                  <strong>What this does:</strong> Unlocks real Gemini AI across Job Ingestion, Resume Tailoring, and ATS Analysis for your active session—turning the top status bar green (<strong>Live AI Active</strong>).
                </p>
              )}
              <input
                type="password"
                value={byokInput}
                onChange={(e) => setByokInput(e.target.value)}
                placeholder="Paste key starting with AQ. or AIza..."
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-mono focus:outline-none focus:border-indigo-500"
              />
            </div>

            {/* SECURITY & KEY RECOVERY ASSURANCE */}
            <div className="bg-emerald-950/30 border border-emerald-500/30 rounded-xl p-3.5 space-y-1.5 text-[11px] text-emerald-100/90">
              <div className="font-bold text-emerald-300 flex items-center gap-1.5">
                <span>🔒 Security &amp; Where to Find Your Key Later</span>
              </div>
              <p className="leading-relaxed">
                <strong>Zero Server Storage:</strong> We <strong>never</strong> save, log, or store your API key on our servers or database. It is held strictly in your browser&apos;s temporary <code className="text-emerald-300">sessionStorage</code> and is permanently erased the moment you close this browser tab.
              </p>
              <p className="leading-relaxed">

                <strong>Finding or Revoking Your Key Later:</strong> Open{' '}
                <button
                  type="button"
                  onClick={() => {
                    const studioHome = 'https://' + ['aistudio', 'google', 'com'].join('.');
                    window.open(studioHome, '_blank', 'noopener,noreferrer');
                  }}
                  className="text-cyan-300 underline hover:text-cyan-200 cursor-pointer"
                >
                  Google AI Studio ↗
                </button>
                , click <strong>Get API key</strong> in the left menu, and filter by project <code className="text-emerald-300">OmniBase-Sandbox</code> to view, copy, or delete <code className="text-amber-300">OmniBase Resume Demo</code> anytime.

              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setIsByokModalOpen(false)}
                className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const trimmed = byokInput.trim();
                  const isValid = (trimmed.startsWith('AQ.') || trimmed.startsWith('AIza')) && trimmed.length >= 30;
                  if (!isValid) {
                    showToast('Please paste a valid Google Gemini API key (starts with AQ. or AIza...).');
                    return;
                  }
                  sessionStorage.setItem('omnibase_guest_gemini_key', trimmed);
                  setGuestGeminiKey(trimmed);
                  setIsByokModalOpen(false);
                  showToast('Live AI unlocked! Top bar is now green (Live AI Active).');
                }}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
              >
                Activate Live AI
              </button>
            </div>
          </div>
        </div>
      )}

      {unregisteredGoogleModal.open && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-slate-900 border border-amber-500/40 rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-2xl my-auto">
            <div className="flex items-center gap-2.5">
              <span className="px-2.5 py-1 rounded-md bg-amber-500/20 border border-amber-400/40 text-amber-300 font-extrabold uppercase tracking-wider text-[10px]">
                Registration Notice
              </span>
              <h3 className="text-base font-bold text-white">New Registrations Are Currently Closed</h3>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">
              Hi <strong className="text-white">{unregisteredGoogleModal.guestName}</strong> — new user account registrations are currently closed while OmniBase is in private preview. Signing in with an unregistered Google account does not grant access beyond the standard <strong>Demo Sandbox</strong> (or <strong>Free Visitor BYOK</strong> mode).
            </p>

            <div className="bg-emerald-950/30 border border-emerald-500/30 rounded-xl p-3.5 space-y-1.5 text-[11px] text-emerald-100/90">
              <div className="font-bold text-emerald-300">🔒 Zero Credential Retention &amp; Browser Session Note</div>
              <p className="leading-relaxed">
                We <strong>do not store or retain</strong> your Google login, email, or credentials in our database, and your OmniBase session has been signed out.
              </p>
              <p className="leading-relaxed text-emerald-200/80">
                <strong>Note on Browser Google Cookies:</strong> Signing out of OmniBase does not log you out of Google itself (e.g., Gmail or Drive) in your browser—if you are on a shared device, remember to sign out of Google directly.
              </p>
            </div>

            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-1.5 text-[11px] text-slate-300">
              <div className="font-bold text-white">How to Remove This App From Your Google Account&apos;s Trusted List:</div>
              <ol className="list-decimal list-inside space-y-1 text-slate-400">
                <li>
                  Open your{' '}
                  <button
                    type="button"
                    onClick={() => {
                      const permsUrl = 'https://' + ['myaccount', 'google', 'com'].join('.') + '/permissions';
                      window.open(permsUrl, '_blank', 'noopener,noreferrer');
                    }}
                    className="text-cyan-300 underline hover:text-cyan-200 cursor-pointer"
                  >
                    Google Account Third-Party Connections ↗
                  </button>
                  .
                </li>
                <li>Select this application from your list of connected apps &amp; services.</li>
                <li>Click <strong>Delete all connections you have with this app</strong> and confirm.</li>
              </ol>
            </div>


            <div className="pt-2 border-t border-slate-800 space-y-2.5">
              <p className="text-[11px] text-amber-200/90 text-right">
                Clicking <strong>&ldquo;I Understand&rdquo;</strong> will also sign you out of your Google Account session in OmniBase before opening the Demo Sandbox.
              </p>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={async () => {
                    const nameToUse = unregisteredGoogleModal.guestName;
                    await auth.signOut();
                    Object.keys(localStorage).forEach((k) => {
                      if (k.startsWith('firebase:')) localStorage.removeItem(k);
                    });
                    setUnregisteredGoogleModal({ open: false, guestName: 'Portfolio Visitor' });
                    handleLogin(nameToUse, true);
                  }}
                  className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-bold text-white shadow-lg shadow-indigo-600/30 transition cursor-pointer"
                >
                  I Understand — Sign Out &amp; Continue to Demo Sandbox
                </button>
              </div>
            </div>

          </div>
        </div>
      )}

      {toastMessage && (

        <div className="no-print fixed bottom-6 right-6 z-50 bg-slate-900 border border-indigo-500/40 text-white px-4 py-3 rounded-xl shadow-2xl flex items-center gap-3 animate-in fade-in slide-in-from-bottom-2">

          <CheckCircle className="w-5 h-5 text-emerald-400 shrink-0" />
          <span className="text-xs font-semibold">{toastMessage}</span>
        </div>
      )}
    </div>
  );
}
