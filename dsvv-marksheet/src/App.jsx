import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Search, UserPlus, UploadCloud, FileText, Calendar,
  Edit3, Trash2, Globe, Sliders, CheckCircle, Eye,
  Printer, ArrowLeft, User, Image, BookOpen,
  RefreshCw, X, AlertCircle, Building2, Home, Lock,
  LogOut, Check, Ban, Mail, Phone, ShieldCheck, UserCheck,
  Wallet, CreditCard, DollarSign, PlusCircle, ArrowUpRight, ArrowDownLeft,
  FileDown, Download, Cloud, Database, Copy, ExternalLink, Save, DownloadCloud
} from 'lucide-react';
import confetti from 'canvas-confetti';
import MarksheetTemplate, { calculateSemesterDetails } from './components/MarksheetTemplate';
import AdmitCardTemplate from './components/AdmitCardTemplate';
import OnlineResultTemplate from './components/OnlineResultTemplate';
import IdCardTemplate from './components/IdCardTemplate';
import ImageCropper from './components/ImageCropper';
import { downloadAsJpg, downloadAsPdf } from './utils/downloadDoc';
import { 
  pushToGoogleDrive, 
  pullFromGoogleDrive, 
  exportDatabaseJson, 
  importDatabaseJson, 
  APPS_SCRIPT_TEMPLATE 
} from './utils/cloudSync';
import { DEFAULT_COURSES, DEFAULT_STUDENTS, DEFAULT_CENTERS, parseCSVClient } from './defaultData';
import { api } from './api';

