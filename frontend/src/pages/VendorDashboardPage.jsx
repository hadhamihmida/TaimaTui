import React, { useState, useEffect, useRef, useCallback } from 'react';
import { apiRequest } from '../services/api.js';
import { useTranslation } from '../i18n/LanguageContext.jsx';
import { useSocket } from '../context/SocketContext.jsx';
import { Stepper } from '../components/Stepper.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { Input, Select } from '../components/Input.jsx';
import { Button } from '../components/Button.jsx';
import { FileDropzone } from '../components/FileDropzone.jsx';
import { SkeletonCard } from '../components/Skeleton.jsx';
import { ToastContainer } from '../components/Modal.jsx';
import { ConsistencyCard } from '../components/ConsistencyCard.jsx';
import { RequestCommentsPanel } from '../components/RequestCommentsPanel.jsx';

export function VendorDashboardPage() {
  const { t } = useTranslation();

  const [activeTab, setActiveTab] = useState('profile');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [toasts, setToasts] = useState([]);

  const [requestData, setRequestData] = useState(null);
  const [profile, setProfile] = useState({});
  const [documents, setDocuments] = useState([]);
  const [timeline, setTimeline] = useState([]);
  const [interlocutor, setInterlocutor] = useState(null);
  const [consistency, setConsistency] = useState(null);
  const [confirmCertified, setConfirmCertified] = useState(false);

  // Détection de modifications non enregistrées pour mise à jour non destructive
  const initialProfileRef = useRef(null);
  const [hasExternalUpdate, setHasExternalUpdate] = useState(false);

  // Sections repliables du profil
  const [openSections, setOpenSections] = useState({
    company: true,
    bank: true,
    contact: true,
  });

  const [validationErrors, setValidationErrors] = useState({});
  const { subscribe } = useSocket();

  const showToast = (message, type = 'info') => {
    const id = Date.now();
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  };

  const isFormDirty = () => {
    if (!initialProfileRef.current) return false;
    return JSON.stringify(profile) !== JSON.stringify(initialProfileRef.current);
  };

  const loadData = useCallback(async (isSilent = false) => {
    try {
      if (!isSilent) setLoading(true);
      const res = await apiRequest('/vendor/request');
      setRequestData(res.request);
      const prof = res.profile || {};
      if (!prof.country) prof.country = 'FR';
      setProfile(prof);
      initialProfileRef.current = prof;
      setDocuments(res.documents || []);
      setInterlocutor(res.interlocutor || null);
      setConsistency(res.consistency || null);
      setHasExternalUpdate(false);

      const timelineRes = await apiRequest('/vendor/request/timeline');
      setTimeline(timelineRes.timeline || []);
    } catch (err) {
      showToast(err.message || 'Erreur chargement dossier', 'error');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Écoute des événements temps réel (Pillar A)
  useEffect(() => {
    const unsubscribe = subscribe(
      [
        'request:updated',
        'request:status_changed',
        'request:missing_info',
        'request:approved',
        'request:rejected',
        'document:analyzed',
      ],
      (payload) => {
        if (!requestData || String(payload?.requestId) === String(requestData.id)) {
          if (isFormDirty()) {
            setHasExternalUpdate(true);
          } else {
            loadData(true);
          }
        }
      }
    );

    // Fallbacks sur onglet visible ou intervalle 30s
    const handleTabRefresh = () => {
      if (!isFormDirty()) {
        loadData(true);
      }
    };
    window.addEventListener('taima:tab_focus_refresh', handleTabRefresh);
    window.addEventListener('taima:fallback_refresh', handleTabRefresh);

    return () => {
      unsubscribe();
      window.removeEventListener('taima:tab_focus_refresh', handleTabRefresh);
      window.removeEventListener('taima:fallback_refresh', handleTabRefresh);
    };
  }, [subscribe, requestData, loadData]);

  const toggleSection = (sec) => {
    setOpenSections((prev) => ({ ...prev, [sec]: !prev[sec] }));
  };

  const handleProfileChange = (field, value) => {
    setProfile((prev) => ({ ...prev, [field]: value }));
    if (validationErrors[field]) {
      setValidationErrors((prev) => {
        const copy = { ...prev };
        delete copy[field];
        return copy;
      });
    }
  };

  const handleSaveProfile = async () => {
    setSaving(true);
    setValidationErrors({});

    try {
      const res = await apiRequest('/vendor/request/profile', {
        method: 'PUT',
        body: {
          companyName: profile.company_name,
          legalForm: profile.legal_form,
          vatNumber: profile.vat_number,
          registrationNumber: profile.registration_number,
          addressLine: profile.address_line,
          postalCode: profile.postal_code,
          city: profile.city,
          country: profile.country || 'FR',
          iban: profile.iban,
          swiftBic: profile.swift_bic,
          accountHolder: profile.account_holder,
          bankName: profile.bank_name,
          contactFirstName: profile.contact_first_name,
          contactLastName: profile.contact_last_name,
          contactEmail: profile.contact_email,
          contactPhone: profile.contact_phone,
          contactJobTitle: profile.contact_job_title,
        },
      });

      setProfile(res.profile);
      showToast(t('vendor.draftSaved', 'Brouillon sauvegardé avec succès.'), 'success');
      // Recharger pour recalcul du pourcentage
      await loadData();
    } catch (err) {
      if (err.fields) {
        setValidationErrors(err.fields);
      }
      showToast(err.message || 'Erreur lors de l\'enregistrement', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleUploadDocument = async (type, file) => {
    const formData = new FormData();
    formData.append('type', type);
    formData.append('file', file);

    await apiRequest('/vendor/request/documents', {
      method: 'POST',
      body: formData,
    });

    showToast('Pièce justificative téléversée avec succès.', 'success');
    await loadData();
  };

  const handleDeleteDocument = async (docId) => {
    try {
      await apiRequest(`/vendor/request/documents/${docId}`, {
        method: 'DELETE',
      });
      showToast('Document retiré.', 'info');
      await loadData();
    } catch (err) {
      showToast(err.message || 'Erreur suppression', 'error');
    }
  };

  const handleSubmitRequest = async () => {
    if (!confirmCertified) {
      showToast('Veuillez certifier l\'exactitude des informations fournies.', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest('/vendor/request/submit', {
        method: 'POST',
      });
      showToast(res.message || 'Dossier soumis avec succès !', 'success');
      await loadData();
      setActiveTab('timeline');
    } catch (err) {
      const details = err.missing && err.missing.length > 0 ? ` : ${err.missing.join(', ')}` : '';
      showToast(`${err.message || 'Échec de la soumission.'}${details}`, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="portal-container">
        <SkeletonCard />
        <SkeletonCard />
      </div>
    );
  }

  const isLocked = ['PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED'].includes(requestData?.status);
  const isMissingInfo = requestData?.status === 'MISSING_INFORMATION';

  // Pièces actuelles par type
  const getDoc = (type) => documents.find((d) => d.type === type && d.is_current);

  // Calcul des manquants pour la soumission
  const missingItems = [];
  if (!profile.company_name) missingItems.push('Raison sociale de l\'entreprise');
  if (!profile.vat_number && !profile.registration_number) missingItems.push('Numéro de TVA ou d\'immatriculation');
  if (!profile.iban) missingItems.push('IBAN bancaire');
  if (!profile.swift_bic) missingItems.push('Code SWIFT / BIC');
  if (!profile.account_holder) missingItems.push('Titulaire du compte bancaire');
  if (!profile.contact_first_name || !profile.contact_last_name) missingItems.push('Nom et prénom du contact');
  if (!profile.contact_email) missingItems.push('E-mail du contact');
  if (!profile.country) missingItems.push('Pays de domiciliation');

  if (!getDoc('RIB')) missingItems.push('Relevé d\'Identité Bancaire (RIB / IBAN)');

  const consistencyOk = consistency ? consistency.canSubmit !== false : true;
  const canSubmit = missingItems.length === 0 && !isLocked && consistencyOk;

  return (
    <div className="portal-container">
      <ToastContainer toasts={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />

      {/* Bandeau de mise à jour concurrente non destructive (Pillar A) */}
      {hasExternalUpdate && (
        <div className="concurrent-update-banner">
          <div className="flex items-center gap-2">
            <span>⚠️</span>
            <span>Ce dossier a été mis à jour par l'équipe TUI pendant votre saisie.</span>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="primary" onClick={() => loadData(false)}>
              Recharger
            </Button>
            <Button size="sm" variant="outline" onClick={() => setHasExternalUpdate(false)}>
              Garder mes modifications
            </Button>
          </div>
        </div>
      )}

      {/* Encadré « Votre interlocuteur TUI » (Pillar B) */}
      {interlocutor && (
        <div className="interlocutor-card">
          <div className="interlocutor-info">
            <div className="interlocutor-avatar">
              {interlocutor.fullName?.charAt(0) || 'T'}
            </div>
            <div>
              <div className="text-xs uppercase font-bold text-sky-800 tracking-wider">
                Votre interlocuteur TUI
              </div>
              <div className="font-bold text-slate-800 text-base">{interlocutor.fullName}</div>
              <div className="text-xs text-slate-500 font-mono">{interlocutor.email}</div>
            </div>
          </div>
          <div className="text-xs text-sky-700 bg-sky-50 px-3 py-1.5 rounded-full border border-sky-200 font-medium">
            Demandeur TUI assigné
          </div>
        </div>
      )}

      {/* En-tête avec Statut et Titre */}
      <div className="portal-header-card">
        <div className="portal-title-row">
          <div>
            <div className="project-tag">Projet TUI : {requestData?.projectName} ({requestData?.projectCode})</div>
            <h1 className="portal-main-title">{t('vendor.title')}</h1>
            <p className="portal-sub-title">{t('vendor.subtitle')}</p>
          </div>
          <div className="portal-status-wrapper">
            <StatusBadge status={requestData?.status} className="portal-large-badge" />
          </div>
        </div>

        {/* Stepper horizontal 7 étapes */}
        <div className="portal-stepper-wrap">
          <Stepper currentStep={requestData?.currentStep || 1} />
        </div>

        {/* Complétude */}
        <div className="completion-bar-wrap">
          <div className="completion-label-row">
            <span>{t('vendor.completion')}</span>
            <strong>{requestData?.completionPercent || 0}%</strong>
          </div>
          <div className="progress-track">
            <div
              className="progress-fill"
              style={{ width: `${requestData?.completionPercent || 0}%` }}
            />
          </div>
        </div>
      </div>

      {/* Bloc Action requise si MISSING_INFORMATION */}
      {isMissingInfo && (
        <div className="alert-card alert-warning-card" role="alert">
          <div className="alert-card-header">
            <span className="alert-icon-lg">⚠️</span>
            <h3>{t('vendor.actionRequiredTitle')}</h3>
          </div>
          <p className="alert-card-desc">{t('vendor.actionRequiredDesc')}</p>
          <div className="agent-comment-box">
            "{requestData?.missingInfoComment || 'Veuillez vérifier et compléter vos justificatifs.'}"
          </div>
        </div>
      )}

      {/* Bloc Information si REJECTED */}
      {requestData?.status === 'REJECTED' && (
        <div className="alert-card alert-danger-card mb-4" role="alert">
          <div className="alert-card-header">
            <span className="alert-icon-lg">✕</span>
            <h3>Dossier Refusé</h3>
          </div>
          <p className="alert-card-desc">Votre dossier a été refusé par l'équipe Master Data Finance.</p>
          {(requestData?.reviewComment || requestData?.decisionComment) && (
            <div className="agent-comment-box">
              Motif : "{requestData?.reviewComment || requestData?.decisionComment}"
            </div>
          )}
        </div>
      )}

      {/* Bloc Information si APPROVED */}
      {requestData?.status === 'APPROVED' && (
        <div className="alert-card alert-success-card mb-4" role="alert">
          <div className="alert-card-header">
            <span className="alert-icon-lg">✓</span>
            <h3>Dossier Approuvé</h3>
          </div>
          <p className="alert-card-desc">
            Félicitations ! Votre dossier Fournisseur a été définitivement approuvé et synchronisé dans le référentiel Master Data TUI Group.
          </p>
        </div>
      )}

      {/* Navigation par Onglets */}
      <div className="portal-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'profile'}
          className={`tab-btn ${activeTab === 'profile' ? 'active' : ''}`}
          onClick={() => setActiveTab('profile')}
        >
          👤 {t('vendor.tabs.profile')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'documents'}
          className={`tab-btn ${activeTab === 'documents' ? 'active' : ''}`}
          onClick={() => setActiveTab('documents')}
        >
          📁 {t('vendor.tabs.documents')} ({documents.filter((d) => d.is_current).length} pièce{documents.filter((d) => d.is_current).length > 1 ? 's' : ''})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'submit'}
          className={`tab-btn ${activeTab === 'submit' ? 'active' : ''}`}
          onClick={() => setActiveTab('submit')}
        >
          ✅ {t('vendor.tabs.submit')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'timeline'}
          className={`tab-btn ${activeTab === 'timeline' ? 'active' : ''}`}
          onClick={() => setActiveTab('timeline')}
        >
          🕒 {t('vendor.tabs.timeline')}
        </button>
      </div>

      {/* ======================================================== */}
      {/* ONGLET 1 : MON PROFIL */}
      {/* ======================================================== */}
      {activeTab === 'profile' && (
        <div className="tab-pane">
          {/* Section 1 : Société */}
          <div className="accordion-card">
            <button
              type="button"
              className="accordion-header"
              onClick={() => toggleSection('company')}
              aria-expanded={openSections.company}
            >
              <h3>🏢 {t('vendor.sections.company')}</h3>
              <span>{openSections.company ? '▲' : '▼'}</span>
            </button>

            {openSections.company && (
              <div className="accordion-body form-grid-2">
                <Input
                  label={t('vendor.fields.companyName')}
                  value={profile.company_name}
                  onChange={(e) => handleProfileChange('company_name', e.target.value)}
                  error={validationErrors.companyName}
                  required
                  disabled={isLocked && !isMissingInfo}
                />
                <Input
                  label={t('vendor.fields.legalForm')}
                  value={profile.legal_form}
                  onChange={(e) => handleProfileChange('legal_form', e.target.value)}
                  placeholder="SAS, SARL, Ltd..."
                  disabled={isLocked && !isMissingInfo}
                />
                <Input
                  label={t('vendor.fields.vatNumber')}
                  value={profile.vat_number}
                  onChange={(e) => handleProfileChange('vat_number', e.target.value)}
                  placeholder="FR12345678901"
                  error={validationErrors.vatNumber}
                  helper="Format normalisé par pays"
                  disabled={isLocked && !isMissingInfo}
                  dir="ltr"
                />
                <Input
                  label={t('vendor.fields.registrationNumber')}
                  value={profile.registration_number}
                  onChange={(e) => handleProfileChange('registration_number', e.target.value)}
                  placeholder="SIRET / RCS"
                  disabled={isLocked && !isMissingInfo}
                  dir="ltr"
                />
                <Input
                  label={t('vendor.fields.addressLine')}
                  value={profile.address_line}
                  onChange={(e) => handleProfileChange('address_line', e.target.value)}
                  disabled={isLocked && !isMissingInfo}
                />
                <div className="form-subgrid-2">
                  <Input
                    label={t('vendor.fields.postalCode')}
                    value={profile.postal_code}
                    onChange={(e) => handleProfileChange('postal_code', e.target.value)}
                    disabled={isLocked && !isMissingInfo}
                  />
                  <Input
                    label={t('vendor.fields.city')}
                    value={profile.city}
                    onChange={(e) => handleProfileChange('city', e.target.value)}
                    disabled={isLocked && !isMissingInfo}
                  />
                </div>
                <Select
                  label={t('vendor.fields.country')}
                  value={profile.country || 'FR'}
                  onChange={(e) => handleProfileChange('country', e.target.value)}
                  options={[
                    { value: 'FR', label: 'France (FR)' },
                    { value: 'BE', label: 'Belgique (BE)' },
                    { value: 'NL', label: 'Pays-Bas (NL)' },
                    { value: 'SE', label: 'Suède (SE)' },
                    { value: 'NO', label: 'Norvège (NO)' },
                    { value: 'DK', label: 'Danemark (DK)' },
                    { value: 'FI', label: 'Finlande (FI)' },
                    { value: 'TN', label: 'Tunisie (TN)' },
                    { value: 'DE', label: 'Allemagne (DE)' },
                    { value: 'GB', label: 'Royaume-Uni (GB)' },
                  ]}
                  disabled={isLocked && !isMissingInfo}
                  required
                />
              </div>
            )}
          </div>

          {/* Section 2 : Banque */}
          <div className="accordion-card">
            <button
              type="button"
              className="accordion-header"
              onClick={() => toggleSection('bank')}
              aria-expanded={openSections.bank}
            >
              <h3>🏦 {t('vendor.sections.bank')}</h3>
              <span>{openSections.bank ? '▲' : '▼'}</span>
            </button>

            {openSections.bank && (
              <div className="accordion-body form-grid-2">
                <Input
                  label={t('vendor.fields.iban')}
                  value={profile.iban}
                  onChange={(e) => handleProfileChange('iban', e.target.value)}
                  placeholder="FR76 3000 6000 0112 3456 7890 189"
                  error={validationErrors.iban}
                  helper="Clé de contrôle modulo 97 vérifiée"
                  required
                  disabled={isLocked && !isMissingInfo}
                  dir="ltr"
                />
                <Input
                  label={t('vendor.fields.swiftBic')}
                  value={profile.swift_bic}
                  onChange={(e) => handleProfileChange('swift_bic', e.target.value)}
                  placeholder="BNPAFRPPXXX"
                  error={validationErrors.swiftBic}
                  helper="Le pays du BIC doit correspondre au pays de l'IBAN"
                  required
                  disabled={isLocked && !isMissingInfo}
                  dir="ltr"
                />
                <Input
                  label={t('vendor.fields.accountHolder')}
                  value={profile.account_holder}
                  onChange={(e) => handleProfileChange('account_holder', e.target.value)}
                  placeholder="Nom exact du titulaire du compte"
                  required
                  disabled={isLocked && !isMissingInfo}
                />
                <Input
                  label={t('vendor.fields.bankName')}
                  value={profile.bank_name}
                  onChange={(e) => handleProfileChange('bank_name', e.target.value)}
                  placeholder="Ex: BNP Paribas, Société Générale..."
                  disabled={isLocked && !isMissingInfo}
                />
              </div>
            )}
          </div>

          {/* Section 3 : Contact */}
          <div className="accordion-card">
            <button
              type="button"
              className="accordion-header"
              onClick={() => toggleSection('contact')}
              aria-expanded={openSections.contact}
            >
              <h3>👤 {t('vendor.sections.contact')}</h3>
              <span>{openSections.contact ? '▲' : '▼'}</span>
            </button>

            {openSections.contact && (
              <div className="accordion-body form-grid-2">
                <Input
                  label={t('vendor.fields.firstName')}
                  value={profile.contact_first_name}
                  onChange={(e) => handleProfileChange('contact_first_name', e.target.value)}
                  required
                  disabled={isLocked && !isMissingInfo}
                />
                <Input
                  label={t('vendor.fields.lastName')}
                  value={profile.contact_last_name}
                  onChange={(e) => handleProfileChange('contact_last_name', e.target.value)}
                  required
                  disabled={isLocked && !isMissingInfo}
                />
                <Input
                  label={t('vendor.fields.contactEmail')}
                  value={profile.contact_email}
                  onChange={(e) => handleProfileChange('contact_email', e.target.value)}
                  type="email"
                  required
                  disabled={isLocked && !isMissingInfo}
                  dir="ltr"
                />
                <Input
                  label={t('vendor.fields.contactPhone')}
                  value={profile.contact_phone}
                  onChange={(e) => handleProfileChange('contact_phone', e.target.value)}
                  placeholder="+33612345678"
                  error={validationErrors.contactPhone}
                  helper="Format E.164 avec indicatif (+33, +216...)"
                  disabled={isLocked && !isMissingInfo}
                  dir="ltr"
                />
                <Input
                  label={t('vendor.fields.jobTitle')}
                  value={profile.contact_job_title}
                  onChange={(e) => handleProfileChange('contact_job_title', e.target.value)}
                  placeholder="Directeur Financier, Comptable..."
                  disabled={isLocked && !isMissingInfo}
                />
              </div>
            )}
          </div>

          {/* Bouton de sauvegarde du brouillon */}
          {(!isLocked || isMissingInfo) && (
            <div className="form-action-bar">
              <Button variant="primary" loading={saving} onClick={handleSaveProfile}>
                💾 {t('vendor.saveDraft')}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* ======================================================== */}
      {/* ONGLET 2 : MES DOCUMENTS */}
      {/* ======================================================== */}
      {activeTab === 'documents' && (
        <div className="tab-pane">
          <div className="section-intro">
            <h2>{t('vendor.documentsTitle')}</h2>
            <p>{t('vendor.documentsDesc')}</p>
          </div>

          <div className="docs-grid">
            <FileDropzone
              type="RIB"
              title={t('vendor.docTypes.RIB')}
              required
              currentDoc={getDoc('RIB')}
              onUpload={handleUploadDocument}
              onDelete={handleDeleteDocument}
              disabled={isLocked && !isMissingInfo}
            />

            <FileDropzone
              type="SWIFT"
              title={t('vendor.docTypes.SWIFT')}
              currentDoc={getDoc('SWIFT')}
              onUpload={handleUploadDocument}
              onDelete={handleDeleteDocument}
              disabled={isLocked && !isMissingInfo}
            />

            <FileDropzone
              type="TAX_CERTIFICATE"
              title={t('vendor.docTypes.TAX_CERTIFICATE')}
              currentDoc={getDoc('TAX_CERTIFICATE')}
              onUpload={handleUploadDocument}
              onDelete={handleDeleteDocument}
              disabled={isLocked && !isMissingInfo}
            />

            <FileDropzone
              type="VAT_CERTIFICATE"
              title={t('vendor.docTypes.VAT_CERTIFICATE')}
              currentDoc={getDoc('VAT_CERTIFICATE')}
              onUpload={handleUploadDocument}
              onDelete={handleDeleteDocument}
              disabled={isLocked && !isMissingInfo}
            />

            <FileDropzone
              type="COMPANY_REGISTRATION"
              title={t('vendor.docTypes.COMPANY_REGISTRATION')}
              currentDoc={getDoc('COMPANY_REGISTRATION')}
              onUpload={handleUploadDocument}
              onDelete={handleDeleteDocument}
              disabled={isLocked && !isMissingInfo}
            />

            <FileDropzone
              type="OTHER"
              title={t('vendor.docTypes.OTHER')}
              currentDoc={getDoc('OTHER')}
              onUpload={handleUploadDocument}
              onDelete={handleDeleteDocument}
              disabled={isLocked && !isMissingInfo}
            />
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* ONGLET 3 : VÉRIFICATION ET SOUMISSION */}
      {/* ======================================================== */}
      {activeTab === 'submit' && (
        <div className="tab-pane">
          <div className="section-intro">
            <h2>{t('vendor.summaryTitle')}</h2>
          </div>

          {isLocked ? (
            <div className="alert-card alert-info-card">
              <span className="alert-icon-lg">🔒</span>
              <div>
                <h3>{t('vendor.lockedSubmitted')}</h3>
                <p>Statut actuel : <StatusBadge status={requestData?.status} /></p>
                <p className="mt-2 text-sm text-muted">
                  Soumis le {new Date(requestData?.submittedAt || requestData?.updatedAt).toLocaleString()}
                </p>
              </div>
            </div>
          ) : (
            <>
              {/* Carte Récapitulative */}
              <div className="summary-card">
                <div className="summary-section">
                  <h4>🏢 Entreprise</h4>
                  <p><strong>Raison sociale :</strong> {profile.company_name || '—'}</p>
                  <p><strong>TVA :</strong> {profile.vat_number || '—'}</p>
                  <p><strong>Immatriculation :</strong> {profile.registration_number || '—'}</p>
                  <p><strong>Pays :</strong> {profile.country || '—'}</p>
                </div>

                <div className="summary-section">
                  <h4>🏦 Banque</h4>
                  <p><strong>Titulaire :</strong> {profile.account_holder || '—'}</p>
                  <p><strong>IBAN :</strong> <span className="font-mono">{profile.iban || '—'}</span></p>
                  <p><strong>BIC / SWIFT :</strong> <span className="font-mono">{profile.swift_bic || '—'}</span></p>
                </div>

                <div className="summary-section">
                  <h4>👤 Contact</h4>
                  <p><strong>Nom :</strong> {profile.contact_first_name} {profile.contact_last_name}</p>
                  <p><strong>Email :</strong> {profile.contact_email}</p>
                  <p><strong>Téléphone :</strong> {profile.contact_phone || '—'}</p>
                </div>
              </div>

              {/* Analyse de cohérence documentaire (Pillar D) */}
              <div className="mt-4">
                <ConsistencyCard consistency={consistency} />
              </div>

              {/* Statut des pièces justificatives */}
              <div className="summary-card mt-4">
                <h4>📁 Pièces justificatives</h4>
                <ul className="doc-check-list">
                  {[
                    { type: 'RIB', label: 'Relevé d\'Identité Bancaire (RIB / IBAN)', required: true },
                    { type: 'SWIFT', label: 'Attestation bancaire SWIFT', required: false },
                    { type: 'TAX_CERTIFICATE', label: 'Attestation fiscale', required: false },
                    { type: 'VAT_CERTIFICATE', label: 'Certificat TVA', required: false },
                    { type: 'COMPANY_REGISTRATION', label: 'Extrait Kbis / Registre', required: false },
                    { type: 'OTHER', label: 'Autre document', required: false },
                  ].map((item) => {
                    const doc = getDoc(item.type);
                    return (
                      <li key={item.type} className={doc ? 'check-ok' : item.required ? 'check-missing' : 'check-optional'}>
                        {doc ? '✓' : item.required ? '✗' : '○'} {item.label} {item.required ? '(Obligatoire)' : '(Facultatif)'} : {doc ? `Déposé (${doc.file_name})` : item.required ? 'Manquant' : 'Non fourni'}
                      </li>
                    );
                  })}
                </ul>
              </div>

              {/* Erreurs bloquantes avant soumission */}
              {missingItems.length > 0 && (
                <div className="alert alert-warning mt-4">
                  <strong>{t('vendor.submitDisabledMissing')}</strong>
                  <ul className="mt-2 list-disc list-inside">
                    {missingItems.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Case de certification */}
              <div className="confirmation-checkbox-card mt-4">
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={confirmCertified}
                    onChange={(e) => setConfirmCertified(e.target.checked)}
                    disabled={!canSubmit}
                  />
                  <span>{t('vendor.confirmCheckbox')}</span>
                </label>
              </div>

              {/* Bouton de soumission */}
              <div className="submit-action-bar mt-4">
                <Button
                  variant="primary"
                  size="lg"
                  disabled={!canSubmit || !confirmCertified}
                  loading={submitting}
                  onClick={handleSubmitRequest}
                  className="w-full"
                >
                  🚀 {t('vendor.submitButton')}
                </Button>
              </div>
            </>
          )}
        </div>
      )}

      {/* ======================================================== */}
      {/* ONGLET 4 : SUIVI & HISTORIQUE */}
      {/* ======================================================== */}
      {activeTab === 'timeline' && (
        <div className="tab-pane">
          <div className="section-intro">
            <h2>{t('vendor.timelineTitle')}</h2>
          </div>

          <div className="timeline-container">
            {timeline.length === 0 ? (
              <p className="text-muted">Aucun historique disponible pour le moment.</p>
            ) : (
              <ol className="timeline-list">
                {timeline.map((evt) => (
                  <li key={evt.id} className="timeline-node">
                    <div className="timeline-marker" />
                    <div className="timeline-body">
                      <div className="timeline-header">
                        <strong className="timeline-action">{evt.action}</strong>
                        <span className="timeline-time">
                          {new Date(evt.timestamp).toLocaleString()}
                        </span>
                      </div>
                      <p className="timeline-actor">
                        Par : <span>{evt.actorName}</span> ({evt.actorRole})
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      )}

      {/* Panneau d'échanges et commentaires temps réel (Pillar C) */}
      {requestData?.id && (
        <RequestCommentsPanel
          requestId={requestData.id}
          userRole="vendor"
          isClosed={['APPROVED', 'REJECTED'].includes(requestData.status)}
          title="Échanges avec votre interlocuteur TUI"
        />
      )}
    </div>
  );
}
