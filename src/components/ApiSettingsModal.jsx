import { whatsappApi } from '../utils/whatsappApi';
import React, { useState, useEffect } from 'react';
import {
  X,
  Key,
  Smartphone,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Database,
  Trash2,
  Info,
  Sparkles,
  MessageSquare,
  FileText,
  Terminal,
  Settings,
  Mail,
  ToggleLeft,
  ToggleRight,
  Image,
  Inbox,
  RefreshCw,
  ChevronDown,
  ChevronUp
} from 'lucide-react';
import { saveApiSettingsToFirestore, fetchApiSettingsFromFirestore, clearAllLeadsFromFirestore } from '../firebaseConfig';
import { getCloudinaryConfig, saveCloudinaryConfigLocally } from '../utils/cloudinaryUpload';

export const DEFAULT_BACKEND_API_URL = 'https://balaji-email-engine.onrender.com';

const ApiSettingsModal = ({ isOpen, onClose, user, onDataCleared }) => {
  const [wa, setWa] = useState({});
  const [waBusy, setWaBusy] = useState(true);
  const [waNotice, setWaNotice] = useState('');
  const [waDirty, setWaDirty] = useState(false);
  const changeWa = (field, value) => {
    setWa(prev => ({ ...prev, [field]: value }));
    setWaDirty(true);
    setWaNotice('');
  };

  useEffect(() => {
    let mounted = true;
    localStorage.removeItem('whatsapp_access_token');
    whatsappApi(user, 'settings').then(data => {
      if (mounted) setWa(data);
    }).catch(err => {
      if (mounted) setWaNotice(err.message);
    }).finally(() => {
      if (mounted) setWaBusy(false);
    });
    return () => { mounted = false; };
  }, [user]);

  const manageWhatsApp = async action => {
    if (action === 'clear' && !window.confirm('Stop WhatsApp and clear this workspace’s WhatsApp credentials?')) return false;
    setWaBusy(true);
    setWaNotice('');
    try {
      const result = await whatsappApi(user, action, ['stop', 'clear'].includes(action) ? {} : {
        apiKey: wa.apiKey?.trim(), appId: wa.appId?.trim(), appName: wa.appName?.trim(),
        source: wa.source?.trim(),
        template: (wa.template ?? 'buyer_inquiry_reply').trim(),
        carouselTemplate: (wa.carouselTemplate ?? '').trim(),
        language: (wa.language ?? 'en_US').trim(),
        revision: wa.revision
      });
      if (action === 'test') {
        setWaNotice('Gupshup App ID and approved template verified. No message was sent.');
      } else {
        setWa(result);
        setWaDirty(false);
        setWaNotice(action === 'clear' ? 'WhatsApp settings cleared.' : result.enabled
          ? 'WhatsApp is running for new matched enquiries.' : 'WhatsApp is stopped.');
        // Remove any token saved by the previous browser-based setup.
        const cleanup = await saveApiSettingsToFirestore(user.uid, { whatsappToken: '' });
        if (!cleanup.success) setWaNotice('WhatsApp updated. Could not clear the legacy token from shared settings.');
      }
      return true;
    } catch (err) {
      setWaNotice(err.message);
      return false;
    } finally {
      setWaBusy(false);
    }
  };

  // Email Auto-Reply State
  const [autoReplyEnabled, setAutoReplyEnabled] = useState(true);
  const [autoReplySenderName, setAutoReplySenderName] = useState('Balaji Enterprises');

  // Cloudinary Direct Image Upload Config
  const [cloudinaryCloudName, setCloudinaryCloudName] = useState(() => getCloudinaryConfig().cloudName);
  const [cloudinaryUploadPreset, setCloudinaryUploadPreset] = useState(() => getCloudinaryConfig().uploadPreset);

  // Backend API URL State (Render Cloud)
  const [backendApiUrl, setBackendApiUrl] = useState(() => {
    const saved = localStorage.getItem('backend_api_url');
    if (!saved || saved.includes('localhost') || saved.includes('127.0.0.1')) {
      localStorage.setItem('backend_api_url', DEFAULT_BACKEND_API_URL);
      return DEFAULT_BACKEND_API_URL;
    }
    return saved;
  });
  const [testStatus, setTestStatus] = useState(null);

  // UI Feedback State
  const [isSaving, setIsSaving] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [dbSynced, setDbSynced] = useState(false);
  const [isClearingLeads, setIsClearingLeads] = useState(false);

  // Recent 10 Inbox Emails (All Senders) State
  const [recentEmails, setRecentEmails] = useState([]);
  const [isLoadingRecentEmails, setIsLoadingRecentEmails] = useState(false);
  const [recentEmailsError, setRecentEmailsError] = useState('');
  const [expandedEmailKey, setExpandedEmailKey] = useState(null);

  const loadRecentEmails = async (triggerInboxScan = false, overrideUrl = null) => {
    setIsLoadingRecentEmails(true);
    setRecentEmailsError('');
    try {
      const baseUrl = (overrideUrl || backendApiUrl || localStorage.getItem('backend_api_url') || DEFAULT_BACKEND_API_URL).trim().replace(/\/+$/, '');
      if (triggerInboxScan) {
        await fetch(`${baseUrl}/api/fetch-now`).catch(() => {});
      }
      const res = await fetch(`${baseUrl}/api/recent-emails`);
      if (!res.ok) {
        throw new Error(`Server returned HTTP ${res.status}`);
      }
      const data = await res.json();
      setRecentEmails(Array.isArray(data.emails) ? data.emails.slice(0, 10) : []);
    } catch (err) {
      setRecentEmailsError(`Could not load recent emails (${err.message}).`);
    } finally {
      setIsLoadingRecentEmails(false);
    }
  };

  // Test live backend connection
  const handleTestConnection = async () => {
    setTestStatus({ loading: true });
    try {
      let cleanUrl = (backendApiUrl || '').trim().replace(/\/+$/, '');
      if (!cleanUrl) {
        setTestStatus({ success: false, message: 'Please enter a valid URL (e.g. https://your-service.onrender.com)' });
        return;
      }
      if (!cleanUrl.startsWith('http://') && !cleanUrl.startsWith('https://')) {
        cleanUrl = `https://${cleanUrl}`;
      }
      setBackendApiUrl(cleanUrl);
      localStorage.setItem('backend_api_url', cleanUrl);
      if (user && user.uid) {
        saveApiSettingsToFirestore(user.uid, { backendApiUrl: cleanUrl }).catch(() => {});
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 12000);
      const res = await fetch(`${cleanUrl}/health`, { signal: controller.signal });
      clearTimeout(timeoutId);

      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        setTestStatus({ success: true, message: `Connected! Service is online (${data.service || 'Ready'}).` });
      } else {
        setTestStatus({ success: false, message: `Server responded with HTTP ${res.status}.` });
      }
    } catch (err) {
      const msg = err.name === 'AbortError' 
        ? 'Connection timed out (12s). If Render was idle, it may take 30-50s to wake up. Please wait a moment and try again.'
        : `Could not reach server (${err.message}). If using Render free tier, it may take 30-50s to spin up.`;
      setTestStatus({ success: false, message: msg });
    }
  };

  const handleUrlChange = (val) => {
    setBackendApiUrl(val);
    setTestStatus(null);
    let clean = val.trim().replace(/\/+$/, '');
    if (clean) {
      if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
        clean = `https://${clean}`;
      }
      localStorage.setItem('backend_api_url', clean);
      if (user && user.uid) {
        saveApiSettingsToFirestore(user.uid, { backendApiUrl: clean }).catch(() => {});
      }
    }
  };

  const handleModalClose = () => {
    let cleanUrl = (backendApiUrl || '').trim().replace(/\/+$/, '');
    if (!cleanUrl || cleanUrl.includes('localhost') || cleanUrl.includes('127.0.0.1')) {
      cleanUrl = DEFAULT_BACKEND_API_URL;
    } else if (!cleanUrl.startsWith('http://') && !cleanUrl.startsWith('https://')) {
      cleanUrl = `https://${cleanUrl}`;
    }
    localStorage.setItem('backend_api_url', cleanUrl);
    if (user && user.uid) {
      saveApiSettingsToFirestore(user.uid, { backendApiUrl: cleanUrl }).catch(() => {});
    }
    onClose();
  };

  // Load saved credentials from Firestore Database (or localStorage fallback)
  useEffect(() => {
    let isMounted = true;

    const loadSettings = async () => {

      // Email auto-reply local fallbacks
      const storedAutoReply = localStorage.getItem('auto_reply_email_enabled');
      setAutoReplyEnabled(storedAutoReply === null ? true : storedAutoReply === 'true');
      setAutoReplySenderName(localStorage.getItem('auto_reply_sender_name') || 'Balaji Enterprises');

      // Cloudinary local fallbacks
      const cloudCfg = getCloudinaryConfig();
      setCloudinaryCloudName(cloudCfg.cloudName);
      setCloudinaryUploadPreset(cloudCfg.uploadPreset);
      
      const savedUrl = localStorage.getItem('backend_api_url');
      if (!savedUrl || savedUrl.includes('localhost') || savedUrl.includes('127.0.0.1')) {
        setBackendApiUrl(DEFAULT_BACKEND_API_URL);
        localStorage.setItem('backend_api_url', DEFAULT_BACKEND_API_URL);
      } else {
        setBackendApiUrl(savedUrl);
      }

      if (user && user.uid) {
        const res = await fetchApiSettingsFromFirestore(user.uid);
        if (res.success && res.data && isMounted) {
          if (res.data.autoReplyEnabled !== undefined) setAutoReplyEnabled(res.data.autoReplyEnabled);
          if (res.data.autoReplySenderName !== undefined) setAutoReplySenderName(res.data.autoReplySenderName);
          if (res.data.cloudinaryCloudName !== undefined) {
            setCloudinaryCloudName(res.data.cloudinaryCloudName);
            localStorage.setItem('cloudinary_cloud_name', res.data.cloudinaryCloudName);
          }
          if (res.data.cloudinaryUploadPreset !== undefined) {
            setCloudinaryUploadPreset(res.data.cloudinaryUploadPreset);
            localStorage.setItem('cloudinary_upload_preset', res.data.cloudinaryUploadPreset);
          }
          
          if (res.data.backendApiUrl && !res.data.backendApiUrl.includes('localhost') && !res.data.backendApiUrl.includes('127.0.0.1')) {
            setBackendApiUrl(res.data.backendApiUrl);
            localStorage.setItem('backend_api_url', res.data.backendApiUrl);
          } else {
            setBackendApiUrl(DEFAULT_BACKEND_API_URL);
            localStorage.setItem('backend_api_url', DEFAULT_BACKEND_API_URL);
            if (res.data.backendApiUrl) {
              saveApiSettingsToFirestore(user.uid, { backendApiUrl: DEFAULT_BACKEND_API_URL }).catch(() => {});
            }
          }

          setDbSynced(true);
        }
      }
    };

    loadSettings().then(() => {
      if (isMounted) loadRecentEmails(false);
    });
    return () => { isMounted = false; };
  }, [isOpen, user]);

  const handleSave = async (e) => {
    e.preventDefault();
    if (waBusy && waDirty) return;
    if (waDirty && !await manageWhatsApp(wa.enabled ? 'start' : 'save')) return;
    setIsSaving(true);

    const cleanBackendUrl = backendApiUrl.trim().replace(/\/+$/, '');

    const settingsData = {
      // Email Auto-Reply Payload
      autoReplyEnabled,
      autoReplySenderName: autoReplySenderName.trim(),
      // Cloudinary Image Hosting Payload
      cloudinaryCloudName: cloudinaryCloudName.trim(),
      cloudinaryUploadPreset: cloudinaryUploadPreset.trim(),
      // Backend URL
      backendApiUrl: cleanBackendUrl
    };

    // Save to LocalStorage
    localStorage.setItem('backend_api_url', cleanBackendUrl);
    localStorage.setItem('auto_reply_email_enabled', String(autoReplyEnabled));
    localStorage.setItem('auto_reply_sender_name', autoReplySenderName.trim());
    saveCloudinaryConfigLocally(settingsData.cloudinaryCloudName, settingsData.cloudinaryUploadPreset);

    // Sync with Firestore Database
    if (user && user.uid) {
      await saveApiSettingsToFirestore(user.uid, settingsData);
      setDbSynced(true);
    }

    setIsSaving(false);
    setSavedSuccess(true);

    setTimeout(() => {
      setSavedSuccess(false);
      onClose();
    }, 1200);
  };

  // Clear Product Requests Database
  const handleClearDatabaseRecords = async () => {
    if (window.confirm("Clear all Product Request records from the Database?")) {
      setIsClearingLeads(true);

      if (user && user.uid) {
        await clearAllLeadsFromFirestore(user.uid);
      }

      // Also clear from backend server cache and reset local deletion tracker
      try {
        const url = (backendApiUrl || localStorage.getItem('backend_api_url') || DEFAULT_BACKEND_API_URL).replace(/\/+$/, '');
        await fetch(`${url}/api/clear-leads`, { method: 'POST' });
      } catch (_) {}
      try {
        localStorage.removeItem('crm_deleted_lead_ids');
      } catch (_) {}

      setIsClearingLeads(false);

      if (onDataCleared) {
        onDataCleared();
      }

      alert("All product request records cleared from Database.");
    }
  };

  return (
    <div className="modal-backdrop" onClick={handleModalClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: '640px' }}>
        
        {/* Modal Header */}
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <Settings className="text-emerald-400" size={24} style={{ color: 'var(--accent-emerald)' }} />
            <div>
              <h3 className="modal-title" style={{ fontSize: '1.2rem' }}>Integration &amp; API Settings</h3>
              <div style={{ fontSize: '0.75rem', color: 'var(--accent-cyan)', display: 'flex', alignItems: 'center', gap: '0.3rem', marginTop: '2px' }}>
                <Database size={12} />
                <span>{dbSynced ? "Synced with Firebase Database" : "Saved to Secure Database"}</span>
              </div>
            </div>
          </div>
          <button
            onClick={handleModalClose}
            style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}
          >
            <X size={22} />
          </button>
        </div>

        {/* Informative Email Direct Setup Banner */}
        <div style={{ background: 'rgba(6, 182, 212, 0.08)', border: '1px solid rgba(6, 182, 212, 0.25)', padding: '0.85rem 1.15rem', borderRadius: 'var(--radius-md)', marginBottom: '1.25rem', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <div style={{ width: '34px', height: '34px', borderRadius: '50%', background: 'rgba(6, 182, 212, 0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent-cyan)', flexShrink: 0 }}>
            <Terminal size={17} />
          </div>
          <div>
            <div style={{ fontSize: '0.85rem', fontWeight: '700', color: 'var(--text-primary)' }}>
              Email Ingestion &amp; Live Server Engine
            </div>
            <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
              Your Gmail reader runs continuously on Render or locally. Configure its URL below so the dashboard communicates with it.
            </div>
          </div>
        </div>

        {/* Live Backend API Server URL Card */}
        <div style={{ background: 'var(--glass-bg)', border: '1px solid var(--glass-border)', padding: '1rem 1.25rem', borderRadius: 'var(--radius-md)', marginBottom: '1.25rem' }}>
          <div style={{ fontSize: '0.85rem', fontWeight: '800', color: 'var(--text-primary)', marginBottom: '0.35rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
            <Terminal size={16} style={{ color: 'var(--accent-cyan)' }} />
            <span>Backend Server URL (Render Cloud):</span>
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginBottom: '0.75rem', lineHeight: '1.4' }}>
            Connected to your 24/7 cloud email engine at <code>https://balaji-email-engine.onrender.com</code>.
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              type="text"
              className="form-input"
              style={{ flex: 1, minWidth: '240px', padding: '0.5rem 0.8rem', fontSize: '0.85rem' }}
              placeholder="https://balaji-email-engine.onrender.com"
              value={backendApiUrl}
              onChange={(e) => handleUrlChange(e.target.value)}
              onBlur={() => {
                let clean = (backendApiUrl || '').trim().replace(/\/+$/, '');
                if (clean) {
                  if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
                    clean = `https://${clean}`;
                    setBackendApiUrl(clean);
                  }
                  localStorage.setItem('backend_api_url', clean);
                }
              }}
            />
            <button
              type="button"
              className="btn-secondary"
              onClick={handleTestConnection}
              disabled={testStatus?.loading}
              style={{ width: 'auto', padding: '0.5rem 0.9rem', fontSize: '0.8rem', whiteSpace: 'nowrap' }}
            >
              {testStatus?.loading ? 'Testing...' : 'Test Connection'}
            </button>
          </div>
          {testStatus && (
            <div style={{ marginTop: '0.55rem', fontSize: '0.78rem', color: testStatus.success ? 'var(--accent-emerald)' : 'var(--accent-rose)', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              {testStatus.success ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
              <span>{testStatus.message}</span>
            </div>
          )}
        </div>

        {savedSuccess && (
          <div className="alert-box success" style={{ marginBottom: '1.25rem' }}>
            <CheckCircle2 size={18} />
            <div>Settings saved successfully!</div>
          </div>
        )}

        <form onSubmit={handleSave}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
            
            {/* Step-by-Step Setup Guide Card for Gupshup WhatsApp */}
            <div style={{ background: 'var(--glass-bg)', border: '1px solid var(--glass-border)', padding: '1rem 1.25rem', borderRadius: 'var(--radius-md)' }}>
              <div style={{ fontSize: '0.85rem', fontWeight: '800', color: 'var(--text-primary)', marginBottom: '0.6rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                <Info size={16} style={{ color: 'var(--accent-emerald)' }} />
                <span>Gupshup WhatsApp API Setup:</span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem' }}>
                  <span style={{ width: '20px', height: '20px', borderRadius: '50%', background: 'rgba(16, 185, 129, 0.2)', color: 'var(--accent-emerald)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.72rem', fontWeight: '800', flexShrink: 0 }}>1</span>
                  <span>Go to <strong style={{ color: 'var(--text-primary)' }}>apps.gupshup.io</strong> &gt; WhatsApp &gt; Your App Dashboard</span>
                </div>

                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem' }}>
                  <span style={{ width: '20px', height: '20px', borderRadius: '50%', background: 'rgba(16, 185, 129, 0.2)', color: 'var(--accent-emerald)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.72rem', fontWeight: '800', flexShrink: 0 }}>2</span>
                  <span>Copy your <strong style={{ color: 'var(--accent-emerald)' }}>Gupshup API Key</strong>, <strong style={{ color: 'var(--accent-emerald)' }}>App ID</strong>, and registered <strong style={{ color: 'var(--accent-emerald)' }}>Source Number</strong></span>
                </div>

                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem' }}>
                  <span style={{ width: '20px', height: '20px', borderRadius: '50%', background: 'rgba(16, 185, 129, 0.2)', color: 'var(--accent-emerald)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.72rem', fontWeight: '800', flexShrink: 0 }}>3</span>
                  <span>Enter your approved Gupshup <strong style={{ color: 'var(--text-primary)' }}>Template ID or Element Name</strong> (e.g. <code>buyer_inquiry_reply</code>)</span>
                </div>
              </div>
            </div>

            {/* Field 1: Gupshup API Key */}
            <div className="form-group">
              <label className="form-label" htmlFor="whatsapp-api-key">
                1. Gupshup API Key *
              </label>
              <div className="input-container">
                <Key size={16} className="input-icon" />
                <input
                  id="whatsapp-api-key"
                  type="password"
                  className="form-input"
                  autoComplete="new-password"
                  placeholder={wa.configured ? "Saved on server. Leave blank to keep it." : "Gupshup Account API Key"}
                  value={wa.apiKey ?? ''}
                  disabled={waBusy}
                  onChange={e => changeWa('apiKey', e.target.value)}
                />
              </div>
            </div>

            {/* Field 2 & 3: App ID & App Name Row */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
              <div className="form-group">
                <label className="form-label" htmlFor="whatsapp-app-id">
                  2. Gupshup App ID *
                </label>
                <input
                  id="whatsapp-app-id"
                  type="text"
                  className="form-input"
                  style={{ paddingLeft: '1rem' }}
                  placeholder="e.g. a1b2c3d4-..."
                  value={wa.appId ?? ''}
                  disabled={waBusy}
                  onChange={e => changeWa('appId', e.target.value)}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="whatsapp-app-name">
                  3. Gupshup App Name (Optional)
                </label>
                <input
                  id="whatsapp-app-name"
                  type="text"
                  className="form-input"
                  style={{ paddingLeft: '1rem' }}
                  placeholder="e.g. BalajiCRM"
                  value={wa.appName ?? ''}
                  disabled={waBusy}
                  onChange={e => changeWa('appName', e.target.value)}
                />
              </div>
            </div>

            {/* Field 4 & 5: Template ID/Name & Language Row */}
            <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 0.6fr', gap: '1rem' }}>
              <div className="form-group">
                <label className="form-label" htmlFor="whatsapp-template-name">
                  4. Approved Gupshup Template ID / Name *
                </label>
                <div className="input-container">
                  <FileText size={16} className="input-icon" />
                  <input
                    id="whatsapp-template-name"
                    type="text"
                    className="form-input"
                    placeholder="buyer_inquiry_reply or template UUID"
                    value={wa.template ?? 'buyer_inquiry_reply'}
                    disabled={waBusy}
                    onChange={e => changeWa('template', e.target.value)}
                  />
                </div>
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="whatsapp-template-lang">
                  5. Template Language
                </label>
                <input
                  id="whatsapp-template-lang"
                  type="text"
                  className="form-input"
                  style={{ paddingLeft: '1rem' }}
                  placeholder="en_US"
                  value={wa.language ?? 'en_US'}
                  disabled={waBusy}
                  onChange={e => changeWa('language', e.target.value)}
                />
              </div>
            </div>

            {/* Field 6: Optional Multi-Image Carousel Template */}
            <div className="form-group">
              <label className="form-label" htmlFor="whatsapp-carousel-template">
                6. Carousel Template ID / Name (Optional — auto-used when product has 2+ images)
              </label>
              <div className="input-container">
                <Image size={16} className="input-icon" />
                <input
                  id="whatsapp-carousel-template"
                  type="text"
                  className="form-input"
                  placeholder="e.g. buyer_inquiry_carousel (leave blank for single image)"
                  value={wa.carouselTemplate ?? ''}
                  disabled={waBusy}
                  onChange={e => changeWa('carouselTemplate', e.target.value)}
                />
              </div>
            </div>

            {/* Field 7: Registered Gupshup Source WhatsApp Phone Number */}
            <div className="form-group">
              <label className="form-label" htmlFor="whatsapp-source-num">
                7. Source WhatsApp Phone Number *
              </label>
              <div className="input-container">
                <Smartphone size={16} className="input-icon" />
                <input
                  id="whatsapp-source-num"
                  type="text"
                  className="form-input"
                  placeholder="e.g. 919876543210"
                  value={wa.source ?? ''}
                  disabled={waBusy}
                  onChange={e => changeWa('source', e.target.value)}
                />
              </div>
            </div>

            <small>WhatsApp uses the buyer’s number from each new matched enquiry. Enable only for enquiries with messaging permission. STOP replies are respected.</small>
            <small>Use an approved image header and body fields for product, price and specifications, in that order.</small>
            <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
              <button type="button" className="btn-secondary" disabled={waBusy} onClick={() => manageWhatsApp('test')}>Test WhatsApp Connection</button>
              <button type="button" className="btn-primary" disabled={waBusy} onClick={() => manageWhatsApp(wa.enabled ? 'stop' : 'start')}>
                {wa.enabled ? 'Stop WhatsApp' : 'Save & Start WhatsApp'}
              </button>
            </div>
            <div role="status" style={{ fontSize: '0.85rem' }}>
              {waBusy ? 'Checking WhatsApp…' : waNotice || (wa.enabled ? 'WhatsApp running' : 'WhatsApp stopped')}
            </div>

            {/* ── EMAIL AUTO-REPLY SECTION ── */}
            <div style={{ borderTop: '1px solid var(--glass-border)', paddingTop: '1.1rem', marginTop: '0.4rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.85rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <Mail size={17} style={{ color: 'var(--accent-cyan)' }} />
                  <span style={{ fontSize: '0.9rem', fontWeight: '700', color: 'var(--text-primary)' }}>Email Auto-Reply to Enquiry</span>
                </div>
                <button
                  type="button"
                  onClick={() => setAutoReplyEnabled(v => !v)}
                  style={{
                    background: 'none', border: 'none', cursor: 'pointer',
                    display: 'flex', alignItems: 'center', gap: '0.4rem',
                    color: autoReplyEnabled ? 'var(--accent-emerald)' : 'var(--text-muted)',
                    fontWeight: '700', fontSize: '0.82rem', transition: 'color 0.2s'
                  }}
                  title="Toggle auto email reply on new lead"
                >
                  {autoReplyEnabled
                    ? <><ToggleRight size={26} /> <span>Enabled</span></>
                    : <><ToggleLeft size={26} /> <span>Disabled</span></>}
                </button>
              </div>

              <div style={{
                background: autoReplyEnabled ? 'rgba(16,185,129,0.06)' : 'rgba(148,163,184,0.05)',
                border: `1px solid ${autoReplyEnabled ? 'rgba(16,185,129,0.2)' : 'var(--glass-border)'}`,
                borderRadius: 'var(--radius-md)', padding: '0.9rem 1.1rem',
                fontSize: '0.8rem', color: 'var(--text-secondary)', lineHeight: '1.6',
                marginBottom: '0.9rem', transition: 'all 0.2s'
              }}>
                {autoReplyEnabled
                  ? <><strong style={{ color: 'var(--accent-emerald)' }}>✅ Active:</strong> When a new enquiry email arrives, the CRM will automatically reply to the sender&apos;s email with their enquiry details and full product catalog list.
                  <br /><span style={{ color: 'var(--text-muted)', fontSize: '0.76rem' }}>The reply uses your configured <code>SELLER_EMAIL</code> Gmail + App Password from <code>.env</code>.</span></>
                  : <><strong style={{ color: 'var(--text-muted)' }}>⏸ Paused:</strong> Auto email replies are disabled. New enquiry emails will be ingested into CRM without sending a reply.</>}
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="auto-reply-sender-name" style={{ fontSize: '0.82rem' }}>
                  Reply From Name (shown in recipient's inbox)
                </label>
                <div className="input-container">
                  <Mail size={15} className="input-icon" />
                  <input
                    id="auto-reply-sender-name"
                    type="text"
                    className="form-input"
                    placeholder="e.g. Balaji Enterprises"
                    value={autoReplySenderName}
                    onChange={(e) => setAutoReplySenderName(e.target.value)}
                    disabled={!autoReplyEnabled}
                    style={{ opacity: autoReplyEnabled ? 1 : 0.45 }}
                  />
                </div>
                <p style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginTop: '0.35rem' }}>
                  This name appears as the sender in the reply email (e.g. &quot;Balaji Enterprises &lt;your@gmail.com&gt;&quot;).
                </p>
              </div>
            </div>

            {/* ── CLOUDINARY DIRECT IMAGE UPLOAD SECTION ── */}
            <div style={{ borderTop: '1px solid var(--glass-border)', paddingTop: '1.1rem', marginTop: '0.4rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem' }}>
                <Image size={17} style={{ color: 'var(--accent-emerald)' }} />
                <span style={{ fontSize: '0.9rem', fontWeight: '700', color: 'var(--text-primary)' }}>
                  Cloudinary Image Upload (Catalog Photos)
                </span>
              </div>
              <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '0.85rem', lineHeight: '1.5' }}>
                Enables direct photo uploads from your device/folder into the Product Catalog. Create a free account at{' '}
                <a href="https://cloudinary.com" target="_blank" rel="noreferrer" style={{ color: 'var(--accent-cyan)', fontWeight: 600 }}>cloudinary.com</a>{' '}
                and create an <strong>Unsigned Upload Preset</strong> under <em>Settings → Upload → Upload presets</em>.
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                <div className="form-group">
                  <label className="form-label" htmlFor="cloudinary-cloud-name" style={{ fontSize: '0.8rem' }}>
                    Cloud Name
                  </label>
                  <input
                    id="cloudinary-cloud-name"
                    type="text"
                    className="form-input"
                    style={{ paddingLeft: '0.85rem' }}
                    placeholder="e.g. dxyz123abc"
                    value={cloudinaryCloudName}
                    onChange={(e) => setCloudinaryCloudName(e.target.value)}
                  />
                </div>
                <div className="form-group">
                  <label className="form-label" htmlFor="cloudinary-upload-preset" style={{ fontSize: '0.8rem' }}>
                    Unsigned Upload Preset
                  </label>
                  <input
                    id="cloudinary-upload-preset"
                    type="text"
                    className="form-input"
                    style={{ paddingLeft: '0.85rem' }}
                    placeholder="e.g. balaji_unsigned"
                    value={cloudinaryUploadPreset}
                    onChange={(e) => setCloudinaryUploadPreset(e.target.value)}
                  />
                </div>
              </div>
            </div>

            {/* ── RECENT 10 INBOX EMAILS (ALL SENDERS) ── */}
            <div style={{ borderTop: '1px solid var(--glass-border)', paddingTop: '1.1rem', marginTop: '0.4rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.6rem', gap: '0.5rem', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <Inbox size={17} style={{ color: 'var(--accent-cyan)' }} />
                  <span style={{ fontSize: '0.9rem', fontWeight: '700', color: 'var(--text-primary)' }}>
                    Recent Inbox Emails (Last 10 — All Senders)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => loadRecentEmails(true)}
                  disabled={isLoadingRecentEmails}
                  className="btn-secondary"
                  style={{
                    padding: '0.35rem 0.75rem',
                    fontSize: '0.75rem',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                    color: 'var(--accent-cyan)',
                    borderColor: 'rgba(6, 182, 212, 0.35)'
                  }}
                >
                  <RefreshCw size={13} />
                  <span>{isLoadingRecentEmails ? 'Checking...' : 'Refresh Inbox'}</span>
                </button>
              </div>

              <p style={{ fontSize: '0.74rem', color: 'var(--text-muted)', marginBottom: '0.75rem', lineHeight: '1.45' }}>
                Shows the latest 10 emails received from <strong>any</strong> email address (when a new email arrives, the 10th oldest disappears). Product enquiries are still strictly fetched from IndiaMART/target senders only.
              </p>

              {recentEmailsError && (
                <div style={{ padding: '0.6rem 0.8rem', borderRadius: '8px', background: 'rgba(244, 63, 94, 0.08)', border: '1px solid rgba(244, 63, 94, 0.25)', color: 'var(--accent-rose)', fontSize: '0.75rem', marginBottom: '0.6rem' }}>
                  {recentEmailsError}
                </div>
              )}

              {isLoadingRecentEmails && recentEmails.length === 0 ? (
                <div style={{ padding: '1rem', textAlign: 'center', fontSize: '0.8rem', color: 'var(--text-muted)', background: 'rgba(255,255,255,0.02)', borderRadius: '8px', border: '1px solid var(--glass-border)' }}>
                  Loading last 10 inbox emails...
                </div>
              ) : recentEmails.length === 0 ? (
                <div style={{ padding: '1rem', textAlign: 'center', fontSize: '0.78rem', color: 'var(--text-muted)', background: 'rgba(255,255,255,0.02)', borderRadius: '8px', border: '1px solid var(--glass-border)' }}>
                  No recent emails cached yet. Click <strong>Refresh Inbox</strong> to scan your mailbox.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', maxHeight: '360px', overflowY: 'auto', paddingRight: '0.25rem' }}>
                  {recentEmails.map((em, idx) => {
                    const rowKey = em.uid || `${em.from}-${em.date}-${idx}`;
                    const isExpanded = expandedEmailKey === rowKey;
                    return (
                      <div
                        key={rowKey}
                        style={{
                          padding: '0.6rem 0.8rem',
                          borderRadius: '8px',
                          background: em.isIndiaMart ? 'rgba(16, 185, 129, 0.06)' : 'rgba(255, 255, 255, 0.025)',
                          border: `1px solid ${isExpanded ? 'var(--accent-cyan)' : (em.isIndiaMart ? 'rgba(16, 185, 129, 0.28)' : 'var(--glass-border)')}`,
                          fontSize: '0.78rem',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '0.25rem',
                          transition: 'border-color 0.15s'
                        }}
                      >
                        <div
                          onClick={() => setExpandedEmailKey(isExpanded ? null : rowKey)}
                          style={{ cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: '0.2rem' }}
                          title={isExpanded ? 'Click to collapse email' : 'Click to read complete email'}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                            <span style={{ fontWeight: '700', color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: isExpanded ? 'normal' : 'nowrap' }}>
                              #{idx + 1} · {em.subject || '(No Subject)'}
                            </span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexShrink: 0 }}>
                              <span
                                style={{
                                  fontSize: '0.66rem',
                                  fontWeight: '700',
                                  padding: '0.12rem 0.45rem',
                                  borderRadius: '999px',
                                  whiteSpace: 'nowrap',
                                  background: em.isIndiaMart ? 'rgba(16, 185, 129, 0.16)' : 'rgba(148, 163, 184, 0.15)',
                                  color: em.isIndiaMart ? 'var(--accent-emerald)' : 'var(--text-muted)'
                                }}
                              >
                                {em.isIndiaMart ? 'Target (Enquiry)' : 'General'}
                              </span>
                              <span style={{ color: 'var(--accent-cyan)', display: 'inline-flex', alignItems: 'center' }}>
                                {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                              </span>
                            </div>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: isExpanded ? 'normal' : 'nowrap' }}>
                              From: <strong>{em.from}</strong>
                            </span>
                            <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap', fontSize: '0.69rem' }}>
                              {em.date ? new Date(em.date).toLocaleString() : ''}
                            </span>
                          </div>
                        </div>

                        {isExpanded && (
                          <div
                            style={{
                              marginTop: '0.45rem',
                              padding: '0.75rem',
                              borderRadius: '6px',
                              background: 'rgba(15, 23, 42, 0.45)',
                              border: '1px solid var(--glass-border)',
                              color: 'var(--text-primary)',
                              fontSize: '0.76rem',
                              lineHeight: '1.55',
                              whiteSpace: 'pre-wrap',
                              wordBreak: 'break-word',
                              maxHeight: '240px',
                              overflowY: 'auto'
                            }}
                          >
                            {em.body && em.body.trim()
                              ? em.body
                              : 'Email body not cached yet. Click "Refresh Inbox" above to load the full message.'}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

          </div>

          {/* Modal Action Buttons */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: '1.75rem', paddingTop: '1.25rem', borderTop: '1px solid var(--glass-border)', flexWrap: 'wrap', gap: '0.75rem' }}>
            
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button
                type="button"
                className="btn-secondary"
                style={{ padding: '0.45rem 0.85rem', fontSize: '0.78rem', color: 'var(--accent-amber)', borderColor: 'rgba(245, 158, 11, 0.3)' }}
                onClick={() => manageWhatsApp('clear')} disabled={waBusy}
                title="Clear WhatsApp API Keys"
              >
                Clear WhatsApp Keys
              </button>

              <button
                type="button"
                className="btn-secondary"
                style={{ padding: '0.45rem 0.85rem', fontSize: '0.78rem', color: 'var(--accent-rose)', borderColor: 'rgba(244, 63, 94, 0.3)' }}
                onClick={handleClearDatabaseRecords}
                disabled={isClearingLeads}
                title="Clear Ingested Leads from Database"
              >
                {isClearingLeads ? "Clearing..." : "Clear Leads DB"}
              </button>
            </div>

            <div style={{ display: 'flex', gap: '0.75rem' }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={onClose}
              >
                Cancel
              </button>

              <button
                type="submit"
                className="btn-primary"
                disabled={isSaving}
                style={{ width: 'auto', padding: '0.65rem 1.5rem', background: 'linear-gradient(135deg, var(--accent-emerald), #059669)' }}
              >
                {isSaving ? (
                  <>
                    <div className="spinner" style={{ width: '16px', height: '16px' }}></div>
                    <span>Saving...</span>
                  </>
                ) : (
                  <>
                    <Sparkles size={16} />
                    <span>Save Settings</span>
                  </>
                )}
              </button>
            </div>

          </div>

        </form>

      </div>
    </div>
  );
};

export default ApiSettingsModal;
