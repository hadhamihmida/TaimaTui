import React, { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { useTranslation } from '../i18n/LanguageContext.jsx';
import { Input } from '../components/Input.jsx';
import { Button } from '../components/Button.jsx';

export function LoginPage() {
  const { user, login } = useAuth();
  const { t } = useTranslation();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (user) {
      if (user.role === 'vendor') navigate('/vendor', { replace: true });
      else if (user.role === 'admin') navigate('/admin', { replace: true });
      else navigate('/requester', { replace: true });
    }
  }, [user, navigate]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const loggedUser = await login(email, password);
      if (loggedUser.role === 'vendor') navigate('/vendor');
      else if (loggedUser.role === 'admin') navigate('/admin');
      else navigate('/requester');
    } catch (err) {
      setError(err.message || 'Identifiants invalides.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-page-container">
      <div className="auth-card">
        <div className="auth-card-header">
          <h1 className="auth-title">{t('auth.loginTitle')}</h1>
          <p className="auth-subtitle">{t('auth.loginSubtitle')}</p>
        </div>

        {error && (
          <div className="alert alert-danger" role="alert">
            <span className="alert-icon">⚠️</span>
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="auth-form" noValidate>
          <Input
            id="login-email"
            name="email"
            type="email"
            label={t('auth.emailLabel')}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="votre.email@tui.com"
            required
            autoComplete="username"
            dir="ltr"
          />

          <Input
            id="login-password"
            name="password"
            type="password"
            label={t('auth.passwordLabel')}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••••••"
            required
            autoComplete="current-password"
            dir="ltr"
          />

          <div className="auth-form-meta">
            <Link to="/forgot-password" className="auth-forgot-link">
              {t('auth.forgotPassword')}
            </Link>
          </div>

          <Button type="submit" variant="primary" loading={loading} className="w-full">
            {t('auth.signInButton')}
          </Button>
        </form>

        <div className="auth-card-footer">
          <span className="footer-prompt">{t('auth.noAccount')}</span>
          <Link to="/register" className="auth-secondary-link">
            {t('auth.registerLink')}
          </Link>
        </div>
      </div>
    </div>
  );
}
