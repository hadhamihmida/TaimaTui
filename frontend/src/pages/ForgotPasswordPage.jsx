import React, { useState } from 'react';
import { Link, useSearchParams, useNavigate } from 'react-router-dom';
import { apiRequest } from '../services/api.js';
import { Input } from '../components/Input.jsx';
import { Button } from '../components/Button.jsx';
import { useTranslation } from '../i18n/LanguageContext.jsx';

export function ForgotPasswordPage() {
  const { t } = useTranslation();
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      await apiRequest('/auth/forgot-password', {
        method: 'POST',
        body: { email },
      });
      setSubmitted(true);
    } catch (err) {
      setError(err.message || 'Erreur lors de la demande.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-page-container">
      <div className="auth-card">
        <h1 className="auth-title">Mot de passe oublié</h1>
        <p className="auth-subtitle mb-4">
          Saisissez votre e-mail pour recevoir un lien de réinitialisation sécurisé (valable 30 minutes).
        </p>

        {submitted ? (
          <div className="alert alert-info">
            <span>
              Si cette adresse correspond à un compte actif, un e-mail contenant les instructions de réinitialisation vient de vous être envoyé.
            </span>
            <div className="mt-4">
              <Link to="/login" className="btn btn-outline w-full text-center">
                Retour à la connexion
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="auth-form">
            {error && <div className="alert alert-danger">{error}</div>}
            <Input
              id="forgot-email"
              name="email"
              type="email"
              label={t('auth.emailLabel')}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="votre.email@tui.com"
              required
              dir="ltr"
            />
            <Button type="submit" variant="primary" loading={loading} className="w-full">
              Envoyer le lien
            </Button>
            <div className="text-center mt-3">
              <Link to="/login" className="auth-secondary-link">
                Retour à la connexion
              </Link>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

export function ResetPasswordPage() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') || '';
  const navigate = useNavigate();

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);

    if (password !== confirmPassword) {
      setError('Les deux mots de passe ne correspondent pas.');
      return;
    }

    if (password.length < 12) {
      setError('Le mot de passe doit comporter au moins 12 caractères.');
      return;
    }

    setLoading(true);
    try {
      await apiRequest('/auth/reset-password', {
        method: 'POST',
        body: { token, password },
      });
      setSuccess(true);
      setTimeout(() => navigate('/login'), 2500);
    } catch (err) {
      setError(err.message || 'Lien de réinitialisation invalide ou expiré.');
    } finally {
      setLoading(false);
    }
  };

  if (!token) {
    return (
      <div className="auth-page-container">
        <div className="auth-card">
          <h1 className="auth-title">Jeton manquant</h1>
          <p className="auth-subtitle">Ce lien de réinitialisation est incomplet ou invalide.</p>
          <Link to="/login" className="btn btn-primary w-full text-center mt-4">
            Retour à la connexion
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-page-container">
      <div className="auth-card">
        <h1 className="auth-title">Nouveau mot de passe</h1>
        <p className="auth-subtitle mb-4">Définissez votre nouveau mot de passe sécurisé.</p>

        {success ? (
          <div className="alert alert-success">
            <span>Mot de passe mis à jour avec succès ! Redirection vers la page de connexion...</span>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="auth-form">
            {error && <div className="alert alert-danger">{error}</div>}
            <Input
              id="reset-password"
              name="password"
              type="password"
              label="Nouveau mot de passe"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••••••"
              required
              helper="Au moins 12 caractères avec majuscule, minuscule, chiffre et symbole."
              dir="ltr"
            />
            <Input
              id="reset-password-confirm"
              name="confirmPassword"
              type="password"
              label="Confirmer le nouveau mot de passe"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="••••••••••••"
              required
              dir="ltr"
            />
            <Button type="submit" variant="primary" loading={loading} className="w-full">
              Mettre à jour mon mot de passe
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}