export default function App() {
  const [dbLoaded, setDbLoaded] = useState(false);
  const [serverOnline, setServerOnline] = useState(true);
  const [serverErrorMsg, setServerErrorMsg] = useState('');
  const [isRetrying, setIsRetrying] = useState(false);
  const suppressAutoSyncRef = useRef(false);
  const pollFailCountRef = useRef(0);
  const isFetchingRef = useRef(false);

  const [currentView, setCurrentView] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const v = params.get('view');
    return v === 'admin' || v === 'center' || v === 'portal' ? v : 'portal';
  });

  // Persistent Databases - start empty, load from API
  const [courses, setCourses] = useState([]);
  const [students, setStudents] = useState([]);
  const [centers, setCenters] = useState([]);

  // Helper to ensure all courses and subject names are uppercase
  const sanitizeCourses = (courseList) => {
    if (!Array.isArray(courseList)) return [];
    return courseList.map(c => {
      const updatedTerms = {};
      if (c.terms) {
        Object.keys(c.terms).forEach(t => {
          updatedTerms[t] = (c.terms[t] || []).map(s => ({
            ...s,
            code: (s.code || '').toUpperCase(),
            name: (s.name || '').toUpperCase()
          }));
        });
      }
      return {
        ...c,
        name: (c.name || '').toUpperCase(),
        terms: updatedTerms
      };
    });
  };

  const normalizeSpace = (val) => String(val ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim().replace(/\s+/g, ' ');

  const matchNames = (input, record) => {
    if (!input) return true;
    if (!record) return false;
    const norm = (str) =>
      String(str ?? '')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .toLowerCase()
        .replace(/[.,\/#!$%\^&\*;:{}=\-_`~()]/g, ' ')
        .trim()
        .replace(/\s+/g, ' ');

    const n1 = norm(input);
    const n2 = norm(record);
    if (n1 === n2) return true;

    const stripPrefix = (s) => s.replace(/^(km|kumari|ms|miss|mr|smt|shri|dr|prof)\s+/i, '').trim();
    const s1 = stripPrefix(n1);
    const s2 = stripPrefix(n2);
    if (s1 === s2) return true;
    if (s1 && s2 && s1.length >= 3 && (s2.includes(s1) || s1.includes(s2))) return true;

    const words1 = s1.split(/\s+/).filter(w => w.length > 1);
    const words2 = s2.split(/\s+/).filter(w => w.length > 1);
    if (words1.length > 0 && words1.every(w => words2.includes(w))) return true;

    return false;
  };

  const sanitizeStudents = (studentList) => {
    if (!Array.isArray(studentList)) return [];
    return studentList.map(st => {
      const updatedMarksheets = {};
      const termKeys = st.marksheets ? Object.keys(st.marksheets) : [];
      termKeys.forEach(t => {
        const ms = st.marksheets[t] || {};
        const updatedSubs = Array.isArray(ms.subjects) ? ms.subjects.map(s => ({
          ...s,
          code: (s.code || '').toUpperCase(),
          name: (s.name || '').toUpperCase()
        })) : undefined;
        updatedMarksheets[t] = {
          ...ms,
          ...(updatedSubs ? { subjects: updatedSubs } : {})
        };
      });

      const pd = st.publishedDocs || {};
      const hasExplicitPubSettings = ['marksheets', 'admitCards', 'results', 'idCards'].some(
        k => pd[k] && Object.keys(pd[k]).length > 0
      );
      let normalizedPublishedDocs = pd;
      if (st.isPublished !== false && termKeys.length > 0 && !hasExplicitPubSettings) {
        normalizedPublishedDocs = { marksheets: {}, admitCards: {}, results: {}, idCards: {} };
        termKeys.forEach(t => {
          normalizedPublishedDocs.marksheets[t] = true;
          normalizedPublishedDocs.admitCards[t] = true;
          normalizedPublishedDocs.results[t] = true;
          normalizedPublishedDocs.idCards[t] = true;
        });
      }

      return {
        ...st,
        name: normalizeSpace(st.name).toUpperCase(),
        fatherName: normalizeSpace(st.fatherName).toUpperCase(),
        motherName: normalizeSpace(st.motherName).toUpperCase(),
        rollNo: normalizeSpace(st.rollNo),
        enrollmentNo: normalizeSpace(st.enrollmentNo),
        course: normalizeSpace(st.course),
        session: normalizeSpace(st.session).toUpperCase(),
        marksheets: updatedMarksheets,
        publishedDocs: normalizedPublishedDocs
      };
    });
  };

  const fetchInitialData = async (attempt = 0) => {
    const attemptNum = typeof attempt === 'number' ? attempt : 0;
    if (attemptNum === 0 && isFetchingRef.current) return;
    isFetchingRef.current = true;
    setIsRetrying(true);
    setServerErrorMsg('');
    const token = typeof window !== 'undefined' ? sessionStorage.getItem('dsvv_auth_token') : null;
    try {
      if (token) {
        const db = await api.getDb();
        const serverStudents = sanitizeStudents(db.students || []);
        suppressAutoSyncRef.current = true;
        setStudents(serverStudents);
        setCourses(sanitizeCourses(db.courses && db.courses.length > 0 ? db.courses : DEFAULT_COURSES));
        setCenters(db.centers && db.centers.length > 0 ? db.centers : DEFAULT_CENTERS);
      } else {
        const crs = await api.getCourses();
        if (crs && crs.length > 0) {
          suppressAutoSyncRef.current = true;
          setCourses(sanitizeCourses(crs));
        }
      }
      pollFailCountRef.current = 0;
      setServerOnline(true);
      setServerErrorMsg('');
      setDbLoaded(true);
    } catch (err) {
      if (err.message && (err.message.includes('401') || err.message.includes('403') || err.message.includes('Authentication required') || err.message.includes('Invalid or expired') || err.message.includes('Access denied'))) {
        try {
          const crs = await api.getCourses();
          if (crs && crs.length > 0) {
            suppressAutoSyncRef.current = true;
            setCourses(sanitizeCourses(crs));
          }
        } catch (_) {}
        pollFailCountRef.current = 0;
        setServerOnline(true);
        setServerErrorMsg('');
        setDbLoaded(true);
        return;
      }
      if (attemptNum === 0) {
        await new Promise(r => setTimeout(r, 1500));
        return fetchInitialData(1);
      }
      console.error('Server offline or unreachable:', err);
      setServerOnline(false);
      setServerErrorMsg('Server Error: University server is currently offline. Please contact the administrator.');
      setDbLoaded(true);
    } finally {
      isFetchingRef.current = false;
      setIsRetrying(false);
    }
  };

  // Load data from backend API on mount
  useEffect(() => {
    fetchInitialData();
  }, []);

  // Automatically retry connection in the background whenever server is offline
  useEffect(() => {
    if (!dbLoaded || serverOnline) return;
    const retryTimer = setInterval(() => {
      if (!document.hidden && !isFetchingRef.current) {
        fetchInitialData();
      }
    }, 8000);
    const onFocus = () => {
      if (!isFetchingRef.current) fetchInitialData();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(retryTimer);
      window.removeEventListener('focus', onFocus);
    };
  }, [dbLoaded, serverOnline]);

  // Admin Auth State
  const [isAdminLoggedIn, setIsAdminLoggedIn] = useState(() => {
    return sessionStorage.getItem('dsvv_admin_logged_in') === 'true' && !!sessionStorage.getItem('dsvv_auth_token');
  });
  const [adminUsernameInput, setAdminUsernameInput] = useState('');
  const [adminPasswordInput, setAdminPasswordInput] = useState('');
  const [adminLoginError, setAdminLoginError] = useState('');

  // Center Auth State
  const [loggedCenter, setLoggedCenter] = useState(() => {
    const saved = sessionStorage.getItem('dsvv_center_logged_in');
    return saved && sessionStorage.getItem('dsvv_auth_token') ? JSON.parse(saved) : null;
  });
  const [centerCodeInput, setCenterCodeInput] = useState('');
  const [centerPasswordInput, setCenterPasswordInput] = useState('');
  const [centerLoginError, setCenterLoginError] = useState('');
  const [showCenterRegisterModal, setShowCenterRegisterModal] = useState(false);
  const [newCenterForm, setNewCenterForm] = useState({
    centerName: '',
    centerCode: '',
    coordinatorName: '',
    email: '',
    phone: '',
    password: ''
  });
  const [centerRegisterSuccessMsg, setCenterRegisterSuccessMsg] = useState('');

  // Admin UI State
  const [adminTab, setAdminTab] = useState('dashboard');
  const [searchCourse, setSearchCourse] = useState('');
  const [searchSession, setSearchSession] = useState('');

  // Selective Publishing State
  const [publishingStudent, setPublishingStudent] = useState(null);
  const [localPublishDocs, setLocalPublishDocs] = useState({
    marksheets: {},
    admitCards: {},
    results: {}
  });

  // Student Form State (Exact Reference Layout)
  const [formData, setFormData] = useState({
    name: '',
    fatherName: '',
    motherName: '',
    dob: '',
    courseName: '',
    session: '',
    email: '',
    rollNo: '',
    enrollmentNo: '',
    schoolCollege: '',
    photo: '',
    centerCode: ''
  });
  const [selectedTerm, setSelectedTerm] = useState('');
  const [formMarksheets, setFormMarksheets] = useState({}); // { term: { subjectCode: mark } }
  const [formDmcNumbers, setFormDmcNumbers] = useState({}); // { term: dmcNo }
  const [formIssueDates, setFormIssueDates] = useState({}); // { term: issueDate }
  const [formSubjects, setFormSubjects] = useState({}); // { term: [ { code, name, minMarks, maxMarks } ] }
  const [targetPercentage, setTargetPercentage] = useState('');
  const [editingStudentId, setEditingStudentId] = useState(null);
  const [isCompleteEdit, setIsCompleteEdit] = useState(false);
  const [cropSrc, setCropSrc] = useState(null);
  const [csvFile, setCsvFile] = useState(null);
  const [csvMessage, setCsvMessage] = useState('');

  // Wallet Modal State (Admin to Center Topup)
  const [walletTopupModal, setWalletTopupModal] = useState({
    open: false,
    centerId: '',
    centerName: '',
    centerCode: '',
    amount: '',
    description: 'Admin Wallet Recharge'
  });

  // Center Portal State
  const [centerTab, setCenterTab] = useState('candidates'); // 'candidates', 'add-candidate', 'wallet'
  const [centerSearch, setCenterSearch] = useState('');
  const [centerCourseFilter, setCenterCourseFilter] = useState('');
  const [centerSessionFilter, setCenterSessionFilter] = useState('');
  const [centerTopupRequestModal, setCenterTopupRequestModal] = useState(false);

  // Google Drive & Cloud Sync State
  const [googleDriveUrl, setGoogleDriveUrl] = useState(() => localStorage.getItem('dsvv_drive_url') || '');
  const [autoSyncDrive, setAutoSyncDrive] = useState(() => localStorage.getItem('dsvv_auto_sync') === 'true');
  const [lastSyncTime, setLastSyncTime] = useState(() => localStorage.getItem('dsvv_last_sync') || '');
  const [cloudSyncMsg, setCloudSyncMsg] = useState({ type: '', text: '' });
  const [cloudSyncLoading, setCloudSyncLoading] = useState(false);
  const [showScriptModal, setShowScriptModal] = useState(false);
  const backupFileInputRef = useRef(null);

  // Document Modal View State
  const [activeDocStudent, setActiveDocStudent] = useState(null);
  const [activeDocTab, setActiveDocTab] = useState('marksheet');
  const [activeDocTerm, setActiveDocTerm] = useState('');
  const [isDownloading, setIsDownloading] = useState(false);

  // Download DOM refs
  const docPreviewRef = useRef(null);
  const portalDocPreviewRef = useRef(null);

  // Google Drive Sync Handlers
  const handleSaveDriveUrl = (url) => {
    setGoogleDriveUrl(url);
    localStorage.setItem('dsvv_drive_url', url);
  };

  const handleToggleAutoSync = (enabled) => {
    setAutoSyncDrive(enabled);
    localStorage.setItem('dsvv_auto_sync', enabled ? 'true' : 'false');
  };

  const handlePushToDrive = async () => {
    if (!googleDriveUrl.trim()) {
      setCloudSyncMsg({ type: 'error', text: 'Please paste your Google Apps Script Web App URL first.' });
      return;
    }
    setCloudSyncLoading(true);
    setCloudSyncMsg({ type: 'info', text: 'Syncing complete university database to Google Drive...' });
    try {
      const res = await pushToGoogleDrive(googleDriveUrl.trim(), { students, courses, centers });
      const timeStr = new Date().toLocaleString();
      setLastSyncTime(timeStr);
      localStorage.setItem('dsvv_last_sync', timeStr);
      setCloudSyncMsg({ type: 'success', text: `Success! ${students.length} students & courses synced to Google Drive at ${timeStr}.` });
      confetti({ particleCount: 60, spread: 50 });
    } catch (err) {
      setCloudSyncMsg({ type: 'error', text: err.message || 'Failed to sync to Google Drive.' });
    } finally {
      setCloudSyncLoading(false);
    }
  };

  const handlePullFromDrive = async () => {
    if (!googleDriveUrl.trim()) {
      setCloudSyncMsg({ type: 'error', text: 'Please paste your Google Apps Script Web App URL first.' });
      return;
    }
    if (!confirm('This will restore all records from Google Drive and update your local database. Proceed?')) return;
    setCloudSyncLoading(true);
    setCloudSyncMsg({ type: 'info', text: 'Pulling latest database backup from Google Drive...' });
    try {
      const data = await pullFromGoogleDrive(googleDriveUrl.trim());
      if (data.students) setStudents(sanitizeStudents(data.students));
      if (data.courses) setCourses(sanitizeCourses(data.courses));
      if (data.centers) setCenters(data.centers);
      const timeStr = new Date().toLocaleString();
      setLastSyncTime(timeStr);
      localStorage.setItem('dsvv_last_sync', timeStr);
      setCloudSyncMsg({ type: 'success', text: `Restored ${(data.students || []).length} students from Google Drive successfully!` });
      confetti({ particleCount: 80, spread: 70 });
    } catch (err) {
      setCloudSyncMsg({ type: 'error', text: err.message || 'Failed to restore from Google Drive.' });
    } finally {
      setCloudSyncLoading(false);
    }
  };

  const handleExportJsonBackup = () => {
    exportDatabaseJson({ students, courses, centers });
    setCloudSyncMsg({ type: 'success', text: 'Database backup downloaded (.JSON). You can store this in Google Drive or any folder.' });
  };

  const handleImportJsonBackup = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const data = await importDatabaseJson(file);
      if (!confirm(`Restore ${data.students?.length || 0} students from backup file?`)) return;
      setCloudSyncLoading(true);
      const cleanedStudents = data.students ? sanitizeStudents(data.students) : [];
      const cleanedCourses = data.courses ? sanitizeCourses(data.courses) : [];
      await api.importData({ ...data, students: cleanedStudents, courses: cleanedCourses });
      suppressAutoSyncRef.current = true;
      if (cleanedStudents.length > 0) setStudents(cleanedStudents);
      if (cleanedCourses.length > 0) setCourses(cleanedCourses);
      if (data.centers && data.centers.length > 0) setCenters(data.centers);
      setCloudSyncMsg({ type: 'success', text: `Successfully restored ${data.students?.length || 0} students to server & database!` });
      confetti({ particleCount: 70, spread: 60 });
    } catch (err) {
      setCloudSyncMsg({ type: 'error', text: 'Failed to restore backup: ' + err.message });
    } finally {
      setCloudSyncLoading(false);
    }
    if (backupFileInputRef.current) backupFileInputRef.current.value = '';
  };

  // Document Export Handlers
  const handleDownloadJpg = async () => {
    if (!docPreviewRef.current || !activeDocStudent || isDownloading) return;
    setIsDownloading(true);
    const docName = `${activeDocStudent.rollNo}_${activeDocStudent.name}_${activeDocTab}_${activeDocTerm}`;
    const targetEl = docPreviewRef.current.querySelector('.marksheet-a4-landscape, .admit-card-layout, .idcard-dual-wrapper, .online-result-container') || docPreviewRef.current.firstElementChild || docPreviewRef.current;
    await downloadAsJpg(targetEl, docName);
    setIsDownloading(false);
  };

  const handleDownloadPdf = async () => {
    if (!docPreviewRef.current || !activeDocStudent || isDownloading) return;
    setIsDownloading(true);
    const docName = `${activeDocStudent.rollNo}_${activeDocStudent.name}_${activeDocTab}_${activeDocTerm}`;
    const targetEl = docPreviewRef.current.querySelector('.marksheet-a4-landscape, .admit-card-layout, .idcard-dual-wrapper, .online-result-container') || docPreviewRef.current.firstElementChild || docPreviewRef.current;
    await downloadAsPdf(targetEl, docName, activeDocTab);
    setIsDownloading(false);
  };

  const handlePortalDownloadJpg = async () => {
    if (!portalDocPreviewRef.current || !portalStudent || isDownloading) return;
    setIsDownloading(true);
    const docName = `${portalStudent.rollNo}_${portalStudent.name}_${portalActiveTab}_${portalActiveTerm}`;
    const targetEl = portalDocPreviewRef.current.querySelector('.marksheet-a4-landscape, .admit-card-layout, .idcard-dual-wrapper, .online-result-container') || portalDocPreviewRef.current.firstElementChild || portalDocPreviewRef.current;
    await downloadAsJpg(targetEl, docName);
    setIsDownloading(false);
  };

  const handlePortalDownloadPdf = async () => {
    if (!portalDocPreviewRef.current || !portalStudent || isDownloading) return;
    setIsDownloading(true);
    const docName = `${portalStudent.rollNo}_${portalStudent.name}_${portalActiveTab}_${portalActiveTerm}`;
    const targetEl = portalDocPreviewRef.current.querySelector('.marksheet-a4-landscape, .admit-card-layout, .idcard-dual-wrapper, .online-result-container') || portalDocPreviewRef.current.firstElementChild || portalDocPreviewRef.current;
    await downloadAsPdf(targetEl, docName, portalActiveTab);
    setIsDownloading(false);
  };

  // Public Result Portal State
  const [portalName, setPortalName] = useState('');
  const [portalSearchVal, setPortalSearchVal] = useState('');
  const [portalStudent, setPortalStudent] = useState(null);
  const [portalCourse, setPortalCourse] = useState(null);
  const [portalError, setPortalError] = useState('');
  const [portalActiveTab, setPortalActiveTab] = useState('marksheet');
  const [portalActiveTerm, setPortalActiveTerm] = useState('');

  useEffect(() => {
    if (!dbLoaded) return;
    localStorage.setItem('dsvv_courses', JSON.stringify(courses));
  }, [courses, dbLoaded]);

  useEffect(() => {
    if (!dbLoaded) return;
    localStorage.setItem('dsvv_students', JSON.stringify(students));
  }, [students, dbLoaded]);

  useEffect(() => {
    if (!dbLoaded) return;
    localStorage.setItem('dsvv_centers', JSON.stringify(centers));
    if (loggedCenter) {
      const refreshed = centers.find(c => c.id === loggedCenter.id);
      if (refreshed) {
        setLoggedCenter(refreshed);
        sessionStorage.setItem('dsvv_center_logged_in', JSON.stringify(refreshed));
      }
    }
  }, [centers, dbLoaded]);

  // Auto-sync any state changes to Live Cloud Database (Admin only)
  useEffect(() => {
    if (!dbLoaded || !serverOnline) return;
    if (suppressAutoSyncRef.current) {
      suppressAutoSyncRef.current = false;
      return;
    }
    const token = typeof window !== 'undefined' ? sessionStorage.getItem('dsvv_auth_token') : null;
    if (!token || !isAdminLoggedIn) return;
    if (!students || students.length === 0) return;
    const timeout = setTimeout(() => {
      api.importData({ students, courses, centers }).catch(err => {
        console.warn('Live Cloud auto-sync notice:', err);
      });
    }, 600);
    return () => clearTimeout(timeout);
  }, [students, courses, centers, dbLoaded, serverOnline, isAdminLoggedIn]);

  // Live real-time background sync across all devices
  useEffect(() => {
    if (!dbLoaded) return;
    const fetchLatestFromServer = () => {
      if (document.hidden) return;
      const token = typeof window !== 'undefined' ? sessionStorage.getItem('dsvv_auth_token') : null;
      if (!token) return;

      api.getDb().then(db => {
        pollFailCountRef.current = 0;
        setServerOnline(true);
        setServerErrorMsg('');
        if (db.students && Array.isArray(db.students) && db.students.length > 0) {
          const cleaned = sanitizeStudents(db.students);
          setStudents(prev => {
            if (JSON.stringify(prev) !== JSON.stringify(cleaned)) {
              suppressAutoSyncRef.current = true;
              return cleaned;
            }
            return prev;
          });
        }
        if (db.courses && Array.isArray(db.courses) && db.courses.length > 0) {
          const cleanedCourses = sanitizeCourses(db.courses);
          setCourses(prev => {
            if (JSON.stringify(prev) !== JSON.stringify(cleanedCourses)) {
              suppressAutoSyncRef.current = true;
              return cleanedCourses;
            }
            return prev;
          });
        }
        if (db.centers && Array.isArray(db.centers) && db.centers.length > 0) {
          setCenters(prev => {
            if (JSON.stringify(prev) !== JSON.stringify(db.centers)) {
              suppressAutoSyncRef.current = true;
              return db.centers;
            }
            return prev;
          });
        }
      }).catch(err => {
        if (err.message && (err.message.includes('401') || err.message.includes('403') || err.message.includes('Authentication required') || err.message.includes('Invalid or expired'))) {
          return;
        }
        pollFailCountRef.current += 1;
        console.warn(`Backend server poll attempt ${pollFailCountRef.current} failed:`, err);
        if (pollFailCountRef.current >= 3) {
          setServerOnline(false);
          setServerErrorMsg('Server Error: University server is currently offline. Please contact the administrator.');
        }
      });
    };

    const interval = setInterval(fetchLatestFromServer, 25000);
    window.addEventListener('focus', fetchLatestFromServer);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', fetchLatestFromServer);
    };
  }, [dbLoaded]);

  const getNextSequentialNumbers = (sessionStr) => {
    const maxSeq = students.reduce((max, s) => {
      const rStr = String(s.rollNo || '').trim();
      const eStr = String(s.enrollmentNo || '').trim();
      const rSeq = rStr.length >= 4 ? parseInt(rStr.slice(-4), 10) : 0;
      const eSeq = eStr.length >= 4 ? parseInt(eStr.slice(-4), 10) : 0;
      return Math.max(max, isNaN(rSeq) ? 0 : rSeq, isNaN(eSeq) ? 0 : eSeq);
    }, 2150);
    const nextSeq = maxSeq + 1;
    const years = (sessionStr || '').match(/\b(20\d{2})\b/g);
    const startYear = years && years.length >= 1 ? parseInt(years[0], 10) : 2024;
    const endYear = years && years.length >= 2 ? parseInt(years[years.length - 1], 10) : startYear + 2;
    const rollPrefix = String(endYear).slice(-2);
    const nextRoll = `${rollPrefix}${String(nextSeq).padStart(4, '0')}`;
    const enrollYear = years && years.length >= 2 ? startYear : (startYear - 1);
    const nextEnroll = `${enrollYear}${nextRoll}`;
    const lastDmc = students.reduce((max, s) => {
      Object.values(s.marksheets || {}).forEach(m => {
        const d = parseInt(m.dmcNo) || 0;
        if (d > max) max = d;
      });
      return max;
    }, 1000);
    const nextDmc = lastDmc + 1;
    return { nextRoll, nextEnroll, nextDmc };
  };

  const getTermNames = (course) => course ? Object.keys(course.terms || {}) : [];
  const getTermSubjects = (course, term) => {
    const subs = (course && course.terms && course.terms[term]) || [];
    return subs.map(s => ({
      ...s,
      code: (s.code || '').toUpperCase(),
      name: (s.name || '').toUpperCase()
    }));
  };

  const getAutoIssueDate = (sessionStr, courseName, term) => {
    const c = courses.find(item => item.name.toLowerCase() === (courseName || '').toLowerCase());
    const terms = c ? getTermNames(c) : [];
    const tIdx = Math.max(0, terms.findIndex(t => t.toLowerCase() === (term || '').toLowerCase()));
    const totalTerms = terms.length > 0 ? terms.length : 1;
    const { displayIssueDate } = calculateSemesterDetails(sessionStr, c?.type, term, tIdx, totalTerms);
    return displayIssueDate;
  };

  const populateAutoDmcsAndDates = (courseName, sessionStr, currentDmcs = {}, currentDates = {}) => {
    const c = courses.find(item => item.name.toLowerCase() === (courseName || '').toLowerCase()) || courses[0];
    const terms = c ? getTermNames(c) : [];
    const { nextDmc } = getNextSequentialNumbers(sessionStr);
    const newDmcs = { ...currentDmcs };
    const newDates = { ...currentDates };
    terms.forEach((t, idx) => {
      if (!newDmcs[t]) {
        newDmcs[t] = nextDmc + idx;
      }
      if (!newDates[t]) {
        newDates[t] = getAutoIssueDate(sessionStr, c?.name, t);
      }
    });
    return { newDmcs, newDates };
  };

  // ============================================================
  // AUTHENTICATION HANDLERS
  // ============================================================
  const handleAdminLogin = async (e) => {
    e.preventDefault();
    setAdminLoginError('');
    const u = adminUsernameInput.trim();
    const p = adminPasswordInput.trim();

    try {
      const res = await api.login(u, p, 'admin');
      if (res.token) {
        sessionStorage.setItem('dsvv_auth_token', res.token);
        sessionStorage.setItem('dsvv_admin_logged_in', 'true');
        setAdminUsernameInput('');
        setAdminPasswordInput('');
        try {
          const db = await api.getDb();
          const serverStudents = sanitizeStudents(db.students || []);
          suppressAutoSyncRef.current = true;
          setStudents(serverStudents);
          setCourses(sanitizeCourses(db.courses && db.courses.length > 0 ? db.courses : DEFAULT_COURSES));
          setCenters(db.centers && db.centers.length > 0 ? db.centers : DEFAULT_CENTERS);
        } catch (_) {}
        setIsAdminLoggedIn(true);
        setServerOnline(true);
        setServerErrorMsg('');
        setDbLoaded(true);
      }
    } catch (err) {
      setAdminLoginError(err.message || 'Invalid Administrator Username or Password.');
    }
  };

  const handleAdminSignOut = () => {
    setIsAdminLoggedIn(false);
    sessionStorage.removeItem('dsvv_auth_token');
    sessionStorage.removeItem('dsvv_admin_logged_in');
    setStudents([]);
    setAdminTab('dashboard');
  };

  const handleCenterLogin = async (e) => {
    e.preventDefault();
    setCenterLoginError('');
    const q = centerCodeInput.trim().toUpperCase();
    const p = centerPasswordInput.trim();

    try {
      const res = await api.login(q, p, 'center');
      if (res.token) {
        sessionStorage.setItem('dsvv_auth_token', res.token);
        sessionStorage.setItem('dsvv_center_logged_in', JSON.stringify(res.center));
        setLoggedCenter(res.center);
        setCenterCodeInput('');
        setCenterPasswordInput('');
        setCenterTab('candidates');
        try {
          const db = await api.getDb();
          const serverStudents = sanitizeStudents(db.students || []);
          suppressAutoSyncRef.current = true;
          setStudents(serverStudents);
          setCourses(sanitizeCourses(db.courses && db.courses.length > 0 ? db.courses : DEFAULT_COURSES));
          setCenters(db.centers && db.centers.length > 0 ? db.centers : DEFAULT_CENTERS);
        } catch (_) {}
        setServerOnline(true);
        setServerErrorMsg('');
        setDbLoaded(true);
      }
    } catch (err) {
      setCenterLoginError(err.message || 'Invalid Center ID / Email or Password.');
    }
  };

  const handleCenterSignOut = () => {
    setLoggedCenter(null);
    sessionStorage.removeItem('dsvv_auth_token');
    sessionStorage.removeItem('dsvv_center_logged_in');
    setStudents([]);
  };

  const handleRegisterCenterSubmit = (e) => {
    e.preventDefault();
    if (!newCenterForm.centerName || !newCenterForm.centerCode || !newCenterForm.password) {
      alert('Please fill in all required center details.');
      return;
    }

    const exists = centers.some(c => c.centerCode.toUpperCase() === newCenterForm.centerCode.trim().toUpperCase());
    if (exists) {
      alert('A center with this Center ID / Code already exists. Please choose a different code.');
      return;
    }

    const newCenter = {
      id: `ctr-${Date.now()}`,
      centerName: newCenterForm.centerName.trim().toUpperCase(),
      centerCode: newCenterForm.centerCode.trim().toUpperCase(),
      coordinatorName: newCenterForm.coordinatorName.trim().toUpperCase(),
      email: newCenterForm.email.trim(),
      phone: newCenterForm.phone.trim(),
      password: newCenterForm.password.trim(),
      status: 'pending',
      walletBalance: 0,
      createdAt: new Date().toISOString().split('T')[0],
      transactions: []
    };

    setCenters(prev => [newCenter, ...prev]);
    setShowCenterRegisterModal(false);
    setNewCenterForm({ centerName: '', centerCode: '', coordinatorName: '', email: '', phone: '', password: '' });
    setCenterRegisterSuccessMsg('Center Registration Submitted! Your Center will become active after approval by the University Administrator.');
  };

  const handleApproveCenter = (centerId) => {
    setCenters(prev => prev.map(c => c.id === centerId ? { ...c, status: 'approved' } : c));
    confetti({ particleCount: 60, spread: 50 });
  };

  const handleRejectCenter = (centerId) => {
    setCenters(prev => prev.map(c => c.id === centerId ? { ...c, status: 'rejected' } : c));
  };

  const handleDeleteCenter = (centerId) => {
    if (!confirm('Delete this examination center record?')) return;
    setCenters(prev => prev.filter(c => c.id !== centerId));
  };

  // ============================================================
  // WALLET OPERATIONS
  // ============================================================
  const openWalletTopupModal = (center) => {
    setWalletTopupModal({
      open: true,
      centerId: center.id,
      centerName: center.centerName,
      centerCode: center.centerCode,
      amount: '',
      description: 'Admin Wallet Recharge'
    });
  };

  const handleWalletTopupSubmit = (e) => {
    e.preventDefault();
    const amt = parseFloat(walletTopupModal.amount);
    if (isNaN(amt) || amt <= 0) {
      alert('Please enter a valid recharge amount.');
      return;
    }

    const now = new Date();
    const dateStr = now.toISOString().replace('T', ' ').slice(0, 16);

    setCenters(prev => prev.map(c => {
      if (c.id === walletTopupModal.centerId) {
        const newBal = (c.walletBalance || 0) + amt;
        const tx = {
          id: `tx-${Date.now()}`,
          date: dateStr,
          type: 'credit',
          amount: amt,
          description: walletTopupModal.description || 'Admin Wallet Recharge',
          balanceAfter: newBal
        };
        return {
          ...c,
          walletBalance: newBal,
          transactions: [tx, ...(c.transactions || [])]
        };
      }
      return c;
    }));

    setWalletTopupModal({ open: false, centerId: '', centerName: '', centerCode: '', amount: '', description: '' });
    confetti({ particleCount: 70, spread: 60 });
  };

  // ============================================================
  // SELECTIVE PUBLISHING HANDLERS
  // ============================================================
  const startPublishDocs = (student) => {
    setPublishingStudent(student);
    const defaults = { marksheets: {}, admitCards: {}, results: {}, idCards: {} };
    const course = courses.find(c => normalizeSpace(c.name).toLowerCase() === normalizeSpace(student.course).toLowerCase());
    const courseTerms = course ? getTermNames(course) : [];
    const msTerms = Object.keys(student.marksheets || {});
    const terms = Array.from(new Set([...msTerms, ...courseTerms]));
    terms.forEach(t => {
      defaults.marksheets[t] = student.publishedDocs?.marksheets?.[t] !== undefined ? student.publishedDocs.marksheets[t] : true;
      defaults.admitCards[t] = student.publishedDocs?.admitCards?.[t] !== undefined ? student.publishedDocs.admitCards[t] : true;
      defaults.results[t] = student.publishedDocs?.results?.[t] !== undefined ? student.publishedDocs.results[t] : true;
      defaults.idCards[t] = student.publishedDocs?.idCards?.[t] !== undefined ? student.publishedDocs.idCards[t] : true;
    });
    setLocalPublishDocs(defaults);
  };

  const submitPublishSettings = () => {
    if (!publishingStudent) return;
    const hasAny = Object.values(localPublishDocs.marksheets || {}).some(v => v) ||
                   Object.values(localPublishDocs.admitCards || {}).some(v => v) ||
                   Object.values(localPublishDocs.results || {}).some(v => v) ||
                   Object.values(localPublishDocs.idCards || {}).some(v => v);

    suppressAutoSyncRef.current = true;
    setStudents(prev => prev.map(s => {
      if (s.id === publishingStudent.id) {
        return {
          ...s,
          isPublished: hasAny,
          publishedDocs: localPublishDocs
        };
      }
      return s;
    }));

    api.publishStudent(publishingStudent.id, localPublishDocs).catch(() => {});
    setPublishingStudent(null);
    confetti({ particleCount: 50, spread: 40 });
  };

  // ============================================================
  // STUDENT REGISTRATION & MARKS ALGORITHM (DSVV WORKFLOW)
  // ============================================================
  const resetForm = () => {
    const session = '2024-2026';
    const { nextRoll, nextEnroll } = getNextSequentialNumbers(session);
    const c = courses[0];
    const defaultCourseName = c?.name || '';
    const terms = c ? getTermNames(c) : [];
    const firstTerm = terms[0] || '';
    const { newDmcs, newDates } = populateAutoDmcsAndDates(defaultCourseName, session);

    setFormData({
      name: '',
      fatherName: '',
      motherName: '',
      dob: '',
      courseName: defaultCourseName,
      session: session,
      email: '',
      rollNo: nextRoll,
      enrollmentNo: nextEnroll,
      schoolCollege: '',
      photo: '',
      centerCode: loggedCenter ? loggedCenter.centerCode : ''
    });
    setSelectedTerm(firstTerm || '');
    setFormMarksheets({});
    setFormDmcNumbers(newDmcs);
    setFormIssueDates(newDates);
    setFormSubjects({});
    setTargetPercentage('');
    setEditingStudentId(null);
    setIsCompleteEdit(false);
    setCropSrc(null);
  };

  const startEdit = (student, complete) => {
    setEditingStudentId(student.id);
    setIsCompleteEdit(complete);
    setFormData({
      name: normalizeSpace(student.name).toUpperCase(),
      fatherName: normalizeSpace(student.fatherName).toUpperCase(),
      motherName: normalizeSpace(student.motherName).toUpperCase(),
      dob: student.dob,
      courseName: student.course,
      session: normalizeSpace(student.session).toUpperCase(),
      email: student.email || '',
      rollNo: normalizeSpace(student.rollNo),
      enrollmentNo: normalizeSpace(student.enrollmentNo),
      schoolCollege: student.schoolCollege || '',
      photo: student.photo,
      centerCode: student.centerCode || ''
    });
    const terms = Object.keys(student.marksheets || {});
    const initialMarks = {};
    const initialDmcs = {};
    const initialDates = {};
    const initialSubjects = {};
    terms.forEach(t => {
      initialMarks[t] = student.marksheets[t]?.marks || {};
      initialDmcs[t] = student.marksheets[t]?.dmcNo || '';
      initialDates[t] = student.marksheets[t]?.issueDate || '';
      if (student.marksheets[t]?.subjects && Array.isArray(student.marksheets[t].subjects) && student.marksheets[t].subjects.length > 0) {
        initialSubjects[t] = JSON.parse(JSON.stringify(student.marksheets[t].subjects));
      }
    });
    setFormMarksheets(initialMarks);
    setFormDmcNumbers(initialDmcs);
    setFormIssueDates(initialDates);
    setFormSubjects(initialSubjects);
    setSelectedTerm(terms[0] || '');
    setAdminTab('add-student');
  };

  const getCurrentTermSubjects = (term = selectedTerm) => {
    let subs = [];
    if (formSubjects[term] && Array.isArray(formSubjects[term])) {
      subs = formSubjects[term];
    } else {
      const course = courses.find(c => c.name.toLowerCase() === (formData.courseName || '').toLowerCase());
      subs = (course && course.terms && course.terms[term]) ? course.terms[term] : [];
    }
    return subs.map(s => ({
      ...s,
      code: (s.code || '').toUpperCase(),
      name: (s.name || '').toUpperCase()
    }));
  };

  const handleSubjectFieldChange = (idx, field, value) => {
    const currentList = getCurrentTermSubjects(selectedTerm).map(s => ({ ...s }));
    if (!currentList[idx]) return;

    const oldCode = currentList[idx].code;
    const finalVal = (field === 'code' || field === 'name')
      ? String(value || '').toUpperCase()
      : ((field === 'minMarks' || field === 'maxMarks') ? (parseInt(value) || 0) : value);

    currentList[idx] = {
      ...currentList[idx],
      [field]: finalVal
    };

    setFormSubjects(prev => ({
      ...prev,
      [selectedTerm]: currentList
    }));

    // If code changed, migrate mark in formMarksheets
    if (field === 'code' && oldCode && oldCode !== finalVal) {
      setFormMarksheets(prev => {
        const termMarks = { ...(prev[selectedTerm] || {}) };
        if (oldCode in termMarks) {
          termMarks[finalVal] = termMarks[oldCode];
          delete termMarks[oldCode];
        }
        return { ...prev, [selectedTerm]: termMarks };
      });
    }
  };

  const handleAddSubjectRow = () => {
    const currentList = getCurrentTermSubjects(selectedTerm).map(s => ({ ...s }));
    const nextNum = currentList.length + 1;
    const newSub = {
      code: `SUB-${nextNum.toString().padStart(3, '0')}`,
      name: `NEW SUBJECT ${nextNum}`,
      minMarks: 40,
      maxMarks: 100
    };
    setFormSubjects(prev => ({
      ...prev,
      [selectedTerm]: [...currentList, newSub]
    }));
  };

  const handleDeleteSubjectRow = (idx) => {
    const currentList = getCurrentTermSubjects(selectedTerm).map(s => ({ ...s }));
    if (currentList.length <= 1) {
      alert('A semester must have at least one subject.');
      return;
    }
    const removed = currentList[idx];
    const updatedList = currentList.filter((_, i) => i !== idx);
    setFormSubjects(prev => ({
      ...prev,
      [selectedTerm]: updatedList
    }));
    if (removed && removed.code) {
      setFormMarksheets(prev => {
        const termMarks = { ...(prev[selectedTerm] || {}) };
        delete termMarks[removed.code];
        return { ...prev, [selectedTerm]: termMarks };
      });
    }
  };

  const handleResetTermSubjects = () => {
    const course = courses.find(c => c.name.toLowerCase() === (formData.courseName || '').toLowerCase());
    if (!course || !selectedTerm) return;
    const defaultSubs = (course.terms && course.terms[selectedTerm]) ? JSON.parse(JSON.stringify(course.terms[selectedTerm])) : [];
    setFormSubjects(prev => ({
      ...prev,
      [selectedTerm]: defaultSubs
    }));
  };

  const handleMarkChange = (subCode, val, maxMarks) => {
    const num = val === '' ? '' : Math.min(maxMarks, Math.max(0, parseInt(val) || 0));
    setFormMarksheets(prev => ({
      ...prev,
      [selectedTerm]: { ...(prev[selectedTerm] || {}), [subCode]: num }
    }));
  };

  // Precise Percentage Distribution Algorithm
  const handleGenerateMarks = () => {
    const pctVal = parseInt(targetPercentage);
    if (isNaN(pctVal) || pctVal < 35 || pctVal > 100) {
      alert('Please enter a target percentage between 35 and 100.');
      return;
    }

    const course = courses.find(c => c.name.toLowerCase() === (formData.courseName || '').toLowerCase());
    const activeSubjects = getCurrentTermSubjects(selectedTerm);
    if (!course || !selectedTerm || !activeSubjects || activeSubjects.length === 0) {
      alert('Please select a valid course and term/semester first.');
      return;
    }

    const totalMaxMarks = activeSubjects.reduce((sum, s) => sum + (parseInt(s.maxMarks) || 100), 0);
    const targetTotal = Math.round(totalMaxMarks * (pctVal / 100));

    let lowBound = 40;
    let highBound = 80;

    if (pctVal < 40) {
      lowBound = Math.max(0, pctVal - 10);
      highBound = Math.min(100, pctVal + 15);
    } else if (pctVal > 80) {
      lowBound = Math.max(0, pctVal - 15);
      highBound = Math.min(100, pctVal + 10);
    }

    const generated = {};
    let currentSum = 0;

    activeSubjects.forEach(sub => {
      const maxM = parseInt(sub.maxMarks) || 100;
      const factor = maxM / 100;
      const subLow = Math.round(lowBound * factor);
      const subHigh = Math.round(highBound * factor);
      const randomVal = Math.floor(Math.random() * (subHigh - subLow + 1)) + subLow;
      generated[sub.code] = randomVal;
      currentSum += randomVal;
    });

    let diff = targetTotal - currentSum;
    let attempts = 0;
    const maxAttempts = 1000;

    while (diff !== 0 && attempts < maxAttempts) {
      attempts++;
      const indices = Array.from({ length: activeSubjects.length }, (_, i) => i);
      indices.sort(() => Math.random() - 0.5);

      for (let idx of indices) {
        if (diff === 0) break;
        const sub = activeSubjects[idx];
        const maxM = parseInt(sub.maxMarks) || 100;
        const factor = maxM / 100;
        const subLow = Math.round(lowBound * factor);
        const subHigh = Math.round(highBound * factor);

        let currentVal = generated[sub.code];
        if (diff > 0 && currentVal < subHigh) {
          generated[sub.code] += 1;
          diff -= 1;
        } else if (diff < 0 && currentVal > subLow) {
          generated[sub.code] -= 1;
          diff += 1;
        }
      }
    }

    setFormMarksheets(prev => ({
      ...prev,
      [selectedTerm]: generated
    }));

    if (!formDmcNumbers[selectedTerm]) {
      const { nextDmc } = getNextSequentialNumbers(formData.session || '2024-2026');
      setFormDmcNumbers(prev => ({ ...prev, [selectedTerm]: nextDmc }));
    }
    if (!formIssueDates[selectedTerm] || formIssueDates[selectedTerm] === '') {
      const autoDate = getAutoIssueDate(formData.session, formData.courseName, selectedTerm);
      setFormIssueDates(prev => ({ ...prev, [selectedTerm]: autoDate }));
    }
  };

  const handleSaveStudent = (e) => {
    e.preventDefault();
    const cleanedForm = {
      ...formData,
      name: normalizeSpace(formData.name).toUpperCase(),
      fatherName: normalizeSpace(formData.fatherName).toUpperCase(),
      motherName: normalizeSpace(formData.motherName).toUpperCase(),
      courseName: normalizeSpace(formData.courseName),
      session: normalizeSpace(formData.session).toUpperCase(),
      rollNo: normalizeSpace(formData.rollNo),
      enrollmentNo: normalizeSpace(formData.enrollmentNo),
      email: String(formData.email || '').trim(),
      schoolCollege: String(formData.schoolCollege || '').trim()
    };

    if (!cleanedForm.name || !cleanedForm.fatherName || !cleanedForm.motherName || !cleanedForm.dob || !cleanedForm.courseName || !cleanedForm.session) {
      alert('Please fill all required fields.');
      return;
    }

    const isCenterAction = currentView === 'center' && loggedCenter;
    const admissionFee = 500;

    if (isCenterAction && !editingStudentId) {
      if ((loggedCenter.walletBalance || 0) < admissionFee) {
        alert(`Insufficient Center Wallet Balance (Available: ₹${loggedCenter.walletBalance || 0}). Registration requires ₹${admissionFee}. Please request a wallet recharge from Admin.`);
        return;
      }
    }

    const course = courses.find(c => normalizeSpace(c.name).toLowerCase() === cleanedForm.courseName.toLowerCase());
    const terms = getTermNames(course);
    const marksheetsData = {};
    const { nextDmc } = getNextSequentialNumbers(cleanedForm.session || '2024-2026');

    terms.forEach((t, idx) => {
      const autoDate = getAutoIssueDate(cleanedForm.session, cleanedForm.courseName, t);
      const autoDmc = nextDmc + idx;
      const termSubjects = (formSubjects[t] && formSubjects[t].length > 0)
        ? formSubjects[t]
        : ((course && course.terms && course.terms[t]) ? course.terms[t] : []);
      marksheetsData[t] = {
        dmcNo: formDmcNumbers[t] || autoDmc,
        issueDate: formIssueDates[t] || autoDate,
        marks: formMarksheets[t] || {},
        subjects: termSubjects
      };
    });

    const publishedDocs = { marksheets: {}, admitCards: {}, results: {}, idCards: {} };
    terms.forEach(t => {
      publishedDocs.marksheets[t] = true;
      publishedDocs.admitCards[t] = true;
      publishedDocs.results[t] = true;
      publishedDocs.idCards[t] = true;
    });

    if (editingStudentId) {
      const existing = students.find(s => s.id === editingStudentId);
      const existingPd = existing?.publishedDocs;
      const mergedPd = existingPd ? {
        ...existingPd,
        marksheets: { ...publishedDocs.marksheets, ...(existingPd.marksheets || {}) },
        admitCards: { ...publishedDocs.admitCards, ...(existingPd.admitCards || {}) },
        results: { ...publishedDocs.results, ...(existingPd.results || {}) },
        idCards: { ...publishedDocs.idCards, ...(existingPd.idCards || {}) }
      } : publishedDocs;
      const updated = {
        ...existing,
        ...cleanedForm,
        course: cleanedForm.courseName,
        marksheets: marksheetsData,
        publishedDocs: mergedPd,
        isPublished: existing?.isPublished !== undefined ? existing.isPublished : true
      };
      suppressAutoSyncRef.current = true;
      setStudents(prev => prev.map(s => s.id === editingStudentId ? updated : s));
      api.updateStudent(editingStudentId, {
        ...cleanedForm,
        course: cleanedForm.courseName,
        marksheetsData,
        publishedDocs: mergedPd,
        isPublished: updated.isPublished,
        isCompleteEdit
      }).catch(err => console.error('API update failed:', err));
    } else {
      const newStudent = {
        id: `std-${Date.now()}`,
        name: cleanedForm.name,
        fatherName: cleanedForm.fatherName,
        motherName: cleanedForm.motherName,
        dob: cleanedForm.dob,
        course: cleanedForm.courseName,
        session: cleanedForm.session,
        email: cleanedForm.email,
        photo: cleanedForm.photo,
        rollNo: cleanedForm.rollNo,
        enrollmentNo: cleanedForm.enrollmentNo,
        schoolCollege: cleanedForm.schoolCollege,
        centerCode: isCenterAction ? loggedCenter.centerCode : (cleanedForm.centerCode || 'DSVV-MAIN'),
        isPublished: true,
        marksheets: marksheetsData,
        publishedDocs
      };

      suppressAutoSyncRef.current = true;
      setStudents(prev => [newStudent, ...prev]);
      api.createStudent({ ...newStudent, courseName: cleanedForm.courseName, marksheetsData }).catch(err => console.error('API create failed:', err));

      if (isCenterAction) {
        const newBal = (loggedCenter.walletBalance || 0) - admissionFee;
        const tx = {
          id: `tx-${Date.now()}`,
          date: new Date().toISOString().replace('T', ' ').slice(0, 16),
          type: 'debit',
          amount: admissionFee,
          description: `Candidate Admission Fee (${cleanedForm.name} - Roll: ${cleanedForm.rollNo})`,
          balanceAfter: newBal
        };

        setCenters(prev => prev.map(c => {
          if (c.id === loggedCenter.id) {
            return { ...c, walletBalance: newBal, transactions: [tx, ...(c.transactions || [])] };
          }
          return c;
        }));
      }

      confetti({ particleCount: 80, spread: 60 });
    }

    if (currentView === 'admin') {
      setAdminTab('dashboard');
    } else if (currentView === 'center') {
      setCenterTab('candidates');
    }
    resetForm();
  };

  
  const handleDeleteCourse = (courseName) => {
    if (!confirm(`Are you sure you want to delete the course "${courseName}" and its semester curriculum?`)) return;
    setCourses(prev => {
      const updated = prev.filter(c => c.name.toLowerCase() !== courseName.toLowerCase());
      localStorage.setItem('dsvv_courses', JSON.stringify(updated));
      return updated;
    });
  };

  const handleDeleteStudent = (id) => {
    if (!confirm('Delete this candidate record?')) return;
    suppressAutoSyncRef.current = true;
    setStudents(prev => prev.filter(s => s.id !== id));
    api.deleteStudent(id).catch(() => {});
  };

  const handleCsvUpload = (e) => {
    e.preventDefault();
    if (!csvFile) { setCsvMessage('Please select a CSV file first.'); return; }
    setCsvMessage('Processing CSV...');

    api.uploadCsv(csvFile).then(result => {
      if (result.courses) {
        suppressAutoSyncRef.current = true;
        setCourses(result.courses);
      }
      setCsvMessage(`Successfully imported ${result.courses?.length || 0} course(s)!`);
      setCsvFile(null);
    }).catch(err => {
      const reader = new FileReader();
      reader.onload = (evt) => {
        try {
          const text = evt.target.result;
          const rows = parseCSVClient(text);
          const coursesMap = {};
          rows.forEach(row => {
            const name = row['Course'];
            if (!name) return;
            const termName = row['Semester'] || row['Year'] || 'General';
            const termType = row['Semester'] ? 'semester' : (row['Year'] ? 'year' : 'general');
            if (!coursesMap[name]) coursesMap[name] = { name, type: termType, terms: {} };
            if (!coursesMap[name].terms[termName]) coursesMap[name].terms[termName] = [];
            coursesMap[name].terms[termName].push({
              code: row['Course Code'] || '',
              name: row['Subject'] || '',
              maxMarks: parseInt(row['Max Marks']) || 100,
              minMarks: parseInt(row['Min Marks']) || 40
            });
          });
          const newCourses = Object.values(coursesMap);
          if (newCourses.length > 0) {
            setCourses(prev => {
              const updated = [...prev];
              newCourses.forEach(nc => {
                const idx = updated.findIndex(c => c.name.toLowerCase() === nc.name.toLowerCase());
                if (idx >= 0) updated[idx] = nc; else updated.push(nc);
              });
              return updated;
            });
            setCsvMessage(`Successfully imported ${newCourses.length} course(s) (local only)!`);
          } else {
            setCsvMessage('Could not parse any courses from CSV.');
          }
        } catch (err2) {
          setCsvMessage('Error parsing CSV file: ' + err2.message);
        }
      };
      reader.readAsText(csvFile);
    });
  };

  // ============================================================
  // PUBLIC RESULT PORTAL SEARCH
  // ============================================================
  const handlePortalSearch = () => {
    setPortalError('');
    setPortalStudent(null);
    setPortalCourse(null);
    const cleanName = normalizeSpace(portalName);
    const cleanVal = normalizeSpace(portalSearchVal).replace(/\s+/g, '');

    if (!cleanName && !cleanVal) {
      setPortalError('Please enter Student Name and/or Roll/Enrollment Number.');
      return;
    }

    const setupPortalStudent = (rawStudent, courseObj) => {
      const student = sanitizeStudents([rawStudent])[0] || rawStudent;
      const resolvedCourse = courseObj || courses.find(c => normalizeSpace(c.name).toLowerCase() === normalizeSpace(student.course).toLowerCase()) || { name: student.course, terms: {} };
      setPortalStudent(student);
      setPortalCourse(resolvedCourse);
      const pd = student.publishedDocs || {};
      const msTerms = Object.keys(student.marksheets || {});
      const cTerms = getTermNames(resolvedCourse);
      const allTerms = Array.from(new Set([...msTerms, ...cTerms]));
      const publishedTerms = allTerms.filter(t => 
        pd.marksheets?.[t] === true || 
        pd.admitCards?.[t] === true || 
        pd.results?.[t] === true || 
        pd.idCards?.[t] === true
      );
      const activeTerm = publishedTerms.length > 0 ? publishedTerms[0] : (allTerms[0] || '');
      setPortalActiveTerm(activeTerm);

      if (activeTerm) {
        if (pd.marksheets?.[activeTerm] === true) setPortalActiveTab('marksheet');
        else if (pd.admitCards?.[activeTerm] === true) setPortalActiveTab('admit');
        else if (pd.results?.[activeTerm] === true) setPortalActiveTab('result');
        else if (pd.idCards?.[activeTerm] === true) setPortalActiveTab('idcard');
        else setPortalActiveTab('');
      } else {
        setPortalActiveTab('');
      }
    };

    const findMatchingStudent = (list) => {
      if (!Array.isArray(list)) return null;
      return list.find(s => {
        if (s.isPublished === false) return false;
        const sRoll = normalizeSpace(s.rollNo).replace(/\s+/g, '').toLowerCase();
        const sEnroll = normalizeSpace(s.enrollmentNo).replace(/\s+/g, '').toLowerCase();
        const nameOk = matchNames(cleanName, s.name);
        const valOk = cleanVal ? (sRoll === cleanVal.toLowerCase() || sEnroll === cleanVal.toLowerCase()) : true;
        return nameOk && valOk;
      });
    };

    if (!serverOnline) {
      setPortalError('Server Error: University server is currently offline. Please contact the administrator.');
      return;
    }

    // Try API search first, with automatic normalized fallback against live database state
    api.searchPublic(cleanName, cleanVal).then(result => {
      if (result.student) {
        setupPortalStudent(result.student, result.course);
      } else {
        const localMatch = findMatchingStudent(students);
        if (localMatch) {
          setupPortalStudent(localMatch);
        } else {
          setPortalError('No student record found matching the provided credentials. Please check the spelling and Roll/Enrollment Number.');
        }
      }
    }).catch(async (err) => {
      if (!serverOnline || err.message?.includes('Failed to fetch') || err.message?.includes('NetworkError') || err.message?.includes('timed out') || err.message?.includes('502') || err.message?.includes('503') || err.message?.includes('504') || err.message?.includes('500') || err.message?.includes('530')) {
        setPortalError('Server Error: University server is currently offline. Please contact the administrator.');
        return;
      }

      // If search with name failed (e.g. backend exact-name mismatch or invisible whitespace),
      // and roll/enrollment number was provided, query by roll/enrollment and verify name client-side!
      if (cleanVal) {
        try {
          const fallbackRes = await api.searchPublic('', cleanVal);
          if (fallbackRes && fallbackRes.student && matchNames(cleanName, fallbackRes.student.name)) {
            setupPortalStudent(fallbackRes.student, fallbackRes.course);
            return;
          }
        } catch (_) {}
      }

      const localMatch = findMatchingStudent(students);
      if (localMatch) {
        setupPortalStudent(localMatch);
        return;
      }
      api.getDb().then(db => {
        const freshStudents = sanitizeStudents(db.students || []);
        if (freshStudents.length > 0) {
          suppressAutoSyncRef.current = true;
          setStudents(freshStudents);
        }
        const freshMatch = findMatchingStudent(freshStudents);
        if (freshMatch) {
          setupPortalStudent(freshMatch);
        } else {
          setPortalError('No student record found matching the provided credentials. Please check the spelling and Roll/Enrollment Number.');
        }
      }).catch(() => {
        setPortalError('No student record found matching the provided credentials. Please check the spelling and Roll/Enrollment Number.');
      });
    });
  };

  // Filtered lists
  const filteredStudents = students.filter(s => {
    const mc = searchCourse ? s.course?.toLowerCase().includes(searchCourse.toLowerCase()) : true;
    const ms = searchSession ? s.session?.toLowerCase().includes(searchSession.toLowerCase()) : true;
    return mc && ms;
  });

  const centerFilteredStudents = students.filter(s => {
    const matchCenter = loggedCenter ? (s.centerCode === loggedCenter.centerCode || !s.centerCode) : true;
    const matchSearch = centerSearch ? (
      s.name?.toLowerCase().includes(centerSearch.toLowerCase()) ||
      String(s.rollNo)?.includes(centerSearch) ||
      s.enrollmentNo?.toLowerCase().includes(centerSearch.toLowerCase())
    ) : true;
    const matchCourse = centerCourseFilter ? s.course?.toLowerCase().includes(centerCourseFilter.toLowerCase()) : true;
    const matchSession = centerSessionFilter ? s.session?.toLowerCase().includes(centerSessionFilter.toLowerCase()) : true;
    return matchCenter && matchSearch && matchCourse && matchSession;
  });

  return (
    <div className={`app-root-container no-print ${currentView === 'portal' ? 'portal-view' : 'admin-view'}`}>
      
      {/* ============================================================
          TOP HEADER
         ============================================================ */}
      <header className="admin-header">
        <img src="Monogram.png" alt="DSVV" className="logo-monogram-top" />
        <div className="header-brand">
          <h1 className="header-univ-title">DEV SANSKRITI VISHWAVIDYALAYA</h1>
          <p className="header-univ-sub">DURG, CHHATTISGARH &bull; ADMINISTRATIVE SYSTEMS</p>
        </div>
        <nav className="header-nav-actions">
          <button className={`nav-mode-btn ${currentView === 'admin' ? 'active' : ''}`} onClick={() => setCurrentView('admin')}>
            <Sliders size={16} /> Admin Portal
          </button>
          <button className={`nav-mode-btn ${currentView === 'center' ? 'active' : ''}`} onClick={() => setCurrentView('center')}>
            <Building2 size={16} /> Center Portal
          </button>
          <button className={`nav-mode-btn ${currentView === 'portal' ? 'active' : ''}`} onClick={() => { setCurrentView('portal'); setPortalStudent(null); setPortalError(''); }}>
            <Globe size={16} /> Result Portal
          </button>
          <a href="/" className="nav-mode-btn" style={{ textDecoration: 'none' }}>
            <Home size={16} /> Main Website
          </a>
        </nav>
      </header>

      {/* STICKY SERVER ERROR BANNER (shows whenever server is offline) */}
      {!serverOnline && (
        <div style={{
          backgroundColor: '#fef2f2',
          borderBottom: '2px solid #ef4444',
          color: '#991b1b',
          padding: '12px 24px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          flexWrap: 'wrap',
          boxShadow: '0 2px 8px rgba(239, 68, 68, 0.1)',
          position: 'relative',
          zIndex: 1000
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <AlertCircle size={20} color="#dc2626" style={{ flexShrink: 0 }} />
            <span style={{ fontSize: '13.5px', fontWeight: '500' }}>
              <strong>Server Error:</strong> University server is currently offline. Please contact the administrator.
            </span>
          </div>
          <button 
            onClick={fetchInitialData} 
            disabled={isRetrying}
            style={{
              background: '#dc2626',
              color: '#ffffff',
              border: 'none',
              borderRadius: '6px',
              padding: '6px 14px',
              fontSize: '12px',
              fontWeight: '600',
              cursor: isRetrying ? 'not-allowed' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            <RefreshCw size={12} className={isRetrying ? 'animate-spin' : ''} /> {isRetrying ? 'Checking...' : 'Retry Connection'}
          </button>
        </div>
      )}

      {!serverOnline && (!students || students.length === 0) ? (
        <main style={{ minHeight: 'calc(100vh - 120px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '2rem' }}>
          <div style={{ maxWidth: '520px', width: '100%', background: '#fff', borderRadius: '12px', border: '1px solid #fee2e2', padding: '2.5rem 2rem', textAlign: 'center', boxShadow: '0 10px 25px -5px rgba(239, 68, 68, 0.15)' }}>
            <div style={{ width: '64px', height: '64px', borderRadius: '50%', backgroundColor: '#fee2e2', color: '#dc2626', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 1.5rem auto' }}>
              <AlertCircle size={36} />
            </div>
            <h2 style={{ color: '#0d2149', fontSize: '1.4rem', fontWeight: '700', marginBottom: '0.75rem' }}>
              SERVER ERROR
            </h2>
            <p style={{ color: '#475569', fontSize: '0.95rem', lineHeight: '1.6', marginBottom: '1.5rem' }}>
              Could not connect to the University Server. The server is currently offline or unreachable.
            </p>
            <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', padding: '12px 16px', fontSize: '13px', color: '#991b1b', marginBottom: '1.5rem', textAlign: 'left' }}>
              <strong>Notice:</strong> Please ensure the server is turned on and connected to the network, or contact the university administrator.
            </div>
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', flexWrap: 'wrap' }}>
              <button 
                onClick={fetchInitialData} 
                disabled={isRetrying}
                className="btn-primary" 
                style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 20px', background: '#0d2149', cursor: isRetrying ? 'not-allowed' : 'pointer' }}
              >
                <RefreshCw size={16} className={isRetrying ? 'animate-spin' : ''} /> {isRetrying ? 'Checking...' : 'Retry Connection'}
              </button>
              <a href="/" className="btn-secondary" style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 20px', textDecoration: 'none' }}>
                <Home size={16} /> Main Website
              </a>
            </div>
          </div>
        </main>
      ) : (
        <>
      {/* ============================================================
          1. ADMIN PORTAL VIEW
         ============================================================ */}
      {currentView === 'admin' && (
        !isAdminLoggedIn ? (
          /* Admin Login Screen */
          <main className="portal-container" style={{ minHeight: 'calc(100vh - 64px)' }}>
            <div className="portal-search" style={{ maxWidth: '440px' }}>
              <div className="portal-logo">
                <img src="Monogram.png" alt="DSVV" style={{ height: '70px', marginBottom: '12px' }} />
                <h1 style={{ fontSize: '1.2rem', color: '#0d2149' }}>ADMINISTRATOR LOGIN</h1>
                <h2 style={{ fontSize: '0.8rem', color: '#d4af37' }}>DEV SANSKRITI VISHWAVIDYALAYA</h2>
              </div>
              <form onSubmit={handleAdminLogin} className="portal-form">
                <div className="input-group">
                  <User size={20} />
                  <input 
                    placeholder="Admin Username" 
                    value={adminUsernameInput} 
                    onChange={e => setAdminUsernameInput(e.target.value)} 
                    required 
                  />
                </div>
                <div className="input-group">
                  <Lock size={20} />
                  <input 
                    type="password" 
                    placeholder="Admin Password" 
                    value={adminPasswordInput} 
                    onChange={e => setAdminPasswordInput(e.target.value)} 
                    required 
                  />
                </div>
                {adminLoginError && <div className="portal-error"><AlertCircle size={16} /> {adminLoginError}</div>}
                <button type="submit" className="btn-primary" style={{ background: '#0d2149', marginTop: '8px' }}>
                  <ShieldCheck size={18} /> Sign In as Administrator
                </button>
              </form>
            </div>
          </main>
        ) : (
          /* Logged-in Admin Workspace */
          <div className="admin-view-wrapper">
            <aside className="dashboard-sidebar no-print">
              <div className="sidebar-heading">Navigator</div>
              <ul className="sidebar-nav-list">
                <li className={`sidebar-link ${adminTab === 'dashboard' ? 'active' : ''}`} onClick={() => setAdminTab('dashboard')}>
                  <Eye className="sidebar-link-icon" size={20} /><span>Dashboard List</span>
                </li>
                <li className={`sidebar-link ${adminTab === 'add-student' ? 'active' : ''}`} onClick={() => { resetForm(); setAdminTab('add-student'); }}>
                  <UserPlus className="sidebar-link-icon" size={20} /><span>Add Student</span>
                </li>
                <li className={`sidebar-link ${adminTab === 'courses' ? 'active' : ''}`} onClick={() => setAdminTab('courses')}>
                  <BookOpen className="sidebar-link-icon" size={20} /><span>Course Manager</span>
                </li>
                <li className={`sidebar-link ${adminTab === 'centers' ? 'active' : ''}`} onClick={() => setAdminTab('centers')}>
                  <Building2 className="sidebar-link-icon" size={20} /><span>Center Admissions</span>
                </li>
                <li className={`sidebar-link ${adminTab === 'cloud-sync' ? 'active' : ''}`} onClick={() => { setCloudSyncMsg({ type: '', text: '' }); setAdminTab('cloud-sync'); }}>
                  <Cloud className="sidebar-link-icon" size={20} /><span>Google Drive Sync</span>
                </li>
              </ul>
              
              <div style={{ marginTop: 'auto', padding: '16px 20px', borderTop: '1px solid rgba(255, 255, 255, 0.08)' }}>
                <button 
                  onClick={handleAdminSignOut} 
                  style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#f87171', fontSize: '13px', fontWeight: '600', cursor: 'pointer', border: 'none', background: 'none' }}
                >
                  <LogOut size={16} /> Sign Out
                </button>
                <div style={{ fontSize: '11px', color: serverOnline ? '#10b981' : '#f87171', marginTop: '10px', display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '600' }}>
                  <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: serverOnline ? '#10b981' : '#ef4444', display: 'inline-block', boxShadow: serverOnline ? '0 0 6px #10b981' : '0 0 6px #ef4444' }}></span>
                  {serverOnline ? 'University Server Online' : 'Server Offline (Contact Admin)'}
                </div>
              </div>
            </aside>

            <main className="admin-content-panel">
              {/* DASHBOARD TAB (EXACT DSVV CARD LAYOUT WITH PUBLISH, PARTIAL, COMPLETE) */}
              {adminTab === 'dashboard' && (
                <div className="tab-content">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px', flexWrap: 'wrap' }}>
                    <div>
                      <h2 style={{ margin: 0, fontSize: '1.6rem', color: '#0d2149' }}>Student Records Dashboard</h2>
                      <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#64748b' }}>Total registered students: {students.length}</p>
                    </div>
                    <button className="btn-primary" onClick={() => { resetForm(); setAdminTab('add-student'); }}>
                      <UserPlus size={16} style={{ marginRight: '6px', verticalAlign: 'middle' }} /> Register Student
                    </button>
                  </div>
                  
                  <div className="search-filters" style={{ display: 'flex', gap: '12px', marginBottom: '24px' }}>
                    <div style={{ flex: 1, position: 'relative' }}>
                      <input style={{ width: '100%', padding: '10px 14px', borderRadius: '8px', border: '1px solid #cbd5e1' }} placeholder="Search by Course..." value={searchCourse} onChange={e => setSearchCourse(e.target.value)} />
                    </div>
                    <div style={{ flex: 1 }}>
                      <input style={{ width: '100%', padding: '10px 14px', borderRadius: '8px', border: '1px solid #cbd5e1' }} placeholder="Filter by Session..." value={searchSession} onChange={e => setSearchSession(e.target.value)} />
                    </div>
                  </div>

                  {filteredStudents.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '40px', background: '#fff', borderRadius: '12px' }}>
                      <User size={48} style={{ color: '#ccc', marginBottom: '10px' }} />
                      <p>No student records found.</p>
                    </div>
                  ) : (
                    <div className="student-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(340px, 100%), 1fr))', gap: '20px' }}>
                      {filteredStudents.map(s => (
                        <div key={s.id} style={{ background: '#fff', borderRadius: '14px', padding: '20px', border: '1px solid #e2e8f0', boxShadow: '0 4px 12px rgba(0,0,0,0.04)', display: 'flex', flexDirection: 'column', gap: '14px' }}>
                          
                          {/* Student Header */}
                          <div style={{ display: 'flex', gap: '14px', alignItems: 'center' }}>
                            <div style={{ width: '56px', height: '56px', borderRadius: '8px', overflow: 'hidden', border: '1px solid #e2e8f0', background: '#f8fafc', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                              {s.photo ? (
                                <img src={s.photo} alt={s.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                              ) : (
                                <User size={28} style={{ color: '#94a3b8' }} />
                              )}
                            </div>
                            <div>
                              <h3 style={{ margin: 0, fontSize: '15px', fontWeight: '700', color: '#0f172a' }}>{s.name}</h3>
                              <span style={{ fontSize: '12px', color: '#64748b' }}>{s.session}</span>
                            </div>
                          </div>

                          {/* Student Details */}
                          <div style={{ fontSize: '12.5px', color: '#334155', display: 'flex', flexDirection: 'column', gap: '5px', borderTop: '1px solid #f1f5f9', paddingTop: '10px' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: '#64748b' }}>Roll No:</span> <strong>{s.rollNo}</strong></div>
                            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: '#64748b' }}>Enroll No:</span> <strong>{s.enrollmentNo}</strong></div>
                            <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: '#64748b' }}>Course:</span> <strong style={{ textAlign: 'right', maxWidth: '200px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{s.course}</strong></div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px' }}>
                              <span style={{ color: '#64748b' }}>Status:</span>
                              <span style={{
                                padding: '2px 8px',
                                borderRadius: '4px',
                                fontSize: '10px',
                                fontWeight: '700',
                                textTransform: 'uppercase',
                                background: s.isPublished ? '#dcfce7' : '#f1f5f9',
                                color: s.isPublished ? '#166534' : '#64748b'
                              }}>
                                {s.isPublished ? 'PUBLISHED' : 'DRAFT'}
                              </span>
                            </div>
                          </div>

                          {/* Action Buttons: View, Partial, Complete, Publish, Live, Delete */}
                          <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap', borderTop: '1px solid #f1f5f9', paddingTop: '12px' }}>
                            <button 
                              className="btn-secondary" 
                              style={{ padding: '6px 10px', fontSize: '11.5px' }}
                              onClick={() => { setActiveDocStudent(s); const c = courses.find(x => x.name.toLowerCase() === s.course.toLowerCase()); setActiveDocTerm(getTermNames(c)[0] || ''); }}
                              title="View and Print Documents"
                            >
                              <Eye size={13} style={{ marginRight: '3px', verticalAlign: 'middle' }} /> View
                            </button>

                            <button 
                              className="btn-secondary" 
                              style={{ padding: '6px 10px', fontSize: '11.5px' }}
                              onClick={() => startEdit(s, false)}
                              title="Partial Edit: Student Details & Marks"
                            >
                              <Edit3 size={13} style={{ marginRight: '3px', verticalAlign: 'middle' }} /> Partial
                            </button>

                            <button 
                              className="btn-secondary" 
                              style={{ padding: '6px 10px', fontSize: '11.5px' }}
                              onClick={() => startEdit(s, true)}
                              title="Complete Edit: Change Structure"
                            >
                              <Sliders size={13} style={{ marginRight: '3px', verticalAlign: 'middle' }} /> Complete
                            </button>

                            <button 
                              className="btn-primary" 
                              style={{ padding: '6px 12px', fontSize: '11.5px', background: '#0d2149' }}
                              onClick={() => startPublishDocs(s)}
                              title="Configure publishing settings for Student Web Portal"
                            >
                              <CheckCircle size={13} style={{ marginRight: '3px', verticalAlign: 'middle' }} /> Publish
                            </button>

                            {s.isPublished && (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '11.5px', color: '#16a34a', fontWeight: '700' }} title="Live on Web Portal">
                                <CheckCircle size={13} /> Live
                              </span>
                            )}

                            <button 
                              className="btn-delete" 
                              style={{ padding: '6px 8px', marginLeft: 'auto' }}
                              onClick={() => handleDeleteStudent(s.id)}
                              title="Delete Record"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>

                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* ADD/EDIT STUDENT (EXACT DSVV WORKFLOW & LAYOUT) */}
              {adminTab === 'add-student' && (
                <div style={{ background: '#fff', borderRadius: '16px', padding: 'clamp(16px, 4vw, 36px) clamp(12px, 3vw, 40px)', boxShadow: '0 4px 20px rgba(0,0,0,0.06)', maxWidth: '1080px', margin: '0 auto' }}>
                  <div style={{ marginBottom: '28px', borderBottom: '1px solid #f1f5f9', paddingBottom: '16px' }}>
                    <h2 style={{ margin: 0, fontSize: '1.5rem', fontWeight: '700', color: '#0f172a' }}>
                      {editingStudentId ? (isCompleteEdit ? 'Complete Structure Edit' : 'Partial Student Edit') : 'Register New Student'}
                    </h2>
                    <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#64748b' }}>
                      Sequential Roll/Enrollment numbering will auto-apply.
                    </p>
                  </div>

                  <form onSubmit={handleSaveStudent} autoComplete="off">
                    {/* Row 1: Student Name, Father's Name, Mother's Name (3 columns) */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(240px, 100%), 1fr))', gap: '20px', marginBottom: '20px' }}>
                      <div className="form-group">
                        <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569', letterSpacing: '0.05em' }}>STUDENT NAME</label>
                        <input 
                          style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '14px' }}
                          value={formData.name} 
                          onChange={e => setFormData(p => ({ ...p, name: e.target.value.toUpperCase().replace(/\s{2,}/g, ' ') }))} 
                          onBlur={() => setFormData(p => ({ ...p, name: normalizeSpace(p.name).toUpperCase() }))}
                          required 
                        />
                      </div>
                      <div className="form-group">
                        <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569', letterSpacing: '0.05em' }}>FATHER'S NAME</label>
                        <input 
                          style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '14px' }}
                          value={formData.fatherName} 
                          onChange={e => setFormData(p => ({ ...p, fatherName: e.target.value.toUpperCase().replace(/\s{2,}/g, ' ') }))} 
                          onBlur={() => setFormData(p => ({ ...p, fatherName: normalizeSpace(p.fatherName).toUpperCase() }))}
                          required 
                        />
                      </div>
                      <div className="form-group">
                        <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569', letterSpacing: '0.05em' }}>MOTHER'S NAME</label>
                        <input 
                          style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '14px' }}
                          value={formData.motherName} 
                          onChange={e => setFormData(p => ({ ...p, motherName: e.target.value.toUpperCase().replace(/\s{2,}/g, ' ') }))} 
                          onBlur={() => setFormData(p => ({ ...p, motherName: normalizeSpace(p.motherName).toUpperCase() }))}
                          required 
                        />
                      </div>
                    </div>

                    {/* Row 2: DOB, Course, Session, Email (4 columns) */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '20px', marginBottom: '20px' }}>
                      <div className="form-group">
                        <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569', letterSpacing: '0.05em' }}>DATE OF BIRTH (DD/MM/YYYY)</label>
                        <input 
                          style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '14px' }}
                          placeholder="DD/MM/YYYY" 
                          maxLength={10} 
                          value={formData.dob} 
                          onChange={e => {
                            const d = e.target.value.replace(/\D/g, '').slice(0, 8);
                            let f = '';
                            if (d.length > 0) f = d.slice(0, 2);
                            if (d.length > 2) f += '/' + d.slice(2, 4);
                            if (d.length > 4) f += '/' + d.slice(4);
                            setFormData(p => ({ ...p, dob: f }));
                          }} 
                          required 
                        />
                      </div>
                      <div className="form-group">
                        <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569', letterSpacing: '0.05em' }}>COURSE</label>
                        <select 
                          style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '14px', background: '#fff' }}
                          value={formData.courseName} 
                          onChange={e => {
                            const cName = e.target.value;
                            const course = courses.find(c => c.name.toLowerCase() === cName.toLowerCase());
                            const firstTerm = course ? getTermNames(course)[0] : '';
                            const { newDmcs, newDates } = populateAutoDmcsAndDates(cName, formData.session || '2024-2026', formDmcNumbers, formIssueDates);
                            setFormData(p => ({ ...p, courseName: cName }));
                            setSelectedTerm(firstTerm || '');
                            setFormDmcNumbers(newDmcs);
                            setFormIssueDates(newDates);
                            setFormSubjects({});
                          }} 
                          required
                        >
                          <option value="">{courses.length === 0 ? 'No courses parsed. Upload CSV first.' : 'Select Course'}</option>
                          {courses.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                        </select>
                      </div>
                      <div className="form-group">
                        <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569', letterSpacing: '0.05em' }}>SESSION (FINAL END YEAR)</label>
                        <input 
                          style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '14px' }}
                          placeholder="e.g. 2026 FINAL or 2024-2026" 
                          value={formData.session} 
                          onChange={e => {
                            const newSession = e.target.value.toUpperCase();
                            setFormData(p => {
                              const nextState = { ...p, session: newSession };
                              if (!editingStudentId && /\b20\d{2}\b/.test(newSession)) {
                                const { nextRoll, nextEnroll } = getNextSequentialNumbers(newSession);
                                nextState.rollNo = nextRoll;
                                nextState.enrollmentNo = nextEnroll;
                              }
                              return nextState;
                            });
                            if (formData.courseName) {
                              const course = courses.find(c => c.name.toLowerCase() === formData.courseName.toLowerCase());
                              const terms = course ? getTermNames(course) : [];
                              const updatedDates = { ...formIssueDates };
                              terms.forEach(t => {
                                updatedDates[t] = getAutoIssueDate(newSession, formData.courseName, t);
                              });
                              setFormIssueDates(updatedDates);
                            }
                          }} 
                          required 
                        />
                      </div>
                      <div className="form-group">
                        <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569', letterSpacing: '0.05em' }}>EMAIL ID</label>
                        <input 
                          type="email"
                          style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '14px' }}
                          placeholder="student@example.com" 
                          value={formData.email} 
                          onChange={e => setFormData(p => ({ ...p, email: e.target.value }))} 
                        />
                      </div>
                    </div>

                    {/* Row 3: Roll Number, Enrollment Number (2 columns) */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(240px, 100%), 1fr))', gap: '20px', marginBottom: '24px' }}>
                      <div className="form-group">
                        <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569', letterSpacing: '0.05em' }}>ROLL NUMBER</label>
                        <input 
                          style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '14px', background: '#f8fafc' }}
                          value={formData.rollNo} 
                          onChange={e => {
                            const newRoll = e.target.value.trim();
                            setFormData(p => {
                              const oldRoll = String(p.rollNo || '').trim();
                              const oldEnroll = String(p.enrollmentNo || '').trim();
                              let updatedEnroll = p.enrollmentNo;
                              if (!editingStudentId && oldRoll && oldEnroll.endsWith(oldRoll) && newRoll) {
                                updatedEnroll = oldEnroll.slice(0, oldEnroll.length - oldRoll.length) + newRoll;
                              }
                              return { ...p, rollNo: newRoll, enrollmentNo: updatedEnroll };
                            });
                          }} 
                          required 
                        />
                      </div>
                      <div className="form-group">
                        <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569', letterSpacing: '0.05em' }}>ENROLLMENT NUMBER</label>
                        <input 
                          style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '14px', background: '#f8fafc' }}
                          value={formData.enrollmentNo} 
                          onChange={e => setFormData(p => ({ ...p, enrollmentNo: e.target.value.trim() }))} 
                          required 
                        />
                      </div>
                    </div>

                    {/* Row 3.5: School / College Name */}
                    <div style={{ marginBottom: '24px' }}>
                      <div className="form-group">
                        <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569', letterSpacing: '0.05em' }}>SCHOOL / COLLEGE NAME</label>
                        <input 
                          style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '14px' }}
                          placeholder="Enter School or College Name"
                          value={formData.schoolCollege} 
                          onChange={e => setFormData(p => ({ ...p, schoolCollege: e.target.value }))} 
                        />
                      </div>
                    </div>

                    {/* Row 4: Photo Upload with Preview & Crop */}
                    <div style={{ background: '#f8fafc', border: '1.5px dashed #cbd5e1', borderRadius: '12px', padding: '20px', marginBottom: '28px', display: 'flex', alignItems: 'center', gap: '24px' }}>
                      <div style={{ width: '80px', height: '80px', borderRadius: '8px', border: '2px solid #e2e8f0', background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', flexShrink: 0 }}>
                        {formData.photo ? (
                          <img src={formData.photo} alt="Preview" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        ) : (
                          <Image size={32} style={{ color: '#94a3b8' }} />
                        )}
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '12px', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                          UPLOAD STUDENT PHOTO (FREE CROP)
                        </label>
                        <input 
                          type="file" 
                          accept="image/*" 
                          onChange={e => {
                            if (e.target.files[0]) {
                              const r = new FileReader();
                              r.onload = () => setCropSrc(r.result);
                              r.readAsDataURL(e.target.files[0]);
                            }
                          }} 
                        />
                        <p style={{ margin: '6px 0 0', fontSize: '12px', color: '#64748b' }}>
                          Upload an image and crop it using our built-in precision cropping tool.
                        </p>
                      </div>
                    </div>

                    {/* ============================================================
                        SUBJECT MARKS ENTRY SECTION (EXACT DSVV WORKFLOW)
                       ============================================================ */}
                    {formData.courseName && (
                      <div style={{ marginTop: '28px', borderTop: '1px solid #e2e8f0', paddingTop: '24px', marginBottom: '28px' }}>
                        
                        {/* Header: Title & Semester Selector */}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                          <h3 style={{ margin: 0, fontSize: '1.2rem', color: '#0d2149', fontWeight: '700' }}>
                            SUBJECT MARKS ENTRY
                          </h3>
                          
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{ fontSize: '13px', color: '#475569', fontWeight: '600' }}>Select Semester/Year:</span>
                            <select 
                              value={selectedTerm} 
                              onChange={e => {
                                const t = e.target.value;
                                setSelectedTerm(t);
                                const autoDate = getAutoIssueDate(formData.session, formData.courseName, t);
                                if (!formDmcNumbers[t]) {
                                  const { nextDmc } = getNextSequentialNumbers(formData.session || '2024-2026');
                                  setFormDmcNumbers(prev => ({ ...prev, [t]: nextDmc }));
                                }
                                if (!formIssueDates[t]) {
                                  setFormIssueDates(prev => ({ ...prev, [t]: autoDate }));
                                }
                              }} 
                              style={{ padding: '8px 14px', borderRadius: '6px', border: '1.5px solid #cbd5e1', fontSize: '13px', background: '#fff' }}
                            >
                              {courses.find(c => c.name.toLowerCase() === formData.courseName.toLowerCase()) ? (
                                Object.keys(courses.find(c => c.name.toLowerCase() === formData.courseName.toLowerCase()).terms).map(t => (
                                  <option key={t} value={t}>{t}</option>
                                ))
                              ) : (
                                <option value="">Select Course</option>
                              )}
                            </select>
                          </div>
                        </div>

                        {/* Auto-generate Marks Block (Target Percentage + Generate Button) */}
                        <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '14px 20px', marginBottom: '16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{ fontSize: '13px', fontWeight: '600', color: '#334155' }}>Target Percentage:</span>
                            <input 
                              type="number"
                              min={35}
                              max={100}
                              placeholder="e.g. 75"
                              value={targetPercentage}
                              onChange={e => setTargetPercentage(e.target.value)}
                              style={{ width: '100px', padding: '8px 12px', borderRadius: '6px', border: '1.5px solid #cbd5e1', fontSize: '14px' }}
                            />
                            <span style={{ fontWeight: '700', color: '#475569' }}>%</span>
                          </div>
                          <button 
                            type="button" 
                            className="btn-primary"
                            style={{ margin: 0, padding: '8px 20px', fontSize: '13px', background: '#0d2149' }}
                            onClick={handleGenerateMarks}
                          >
                            Generate Marks
                          </button>
                        </div>

                        {/* DMC Number & Date of Issue Row */}
                        <div style={{ marginBottom: '16px', display: 'flex', gap: '24px', flexWrap: 'wrap', background: '#ffffff', padding: '12px 16px', border: '1px solid #e2e8f0', borderRadius: '8px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{ fontSize: '13px', fontWeight: '600', color: '#475569' }}>DMC Number for {selectedTerm || 'Term'}:</span>
                            <input 
                              type="text"
                              placeholder="e.g. 1001"
                              value={formDmcNumbers[selectedTerm] || ''}
                              onChange={e => setFormDmcNumbers(prev => ({ ...prev, [selectedTerm]: e.target.value }))}
                              style={{ width: '150px', padding: '6px 10px', borderRadius: '6px', border: '1.5px solid #cbd5e1', fontSize: '13px' }}
                            />
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{ fontSize: '13px', fontWeight: '600', color: '#475569' }}>Date of Issue:</span>
                            <input 
                              type="text"
                              placeholder="DD-MM-YYYY"
                              value={formIssueDates[selectedTerm] || ''}
                              onChange={e => setFormIssueDates(prev => ({ ...prev, [selectedTerm]: e.target.value }))}
                              style={{ width: '150px', padding: '6px 10px', borderRadius: '6px', border: '1.5px solid #cbd5e1', fontSize: '13px' }}
                            />
                          </div>
                        </div>

                        {/* Subject Marks Table */}
                        <div style={{ overflowX: 'auto' }}>
                          <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '10px', overflow: 'hidden' }}>
                            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                              <thead>
                                <tr style={{ background: '#f1f5f9', color: '#475569', textAlign: 'left', borderBottom: '1.5px solid #cbd5e1' }}>
                                  <th style={{ padding: '12px 14px', fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', width: '150px' }}>Code</th>
                                  <th style={{ padding: '12px 14px', fontSize: '11px', fontWeight: '700', textTransform: 'uppercase' }}>Subject Name</th>
                                  <th style={{ padding: '12px 14px', fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', textAlign: 'center', width: '90px' }}>Min Marks</th>
                                  <th style={{ padding: '12px 14px', fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', textAlign: 'center', width: '90px' }}>Max Marks</th>
                                  <th style={{ padding: '12px 14px', fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', textAlign: 'center', width: '130px' }}>Obtained Marks</th>
                                  <th style={{ padding: '12px 14px', fontSize: '11px', fontWeight: '700', textTransform: 'uppercase', textAlign: 'center', width: '60px' }}>Action</th>
                                </tr>
                              </thead>
                              <tbody>
                                {getCurrentTermSubjects(selectedTerm).map((sub, idx) => (
                                  <tr key={`${sub.code || 'sub'}-${idx}`} style={{ borderBottom: '1px solid #f1f5f9', background: idx % 2 === 0 ? '#fff' : '#f8fafc' }}>
                                    <td style={{ padding: '8px 10px' }}>
                                      <input 
                                        type="text"
                                        value={sub.code}
                                        onChange={e => handleSubjectFieldChange(idx, 'code', e.target.value.toUpperCase())}
                                        placeholder="CODE"
                                        style={{ width: '100%', padding: '7px 9px', borderRadius: '6px', border: '1.5px solid #cbd5e1', fontSize: '12.5px', fontWeight: '700', color: '#0d2149', background: '#fff', textTransform: 'uppercase' }}
                                      />
                                    </td>
                                    <td style={{ padding: '8px 10px' }}>
                                      <input 
                                        type="text"
                                        value={sub.name}
                                        onChange={e => handleSubjectFieldChange(idx, 'name', e.target.value.toUpperCase())}
                                        placeholder="SUBJECT TITLE"
                                        style={{ width: '100%', padding: '7px 9px', borderRadius: '6px', border: '1.5px solid #cbd5e1', fontSize: '12.5px', color: '#1e293b', background: '#fff', textTransform: 'uppercase' }}
                                      />
                                    </td>
                                    <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                      <input 
                                        type="number"
                                        min={0}
                                        max={sub.maxMarks || 100}
                                        value={sub.minMarks !== undefined ? sub.minMarks : 40}
                                        onChange={e => handleSubjectFieldChange(idx, 'minMarks', e.target.value)}
                                        style={{ width: '65px', padding: '7px 6px', borderRadius: '6px', border: '1.5px solid #cbd5e1', fontSize: '12.5px', textAlign: 'center', color: '#475569', background: '#fff' }}
                                      />
                                    </td>
                                    <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                      <input 
                                        type="number"
                                        min={1}
                                        max={1000}
                                        value={sub.maxMarks !== undefined ? sub.maxMarks : 100}
                                        onChange={e => handleSubjectFieldChange(idx, 'maxMarks', e.target.value)}
                                        style={{ width: '65px', padding: '7px 6px', borderRadius: '6px', border: '1.5px solid #cbd5e1', fontSize: '12.5px', textAlign: 'center', color: '#475569', background: '#fff' }}
                                      />
                                    </td>
                                    <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                      <input 
                                        type="number"
                                        min={0}
                                        max={sub.maxMarks || 100}
                                        placeholder={`Max ${sub.maxMarks || 100}`}
                                        value={formMarksheets[selectedTerm]?.[sub.code] !== undefined ? formMarksheets[selectedTerm][sub.code] : ''}
                                        onChange={e => handleMarkChange(sub.code, e.target.value, sub.maxMarks || 100)}
                                        style={{ padding: '7px 8px', borderRadius: '6px', border: '1.5px solid #cbd5e1', fontSize: '12.5px', width: '90px', textAlign: 'center', fontWeight: '700', color: '#0f172a', background: '#fff' }}
                                      />
                                    </td>
                                    <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteSubjectRow(idx)}
                                        title="Delete Subject"
                                        style={{ background: '#fee2e2', color: '#dc2626', border: '1px solid #fca5a5', borderRadius: '6px', padding: '6px 8px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                                      >
                                        <Trash2 size={14} />
                                      </button>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>

                        {/* Action Buttons: Add Subject & Reset */}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '12px', flexWrap: 'wrap', gap: '10px' }}>
                          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              onClick={handleAddSubjectRow}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', background: '#e0f2fe', color: '#0369a1', border: '1.5px solid #bae6fd', padding: '7px 14px', borderRadius: '6px', fontSize: '12.5px', fontWeight: '600', cursor: 'pointer' }}
                            >
                              <PlusCircle size={15} /> Add Subject
                            </button>
                            <button
                              type="button"
                              onClick={handleResetTermSubjects}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', background: '#f1f5f9', color: '#475569', border: '1.5px solid #cbd5e1', padding: '7px 14px', borderRadius: '6px', fontSize: '12.5px', fontWeight: '600', cursor: 'pointer' }}
                              title="Restore syllabus default subjects for this semester"
                            >
                              <RefreshCw size={14} /> Reset to Default Subjects
                            </button>
                          </div>
                          <span style={{ fontSize: '12px', color: '#64748b' }}>
                            💡 You can edit Code, Subject Name, and Min/Max Marks directly in the table.
                          </span>
                        </div>

                      </div>
                    )}

                    {/* Bottom Actions */}
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', borderTop: '1px solid #f1f5f9', paddingTop: '20px' }}>
                      <button 
                        type="button" 
                        className="btn-secondary" 
                        onClick={() => { resetForm(); setAdminTab('dashboard'); }}
                        style={{ padding: '10px 24px', borderRadius: '8px' }}
                      >
                        Cancel
                      </button>
                      <button 
                        type="submit" 
                        className="btn-primary"
                        style={{ padding: '10px 28px', borderRadius: '8px', background: '#0f172a' }}
                      >
                        {editingStudentId ? 'Update Student Details' : 'Save & Register Student'}
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {/* COURSE MANAGER TAB */}
              {adminTab === 'courses' && (
                <div>
                  <h2 style={{ fontSize: '1.6rem', color: '#0d2149', marginBottom: '20px' }}>Course CSV Manager</h2>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(320px, 100%), 1fr))', gap: '24px' }}>
                    <div className="form-container">
                      <h3>Upload New Course CSV</h3>
                      <form onSubmit={handleCsvUpload}>
                        <div className="csv-upload-zone" onClick={() => document.getElementById('csvFileInput').click()}>
                          <UploadCloud className="upload-icon" />
                          <span className="upload-label">Click to select CSV File</span>
                          <span className="upload-hint">Supports Semester-wise & Year-wise CSV structure</span>
                          <input id="csvFileInput" type="file" accept=".csv" style={{ display: 'none' }} onChange={e => { if (e.target.files[0]) { setCsvFile(e.target.files[0]); setCsvMessage(''); } }} />
                        </div>
                        {csvFile && <p style={{ margin: '10px 0', fontSize: '13px' }}>Selected file: <strong>{csvFile.name}</strong></p>}
                        <div style={{ marginTop: '16px' }}>
                          <button type="submit" className="btn-primary" style={{ width: '100%' }}>
                            <UploadCloud size={16} style={{ marginRight: '6px', verticalAlign: 'middle' }} /> Process & Import CSV
                          </button>
                        </div>
                        {csvMessage && (
                          <div style={{ marginTop: '12px', padding: '10px', borderRadius: '4px', background: csvMessage.includes('Success') || csvMessage.includes('Successfully') ? '#dcfce7' : '#fee2e2', color: csvMessage.includes('Success') || csvMessage.includes('Successfully') ? '#166534' : '#991b1b', fontSize: '13px' }}>
                            {csvMessage}
                          </div>
                        )}
                      </form>
                    </div>

                    <div className="form-container">
                      <h3>Available Courses ({courses.length})</h3>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', maxHeight: '420px', overflowY: 'auto' }}>
                        {courses.map(c => (
                          <div key={c.name} style={{ padding: '14px', border: '1px solid #e2e8f0', borderRadius: '8px', background: '#f8fafc', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
                            <div>
                              <strong style={{ color: '#0d2149', fontSize: '14px' }}>{c.name}</strong>
                              <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>Type: {c.type?.toUpperCase()} | Terms: {Object.keys(c.terms || {}).length}</div>
                            </div>
                            <button 
                              type="button"
                              className="btn-delete" 
                              style={{ padding: '6px 12px', fontSize: '12px', whiteSpace: 'nowrap' }} 
                              onClick={() => handleDeleteCourse(c.name)}
                              title="Delete Course"
                            >
                              <Trash2 size={14} style={{ verticalAlign: 'middle', marginRight: '4px' }} /> Delete Course
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* CENTER ADMISSIONS & WALLET MANAGEMENT TAB */}
              {adminTab === 'centers' && (
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                    <div>
                      <h2 style={{ margin: 0, fontSize: '1.6rem', color: '#0d2149' }}>Examination Center Admissions & Wallet Top-up</h2>
                      <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#64748b' }}>Manage registered study centers, approve accounts, and credit wallet balances for admissions</p>
                    </div>
                  </div>

                  <div style={{ background: '#fff', borderRadius: '12px', padding: '24px', boxShadow: '0 4px 12px rgba(0,0,0,0.05)' }}>
                    {centers.length === 0 ? (
                      <div style={{ textAlign: 'center', padding: '40px' }}>
                        <Building2 size={48} style={{ color: '#ccc', marginBottom: '10px' }} />
                        <p>No examination centers registered yet.</p>
                      </div>
                    ) : (
                      <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '14px' }}>
                          <thead>
                            <tr style={{ background: '#0d2149', color: '#fff', textAlign: 'left' }}>
                              <th style={{ padding: '12px 14px' }}>Center Code</th>
                              <th style={{ padding: '12px 14px' }}>Center Name</th>
                              <th style={{ padding: '12px 14px' }}>Coordinator</th>
                              <th style={{ padding: '12px 14px' }}>Contact</th>
                              <th style={{ padding: '12px 14px', textAlign: 'center' }}>Wallet Balance</th>
                              <th style={{ padding: '12px 14px', textAlign: 'center' }}>Status</th>
                              <th style={{ padding: '12px 14px', textAlign: 'center' }}>Actions</th>
                            </tr>
                          </thead>
                          <tbody>
                            {centers.map((c, idx) => (
                              <tr key={c.id} style={{ borderBottom: '1px solid #e2e8f0', background: idx % 2 === 0 ? '#f8fafc' : '#fff' }}>
                                <td style={{ padding: '12px 14px', fontWeight: '700', color: '#0d2149' }}>{c.centerCode}</td>
                                <td style={{ padding: '12px 14px', fontWeight: '600' }}>{c.centerName}</td>
                                <td style={{ padding: '12px 14px' }}>{c.coordinatorName || '—'}</td>
                                <td style={{ padding: '12px 14px', fontSize: '12px', color: '#64748b' }}>
                                  <div>{c.email}</div>
                                  <div>{c.phone}</div>
                                </td>
                                <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                                  <span style={{ fontWeight: '700', color: '#166534', background: '#dcfce7', padding: '4px 10px', borderRadius: '6px' }}>
                                    ₹{(c.walletBalance || 0).toLocaleString('en-IN')}
                                  </span>
                                </td>
                                <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                                  <span style={{
                                    display: 'inline-block',
                                    padding: '4px 10px',
                                    borderRadius: '20px',
                                    fontSize: '11px',
                                    fontWeight: '700',
                                    textTransform: 'uppercase',
                                    background: c.status === 'approved' ? '#dcfce7' : c.status === 'pending' ? '#fef9c3' : '#fee2e2',
                                    color: c.status === 'approved' ? '#166534' : c.status === 'pending' ? '#854d0e' : '#991b1b'
                                  }}>
                                    {c.status}
                                  </span>
                                </td>
                                <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                                  <div style={{ display: 'flex', gap: '6px', justifyContent: 'center', flexWrap: 'wrap' }}>
                                    {c.status !== 'approved' && (
                                      <button 
                                        className="btn-primary" 
                                        style={{ padding: '5px 10px', fontSize: '11px', background: '#16a34a' }}
                                        onClick={() => handleApproveCenter(c.id)}
                                        title="Approve Center"
                                      >
                                        <Check size={14} style={{ verticalAlign: 'middle' }} /> Approve
                                      </button>
                                    )}
                                    {c.status === 'approved' && (
                                      <>
                                        <button 
                                          className="btn-primary" 
                                          style={{ padding: '5px 10px', fontSize: '11px', background: '#0d2149' }}
                                          onClick={() => openWalletTopupModal(c)}
                                          title="Recharge Center Wallet"
                                        >
                                          <Wallet size={13} style={{ verticalAlign: 'middle', marginRight: '3px' }} /> Recharge
                                        </button>
                                        <button 
                                          className="btn-secondary" 
                                          style={{ padding: '5px 8px', fontSize: '11px', color: '#dc2626' }}
                                          onClick={() => handleRejectCenter(c.id)}
                                          title="Revoke Approval"
                                        >
                                          <Ban size={13} />
                                        </button>
                                      </>
                                    )}
                                    <button 
                                      className="btn-delete" 
                                      style={{ padding: '5px 8px' }}
                                      onClick={() => handleDeleteCenter(c.id)}
                                      title="Delete Record"
                                    >
                                      <Trash2 size={13} />
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* GOOGLE DRIVE CLOUD SYNC & DATABASE BACKUP TAB */}
              {adminTab === 'cloud-sync' && (
                <div className="tab-content">
                  <div style={{ marginBottom: '24px' }}>
                    <h2 style={{ margin: 0, fontSize: '1.6rem', color: '#0d2149', display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <Cloud size={28} style={{ color: '#0284c7' }} /> Google Drive &amp; Cloud Backup Hub
                    </h2>
                    <p style={{ margin: '6px 0 0', fontSize: '13.5px', color: '#64748b' }}>
                      Safeguard and synchronize all university records, marksheets, and student results with Google Drive so data is never lost.
                    </p>
                  </div>

                  {/* Status Banner */}
                  {cloudSyncMsg.text && (
                    <div style={{
                      padding: '12px 18px',
                      borderRadius: '8px',
                      marginBottom: '20px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '10px',
                      background: cloudSyncMsg.type === 'error' ? '#fee2e2' : cloudSyncMsg.type === 'success' ? '#dcfce7' : '#e0f2fe',
                      color: cloudSyncMsg.type === 'error' ? '#991b1b' : cloudSyncMsg.type === 'success' ? '#166534' : '#075985',
                      border: `1px solid ${cloudSyncMsg.type === 'error' ? '#fca5a5' : cloudSyncMsg.type === 'success' ? '#86efac' : '#7dd3fc'}`,
                      fontSize: '13.5px',
                      fontWeight: '600'
                    }}>
                      {cloudSyncMsg.type === 'error' ? <AlertCircle size={18} /> : <CheckCircle size={18} />}
                      <span>{cloudSyncMsg.text}</span>
                    </div>
                  )}

                  {/* 2-Column Grid of Sync Cards */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(360px, 100%), 1fr))', gap: '20px', marginBottom: '28px' }}>
                    {/* Card 1: Google Drive Live Sync */}
                    <div className="card" style={{ padding: '24px', background: '#ffffff', borderRadius: '12px', border: '1.5px solid #cbd5e1', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', borderBottom: '1px solid #eee', paddingBottom: '14px' }}>
                        <div style={{ width: '42px', height: '42px', borderRadius: '10px', background: 'rgba(2, 132, 199, 0.1)', color: '#0284c7', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          <Cloud size={24} />
                        </div>
                        <div>
                          <h3 style={{ margin: 0, fontSize: '16px', color: '#0d2149' }}>Google Drive / Sheets Live Sync</h3>
                          <span style={{ fontSize: '12px', color: '#64748b' }}>Direct two-way connection to Google Cloud</span>
                        </div>
                      </div>

                      <div>
                        <label style={{ display: 'block', fontSize: '12px', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                          Google Apps Script Web App URL:
                        </label>
                        <div style={{ display: 'flex', gap: '8px' }}>
                          <input 
                            type="text" 
                            placeholder="https://script.google.com/macros/s/.../exec"
                            value={googleDriveUrl}
                            onChange={e => handleSaveDriveUrl(e.target.value)}
                            style={{ flex: 1, padding: '9px 12px', fontSize: '13px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                          />
                          <button 
                            className="btn-secondary" 
                            style={{ padding: '9px 14px', fontSize: '12.5px', background: '#0d2149', color: '#fff' }}
                            onClick={() => {
                              handleSaveDriveUrl(googleDriveUrl);
                              setCloudSyncMsg({ type: 'success', text: 'Google Drive Web App URL saved successfully!' });
                            }}
                          >
                            Save
                          </button>
                        </div>
                      </div>

                      {/* Auto-Sync Checkbox */}
                      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', background: '#f8fafc', padding: '10px 14px', borderRadius: '6px', border: '1px solid #e2e8f0', fontSize: '13px', color: '#1e293b', fontWeight: '600' }}>
                        <input 
                          type="checkbox" 
                          checked={autoSyncDrive} 
                          onChange={e => handleToggleAutoSync(e.target.checked)}
                          style={{ width: '16px', height: '16px' }}
                        />
                        <span>⚡ Enable Real-Time Cloud Auto-Sync on Save</span>
                      </label>

                      {lastSyncTime && (
                        <div style={{ fontSize: '12px', color: '#64748b', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <Check size={14} style={{ color: '#16a34a' }} />
                          <span>Last Synced: <strong>{lastSyncTime}</strong></span>
                        </div>
                      )}

                      {/* Action Buttons */}
                      <div style={{ display: 'flex', gap: '10px', marginTop: 'auto' }}>
                        <button 
                          className="btn-primary" 
                          style={{ flex: 1, background: '#0284c7', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', padding: '12px' }}
                          onClick={handlePushToDrive}
                          disabled={cloudSyncLoading}
                        >
                          <UploadCloud size={16} /> {cloudSyncLoading ? 'Syncing...' : 'Push to Drive'}
                        </button>
                        <button 
                          className="btn-secondary" 
                          style={{ flex: 1, background: '#0d2149', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', padding: '12px' }}
                          onClick={handlePullFromDrive}
                          disabled={cloudSyncLoading}
                        >
                          <DownloadCloud size={16} /> Restore from Drive
                        </button>
                      </div>
                    </div>

                    {/* Card 2: Offline File Backup & JSON Snapshot */}
                    <div className="card" style={{ padding: '24px', background: '#ffffff', borderRadius: '12px', border: '1.5px solid #cbd5e1', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', borderBottom: '1px solid #eee', paddingBottom: '14px' }}>
                        <div style={{ width: '42px', height: '42px', borderRadius: '10px', background: 'rgba(16, 185, 129, 0.1)', color: '#10b981', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          <Database size={24} />
                        </div>
                        <div>
                          <h3 style={{ margin: 0, fontSize: '16px', color: '#0d2149' }}>Database Snapshot Files</h3>
                          <span style={{ fontSize: '12px', color: '#64748b' }}>Download complete backup files (.JSON)</span>
                        </div>
                      </div>

                      <div style={{ background: '#f8fafc', padding: '14px', borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '13px', color: '#475569' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                          <span>Total Student Records:</span>
                          <strong style={{ color: '#0d2149' }}>{students.length}</strong>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                          <span>Course Programs:</span>
                          <strong style={{ color: '#0d2149' }}>{courses.length}</strong>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span>Admissions Centers:</span>
                          <strong style={{ color: '#0d2149' }}>{centers.length}</strong>
                        </div>
                      </div>

                      <div style={{ fontSize: '12.5px', color: '#64748b', lineHeight: '1.4' }}>
                        You can download a complete backup of all students, marks, and settings to upload directly to your personal Google Drive or retain for offline security.
                      </div>

                      {/* Hidden File Input for Restore */}
                      <input 
                        type="file" 
                        accept=".json" 
                        ref={backupFileInputRef} 
                        style={{ display: 'none' }} 
                        onChange={handleImportJsonBackup}
                      />

                      {/* Action Buttons */}
                      <div style={{ display: 'flex', gap: '10px', marginTop: 'auto' }}>
                        <button 
                          className="btn-primary" 
                          style={{ flex: 1, background: '#10b981', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', padding: '12px' }}
                          onClick={handleExportJsonBackup}
                        >
                          <Save size={16} /> Export Backup (.JSON)
                        </button>
                        <button 
                          className="btn-secondary" 
                          style={{ flex: 1, background: '#475569', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', padding: '12px' }}
                          onClick={() => backupFileInputRef.current?.click()}
                        >
                          <UploadCloud size={16} /> Restore from File
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* 30-Second Google Drive Setup Instructions */}
                  <div className="card" style={{ padding: '24px', background: '#f8fafc', borderRadius: '12px', border: '1px solid #cbd5e1' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                      <h3 style={{ margin: 0, fontSize: '15px', color: '#0d2149' }}>
                        📖 How to Link Google Drive in 30 Seconds (Free &amp; Automatic)
                      </h3>
                      <button 
                        className="btn-secondary" 
                        style={{ padding: '6px 14px', fontSize: '12px', background: '#0d2149', color: '#fff', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                        onClick={() => {
                          navigator.clipboard.writeText(APPS_SCRIPT_TEMPLATE);
                          setCloudSyncMsg({ type: 'success', text: 'Google Apps Script code copied to clipboard!' });
                        }}
                      >
                        <Copy size={14} /> Copy Google Apps Script Code
                      </button>
                    </div>

                    <ol style={{ margin: 0, paddingLeft: '20px', fontSize: '13px', color: '#334155', lineHeight: '1.6' }}>
                      <li>Open <a href="https://sheets.new" target="_blank" rel="noreferrer" style={{ color: '#0284c7', fontWeight: 'bold' }}>Google Sheets (sheets.new)</a> in your Google Drive account.</li>
                      <li>In the top menu, click <strong>Extensions &gt; Apps Script</strong>.</li>
                      <li>Delete any sample code and paste the copied <strong>Google Apps Script Code</strong>.</li>
                      <li>Click the blue <strong>Deploy &gt; New deployment</strong> button (select type: <strong>Web App</strong>, Execute as: <strong>Me</strong>, Who has access: <strong>Anyone</strong>).</li>
                      <li>Copy the generated <strong>Web App URL</strong> and paste it into the box above!</li>
                    </ol>
                  </div>
                </div>
              )}
            </main>
          </div>
        )
      )}

      {/* ============================================================
          2. CENTER PORTAL VIEW (WITH WALLET & ADMISSIONS)
         ============================================================ */}
      {currentView === 'center' && (
        !loggedCenter ? (
          /* Center Login Screen */
          <main className="portal-container" style={{ minHeight: 'calc(100vh - 64px)' }}>
            <div className="portal-search" style={{ maxWidth: '460px' }}>
              <div className="portal-logo">
                <Building2 size={48} style={{ color: '#d4af37', marginBottom: '10px' }} />
                <h1 style={{ fontSize: '1.2rem', color: '#0d2149' }}>EXAMINATION CENTER LOGIN</h1>
                <h2 style={{ fontSize: '0.8rem', color: '#10b981' }}>DEV SANSKRITI VISHWAVIDYALAYA</h2>
              </div>

              {centerRegisterSuccessMsg && (
                <div style={{ marginBottom: '16px', padding: '12px', borderRadius: '6px', background: '#dcfce7', color: '#166534', fontSize: '13px' }}>
                  {centerRegisterSuccessMsg}
                </div>
              )}

              <form onSubmit={handleCenterLogin} className="portal-form">
                <div className="input-group">
                  <Building2 size={20} />
                  <input 
                    placeholder="Center ID / Code or Email" 
                    value={centerCodeInput} 
                    onChange={e => setCenterCodeInput(e.target.value)} 
                    required 
                  />
                </div>
                <div className="input-group">
                  <Lock size={20} />
                  <input 
                    type="password" 
                    placeholder="Center Password" 
                    value={centerPasswordInput} 
                    onChange={e => setCenterPasswordInput(e.target.value)} 
                    required 
                  />
                </div>
                {centerLoginError && <div className="portal-error"><AlertCircle size={16} /> {centerLoginError}</div>}
                
                <button type="submit" className="btn-primary" style={{ background: '#10b981', marginTop: '8px' }}>
                  <UserCheck size={18} /> Sign In to Center Portal
                </button>
              </form>

              <div style={{ marginTop: '20px', borderTop: '1px solid #e2e8f0', paddingTop: '16px', textAlign: 'center' }}>
                <p style={{ fontSize: '13px', color: '#64748b', margin: '0 0 10px' }}>Don't have an Examination Center ID?</p>
                <button 
                  type="button"
                  className="btn-secondary" 
                  style={{ width: '100%', fontSize: '13px', padding: '10px' }}
                  onClick={() => { setShowCenterRegisterModal(true); setCenterRegisterSuccessMsg(''); setCenterLoginError(''); }}
                >
                  <Building2 size={14} style={{ marginRight: '6px', verticalAlign: 'middle' }} /> Create New Center ID / Register Center
                </button>
              </div>
            </div>
          </main>
        ) : (
          /* Logged-in Center Workspace */
          <main className="admin-content-panel" style={{ maxWidth: '1200px', margin: '0 auto', width: '100%', padding: '30px 20px' }}>
            
            {/* Center Header Card & Wallet Summary */}
            <div style={{ background: '#fff', borderRadius: '12px', padding: '24px', boxShadow: '0 4px 12px rgba(0,0,0,0.05)', marginBottom: '24px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px', borderBottom: '1px solid #eee', paddingBottom: '16px', marginBottom: '20px' }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <h2 style={{ margin: 0, color: '#0d2149' }}>{loggedCenter.centerName}</h2>
                    <span style={{ padding: '3px 10px', background: '#d4af37', color: '#0d2149', borderRadius: '4px', fontSize: '12px', fontWeight: 'bold' }}>
                      {loggedCenter.centerCode}
                    </span>
                  </div>
                  <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#64748b' }}>
                    Coordinator: <strong>{loggedCenter.coordinatorName || 'Center Head'}</strong> &bull; Examination Center Portal
                  </p>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div style={{ background: '#f0fdf4', border: '1.5px solid #bbf7d0', padding: '8px 16px', borderRadius: '10px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <Wallet size={20} style={{ color: '#16a34a' }} />
                    <div>
                      <div style={{ fontSize: '10px', fontWeight: '700', textTransform: 'uppercase', color: '#15803d' }}>Wallet Balance</div>
                      <div style={{ fontSize: '16px', fontWeight: '800', color: '#166534' }}>
                        ₹{(loggedCenter.walletBalance || 0).toLocaleString('en-IN')}
                      </div>
                    </div>
                  </div>

                  <button className="btn-secondary" onClick={handleCenterSignOut} style={{ color: '#dc2626' }}>
                    <LogOut size={16} style={{ marginRight: '4px', verticalAlign: 'middle' }} /> Sign Out
                  </button>
                </div>
              </div>

              {/* Navigation Tabs for Center */}
              <div style={{ display: 'flex', gap: '8px', borderBottom: '1px solid #f1f5f9', paddingBottom: '12px' }}>
                <button 
                  className={`nav-mode-btn ${centerTab === 'candidates' ? 'active' : ''}`}
                  onClick={() => setCenterTab('candidates')}
                >
                  <Eye size={15} /> Candidate List
                </button>
                <button 
                  className={`nav-mode-btn ${centerTab === 'add-candidate' ? 'active' : ''}`}
                  onClick={() => { resetForm(); setCenterTab('add-candidate'); }}
                >
                  <UserPlus size={15} /> Register Candidate
                </button>
                <button 
                  className={`nav-mode-btn ${centerTab === 'wallet' ? 'active' : ''}`}
                  onClick={() => setCenterTab('wallet')}
                >
                  <CreditCard size={15} /> Wallet & Transactions
                </button>
              </div>
            </div>

            {/* TAB 1: CANDIDATE LIST */}
            {centerTab === 'candidates' && (
              <div style={{ background: '#fff', borderRadius: '12px', padding: '24px', boxShadow: '0 4px 12px rgba(0,0,0,0.05)' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', marginBottom: '20px' }}>
                  <input style={{ padding: '10px 14px', borderRadius: '6px', border: '1px solid #ccc', width: '100%' }} placeholder="Search Student Name / Roll No..." value={centerSearch} onChange={e => setCenterSearch(e.target.value)} />
                  <select style={{ padding: '10px 14px', borderRadius: '6px', border: '1px solid #ccc', width: '100%' }} value={centerCourseFilter} onChange={e => setCenterCourseFilter(e.target.value)}>
                    <option value="">All Courses</option>
                    {courses.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                  </select>
                  <input style={{ padding: '10px 14px', borderRadius: '6px', border: '1px solid #ccc', width: '100%' }} placeholder="Filter Session..." value={centerSessionFilter} onChange={e => setCenterSessionFilter(e.target.value)} />
                </div>

                <h3 style={{ marginBottom: '16px' }}>Enrolled Candidates ({centerFilteredStudents.length})</h3>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '14px' }}>
                    <thead>
                      <tr style={{ background: '#0d2149', color: '#fff', textAlign: 'left' }}>
                        <th style={{ padding: '10px 14px' }}>Roll No</th>
                        <th style={{ padding: '10px 14px' }}>Student Name</th>
                        <th style={{ padding: '10px 14px' }}>Course</th>
                        <th style={{ padding: '10px 14px' }}>Session</th>
                        <th style={{ padding: '10px 14px', textAlign: 'center' }}>Admit Card</th>
                        <th style={{ padding: '10px 14px', textAlign: 'center' }}>Marksheet</th>
                        <th style={{ padding: '10px 14px', textAlign: 'center' }}>ID Card</th>
                        <th style={{ padding: '10px 14px', textAlign: 'center' }}>Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {centerFilteredStudents.map((s, idx) => {
                        const c = courses.find(x => x.name.toLowerCase() === s.course.toLowerCase());
                        const firstTerm = getTermNames(c)[0] || '';
                        return (
                          <tr key={s.id} style={{ borderBottom: '1px solid #eee', background: idx % 2 === 0 ? '#f8fafc' : '#fff' }}>
                            <td style={{ padding: '10px 14px', fontWeight: 'bold' }}>{s.rollNo}</td>
                            <td style={{ padding: '10px 14px' }}>{s.name}</td>
                            <td style={{ padding: '10px 14px' }}>{s.course}</td>
                            <td style={{ padding: '10px 14px' }}>{s.session}</td>
                            <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                              <button className="btn-view" style={{ padding: '5px 12px', fontSize: '12px' }} onClick={() => { setActiveDocStudent(s); setActiveDocTerm(firstTerm); setActiveDocTab('admit'); }}>
                                <Calendar size={12} style={{ marginRight: '4px', verticalAlign: 'middle' }} /> Admit Card
                              </button>
                            </td>
                            <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                              <button className="btn-view" style={{ padding: '5px 12px', fontSize: '12px' }} onClick={() => { setActiveDocStudent(s); setActiveDocTerm(firstTerm); setActiveDocTab('marksheet'); }}>
                                <FileText size={12} style={{ marginRight: '4px', verticalAlign: 'middle' }} /> Marksheet
                              </button>
                            </td>
                            <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                              <button className="btn-view" style={{ padding: '5px 12px', fontSize: '12px' }} onClick={() => { setActiveDocStudent(s); setActiveDocTerm(firstTerm); setActiveDocTab('idcard'); }}>
                                <UserCheck size={12} style={{ marginRight: '4px', verticalAlign: 'middle' }} /> ID Card
                              </button>
                            </td>
                            <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                              <button className="btn-view" style={{ padding: '5px 12px', fontSize: '12px' }} onClick={() => { setActiveDocStudent(s); setActiveDocTerm(firstTerm); setActiveDocTab('result'); }}>
                                <Globe size={12} style={{ marginRight: '4px', verticalAlign: 'middle' }} /> Result
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* TAB 2: REGISTER NEW CANDIDATE VIA CENTER */}
            {centerTab === 'add-candidate' && (
              <div style={{ background: '#fff', borderRadius: '16px', padding: 'clamp(16px, 4vw, 36px) clamp(12px, 3vw, 40px)', boxShadow: '0 4px 20px rgba(0,0,0,0.06)', maxWidth: '1080px', margin: '0 auto' }}>
                <div style={{ marginBottom: '24px', borderBottom: '1px solid #f1f5f9', paddingBottom: '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <h2 style={{ margin: 0, fontSize: '1.5rem', fontWeight: '700', color: '#0f172a' }}>Register Candidate for Examination</h2>
                    <p style={{ margin: '4px 0 0', fontSize: '13px', color: '#64748b' }}>Admission Fee of ₹500 will be debited from your Center Wallet.</p>
                  </div>
                  <div style={{ padding: '6px 14px', background: '#dcfce7', color: '#166534', borderRadius: '8px', fontSize: '13px', fontWeight: '700' }}>
                    Wallet Balance: ₹{(loggedCenter.walletBalance || 0).toLocaleString('en-IN')}
                  </div>
                </div>

                <form onSubmit={handleSaveStudent} autoComplete="off">
                  {/* Row 1 */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(240px, 100%), 1fr))', gap: '20px', marginBottom: '20px' }}>
                    <div className="form-group">
                      <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>STUDENT NAME</label>
                      <input style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1' }} value={formData.name} onChange={e => setFormData(p => ({ ...p, name: e.target.value.toUpperCase().replace(/\s{2,}/g, ' ') }))} onBlur={() => setFormData(p => ({ ...p, name: normalizeSpace(p.name).toUpperCase() }))} required />
                    </div>
                    <div className="form-group">
                      <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>FATHER'S NAME</label>
                      <input style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1' }} value={formData.fatherName} onChange={e => setFormData(p => ({ ...p, fatherName: e.target.value.toUpperCase().replace(/\s{2,}/g, ' ') }))} onBlur={() => setFormData(p => ({ ...p, fatherName: normalizeSpace(p.fatherName).toUpperCase() }))} required />
                    </div>
                    <div className="form-group">
                      <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>MOTHER'S NAME</label>
                      <input style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1' }} value={formData.motherName} onChange={e => setFormData(p => ({ ...p, motherName: e.target.value.toUpperCase().replace(/\s{2,}/g, ' ') }))} onBlur={() => setFormData(p => ({ ...p, motherName: normalizeSpace(p.motherName).toUpperCase() }))} required />
                    </div>
                  </div>

                  {/* Row 2 */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '20px', marginBottom: '20px' }}>
                    <div className="form-group">
                      <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>DATE OF BIRTH (DD/MM/YYYY)</label>
                      <input style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1' }} placeholder="DD/MM/YYYY" maxLength={10} value={formData.dob} onChange={e => { const d = e.target.value.replace(/\D/g, '').slice(0, 8); let f = ''; if (d.length > 0) f = d.slice(0, 2); if (d.length > 2) f += '/' + d.slice(2, 4); if (d.length > 4) f += '/' + d.slice(4); setFormData(p => ({ ...p, dob: f })); }} required />
                    </div>
                    <div className="form-group">
                      <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>COURSE</label>
                      <select 
                        style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1', background: '#fff' }} 
                        value={formData.courseName} 
                        onChange={e => { 
                          const cName = e.target.value; 
                          const c = courses.find(x => x.name.toLowerCase() === cName.toLowerCase()); 
                          const firstTerm = c ? getTermNames(c)[0] : ''; 
                          const { newDmcs, newDates } = populateAutoDmcsAndDates(cName, formData.session || '2024-2026', formDmcNumbers, formIssueDates);
                          setFormData(p => ({ ...p, courseName: cName })); 
                          setSelectedTerm(firstTerm || ''); 
                          setFormDmcNumbers(newDmcs);
                          setFormIssueDates(newDates);
                        }} 
                        required
                      >
                        <option value="">Select Course</option>
                        {courses.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                      </select>
                    </div>
                    <div className="form-group">
                      <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>SESSION (FINAL END YEAR)</label>
                      <input 
                        style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1' }} 
                        placeholder="e.g. 2026 FINAL or 2024-2026" 
                        value={formData.session} 
                        onChange={e => {
                          const newSession = e.target.value.toUpperCase();
                          setFormData(p => {
                            const nextState = { ...p, session: newSession };
                            if (!editingStudentId && /\b20\d{2}\b/.test(newSession)) {
                              const { nextRoll, nextEnroll } = getNextSequentialNumbers(newSession);
                              nextState.rollNo = nextRoll;
                              nextState.enrollmentNo = nextEnroll;
                            }
                            return nextState;
                          });
                          if (formData.courseName) {
                            const course = courses.find(c => c.name.toLowerCase() === formData.courseName.toLowerCase());
                            const terms = course ? getTermNames(course) : [];
                            const updatedDates = { ...formIssueDates };
                            terms.forEach(t => {
                              updatedDates[t] = getAutoIssueDate(newSession, formData.courseName, t);
                            });
                            setFormIssueDates(updatedDates);
                          }
                        }} 
                        required 
                      />
                    </div>
                    <div className="form-group">
                      <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>EMAIL ID</label>
                      <input type="email" style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1' }} placeholder="student@example.com" value={formData.email} onChange={e => setFormData(p => ({ ...p, email: e.target.value }))} />
                    </div>
                  </div>

                  {/* Row 3 */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(240px, 100%), 1fr))', gap: '20px', marginBottom: '24px' }}>
                    <div className="form-group">
                      <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>ROLL NUMBER</label>
                      <input style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1', background: '#f8fafc' }} value={formData.rollNo} onChange={e => {
                        const newRoll = e.target.value.trim();
                        setFormData(p => {
                          const oldRoll = String(p.rollNo || '').trim();
                          const oldEnroll = String(p.enrollmentNo || '').trim();
                          let updatedEnroll = p.enrollmentNo;
                          if (!editingStudentId && oldRoll && oldEnroll.endsWith(oldRoll) && newRoll) {
                            updatedEnroll = oldEnroll.slice(0, oldEnroll.length - oldRoll.length) + newRoll;
                          }
                          return { ...p, rollNo: newRoll, enrollmentNo: updatedEnroll };
                        });
                      }} required />
                    </div>
                    <div className="form-group">
                      <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>ENROLLMENT NUMBER</label>
                      <input style={{ padding: '12px 14px', borderRadius: '8px', border: '1.5px solid #cbd5e1', background: '#f8fafc' }} value={formData.enrollmentNo} onChange={e => setFormData(p => ({ ...p, enrollmentNo: e.target.value.trim() }))} required />
                    </div>
                  </div>

                  {/* Row 4 Photo */}
                  <div style={{ background: '#f8fafc', border: '1.5px dashed #cbd5e1', borderRadius: '12px', padding: '20px', marginBottom: '28px', display: 'flex', alignItems: 'center', gap: '24px' }}>
                    <div style={{ width: '80px', height: '80px', borderRadius: '8px', border: '2px solid #e2e8f0', background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
                      {formData.photo ? <img src={formData.photo} alt="Preview" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <Image size={32} style={{ color: '#94a3b8' }} />}
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '12px', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>UPLOAD CANDIDATE PHOTO</label>
                      <input type="file" accept="image/*" onChange={e => { if (e.target.files[0]) { const r = new FileReader(); r.onload = () => setCropSrc(r.result); r.readAsDataURL(e.target.files[0]); } }} />
                    </div>
                  </div>

                  {/* Marks Entry for Center */}
                  {formData.courseName && (
                    <div style={{ marginTop: '24px', borderTop: '1px solid #e2e8f0', paddingTop: '20px', marginBottom: '24px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                        <h3 style={{ margin: 0, fontSize: '1.1rem', color: '#0d2149' }}>SUBJECT MARKS ENTRY</h3>
                        <select 
                          value={selectedTerm} 
                          onChange={e => {
                            const t = e.target.value;
                            setSelectedTerm(t);
                            if (!formDmcNumbers[t]) {
                              const { nextDmc } = getNextSequentialNumbers(formData.session || '2024-2026');
                              const c = courses.find(item => item.name.toLowerCase() === (formData.courseName || '').toLowerCase());
                              const terms = c ? getTermNames(c) : [];
                              const tIdx = Math.max(0, terms.indexOf(t));
                              setFormDmcNumbers(prev => ({ ...prev, [t]: nextDmc + tIdx }));
                            }
                            if (!formIssueDates[t]) {
                              const autoDate = getAutoIssueDate(formData.session, formData.courseName, t);
                              setFormIssueDates(prev => ({ ...prev, [t]: autoDate }));
                            }
                          }} 
                          style={{ padding: '6px 12px', borderRadius: '6px', border: '1px solid #cbd5e1' }}
                        >
                          {getTermNames(courses.find(c => c.name.toLowerCase() === formData.courseName.toLowerCase())).map(t => (
                            <option key={t} value={t}>{t}</option>
                          ))}
                        </select>
                      </div>

                      <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px 18px', marginBottom: '16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span style={{ fontSize: '13px', fontWeight: '600' }}>Target Percentage:</span>
                          <input type="number" min={35} max={100} placeholder="e.g. 75" value={targetPercentage} onChange={e => setTargetPercentage(e.target.value)} style={{ width: '90px', padding: '6px 10px', borderRadius: '6px', border: '1px solid #ccc' }} />
                          <span>%</span>
                        </div>
                        <button type="button" className="btn-primary" style={{ margin: 0, padding: '6px 16px', fontSize: '12px' }} onClick={handleGenerateMarks}>Generate Marks</button>
                      </div>

                      {/* DMC Number & Date of Issue Row for Center */}
                      <div style={{ marginBottom: '16px', display: 'flex', gap: '24px', flexWrap: 'wrap', background: '#ffffff', padding: '10px 14px', border: '1px solid #e2e8f0', borderRadius: '8px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>DMC Number ({selectedTerm}):</span>
                          <input 
                            type="text"
                            placeholder="e.g. 1001"
                            value={formDmcNumbers[selectedTerm] || ''}
                            onChange={e => setFormDmcNumbers(prev => ({ ...prev, [selectedTerm]: e.target.value }))}
                            style={{ width: '130px', padding: '5px 8px', borderRadius: '5px', border: '1.5px solid #cbd5e1', fontSize: '12px' }}
                          />
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>Date of Issue:</span>
                          <input 
                            type="text"
                            placeholder="DD/MM/YYYY"
                            value={formIssueDates[selectedTerm] || ''}
                            onChange={e => setFormIssueDates(prev => ({ ...prev, [selectedTerm]: e.target.value }))}
                            style={{ width: '130px', padding: '5px 8px', borderRadius: '5px', border: '1.5px solid #cbd5e1', fontSize: '12px' }}
                          />
                        </div>
                      </div>

                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                        <thead>
                          <tr style={{ background: '#f1f5f9', color: '#475569' }}>
                            <th style={{ padding: '8px 12px', textAlign: 'left' }}>Code</th>
                            <th style={{ padding: '8px 12px', textAlign: 'left' }}>Subject</th>
                            <th style={{ padding: '8px 12px', textAlign: 'center' }}>Max</th>
                            <th style={{ padding: '8px 12px', textAlign: 'center', width: '140px' }}>Obtained</th>
                          </tr>
                        </thead>
                        <tbody>
                          {getTermSubjects(courses.find(c => c.name.toLowerCase() === formData.courseName.toLowerCase()), selectedTerm).map(sub => (
                            <tr key={sub.code} style={{ borderBottom: '1px solid #eee' }}>
                              <td style={{ padding: '8px 12px' }}>{sub.code}</td>
                              <td style={{ padding: '8px 12px' }}>{sub.name}</td>
                              <td style={{ padding: '8px 12px', textAlign: 'center' }}>{sub.maxMarks}</td>
                              <td style={{ padding: '8px 12px', textAlign: 'center' }}>
                                <input type="number" min={0} max={sub.maxMarks} value={formMarksheets[selectedTerm]?.[sub.code] ?? ''} onChange={e => handleMarkChange(sub.code, e.target.value, sub.maxMarks)} style={{ padding: '6px', borderRadius: '4px', border: '1px solid #ccc', width: '90px', textAlign: 'center' }} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', borderTop: '1px solid #f1f5f9', paddingTop: '20px' }}>
                    <button type="button" className="btn-secondary" onClick={() => setCenterTab('candidates')}>Cancel</button>
                    <button type="submit" className="btn-primary" style={{ background: '#10b981' }}>Pay ₹500 & Register Candidate</button>
                  </div>
                </form>
              </div>
            )}

            {/* TAB 3: WALLET & TRANSACTIONS */}
            {centerTab === 'wallet' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
                <div style={{ background: 'linear-gradient(135deg, #0d2149, #1e3a6e)', color: '#fff', borderRadius: '16px', padding: '30px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '20px' }}>
                  <div>
                    <span style={{ fontSize: '13px', color: '#d4af37', textTransform: 'uppercase', fontWeight: '700', letterSpacing: '0.05em' }}>Available Center Balance</span>
                    <h1 style={{ fontSize: '2.4rem', margin: '6px 0 0', fontWeight: '800' }}>₹{(loggedCenter.walletBalance || 0).toLocaleString('en-IN')}</h1>
                    <p style={{ margin: '6px 0 0', fontSize: '13px', color: '#94a3b8' }}>Center ID: {loggedCenter.centerCode} &bull; Used for candidate examination registrations</p>
                  </div>
                  <button className="btn-primary" style={{ background: '#d4af37', color: '#0d2149', fontWeight: '700', padding: '12px 24px', fontSize: '14px' }} onClick={() => setCenterTopupRequestModal(true)}>
                    <PlusCircle size={18} style={{ marginRight: '6px', verticalAlign: 'middle' }} /> Request Wallet Recharge
                  </button>
                </div>

                <div style={{ background: '#fff', borderRadius: '12px', padding: '24px', boxShadow: '0 4px 12px rgba(0,0,0,0.05)' }}>
                  <h3 style={{ marginBottom: '16px', color: '#0d2149' }}>Transaction History</h3>
                  {(!loggedCenter.transactions || loggedCenter.transactions.length === 0) ? (
                    <div style={{ textAlign: 'center', padding: '30px', color: '#64748b' }}>No transactions recorded yet.</div>
                  ) : (
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '14px' }}>
                      <thead>
                        <tr style={{ background: '#f8fafc', color: '#475569', textAlign: 'left' }}>
                          <th style={{ padding: '10px 14px' }}>Date & Time</th>
                          <th style={{ padding: '10px 14px' }}>Type</th>
                          <th style={{ padding: '10px 14px' }}>Description</th>
                          <th style={{ padding: '10px 14px', textAlign: 'right' }}>Amount</th>
                          <th style={{ padding: '10px 14px', textAlign: 'right' }}>Balance After</th>
                        </tr>
                      </thead>
                      <tbody>
                        {loggedCenter.transactions.map((tx, idx) => (
                          <tr key={tx.id || idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                            <td style={{ padding: '12px 14px', color: '#64748b', fontSize: '13px' }}>{tx.date}</td>
                            <td style={{ padding: '12px 14px' }}>
                              {tx.type === 'credit' ? (
                                <span style={{ color: '#166534', background: '#dcfce7', padding: '3px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: '700' }}>CREDIT</span>
                              ) : (
                                <span style={{ color: '#991b1b', background: '#fee2e2', padding: '3px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: '700' }}>DEBIT</span>
                              )}
                            </td>
                            <td style={{ padding: '12px 14px', fontWeight: '500' }}>{tx.description}</td>
                            <td style={{ padding: '12px 14px', textAlign: 'right', fontWeight: '700', color: tx.type === 'credit' ? '#16a34a' : '#dc2626' }}>
                              {tx.type === 'credit' ? `+₹${tx.amount.toLocaleString('en-IN')}` : `-₹${tx.amount.toLocaleString('en-IN')}`}
                            </td>
                            <td style={{ padding: '12px 14px', textAlign: 'right', fontWeight: '600' }}>
                              ₹{(tx.balanceAfter || 0).toLocaleString('en-IN')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            )}
          </main>
        )
      )}

      {/* ============================================================
          3. STUDENT RESULT PORTAL VIEW (LIGHT THEME)
         ============================================================ */}
      {currentView === 'portal' && (
        <main className="portal-container">
          {!portalStudent ? (
            <div className="portal-search">
              <div className="portal-logo">
                <img src="Monogram.png" alt="DSVV" />
                <h1>DEV SANSKRITI VISHWAVIDYALAYA</h1>
                <h2>STUDENT ONLINE DOCUMENT VERIFICATION HUB</h2>
              </div>
              <div className="portal-form">
                <div className="input-group">
                  <User size={20} />
                  <input
                    placeholder="Student Full Name (e.g. AASHISH BAGH)"
                    value={portalName}
                    onChange={e => setPortalName(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') handlePortalSearch(); }}
                  />
                </div>
                <div className="input-group">
                  <FileText size={20} />
                  <input
                    placeholder="Roll Number or Enrollment Number"
                    value={portalSearchVal}
                    onChange={e => setPortalSearchVal(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') handlePortalSearch(); }}
                  />
                </div>
                <button className="btn-primary" onClick={handlePortalSearch}>
                  <Search size={18} /> Search Record
                </button>
                {portalError && <div className="portal-error"><AlertCircle size={18} /> {portalError}</div>}
              </div>
            </div>
          ) : (
            <div className="portal-hub">
              <div className="portal-hub-header">
                <button className="btn-outline" onClick={() => { setPortalStudent(null); setPortalCourse(null); }}>
                  <ArrowLeft size={16} /> Back to Search
                </button>
                <div className="hub-info">
                  <div className="hub-photo">
                    <img 
                      src={portalStudent.photo || "student_photo.jpg"} 
                      alt="" 
                      onError={(e) => {
                        if (e.target.src.indexOf('student_photo.jpg') === -1) {
                          e.target.src = 'student_photo.jpg';
                        }
                      }}
                    />
                  </div>
                  <div>
                    <h2>{portalStudent.name}</h2>
                    <p>Course: <strong>{portalStudent.course}</strong></p>
                    <p>Roll No: <strong>{portalStudent.rollNo}</strong> | Enrollment: <strong>{portalStudent.enrollmentNo}</strong></p>
                    <p>Session: <strong>{portalStudent.session}</strong></p>
                  </div>
                </div>
              </div>
              
              <div className="portal-docs-workspace">
                {/* Horizontal Top Studio Toolbar */}
                <div className="portal-top-toolbar no-print">
                  {/* Left: Document Tabs Switcher */}
                  <div className="portal-tabs-group">
                    {portalStudent.publishedDocs?.marksheets?.[portalActiveTerm] === true && (
                      <button className={`portal-tab-btn ${portalActiveTab === 'marksheet' ? 'active' : ''}`} onClick={() => setPortalActiveTab('marksheet')}>
                        <FileText size={16} /> Marksheet
                      </button>
                    )}

                    {portalStudent.publishedDocs?.admitCards?.[portalActiveTerm] === true && (
                      <button className={`portal-tab-btn ${portalActiveTab === 'admit' ? 'active' : ''}`} onClick={() => setPortalActiveTab('admit')}>
                        <Calendar size={16} /> Admit Card
                      </button>
                    )}

                    {portalStudent.publishedDocs?.results?.[portalActiveTerm] === true && (
                      <button className={`portal-tab-btn ${portalActiveTab === 'result' ? 'active' : ''}`} onClick={() => setPortalActiveTab('result')}>
                        <Globe size={16} /> Online Result
                      </button>
                    )}

                    {portalStudent.publishedDocs?.idCards?.[portalActiveTerm] === true && (
                      <button className={`portal-tab-btn ${portalActiveTab === 'idcard' ? 'active' : ''}`} onClick={() => setPortalActiveTab('idcard')}>
                        <UserCheck size={16} /> Identity Card
                      </button>
                    )}

                    {/* Check if any tab is visible */}
                    {!(portalStudent.publishedDocs?.marksheets?.[portalActiveTerm] === true ||
                      portalStudent.publishedDocs?.admitCards?.[portalActiveTerm] === true ||
                      portalStudent.publishedDocs?.results?.[portalActiveTerm] === true ||
                      portalStudent.publishedDocs?.idCards?.[portalActiveTerm] === true) && (
                      <span style={{ fontSize: '13px', color: '#94a3b8', padding: '8px 12px' }}>No documents published for {portalActiveTerm}</span>
                    )}
                  </div>

                  {/* Right: Term Selector + Print + Download JPG + Download PDF */}
                  <div className="portal-actions-group">
                    <select 
                      className="portal-term-select" 
                      value={portalActiveTerm} 
                      onChange={e => {
                        const newTerm = e.target.value;
                        setPortalActiveTerm(newTerm);
                        const pd = portalStudent?.publishedDocs || {};
                        if (portalActiveTab === 'marksheet' && pd.marksheets?.[newTerm] === true) {
                          // keep
                        } else if (portalActiveTab === 'admit' && pd.admitCards?.[newTerm] === true) {
                          // keep
                        } else if (portalActiveTab === 'result' && pd.results?.[newTerm] === true) {
                          // keep
                        } else if (portalActiveTab === 'idcard' && pd.idCards?.[newTerm] === true) {
                          // keep
                        } else {
                          if (pd.marksheets?.[newTerm] === true) setPortalActiveTab('marksheet');
                          else if (pd.admitCards?.[newTerm] === true) setPortalActiveTab('admit');
                          else if (pd.results?.[newTerm] === true) setPortalActiveTab('result');
                          else if (pd.idCards?.[newTerm] === true) setPortalActiveTab('idcard');
                          else setPortalActiveTab('');
                        }
                      }}
                    >
                      {(() => {
                        const pd = portalStudent?.publishedDocs || {};
                        const allTerms = Object.keys(portalStudent?.marksheets || {});
                        const publishedTerms = allTerms.filter(t => 
                          pd.marksheets?.[t] === true || 
                          pd.admitCards?.[t] === true || 
                          pd.results?.[t] === true || 
                          pd.idCards?.[t] === true
                        );
                        const termsToShow = publishedTerms.length > 0 ? publishedTerms : allTerms;
                        return termsToShow.map(t => <option key={t} value={t}>{t}</option>);
                      })()}
                    </select>

                    <button 
                      className="portal-action-btn portal-btn-print" 
                      disabled={
                        !portalActiveTab || 
                        !(
                          (portalActiveTab === 'marksheet' && portalStudent?.publishedDocs?.marksheets?.[portalActiveTerm] === true) ||
                          (portalActiveTab === 'admit' && portalStudent?.publishedDocs?.admitCards?.[portalActiveTerm] === true) ||
                          (portalActiveTab === 'idcard' && portalStudent?.publishedDocs?.idCards?.[portalActiveTerm] === true) ||
                          (portalActiveTab === 'result' && portalStudent?.publishedDocs?.results?.[portalActiveTerm] === true)
                        )
                      }
                      onClick={() => {
                        const student = portalStudent;
                        const name = student?.name || 'Marksheet';
                        const roll = student?.rollNo || '';
                        document.title = `${name}_${roll}_${portalActiveTab}`;
                        window.print();
                        setTimeout(() => { document.title = 'DSVV Document Portal'; }, 1000);
                      }}
                    >
                      <Printer size={15} /> Print / Save as PDF
                    </button>
                  </div>
                </div>
                
                {/* Full-Width Studio Document Canvas */}
                <div className="portal-doc-preview" ref={portalDocPreviewRef}>
                  {portalActiveTab === 'marksheet' && portalStudent.publishedDocs?.marksheets?.[portalActiveTerm] === true && (
                    <MarksheetTemplate student={portalStudent} course={portalCourse} termName={portalActiveTerm} />
                  )}
                  {portalActiveTab === 'admit' && portalStudent.publishedDocs?.admitCards?.[portalActiveTerm] === true && (
                    <AdmitCardTemplate student={portalStudent} course={portalCourse} termName={portalActiveTerm} />
                  )}
                  {portalActiveTab === 'idcard' && portalStudent.publishedDocs?.idCards?.[portalActiveTerm] === true && (
                    <IdCardTemplate student={portalStudent} course={portalCourse} termName={portalActiveTerm} />
                  )}
                  {portalActiveTab === 'result' && portalStudent.publishedDocs?.results?.[portalActiveTerm] === true && (
                    <OnlineResultTemplate student={portalStudent} course={portalCourse} termName={portalActiveTerm} />
                  )}
                  {(!portalActiveTab || !(
                    (portalActiveTab === 'marksheet' && portalStudent.publishedDocs?.marksheets?.[portalActiveTerm] === true) ||
                    (portalActiveTab === 'admit' && portalStudent.publishedDocs?.admitCards?.[portalActiveTerm] === true) ||
                    (portalActiveTab === 'idcard' && portalStudent.publishedDocs?.idCards?.[portalActiveTerm] === true) ||
                    (portalActiveTab === 'result' && portalStudent.publishedDocs?.results?.[portalActiveTerm] === true)
                  )) && (
                    <div style={{ textAlign: 'center', padding: '60px 20px', background: '#fff', borderRadius: '12px', color: '#64748b', margin: '20px auto', maxWidth: '600px', boxShadow: '0 4px 12px rgba(0,0,0,0.05)' }}>
                      <AlertCircle size={44} style={{ color: '#94a3b8', marginBottom: '12px' }} />
                      <h3 style={{ margin: '0 0 8px', color: '#0d2149', fontSize: '18px' }}>No Document Published</h3>
                      <p style={{ margin: 0, fontSize: '14px', lineHeight: '1.5' }}>
                        No documents are currently published for <strong>{portalActiveTerm || 'this semester'}</strong>.
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </main>
      )}

      {/* ============================================================
          MODALS
         ============================================================ */}

      {/* SELECTIVE PUBLISHING OPTIONS MODAL (DSVV WORKFLOW) */}
      {publishingStudent && (
        <div className="modal-overlay" onClick={() => setPublishingStudent(null)}>
          <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '540px', maxHeight: '85vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid #eee', paddingBottom: '10px' }}>
              <div>
                <h3 style={{ margin: 0, color: '#0d2149' }}>Publishing Options: {publishingStudent.name}</h3>
                <span style={{ fontSize: '12px', color: '#64748b' }}>Roll No: {publishingStudent.rollNo}</span>
              </div>
              <button className="modal-close-btn" onClick={() => setPublishingStudent(null)}><X size={18} /></button>
            </div>

            <p style={{ fontSize: '13px', color: '#64748b', marginBottom: '16px' }}>
              Select which student documents should be visible and accessible on the public web verification portal.
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {Object.keys(localPublishDocs.results || publishingStudent.marksheets || {}).map(term => (
                <div key={term} style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '16px' }}>
                  <strong style={{ fontSize: '13.5px', color: '#0d2149', display: 'block', marginBottom: '12px' }}>
                    {term.toUpperCase()}
                  </strong>
                  
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px' }}>
                      <span>Marksheet Statement</span>
                      <input 
                        type="checkbox"
                        style={{ width: '17px', height: '17px', cursor: 'pointer' }}
                        checked={localPublishDocs.marksheets?.[term] ?? true}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setLocalPublishDocs(prev => ({
                            ...prev,
                            marksheets: { ...(prev.marksheets || {}), [term]: checked }
                          }));
                        }}
                      />
                    </label>

                    <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px' }}>
                      <span>Examination Admit Card</span>
                      <input 
                        type="checkbox"
                        style={{ width: '17px', height: '17px', cursor: 'pointer' }}
                        checked={localPublishDocs.admitCards?.[term] ?? true}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setLocalPublishDocs(prev => ({
                            ...prev,
                            admitCards: { ...(prev.admitCards || {}), [term]: checked }
                          }));
                        }}
                      />
                    </label>

                    <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px' }}>
                      <span>Online Result Page</span>
                      <input 
                        type="checkbox"
                        style={{ width: '17px', height: '17px', cursor: 'pointer' }}
                        checked={localPublishDocs.results?.[term] ?? true}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setLocalPublishDocs(prev => ({
                            ...prev,
                            results: { ...(prev.results || {}), [term]: checked }
                          }));
                        }}
                      />
                    </label>

                    <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', fontSize: '13px' }}>
                      <span>Identity Card</span>
                      <input 
                        type="checkbox"
                        style={{ width: '17px', height: '17px', cursor: 'pointer' }}
                        checked={localPublishDocs.idCards?.[term] ?? true}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setLocalPublishDocs(prev => ({
                            ...prev,
                            idCards: { ...(prev.idCards || {}), [term]: checked }
                          }));
                        }}
                      />
                    </label>
                  </div>
                </div>
              ))}
            </div>

            <div style={{ marginTop: '20px', display: 'flex', justifyContent: 'flex-end', gap: '10px', borderTop: '1px solid #eee', paddingTop: '14px' }}>
              <button type="button" className="btn-secondary" onClick={() => setPublishingStudent(null)}>Cancel</button>
              <button type="button" className="btn-primary" style={{ background: '#0d2149' }} onClick={submitPublishSettings}>Confirm & Save Settings</button>
            </div>
          </div>
        </div>
      )}

      {/* ADMIN WALLET TOPUP MODAL */}
      {walletTopupModal.open && (
        <div className="modal-overlay" onClick={() => setWalletTopupModal(p => ({ ...p, open: false }))}>
          <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '440px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid #eee', paddingBottom: '10px' }}>
              <h3 style={{ margin: 0, color: '#0d2149' }}>Recharge Center Wallet</h3>
              <button className="modal-close-btn" onClick={() => setWalletTopupModal(p => ({ ...p, open: false }))}><X size={18} /></button>
            </div>
            <form onSubmit={handleWalletTopupSubmit}>
              <div style={{ marginBottom: '14px' }}>
                <label style={{ fontSize: '12px', fontWeight: '700', color: '#475569' }}>Center</label>
                <div style={{ padding: '10px', background: '#f8fafc', borderRadius: '6px', fontWeight: '600', color: '#0d2149', fontSize: '13px' }}>
                  {walletTopupModal.centerName} ({walletTopupModal.centerCode})
                </div>
              </div>
              <div className="form-group" style={{ marginBottom: '14px' }}>
                <label>Recharge Amount (₹) *</label>
                <input 
                  type="number" 
                  placeholder="e.g. 10000" 
                  value={walletTopupModal.amount} 
                  onChange={e => setWalletTopupModal(p => ({ ...p, amount: e.target.value }))} 
                  required 
                />
              </div>
              <div className="form-group" style={{ marginBottom: '20px' }}>
                <label>Description</label>
                <input 
                  placeholder="e.g. Fee Advance Credit" 
                  value={walletTopupModal.description} 
                  onChange={e => setWalletTopupModal(p => ({ ...p, description: e.target.value }))} 
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button type="button" className="btn-secondary" onClick={() => setWalletTopupModal(p => ({ ...p, open: false }))}>Cancel</button>
                <button type="submit" className="btn-primary" style={{ background: '#16a34a' }}>Credit Funds</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CENTER RECHARGE REQUEST MODAL */}
      {centerTopupRequestModal && (
        <div className="modal-overlay" onClick={() => setCenterTopupRequestModal(false)}>
          <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '440px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid #eee', paddingBottom: '10px' }}>
              <h3 style={{ margin: 0, color: '#0d2149' }}>Request Wallet Top-up</h3>
              <button className="modal-close-btn" onClick={() => setCenterTopupRequestModal(false)}><X size={18} /></button>
            </div>
            <p style={{ fontSize: '13px', color: '#64748b', marginBottom: '16px' }}>
              To recharge your Center Wallet balance, please deposit funds via University Bank Transfer / UPI and contact University Admin:
            </p>
            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '14px', fontSize: '13px', marginBottom: '20px' }}>
              <div><strong>Bank Name:</strong> State Bank of India</div>
              <div><strong>Account Name:</strong> Dev Sanskriti Vishwavidyalaya</div>
              <div><strong>Account No:</strong> 34098234891</div>
              <div><strong>IFSC Code:</strong> SBIN0001234</div>
              <div><strong>Admin Helpline:</strong> +91-9876543210</div>
            </div>
            <button className="btn-primary" style={{ width: '100%' }} onClick={() => setCenterTopupRequestModal(false)}>Close</button>
          </div>
        </div>
      )}

      {/* CENTER REGISTRATION MODAL */}
      {showCenterRegisterModal && (
        <div className="modal-overlay" onClick={() => setShowCenterRegisterModal(false)}>
          <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: '520px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid #eee', paddingBottom: '10px' }}>
              <h3 style={{ margin: 0, color: '#0d2149' }}>Register Examination Center</h3>
              <button className="modal-close-btn" onClick={() => setShowCenterRegisterModal(false)}><X size={18} /></button>
            </div>

            <form onSubmit={handleRegisterCenterSubmit}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div className="form-group">
                  <label>Center Name *</label>
                  <input placeholder="e.g. DSVV BILASPUR REGIONAL CENTER" value={newCenterForm.centerName} onChange={e => setNewCenterForm(p => ({ ...p, centerName: e.target.value }))} required />
                </div>
                <div className="form-group">
                  <label>Desired Center ID / Code *</label>
                  <input placeholder="e.g. DSVV-CTR-02" value={newCenterForm.centerCode} onChange={e => setNewCenterForm(p => ({ ...p, centerCode: e.target.value }))} required />
                </div>
                <div className="form-group">
                  <label>Coordinator Name</label>
                  <input placeholder="e.g. DR. R.K. VERMA" value={newCenterForm.coordinatorName} onChange={e => setNewCenterForm(p => ({ ...p, coordinatorName: e.target.value }))} />
                </div>
                <div className="form-group">
                  <label>Email Address</label>
                  <input type="email" placeholder="center@devsanskritivishwavidyalaya.com" value={newCenterForm.email} onChange={e => setNewCenterForm(p => ({ ...p, email: e.target.value }))} />
                </div>
                <div className="form-group">
                  <label>Phone Number</label>
                  <input placeholder="+91-XXXXXXXXXX" value={newCenterForm.phone} onChange={e => setNewCenterForm(p => ({ ...p, phone: e.target.value }))} />
                </div>
                <div className="form-group">
                  <label>Create Login Password *</label>
                  <input type="password" placeholder="Enter secure password" value={newCenterForm.password} onChange={e => setNewCenterForm(p => ({ ...p, password: e.target.value }))} required />
                </div>
              </div>

              <div style={{ marginTop: '20px', display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button type="button" className="btn-secondary" onClick={() => setShowCenterRegisterModal(false)}>Cancel</button>
                <button type="submit" className="btn-primary" style={{ background: '#10b981' }}>Submit Registration</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DOCUMENT PREVIEW MODAL / STUDIO VIEWER */}
      {activeDocStudent && (
        <div className="doc-modal-overlay" onClick={() => setActiveDocStudent(null)}>
          <div className="doc-modal-frame" onClick={e => e.stopPropagation()}>
            {/* Topbar: Student Info + Tabs + Actions */}
            <div className="doc-modal-header no-print">
              {/* Left: Student identity badge */}
              <div className="doc-student-info">
                <div className="doc-student-avatar">
                  {activeDocStudent.name ? activeDocStudent.name.charAt(0).toUpperCase() : 'S'}
                </div>
                <div>
                  <h3 className="doc-student-name">{activeDocStudent.name}</h3>
                  <div className="doc-student-badge">
                    <span>Roll: {activeDocStudent.rollNo}</span>
                    <span>{activeDocStudent.course}</span>
                  </div>
                </div>
              </div>

              {/* Center: Clean Segmented Document Tabs */}
              <div className="doc-nav-tabs">
                <button 
                  className={`doc-nav-tab ${activeDocTab === 'marksheet' ? 'active' : ''}`} 
                  onClick={() => setActiveDocTab('marksheet')}
                >
                  <FileText size={14} /> Marksheet
                </button>
                <button 
                  className={`doc-nav-tab ${activeDocTab === 'admit' ? 'active' : ''}`} 
                  onClick={() => setActiveDocTab('admit')}
                >
                  <Calendar size={14} /> Admit Card
                </button>
                <button 
                  className={`doc-nav-tab ${activeDocTab === 'idcard' ? 'active' : ''}`} 
                  onClick={() => setActiveDocTab('idcard')}
                >
                  <UserCheck size={14} /> Identity Card
                </button>
                <button 
                  className={`doc-nav-tab ${activeDocTab === 'result' ? 'active' : ''}`} 
                  onClick={() => setActiveDocTab('result')}
                >
                  <Globe size={14} /> Online Result
                </button>
              </div>

              {/* Right: Term select + Action buttons */}
              <div className="doc-actions-group">
                <select 
                  className="doc-term-select"
                  value={activeDocTerm} 
                  onChange={e => setActiveDocTerm(e.target.value)}
                >
                  {getTermNames(courses.find(c => c.name.toLowerCase() === activeDocStudent.course.toLowerCase())).map(t => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>

                <button className="doc-action-btn doc-btn-print" onClick={() => {
                  const student = activeDocStudent;
                  const name = student?.name || 'Marksheet';
                  const roll = student?.rollNo || '';
                  document.title = `${name}_${roll}_${activeDocTab}`;
                  window.print();
                  setTimeout(() => { document.title = 'DSVV Document Portal'; }, 1000);
                }}>
                  <Printer size={14} /> Print / Save as PDF
                </button>

                <button className="doc-close-icon-btn" onClick={() => setActiveDocStudent(null)} title="Close">
                  <X size={18} />
                </button>
              </div>
            </div>

            {/* Document Stage / Studio Viewer Canvas */}
            <div className="doc-stage" ref={docPreviewRef}>
              <div className="doc-stage-inner">
                {activeDocTab === 'marksheet' && (
                  <MarksheetTemplate 
                    student={activeDocStudent} 
                    course={courses.find(c => c.name.toLowerCase() === activeDocStudent.course.toLowerCase())} 
                    termName={activeDocTerm} 
                  />
                )}
                {activeDocTab === 'admit' && (
                  <AdmitCardTemplate 
                    student={activeDocStudent} 
                    course={courses.find(c => c.name.toLowerCase() === activeDocStudent.course.toLowerCase())} 
                    termName={activeDocTerm} 
                  />
                )}
                {activeDocTab === 'idcard' && (
                  <IdCardTemplate 
                    student={activeDocStudent} 
                    course={courses.find(c => c.name.toLowerCase() === activeDocStudent.course.toLowerCase())} 
                    termName={activeDocTerm} 
                  />
                )}
                {activeDocTab === 'result' && (
                  <OnlineResultTemplate 
                    student={activeDocStudent} 
                    course={courses.find(c => c.name.toLowerCase() === activeDocStudent.course.toLowerCase())} 
                    termName={activeDocTerm} 
                  />
                )}
              </div>
            </div>
          </div>
        </div>
      )}
        </>
      )}

      {/* PHOTO CROPPER MODAL */}
      {cropSrc && (
        <ImageCropper src={cropSrc} onCropComplete={(base64) => {
          setFormData(p => ({ ...p, photo: base64 }));
          setCropSrc(null);
        }} onCancel={() => setCropSrc(null)} />
      )}

      {/* PRINT CONTAINER - rendered directly in body via Portal */}
      {createPortal(
        <div className="print-only-container">
          {activeDocStudent && activeDocTab === 'marksheet' && <MarksheetTemplate student={activeDocStudent} course={courses.find(c => c.name.toLowerCase() === activeDocStudent.course.toLowerCase())} termName={activeDocTerm} />}
          {activeDocStudent && activeDocTab === 'admit' && <AdmitCardTemplate student={activeDocStudent} course={courses.find(c => c.name.toLowerCase() === activeDocStudent.course.toLowerCase())} termName={activeDocTerm} />}
          {activeDocStudent && activeDocTab === 'idcard' && <IdCardTemplate student={activeDocStudent} course={courses.find(c => c.name.toLowerCase() === activeDocStudent.course.toLowerCase())} termName={activeDocTerm} />}
          {activeDocStudent && activeDocTab === 'result' && <OnlineResultTemplate student={activeDocStudent} course={courses.find(c => c.name.toLowerCase() === activeDocStudent.course.toLowerCase())} termName={activeDocTerm} />}
          {portalStudent && portalActiveTab === 'marksheet' && portalStudent.publishedDocs?.marksheets?.[portalActiveTerm] === true && <MarksheetTemplate student={portalStudent} course={portalCourse} termName={portalActiveTerm} />}
          {portalStudent && portalActiveTab === 'admit' && portalStudent.publishedDocs?.admitCards?.[portalActiveTerm] === true && <AdmitCardTemplate student={portalStudent} course={portalCourse} termName={portalActiveTerm} />}
          {portalStudent && portalActiveTab === 'idcard' && portalStudent.publishedDocs?.idCards?.[portalActiveTerm] === true && <IdCardTemplate student={portalStudent} course={portalCourse} termName={portalActiveTerm} />}
          {portalStudent && portalActiveTab === 'result' && portalStudent.publishedDocs?.results?.[portalActiveTerm] === true && <OnlineResultTemplate student={portalStudent} course={portalCourse} termName={portalActiveTerm} />}
        </div>,
        document.body
      )}

    </div>
  );
}
