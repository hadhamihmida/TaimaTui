import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { useTranslation } from '../i18n/LanguageContext.jsx';
import { Input } from '../components/Input.jsx';
import { Button } from '../components/Button.jsx';

export function RegisterPage() {
  const { register } = useAuth();
  const { t } = useTranslation();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [selectedProjects, setSelectedProjects] = useState(['WESTERN']);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(false);

  // Indicateur de robustesse du mot de passe
  const calculateStrength = (pwd) => {
    let score = 0;
    if (pwd.length >= 12) score += 25;
    if (/[A-Z]/.test(pwd)) score += 25;
    if (/[a-z]/.test(pwd)) score += 25;
    if (/\d/.test(pwd)) score += 15;
    if (/[^A-Za-z0-9]/.test(pwd)) score += 10;
    return Math.min(100, score);
  };

  const strength = calculateStrength(password);
  const strengthColor =
    strength < 50 ? 'strength-weak' : strength < 80 ? 'strength-medium' : 'strength-strong';

  const toggleProject = (code) => {
    if (selectedProjects.includes(code)) {
      if (selectedProjects.length > 1) {
        setSelectedProjects(selectedProjects.filter((p) => p !== code));
      }
    } else {
      setSelectedProjects([...selectedProjects, code]);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);

    if (strength < 80) {
      setError('Veuillez définir un mot de passe robuste d\'au moins 12 caractères avec majuscule, minuscule, chiffre et symbole.');
      return;
    }

    setLoading(true);

    try {
      await register({
        fullName,
        email,
        password,
        phone,
        projectScope: selectedProjects,
      });
      setSuccess(true);
    } catch (err) {
      setError(err.message || 'Échec de l\'inscription.');
    } finally {
      setLoading(false);
    }
  };

  if (success) {
    return (
      <div className="auth-page-container">
        <div className="auth-card success-card">
          <div className="success-icon-badge" aria-hidden="true">✓</div>
          <h1 className="auth-title">Inscription enregistrée !</h1>
          <p className="auth-subtitle mb-4">
            {t('auth.approvalPendingMsg')}
          </p>
          <div className="alert alert-info mb-4">
            <span>
              Un administrateur va vérifier vos accès aux projets demandés (<strong>{selectedProjects.join(', ')}</strong>). Dès activation, vous recevrez une notification par e-mail.
            </span>
          </div>
          <Link to="/login" className="btn btn-primary w-full text-center">
            {t('common.backToHome')}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-page-container">
      <div className="auth-card">
        <div className="auth-card-header">
          <h1 className="auth-title">{t('auth.registerTitle')}</h1>
          <p className="auth-subtitle">{t('auth.registerSubtitle')}</p>
        </div>

        {error && (
          <div className="alert alert-danger" role="alert">
            <span className="alert-icon">⚠️</span>
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="auth-form" noValidate>
          <Input
            id="reg-fullname"
            name="fullName"
            label={t('auth.fullNameLabel')}
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder="Jean Dupont"
            required
          />

          <Input
            id="reg-email"
            name="email"
            type="email"
            label={t('auth.emailLabel')}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="jean.dupont@tui.com"
            required
            dir="ltr"
          />

          <Input
            id="reg-phone"
            name="phone"
            type="tel"
            label={t('auth.phoneLabel')}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="+33612345678"
            dir="ltr"
          />

          <div className="form-field">
            <label className="form-label">{t('auth.projectsLabel')} *</label>
            <div className="project-checkboxes-group">
              {[
                { code: 'WESTERN', name: 'Western (FR, BE, NL)' },
                { code: 'NORDIC', name: 'Nordic (SE, NO, DK, FI)' },
                { code: 'TGBST', name: 'TGBST (TN)' },
              ].map((proj) => (
                <label key={proj.code} className="checkbox-card-item">
                  <input
                    type="checkbox"
                    checked={selectedProjects.includes(proj.code)}
                    onChange={() => toggleProject(proj.code)}
                  />
                  <div className="checkbox-card-label">
                    <strong>{proj.code}</strong>
                    <span>{proj.name}</span>
                  </div>
                </label>
              ))}
            </div>
          </div>

          <div className="password-group">
            <Input
              id="reg-password"
              name="password"
              type="password"
              label={t('auth.passwordLabel')}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••••••"
              required
              helper={t('auth.passwordHint')}
              dir="ltr"
            />
            {password && (
              <div className="password-strength-container" aria-live="polite">
                <div className="strength-header">
                  <span>{t('auth.passwordStrength')}</span>
                  <span className={`strength-label ${strengthColor}`}>
                    {strength < 50 ? 'Faible' : strength < 80 ? 'Moyen' : 'Robuste'}
                  </span>
                </div>
                <div className="strength-bar-track">
                  <div
                    className={`strength-bar-fill ${strengthColor}`}
                    style={{ width: `${strength}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          <Button type="submit" variant="primary" loading={loading} className="w-full mt-2">
            {t('auth.submitRegister')}
          </Button>
        </form>

        <div className="auth-card-footer">
          <span className="footer-prompt">{t('auth.alreadyAccount')}</span>
          <Link to="/login" className="auth-secondary-link">
            {t('nav.login')}
          </Link>
        </div>
      </div>
    </div>
  );
}
