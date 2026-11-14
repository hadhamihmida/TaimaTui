import React from 'react';
import { Link } from 'react-router-dom';

export function NotFoundPage() {
  return (
    <div className="auth-page-container">
      <div className="auth-card text-center">
        <h1 className="text-4xl font-bold text-primary mb-2">404</h1>
        <h2 className="text-xl font-semibold mb-2">Page introuvable</h2>
        <p className="text-muted mb-6">La page ou la ressource demandée n'existe pas ou n'est plus accessible.</p>
        <Link to="/login" className="btn btn-primary w-full text-center">
          Retour à l'accueil
        </Link>
      </div>
    </div>
  );
}

export function ForbiddenPage() {
  return (
    <div className="auth-page-container">
      <div className="auth-card text-center">
        <h1 className="text-4xl font-bold text-danger mb-2">403</h1>
        <h2 className="text-xl font-semibold mb-2">Accès restreint</h2>
        <p className="text-muted mb-6">Vous ne disposez pas des autorisations nécessaires pour accéder à cet espace.</p>
        <Link to="/login" className="btn btn-primary w-full text-center">
          Retour à la connexion
        </Link>
      </div>
    </div>
  );
}
