import React, { useState, useEffect } from 'react';
import { useSearchParams, useNavigate, Link } from 'react-router-dom';
import { apiRequest, saveSession } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { Input } from '../components/Input.jsx';
import { Button } from '../components/Button.jsx';
import { SkeletonCard } from '../components/Skeleton.jsx';

export function OnboardingAcceptPage() {
  const [searchParams] = useSearchParams();
  const tokenParam = searchParams.get('token');
  const navigate = useNavigate();
  const { setUser, scheduleProactiveTimer } = useAuth();

  const token = tokenParam || '';
  const [checking, setChecking] = useState(true);
  const [invitationData, setInvitationData] = useState(null);
  const [invalidStatus, setInvalidStatus] = useState(null);

  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    // Retirer le jeton de l'URL pour des raisons de sécurité (§8.3)
    if (tokenParam) {
      window.history.replaceState({}, document.title, window.location.pathname);
    }

    if (!token) {
      setChecking(false);
      setInvalidStatus('MISSING');
      return;
    }

    async function verify() {
      try {
        const res = await apiRequest(`/invitations/verify?token=${encodeURIComponent(token)}`);
        if (res.valid) {
          setInvitationData(res);
        } else {
          setInvalidStatus(res.status || 'INVALID');
        }
      } catch (_err) {
        setInvalidStatus('ERROR');
      } finally {
        setChecking(false);
      }
    }

    verify();
  }, [token, tokenParam]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);

    if (password !== confirmPassword) {
      setError('Les mots de passe ne correspondent pas.');
      return;
    }

    if (password.length < 12) {
      setError('Le mot de passe doit comporter au moins 12 caractères avec majuscule, minuscule, chiffre et symbole.');
      return;
    }

    setLoading(true);

    try {
      const data = await apiRequest('/invitations/accept', {
        method: 'POST',
        body: {
          token,
          fullName,
          password,
        },
      });

      // Session ouverte directement et isolée dans sessionStorage
      saveSession({
        accessToken: data.accessToken,
        refreshToken: data.refreshToken,
        user: data.user,
        exp: data.exp,
        expiresIn: data.expiresIn,
      });
      setUser(data.user);
      if (scheduleProactiveTimer) {
        scheduleProactiveTimer(data.exp, data.expiresIn);
      }
      navigate('/vendor', { replace: true });
    } catch (err) {
      setError(err.message || 'Impossible d\'accepter l\'invitation.');
    } finally {
      setLoading(false);
    }
  };

  if (checking) {
    return (
      <div className="auth-page-container">
        <div className="auth-card">
          <SkeletonCard />
        </div>
      </div>
    );
  }

  if (invalidStatus || !invitationData) {
    return (
      <div className="auth-page-container">
        <div className="auth-card invalid-invite-card">
          <div className="invalid-icon-badge" aria-hidden="true">⚠️</div>
          <h1 className="auth-title">Invitation invalide ou expirée</h1>
          <p className="auth-subtitle mb-4">
            Ce lien d'invitation n'est plus valable (il a peut-être expiré, a déjà été utilisé ou a été révoqué par le demandeur).
          </p>
          <div className="alert alert-warning mb-4">
            <span>
              Veuillez contacter le demandeur interne TUI Group qui vous a invité afin qu'il génère une nouvelle invitation pour votre entreprise.
            </span>
          </div>
          <Link to="/login" className="btn btn-outline w-full text-center">
            Retour à l'accueil
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-page-container">
      <div className="auth-card">
        <div className="auth-card-header">
          <h1 className="auth-title">Création de votre espace Fournisseur</h1>
          <p className="auth-subtitle">
            Vous avez été invité à rejoindre la plateforme Taima pour le projet{' '}
            <strong>{invitationData.projectName}</strong>.
          </p>
        </div>

        {error && (
          <div className="alert alert-danger" role="alert">
            <span className="alert-icon">⚠️</span>
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="auth-form" noValidate>
          {/* E-mail pré-rempli et verrouillé */}
          <Input
            id="accept-email"
            name="email"
            type="email"
            label="Adresse e-mail scellée"
            value={invitationData.email}
            disabled
            readOnly
            helper="Cette adresse e-mail a été verrouillée par votre demandeur."
            dir="ltr"
          />

          {invitationData.companyHint && (
            <div className="alert alert-info mb-2 py-2">
              <span>Entreprise ciblée : <strong>{invitationData.companyHint}</strong></span>
            </div>
          )}

          <Input
            id="accept-fullname"
            name="fullName"
            label="Votre nom et prénom (contact référent)"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder="Jean Dupont"
            required
          />

          <Input
            id="accept-password"
            name="password"
            type="password"
            label="Définir votre mot de passe"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••••••"
            required
            helper="Au moins 12 caractères avec majuscule, minuscule, chiffre et symbole."
            dir="ltr"
          />

          <Input
            id="accept-password-confirm"
            name="confirmPassword"
            type="password"
            label="Confirmer le mot de passe"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="••••••••••••"
            required
            dir="ltr"
          />

          <Button type="submit" variant="primary" loading={loading} className="w-full mt-2">
            Créer mon compte et accéder à mon dossier
          </Button>
        </form>
      </div>
    </div>
  );
}
